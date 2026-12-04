import { desktopBridge } from "../../lib/desktop";
import { getGeneralPreferences, useGeneralPreferences } from "../../lib/general-preferences";
import type { GroupMember, LocalVoiceStatus } from "@mycellios/contracts";
import { useLingui } from "@lingui/react/macro";
import { isEchoOfSpeech, isRunWorking, isSecretAskBlock, normalizeRunError, speakable, speechFromBlocks, toUtterances } from "@mycellios/core";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Mic, MicOff, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { dictation, webSpeechAvailable } from "../../lib/dictation";
import type { RpcClient } from "../../lib/rpc";
import { browserSpeechAvailable, speaker, type VoiceOpeningConfirmation } from "../../lib/tts";
import { registerContinuousVoiceCloser } from "../../lib/continuous-voice-owner";
import { endCall } from "../../lib/call-session";
import { isAndroidHost } from "../../lib/android-host";
import { translateRunError } from "../../lib/run-error";
import { errorText } from "../../lib/user-error";
import { finishedGroupReplies, groupRepliesBySpeaker, groupVoiceMember, workingRunIds } from "../../lib/group-voice";
import { followVoiceOpening, firstVoiceSentence, VOICE_REPLY_INSTRUCTIONS } from "../../lib/voice-opening";

type VoiceMico = { id: string; name: string; color: string; busyMessageMode?: "queue" | "steer" | null };
export type VoiceGroup = { id: string; name: string; members: GroupMember[]; leadBotId?: string | null };

/**
 * A spoken conversation with one Mico, or with a group: words go to the group like a typed
 * message, and each member that answers is read in its own voice. `bot` is the Mico shown
 * first (a group's lead).
 */
export function VoiceConversation({ hidden = false, rpc, accountId, spaceId, taskThreadId, bot, group, transcribe, voiceReady, onClose, onSettings }: {
  hidden?: boolean; rpc: RpcClient; accountId?: string; spaceId?: string | null; taskThreadId?: string;
  bot: VoiceMico; group?: VoiceGroup; transcribe?: boolean; voiceReady?: boolean;
  onClose: () => void; onSettings: () => void;
}) {
  const { t, i18n } = useLingui();
  const target = group ? { groupId: group.id } : { botId: bot.id, taskThreadId };
  const [voice, setVoice] = useState<VoiceMico>(bot);
  const speakers = useRef(new Set(group ? group.members.map(member => member.botId) : [bot.id]));
  const showMember = (member: GroupMember | undefined) => { if (member) setVoice({ id: member.botId, name: member.name, color: member.color }); };
  const [phase, setPhase] = useState("ready");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [level, setLevel] = useState(0);
  const [speed, setSpeed] = useState(() => getGeneralPreferences().speechSpeed);
  const [model, setModel] = useState<LocalVoiceStatus | null>(null);
  const alive = useRef(true), generation = useRef(0), enabled = useRef(false), mute = useRef(false), rate = useRef(getGeneralPreferences().speechSpeed);
  const output = useRef<AudioContext | null>(null);
  const abort = useRef(new AbortController());
  const openingFeed = useRef<AbortController | null>(null);
  const spoken = useRef("");
  const preparing = useRef(false);
  const preparationTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const seen = useRef(new Set<string>());
  const native = desktopBridge()?.localVoice;
  const preferences = useGeneralPreferences();
  const networkDictation = Boolean(accountId && preferences.networkTranscriptionAccount === accountId);
  const canCapture = Boolean(networkDictation || transcribe || isAndroidHost() || webSpeechAvailable());
  const networkReplies = Boolean(accountId && preferences.networkSpeechAccount === accountId);
  const antseedReplies = networkReplies && preferences.networkAntseedSpeechAccount === accountId;
  const localReplies = !networkReplies && preferences.speechEngine === "local";
  const modelsReady = (status: LocalVoiceStatus | null) => localReplies
    ? (networkDictation ? Boolean(status?.models?.tts.ready ?? status?.ready) : status?.ready === true)
    : canCapture || Boolean(status?.models?.asr.ready ?? status?.ready);
  const refresh = async () => { if (native) { const status = await native.status(); if (alive.current) setModel(status); } };
  useEffect(() => {
    alive.current = true;
    if (abort.current.signal.aborted) abort.current = new AbortController();
    let mounted = true;
    void (async () => {
      try {
        if (native) { const status = await native.status(); if (!mounted) return; setModel(status); if (modelsReady(status)) await start(); }
        else if (canCapture) await start();
      } catch { if (mounted) setError(t`Could not check local voice. Try again.`); }
    })();
    const stop = dictation.subscribe(s => { if (!alive.current) return; setLevel(s.level ?? 0); if (s.transcript) setCaption(s.transcript); if (s.error && enabled.current) stopWithError(errorText(s.error, t`Could not use the microphone. Check its permission and try again.`)); });
    const stopSpeaker = speaker.subscribe(s => {
      if (!alive.current || !s.botId || !speakers.current.has(s.botId)) return;
      if (s.level !== undefined) setLevel(s.level);
      if (s.status === "speaking") {setPhase("speaking"); if(s.caption) setCaption(s.caption);}
      else if (s.status === "preparing") setPhase("thinking");
    });
    const release = () => {
      if (!alive.current) return;
      clearInterval(preparationTimer.current);
      alive.current = false; enabled.current = false; generation.current++; abort.current.abort(); openingFeed.current?.abort();
      dictation.stop("cancel"); speaker.stop(); void output.current?.close().catch(() => {}); void native?.stop().catch(() => {});
    };
    const unregister = registerContinuousVoiceCloser(() => { release(); onClose(); });
    return () => { mounted = false; unregister(); release(); stop(); stopSpeaker(); };
  }, []);
  function silence() {
    generation.current++; openingFeed.current?.abort(); dictation.stop("cancel"); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; void native?.stop().catch(() => {}); setLevel(0);
  }
  function stopWithError(message: string) {
    enabled.current = false;
    silence();
    setError(message);
    setPhase("ready");
  }
  async function listen(background = false) {
    if (!alive.current || !enabled.current || mute.current) return;
    if (!background) setPhase("listening"); setError(null);
    try { await dictation.listen({ spaceId, botId: bot.id, mode: "endpoint", transcribe, preferServer: transcribe,
      onSpeechStart: () => { if (!background) return; generation.current++; openingFeed.current?.abort(); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; void native?.stop().catch(() => {}); setPhase("listening"); },
      onFinal: text => { if (background) { generation.current++; openingFeed.current?.abort(); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; } void send(text); } }); }
    catch { if (alive.current && enabled.current) stopWithError(t`Could not use the microphone. Check its permission and try again.`); }
  }
  async function speak(text: string, own: number, speakerId = bot.id,
    confirmOpening?: Promise<VoiceOpeningConfirmation>,
  ) {
    if (!alive.current || own !== generation.current) return;
    if (!confirmOpening) {
      spoken.current = speakable(text);
      setCaption(text);
    }
    setPhase("thinking");
    // An explicit dictation language is also the reply language of the turn (responseLocale).
    const explicitLanguage = preferences.dictationLanguage === "auto" ? undefined : preferences.dictationLanguage.split("-")[0];
    const language = explicitLanguage ?? i18n.locale.split("-")[0]!;
    if (native && localReplies) {
      // Capture and synthesis share one local worker. Stop capture before inference.
      dictation.stop("cancel");
      // Native synthesis is bounded; play sequential parts, never truncate the reply.
      for (const part of toUtterances(text, { minChars: 12, maxChars: 1200 })) {
        if (!alive.current || own !== generation.current) return;
        setPhase("thinking");
        const audio = await native.speak({ text: part, language, speed: rate.current });
        if (!alive.current || own !== generation.current) return;
        if (!audio.samples || !audio.sampleRate) throw new Error("No audio");
        const ctx = new AudioContext(); output.current = ctx; await ctx.resume();
        if (!alive.current || own !== generation.current) { if(ctx.state !== "closed") await ctx.close(); return; }
        const buffer = ctx.createBuffer(1, audio.samples.length, audio.sampleRate); buffer.copyToChannel(new Float32Array(audio.samples), 0);
        const source = ctx.createBufferSource(), analyser = ctx.createAnalyser(); source.buffer = buffer; source.connect(analyser); analyser.connect(ctx.destination);
        setPhase("speaking"); setCaption(part);
        const samples = new Uint8Array(analyser.fftSize);
        const timer = setInterval(() => { analyser.getByteTimeDomainData(samples); setLevel(Math.min(1, Math.sqrt(samples.reduce((n,x) => n + ((x-128)/128)**2, 0)/samples.length)*6)); }, 80);
        await new Promise<void>(resolve => { source.onended = () => resolve(); ctx.onstatechange = () => { if (ctx.state === "closed") resolve(); }; source.start(); });
        clearInterval(timer); if (ctx.state !== "closed") await ctx.close();
      }
    } else {
      if (networkReplies && language !== "es" && language !== "en") {
        stopWithError(t`Mycellios network voice supports Spanish and English. Set a dictation language in Voice settings.`);
        return;
      }
      const failure = await speaker.speak(speakable(text), {
        browser: !networkReplies && (preferences.speechEngine === "device" || !voiceReady) && browserSpeechAvailable(),
        networkLanguage: networkReplies ? language as "en" | "es" : undefined,
        language: explicitLanguage,
        networkProvider: antseedReplies ? "antseed" : undefined,
        confirmOpening, prefetchFollowups: antseedReplies,
        botId: speakerId,
        spaceId,
        speed: rate.current,
      });
      if (confirmOpening && !(await confirmOpening)) return;
      if (!alive.current || own !== generation.current) return;
      if (failure && networkReplies) { stopWithError(failure); return; }
      if (failure) throw new Error(failure);
    }
  }
  async function send(text: string) {
    if (!text.trim() || !alive.current || !enabled.current || mute.current) { void listen(); return; }
    if (isEchoOfSpeech(text, spoken.current)) { void listen(); return; }
    const own = ++generation.current;
    setCaption(text); setPhase("thinking");
    let failureMessage = t`Could not send your voice message. Check the chat before trying again.`;
    const feed = new AbortController();
    let durableReply = false;
    let wakeSnapshot: (() => void) | undefined;
    let opening: { text: string; confirm: (value: VoiceOpeningConfirmation) => void; playback: Promise<void> } | undefined;
    const readReply = async (text: string) => {
      feed.abort();
      if (!opening) {
        if (text) await speak(text, own);
        return;
      }
      const prepared = opening;
      opening = undefined;
      const approved = firstVoiceSentence(text) === prepared.text;
      if (!approved) {
        prepared.confirm(false);
        speaker.stop();
        if (text) await speak(text, own);
        return;
      }
      const spokenText = speakable(text);
      spoken.current = spokenText;
      prepared.confirm({ continuation: speakable(spokenText.slice(prepared.text.length).trim()) });
      await prepared.playback;
    };
    try {
      const before = await rpc.threads.get(target, { signal: abort.current.signal });
      if (!alive.current || own !== generation.current) return;
      before.messages.forEach(m => seen.current.add(m.id));
      const { busyMessageMode: defaultBusyMessageMode, dictationLanguage } = getGeneralPreferences();
      const busyMessageMode = bot.busyMessageMode ?? defaultBusyMessageMode;
      const alreadyWorking = workingRunIds([before.run, ...(before.activeRuns ?? [])]).size > 0;
      const quickReply = antseedReplies && !group && !alreadyWorking;
      const sent = await rpc.threads.send({
        ...target,
        text,
        clientNonce: crypto.randomUUID(),
        ...(quickReply && taskThreadId ? { taskInstructions: VOICE_REPLY_INSTRUCTIONS } : {}),
        ...(busyMessageMode === "steer" ? { delivery: "steer" } : {}),
      }, {
        signal: abort.current.signal,
        context: { responseLocale: dictationLanguage === "auto" ? undefined : dictationLanguage },
      });
      if (!alive.current || own !== generation.current) return;
      const runIds = new Set([sent.runId, ...(sent.runIds ?? [])]);
      failureMessage = t`Could not follow the Mico’s response. Check the chat.`;
      const deadline = Date.now() + 5 * 60_000;
      let spoke = false;
      const newRun = sent.runId !== before.run?.id && !before.activeRuns?.some(run => run.id === sent.runId);
      if (quickReply && sent.runId && newRun) {
        openingFeed.current = feed;
        void followVoiceOpening(
          () => rpc.threads.subscribe({ ...target, cursor: before.cursor }, { signal: feed.signal }),
          { runId: sent.runId, botId: bot.id, after: before.cursor, signal: feed.signal },
          (text) => {
            if (!alive.current || generation.current !== own || feed.signal.aborted) return;
            let confirm!: (value: VoiceOpeningConfirmation) => void;
            const confirmOpening = new Promise<VoiceOpeningConfirmation>(resolve => { confirm = resolve; });
            const playback = speak(text, own, bot.id, confirmOpening);
            opening = { text, confirm, playback };
          },
          () => {
            durableReply = true;
            wakeSnapshot?.();
          },
        );
      }
      void listen(true);
      while (alive.current && own === generation.current && Date.now() < deadline) {
        durableReply = false;
        const snapshot = await rpc.threads.get(target, { signal: abort.current.signal });
        if (!alive.current || own !== generation.current) return;
        const matchesRun = (run: { id: string; taskId: string }) =>
          runIds.has(run.id) || run.taskId === sent.taskId;
        const run = snapshot.run && matchesRun(snapshot.run) ? snapshot.run : null;
        const activeRuns = snapshot.activeRuns?.filter(matchesRun) ?? [];
        for (const active of activeRuns) runIds.add(active.id);
        if (run) runIds.add(run.id);
        const messages = snapshot.messages.filter(m =>
          m.role === "bot" && !seen.current.has(m.id) && m.runId && runIds.has(m.runId),
        );
        const waitingForInput = run?.status === "waiting_input" || activeRuns.some(active => active.status === "waiting_input");
        const stillWorking = isRunWorking(run?.status) || activeRuns.some(active => isRunWorking(active.status));
        // In a group one member can fail while another answers; stop only when nobody did.
        if ((run?.status === "failed" || run?.status === "cancelled") && (!group || (!stillWorking && !spoke && !messages.length))) {
          stopWithError(run.error
            ? normalizeRunError(run.error, translateRunError, i18n.locale).summary
            : t`The Mico stopped responding. Check the chat.`);
          return;
        }
        if (messages.some(m => m.blocks.some(b => b.kind === "ask" && b.status !== "answered" && isSecretAskBlock(b)))) {
          silence(); enabled.current = false; setPhase("ready"); setCaption(t`Enter the requested secret on screen, then restart voice.`); return;
        }
        if (quickReply && newRun && stillWorking &&
            !spoke && !waitingForInput && snapshot.cursor >= sent.seq) {
          // The live projections in this snapshot can be rewritten by model retries.
          // Only synthesize a short, already committed text reply before the run ends.
          const first = messages.find(message => !message.id.startsWith("progress:") && !message.id.startsWith("subagent:"));
          const text = first?.blocks.every(block => block.kind === "text")
            ? speakable(speechFromBlocks(first.blocks)) : "";
          const [clip, ...rest] = toUtterances(text, { maxChars: 160 });
          if (first && clip && !rest.length && clip.length <= 160 && /[.!?…]["')\]]*$/.test(clip)) {
            seen.current.add(first.id);
            failureMessage = t`Could not play the reply. You can read it in the chat.`;
            await readReply(clip);
            if (!alive.current || own !== generation.current) return;
            spoke = true;
            failureMessage = t`Could not follow the Mico’s response. Check the chat.`;
            continue;
          }
        }
        if (group) {
          // Read each member's answer as soon as its own turn ends, in that member's voice.
          const ready = finishedGroupReplies(snapshot.messages, runIds, seen.current, workingRunIds([run, ...activeRuns]));
          ready.forEach(m => seen.current.add(m.id));
          for (const part of groupRepliesBySpeaker(ready)) {
            showMember(group.members.find(member => member.botId === part.botId));
            failureMessage = t`Could not play the reply. You can read it in the chat.`;
            await speak(part.text, own, part.botId);
            if (!alive.current || own !== generation.current) return;
            spoke = true;
          }
          failureMessage = t`Could not follow the Mico’s response. Check the chat.`;
          showMember(groupVoiceMember(group.members, group.leadBotId, stillWorking ? activeRuns : []));
          if (ready.length && stillWorking) {
            setPhase("thinking"); setLevel(0);
            // Local synthesis stopped capture; listen again so the person can still interrupt.
            if (native && localReplies) void listen(true);
          }
        }
        if (snapshot.cursor >= sent.seq && (waitingForInput || (!stillWorking && (run?.status === "completed" || messages.length || spoke)))) {
          messages.forEach(m => seen.current.add(m.id));
          const text = group ? "" : messages.map(m => speechFromBlocks(m.blocks)).filter(Boolean).join("\n\n");
          failureMessage = t`Could not play the reply. You can read it in the chat.`;
          await readReply(text);
          if (own === generation.current) { setCaption(""); setLevel(0); await listen(); }
          return;
        }
        if (!durableReply) await new Promise<void>(resolve => {
          const timer = setTimeout(() => wakeSnapshot?.(), 500);
          wakeSnapshot = () => {
            clearTimeout(timer);
            wakeSnapshot = undefined;
            resolve();
          };
        });
      }
      if (alive.current && own === generation.current) stopWithError(failureMessage);
    } catch { if (alive.current && own === generation.current) stopWithError(failureMessage); }
    finally {
      feed.abort();
      opening?.confirm(false);
      if (openingFeed.current === feed) openingFeed.current = null;
    }
  }
  async function start() {
    if (!alive.current) return;
    const own = ++generation.current;
    setError(null); setPhase("starting"); endCall();
    try {
      const snapshot = await rpc.threads.get(target, { signal: abort.current.signal });
      if (!alive.current || own !== generation.current) return;
      snapshot.messages.forEach(m => seen.current.add(m.id));
      enabled.current = true; await listen();
    } catch { if (alive.current && own === generation.current) stopWithError(t`Could not open this chat for voice. Try again.`); }
  }
  async function prepare() {
    if (!native || preparing.current) return;
    preparing.current = true;
    setPhase("preparing"); setError(null);
    preparationTimer.current = setInterval(() => void refresh().catch(() => {}), 1000);
    try {
      if (networkDictation && localReplies && native.prepareModel) await native.prepareModel("tts");
      else if (!localReplies && native.prepareModel) await native.prepareModel("asr");
      else await native.prepare();
      await refresh();
      if (alive.current) await start();
    }
    catch { if (alive.current) stopWithError(t`Could not prepare local voice. Try again.`); }
    finally { clearInterval(preparationTimer.current); preparationTimer.current = undefined; preparing.current = false; }
  }
  const needsModels = Boolean(native && !modelsReady(model));
  const canStart = native ? modelsReady(model) : canCapture;
  const download = localReplies ? model : model?.models?.asr ?? model;
  return <aside style={{ display: hidden ? "none" : undefined }} aria-hidden={hidden || undefined} role="dialog" data-continuous-voice aria-label={t`Voice conversation`} className="fixed inset-y-0 end-0 z-40 flex w-full flex-col border-s border-border bg-background md:w-[400px]">
    <header data-testid="voice-panel-header" className="flex h-[50px] shrink-0 items-center justify-between border-b border-border px-4"><span className="text-sm font-medium">{group?.name ?? bot.name}</span><Button variant="ghost" size="icon" aria-label={t`Close voice`} onClick={onClose}><X /></Button></header>
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">
    <p aria-live="polite" className="mt-2 text-center text-sm text-muted-foreground">{phase === "listening" ? t`Listening` : phase === "speaking" ? t`Speaking` : phase === "thinking" ? t`Thinking` : phase === "preparing" ? t`Preparing local voice…` : t`Voice`}</p>
    <div className="flex flex-1 flex-col items-center justify-center gap-6 py-6">
      <div style={{ transform: `scale(${1 + level * .12})` }}><BotAvatar identity={voice.id} color={voice.color} size={112} /></div>
      {group ? <p data-testid="voice-member" className="-mt-3 text-sm font-medium">{voice.name}</p> : null}
      <div className="flex h-6 items-center gap-1" aria-hidden="true">{Array.from({length: 24}, (_, i) => <span key={i} className="w-0.5 rounded-full bg-muted-foreground" style={{ height: 2 + level * 24 * (1 - Math.abs(i-11.5)/24) }} />)}</div>
      <p className="max-h-40 overflow-y-auto text-center text-sm text-muted-foreground" dir="auto">{caption || (phase === "listening" ? t`Speak now` : "")}</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {needsModels ? <Button disabled={phase === "preparing"} onClick={() => void prepare()}>{phase === "preparing" ? `${Math.round((download?.downloaded ?? 0)/1024/1024)} / ${Math.round((download?.total ?? 0)/1024/1024)} MB` : t`Activate local voice`}</Button> : phase === "ready" ? <Button disabled={!canStart} onClick={() => void start()}>{t`Start talking`}</Button> : null}
      {needsModels ? <p className="max-w-xs text-center text-xs text-muted-foreground">{localReplies ? t`Parakeet and Supertonic 3. Download once, then process audio on this computer without credits.` : t`Download Parakeet to transcribe on this computer.`}</p> : null}
      {!canStart && !needsModels ? <p className="text-center text-sm text-muted-foreground">{t`Connect a transcription provider in Voice settings, or use local voice in Desktop.`}</p> : null}
      {!native ? <Button variant="ghost" onClick={onSettings}>{t`Voice settings`}</Button> : null}
    </div>
    </div>
    <footer className="flex shrink-0 justify-center gap-3 px-6 py-4">
      <Button className="rounded-full" variant="secondary" aria-label={t`Playback speed`} onClick={() => { rate.current = rate.current === 1 ? 1.25 : rate.current === 1.25 ? 1.5 : 1; setSpeed(rate.current); }}>{speed}×</Button>
      <Button className="rounded-full" variant="secondary" size="icon" aria-label={t`Mute microphone`} aria-pressed={muted} onClick={() => { mute.current = !mute.current; setMuted(mute.current); silence(); if (!mute.current) void listen(); }}>{muted ? <MicOff/> : <Mic/>}</Button>
      <Button className="rounded-full" variant="secondary" size="icon" aria-label={t`Interrupt reply`} onClick={() => { silence(); void listen(); }}><Square/></Button>
      <Button className="rounded-full" variant="destructive" size="icon" aria-label={t`End voice conversation`} onClick={onClose}><X/></Button>
    </footer>
  </aside>;
}
