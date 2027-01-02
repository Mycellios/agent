import { isStoreApp } from "../../lib/store-app";
import { LiveCall, type CallLine } from "./LiveCall";
import { desktopBridge } from "../../lib/desktop";
import { getGeneralPreferences, setGeneralPreferences, useGeneralPreferences } from "../../lib/general-preferences";
import { liveVoiceSelected, useRealtimeStatus } from "../../lib/realtime-status";
import type { DesktopVoiceOverlayState, GroupMember, LocalVoiceStatus } from "@mycellios/contracts";
import { useLingui } from "@lingui/react/macro";
import { callClientNonce, isEchoOfSpeech, isRunWorking, isSecretAskBlock, speakable, speechFromBlocks, toUtterances } from "@mycellios/core";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { LiquidDrop } from "./LiquidDrop";
import { connectRealtimeCall, type RealtimeCallController } from "../../lib/realtime-call";
import { claimedCallRun } from "../../lib/call-steering";
import { microphoneAccessDenied } from "../../lib/microphone-access";
import type { RealtimeCallRpc, RealtimeWorkState } from "../../lib/realtime-call-tools";
import { IconTooltip } from "../IconTooltip";
import { Mic, MicOff, PhoneOff, Settings2, Square, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { dictation, webSpeechAvailable } from "../../lib/dictation";
import { isTechnicalTranscriptionError, TRANSCRIPTION_FAILED } from "../../lib/local-transcription";
import type { RpcClient } from "../../lib/rpc";
import { browserSpeechAvailable, speaker, type VoiceOpeningConfirmation } from "../../lib/tts";
import { clearLiveVoiceCall, setLiveVoiceCall } from "../../lib/live-voice-call";
import { registerContinuousVoiceCloser } from "../../lib/continuous-voice-owner";
import { endCall, finishAfterCallWrites, type ManagedPickup, trackLiveWrite } from "../../lib/call-session";
import { isAndroidHost } from "../../lib/android-host";
import { normalizeRunError, translateRunError } from "../../lib/run-error";
import { errorText } from "../../lib/user-error";
import { LIVE_TRANSCRIPTION_STOPPED, primeLiveTranscription } from "../../lib/live-transcription";
import {
  finishedGroupReplies,
  followGroupVoiceRuns,
  groupRepliesBySpeaker,
  groupVoiceMember,
  workingRunIds,
} from "../../lib/group-voice";
import {
  followVoiceOpening,
  firstVoiceSentence,
  VOICE_REPLY_INSTRUCTIONS,
} from "../../lib/voice-opening";

type VoiceMico = { id: string; name: string; color: string; busyMessageMode?: "queue" | "steer" | null };
export type VoiceGroup = { id: string; name: string; members: GroupMember[]; leadBotId?: string | null };

/**
 * A spoken conversation with one Mico, or with a group: words go to the group like a typed
 * message, and each member that answers is read in its own voice. `bot` is the Mico shown
 * first (a group's lead).
 */
/** Loud enough to be someone speaking, not room noise: the call card appears from here. */
const HEARD_LEVEL = 0.12;
/** Silence that ends a spoken turn. */
const VOICE_TURN_SILENCE_MS = 640;
/** One local synthesis: about a sentence, so speech starts soon and parts stay natural. */
const LOCAL_SPEECH_PART_CHARS = 220;

export function VoiceConversation({ pickup, reveal = 0, hidden = false, closing = false, rpc, accountId, spaceId, taskThreadId, bot, group, transcribe, voiceReady, onClose, onSettings, onOpenChat }: {
  pickup?: ManagedPickup; reveal?: number; hidden?: boolean; closing?: boolean; rpc: RpcClient; accountId?: string; spaceId?: string | null; taskThreadId?: string;
  bot: VoiceMico; group?: VoiceGroup; transcribe?: boolean; voiceReady?: boolean;
  onClose: () => void; onSettings: () => void; onOpenChat?: () => void;
}) {
  const { t, i18n } = useLingui();
  const target = group ? { groupId: group.id } : { botId: bot.id, taskThreadId };
  const [voice, setVoice] = useState<VoiceMico>(bot);
  const speakers = useRef(new Set(group ? group.members.map(member => member.botId) : [bot.id]));
  const showMember = (member: GroupMember | undefined) => { if (member) setVoice({ id: member.botId, name: member.name, color: member.color }); };
  const [phase, setPhase] = useState(group ? "ready" : "starting");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [silentInput, setSilentInput] = useState(false);
  const [notice, setHint] = useState<string | null>(null);
  const [nearLimit, setNearLimit] = useState(false);
  const hint = notice ?? (nearLimit ? t`This call has used at least 80% of its spending limit.`
    : silentInput && phase === "listening" ? t`Speak now` : null);
  const [muted, setMuted] = useState(pickup?.muted ?? false);
  const [level, setLevel] = useState(0);
  const [speed, setSpeed] = useState(() => getGeneralPreferences().speechSpeed);
  const [model, setModel] = useState<LocalVoiceStatus | null>(null);
  const alive = useRef(true), generation = useRef(0), enabled = useRef(false), mute = useRef(muted), rate = useRef(getGeneralPreferences().speechSpeed);
  const retries = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const output = useRef<AudioContext | null>(null);
  const abort = useRef(new AbortController());
  const openingFeed = useRef<AbortController | null>(null);
  const spoken = useRef("");
  const preparing = useRef<Promise<unknown> | null>(null);
  const preparationTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const seen = useRef(new Set<string>());
  const native = desktopBridge()?.localVoice;
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number } | null>(null);
  const [ending, setEnding] = useState(false);
  const leaving = ending || closing;
  const releaseVoice = useRef<() => void>(() => {});
  // Groups stay turn-based. A failed managed call offers retry or an explicit
  // switch so a saved standard provider is never selected by surprise.
  const live = useRef<RealtimeCallController | null>(null);
  const connecting = useRef<AbortController | null>(null);
  const [lines, setLines] = useState<CallLine[]>([]);
  const [captionSpeaker, setCaptionSpeaker] = useState<"user" | "bot">("bot");
  const [work, setWork] = useState<RealtimeWorkState | null>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(pickup?.minimized ?? false);
  useEffect(() => { if (reveal) setCompact(false); }, [reveal]);
  const [reconnecting, setReconnecting] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [liveChosen, setLiveChosen] = useState(() => !group && getGeneralPreferences().realtimeCalls);
  // Who pays live voice here; the switch shows only when someone can.
  const detected = useRealtimeStatus(spaceId, Boolean(group || pickup));
  const realtime = pickup?.status ?? detected;
  const connectedAt = useRef<number | null>(null);
  // One call id for the whole session, so the chat folds its turns into one voice card.
  const [callId] = useState(() => pickup?.callId ?? `voice-${crypto.randomUUID()}`);
  const sessionCallId = useRef(callId);
  // The chat shows this session's call card from the first sound it hears.
  const callThreadId = useRef<string | null>(null), heardAt = useRef<string | null>(null);
  const publishCall = () => {
    if (alive.current && callThreadId.current && heardAt.current) {
      setLiveVoiceCall({ threadId: callThreadId.current, callId: sessionCallId.current, startedAt: heardAt.current });
    }
  };
  const heardSound = () => {
    if (heardAt.current) return;
    heardAt.current = new Date().toISOString();
    if (callThreadId.current) { publishCall(); return; }
    // Which thread the card belongs to: read only once something was heard.
    void Promise.resolve().then(() => rpc.threads.get(target, { signal: abort.current.signal })).then(snapshot => {
      callThreadId.current = snapshot?.threadId ?? null;
      publishCall();
    }, () => {});
  };
  const wantsLive = useRef(!group && getGeneralPreferences().realtimeCalls);
  useEffect(() => {
    // The pill hangs from the top of the chat column, centred on it, like a drop from the header.
    if (typeof ResizeObserver === "undefined") return;
    let main: HTMLElement | null = null;
    const place = () => {
      if (!main?.isConnected) {
        observer.disconnect();
        main = document.querySelector<HTMLElement>("main[data-shell-main]");
        if (!main) {
          waiting.observe(document.body, { childList: true, subtree: true });
          setAnchor(null);
          return;
        }
        waiting.disconnect();
        observer.observe(main);
      }
      const box = main.getBoundingClientRect();
      if (!box.width || box.right <= 0 || box.left >= window.innerWidth) {
        setAnchor(null);
        return;
      }
      const header = main.querySelector<HTMLElement>("header")?.getBoundingClientRect();
      const edge = header && header.bottom > box.top && header.bottom < box.top + 120 ? header.bottom : box.top + 50;
      setAnchor({ x: box.left, y: edge, width: box.width });
    };
    const observer = new ResizeObserver(place);
    const waiting = new MutationObserver(place);
    place();
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); waiting.disconnect(); window.removeEventListener("resize", place); };
  }, []);
  const preferences = useGeneralPreferences();
  const networkDictation = Boolean(accountId && preferences.networkTranscriptionAccount === accountId);
  const canCapture = Boolean(networkDictation || transcribe || isAndroidHost() || webSpeechAvailable());
  const networkReplies = Boolean(accountId && preferences.networkSpeechAccount === accountId);
  const antseedReplies = networkReplies && preferences.networkAntseedSpeechAccount === accountId;
  const localReplies = !networkReplies && preferences.speechEngine === "local";
  const modelsReady = (status: LocalVoiceStatus | null) =>
    localReplies
      ? networkDictation
        ? Boolean(status?.models?.tts.ready ?? status?.ready)
        : status?.ready === true
      : canCapture || Boolean(status?.models?.asr.ready ?? status?.ready);
  const currentStandard = (own: number) =>
    alive.current && !wantsLive.current && generation.current === own;
  const refresh = async (own: number) => {
    if (!native || !currentStandard(own)) return;
    const status = await native.status();
    if (currentStandard(own)) setModel(status);
    return status;
  };
  function stopPreparationPolling() {
    clearInterval(preparationTimer.current);
    preparationTimer.current = undefined;
  }
  useEffect(() => {
    alive.current = true;
    const opener = document.activeElement;
    if (abort.current.signal.aborted) abort.current = new AbortController();
    // Ask once whether live transcription is on, before the first utterance needs it.
    primeLiveTranscription(spaceId);
    if (group) void startTurnBased();
    const stop = dictation.subscribe(s => { if (!alive.current) return; setLevel(s.level ?? 0); setSilentInput(Boolean(s.silentInput)); if (s.status === "listening" && (s.level ?? 0) > HEARD_LEVEL) heardSound(); if (s.transcript) setCaption(s.transcript); if (s.error && enabled.current) {
      const transient = s.error === TRANSCRIPTION_FAILED || s.error === LIVE_TRANSCRIPTION_STOPPED ||
        s.error === "Dictation failed: network" || s.error === "Transcription request timed out." ||
        s.error === "Speech recognition stopped. Check your connection and try again." || isTechnicalTranscriptionError(s.error);
      if (transient) {
        if (retries.current >= 2) {
          stopWithError(t`Could not catch that. Say it again.`);
          return;
        }
        const own = generation.current;
        setCaption("");
        setHint(t`Could not catch that. Say it again.`);
        setPhase("starting");
        clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => {
          if (alive.current && enabled.current && own === generation.current) void listen();
        }, ++retries.current * 300);
      }
      else if (s.error === "Dictation failed: not-allowed" || s.error === "Dictation failed: audio-capture" ||
        s.error.startsWith("Microphone permission is required.")) {
        stopWithError(t`Could not use the microphone. Check its permission and try again.`);
      }
      else stopWithError(errorText(s.error, t`Could not use the microphone. Check its permission and try again.`));
    } });
    const stopSpeaker = speaker.subscribe(s => {
      if (!alive.current || !s.botId || !speakers.current.has(s.botId)) return;
      if (s.level !== undefined) setLevel(s.level);
      if (s.status === "speaking") {setPhase("speaking"); if(s.caption) setCaption(s.caption);}
      else if (s.status === "preparing") setPhase("thinking");
    });
    const release = () => {
      if (!alive.current) return;
      generation.current++;
      live.current?.close(); live.current = null;
      stopPreparationPolling();
      clearTimeout(retryTimer.current);
      connecting.current?.abort();
      alive.current = false; enabled.current = false; generation.current++; abort.current.abort(); openingFeed.current?.abort();
      clearLiveVoiceCall(sessionCallId.current);
      if (pickup && connectedAt.current !== null) {
        const durationSeconds = Math.max(0, Math.round((Date.now() - connectedAt.current) / 1000));
        connectedAt.current = null;
        finishAfterCallWrites(pickup.callId, () =>
          rpc.threads.endCall({ botId: bot.id, callId: pickup.callId, durationSeconds }));
      }
      dictation.stop("cancel"); speaker.stop(); void output.current?.close().catch(() => {}); void native?.stop().catch(() => {});
    };
    releaseVoice.current = release;
    const unregister = registerContinuousVoiceCloser(() => { release(); onClose(); });
    return () => {
      unregister(); release(); stop(); stopSpeaker();
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body)
        opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (group || !realtime || !alive.current) return;
    const chosen = liveVoiceSelected(getGeneralPreferences(), realtime);
    wantsLive.current = chosen;
    setLiveChosen(chosen);
    if (chosen) void startLive();
    else void startTurnBased();
  }, [realtime]);
  async function startTurnBased() {
    const own = ++generation.current;
    try {
      if (native) {
        const status = await refresh(own);
        if (!status || !currentStandard(own)) return;
        if (modelsReady(status)) await start();
        else setPhase("ready");
      } else if (canCapture) await start();
      else setPhase("ready");
    } catch {
      if (currentStandard(own)) setError(t`Could not check local voice. Try again.`);
    }
  }
  /** The pill's own switch: change between live and standard voice without closing. */
  function toggleLive() {
    const next = !liveChosen;
    setGeneralPreferences({ realtimeCalls: next });
    generation.current++;
    connecting.current?.abort();
    wantsLive.current = next;
    setLiveChosen(next);
    setCompact(false); setLines([]); setWork(null); setReconnecting(false); setNearLimit(false);
    setHint(null); setError(null); setCaption("");
    if (next) {
      silence(); enabled.current = false;
      void startLive();
      return;
    }
    live.current?.close(); live.current = null;
    setIsLive(false); setLevel(0);
    void startTurnBased();
  }
  function leaveLive(reason: string, microphone = false) {
    generation.current++;
    live.current?.close(); live.current = null;
    setIsLive(false); setLevel(0);
    if (!alive.current) return;
    if (realtime?.qwen || microphone) {
      // Never retry denied capture. A saved provider may also have different billing.
      setReconnecting(false);
      setCaption("");
      setHint(reason);
      setPhase("ready");
      return;
    }
    wantsLive.current = false; setLiveChosen(false);
    setHint(`${reason} ${t`Continuing with standard voice.`}`);
    void startTurnBased();
  }
  /** The reason live voice could not start, in the person's language. */
  function liveFailure(failure: unknown) {
    if (failure instanceof Error && failure.message === "Managed voice funding")
      return t`Mycellios live voice is temporarily unavailable. Your Credits were not charged.`;
    if (failure instanceof Error && failure.message === "Managed voice busy")
      return t`Mycellios network voice is busy. Try again later or choose local voice.`;
    if (failure instanceof Error && failure.message === "Managed voice unavailable")
      return t`Mycellios network voice is unavailable. Try again later or choose local voice.`;
    const message = failure instanceof Error ? failure.message : errorText(failure, "");
    if (/microphone/i.test(message)) return t`Could not use the microphone.`;
    if (/not enabled on this server/i.test(message)) return t`Live voice is not available on this server.`;
    if (/OpenAI voice key/i.test(message)) return t`Live voice needs an OpenAI voice key in Voice settings.`;
    if (/Not enough Credits/i.test(message)) return isStoreApp() ? t`You do not have enough Mycellios credits for this reply.` : t`Not enough Credits for live voice. Add Credits in Billing.`;
    return t`Live voice could not connect.`;
  }
  async function startLive() {
    stopPreparationPolling();
    setPhase("starting"); setHint(null); setError(null); setReconnecting(false); setNearLimit(false);
    const own = ++generation.current;
    let interruptibleLine = false;
    const current = () => alive.current && generation.current === own;
    connecting.current?.abort();
    // The call's tools act on this conversation (a side conversation keeps its thread).
    connecting.current = new AbortController();
    const write = (request: Promise<unknown>) => pickup ? trackLiveWrite(pickup.callId, request) : request;
    const liveRpc: RealtimeCallRpc = {
      threads: {
        subscribe: (input, options) => rpc.threads.subscribe({ ...input, taskThreadId }, options),
        get: (input, options) => rpc.threads.get({ ...input, taskThreadId }, options),
        send: input => write(rpc.threads.send({ ...input, taskThreadId })),
        followUp: input => write(rpc.threads.followUp({ ...input, taskThreadId })),
        answer: input => write(rpc.threads.answer({ ...input, taskThreadId })),
      },
    };
    const explicitLanguage = realtime?.qwen || preferences.dictationLanguage === "auto" ? undefined : preferences.dictationLanguage.split("-")[0];
    try {
      const controller = await connectRealtimeCall({
        qwen: realtime?.qwen, signal: connecting.current.signal,
        muted: () => !current() || mute.current,
        botId: bot.id, micoName: bot.name, callId: sessionCallId.current,
        language: explicitLanguage ?? i18n.locale.split("-")[0], spaceId, rpc: liveRpc, greeting: Boolean(realtime?.qwen),
        hooks: {
          reconnecting: active => { if (current()) { setReconnecting(active); setLevel(0); } },
          spendingWarning: () => { if (current()) setNearLimit(true); },
          outputLevel: value => { if (current()) setLevel(value); },
          phase: next => {
            if (!current()) return;
            if (next !== "speaking") interruptibleLine = false;
            setPhase(next);
          },
          user: (text, late) => {
            if (!current()) return;
            heardSound(); setHint(null);
            if (!late) { setCaption(text); setCaptionSpeaker("user"); }
            if (realtime?.qwen) setLines(previous => {
              let index = previous.length;
              if (late && previous[index - 1]?.speaker === "bot") index--;
              return [...previous.slice(0, index), { speaker: "user", text }, ...previous.slice(index)];
            });
          },
          bot: text => {
            if (!current()) return;
            interruptibleLine = true;
            setCaption(text); setCaptionSpeaker("bot");
            if (realtime?.qwen) setLines(previous => [...previous, { speaker: "bot", text }]);
          },
          interrupted: () => {
            if (!current() || !interruptibleLine) return;
            interruptibleLine = false;
            setLines(previous => {
              const last = previous.at(-1);
              return last?.speaker === "bot" ? [...previous.slice(0, -1), { ...last, interrupted: true }] : previous;
            });
          },
          work: state => { if (current()) setWork(state); },
          level: value => { if (current()) { if (!mute.current && value > HEARD_LEVEL) heardSound(); setLevel(mute.current ? 0 : value); } },
          ended: reason => {
            if (!current()) return;
            if (reason === "hang_up") {
              generation.current++;
              live.current = null;
              setEnding(true);
              return;
            }
            leaveLive(
              reason === "credits"
                ? t`Call spending limit reached.`
                : reason === "duration"
                  ? t`Call time limit reached.`
                  : reason === "microphone"
                    ? t`Could not use the microphone. Check its permission and try again.`
                    : t`The live call was lost.`,
              reason === "microphone",
            );
          },
        },
      });
      if (!alive.current || own !== generation.current) { controller.close(); return; }
      live.current = controller;
      connectedAt.current ??= Date.now();
      controller.setMuted(mute.current);
      setIsLive(true); setPhase(previous => previous === "starting" ? "listening" : previous);
    } catch (failure) {
      if (!current()) return;
      if (microphoneAccessDenied(failure))
        leaveLive(t`Could not use the microphone. Check its permission and try again.`, true);
      else leaveLive(liveFailure(failure));
    }
  }
  function silence() {
    clearTimeout(retryTimer.current);
    generation.current++; openingFeed.current?.abort(); dictation.stop("cancel"); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; void native?.stop().catch(() => {}); setLevel(0);
  }
  function stopWithError(message: string) {
    enabled.current = false;
    silence();
    setHint(null);
    setError(message);
    setPhase("ready");
  }
  async function listen(background = false) {
    if (!alive.current || !enabled.current || mute.current) return;
    clearTimeout(retryTimer.current);
    setError(null);
    // Say "listening" only once the microphone records, so the first words are not lost.
    // A shorter pause ends a spoken turn than a dictated draft: replies should come soon.
    try { await dictation.listen({ spaceId, botId: bot.id, mode: "endpoint", endpointMs: VOICE_TURN_SILENCE_MS, transcribe: Boolean(transcribe), preferServer: transcribe, liveTranscription: true,
      onReady: () => { if (!background && alive.current) setPhase("listening"); },
      onSpeechStart: () => { if (!background) return; generation.current++; openingFeed.current?.abort(); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; void native?.stop().catch(() => {}); setPhase("listening"); },
      onFinal: text => { retries.current = 0; setHint(null); if (background) { generation.current++; openingFeed.current?.abort(); speaker.stop(); void output.current?.close().catch(() => {}); output.current = null; } void send(text); } }); }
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
      // Capture and synthesis share one local worker. Stop capture before inference, but keep
      // the microphone open so the next turn starts recording at once.
      dictation.stop("replace");
      // Speak sentence by sentence and prepare the next one while this one plays, so the
      // first words come after one short sentence's synthesis, not the whole reply's.
      const parts = toUtterances(text, { minChars: 12, maxChars: LOCAL_SPEECH_PART_CHARS });
      const synthesize = (part: string) => {
        const pending = native.speak({ text: part, language, speed: rate.current });
        pending.catch(() => {});
        return pending;
      };
      let upcoming = parts[0] ? synthesize(parts[0]) : undefined;
      for (const [index, part] of parts.entries()) {
        if (!alive.current || own !== generation.current) return;
        if (index === 0) setPhase("thinking");
        const audio = await upcoming!;
        const following = parts[index + 1];
        upcoming = following ? synthesize(following) : undefined;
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
    const changed = () => {
      durableReply = true;
      wakeSnapshot?.();
    };
    const waitForSnapshot = () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => wakeSnapshot?.(), 250);
        wakeSnapshot = () => {
          clearTimeout(timer);
          wakeSnapshot = undefined;
          resolve();
        };
      });
    let opening:
      | {
          text: string;
          confirm: (value: VoiceOpeningConfirmation) => void;
          playback: Promise<void>;
        }
      | undefined;
    const readReply = async (text: string) => {
      if (antseedReplies) feed.abort();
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
      before.messages.forEach(m => { seen.current.add(m.id); });
      const { busyMessageMode: defaultBusyMessageMode, dictationLanguage } = getGeneralPreferences();
      const busyMessageMode = bot.busyMessageMode ?? defaultBusyMessageMode;
      const priorRuns = [before.run, ...(before.activeRuns ?? [])];
      const busy = workingRunIds(priorRuns);
      for (const run of priorRuns) if (run?.status === "waiting_takeover") busy.add(run.id);
      const quickReply = !group && !busy.size;
      const clientNonce = callClientNonce(sessionCallId.current);
      const sent = await rpc.threads.send({
        ...target,
        text,
        clientNonce,
        ...(quickReply && taskThreadId ? { taskInstructions: VOICE_REPLY_INSTRUCTIONS } : {}),
        ...(busyMessageMode === "steer" ? { delivery: "steer" } : {}),
      }, {
        signal: abort.current.signal,
        context: { responseLocale: dictationLanguage === "auto" ? undefined : dictationLanguage },
      });
      if (!alive.current || own !== generation.current) return;
      failureMessage = t`Could not follow the Mico’s response. Check the chat.`;
      const deadline = Date.now() + 5 * 60_000;
      // A group receipt can name a queue holder that wasn't busy at the first read.
      const runIds = new Set([sent.runId, ...(sent.runIds ?? [])].filter((id) => !busy.has(id)));
      const groupSpeakers = new Map<string, string>();
      let groupCursor = before.cursor;
      let checkingGroup = false;
      let claim: Awaited<ReturnType<typeof claimedCallRun>>;
      if (sent.steeringId) {
        runIds.delete(sent.runId);
        const memberId = group ? priorRuns.find((run) => run?.id === sent.runId)?.botId : bot.id;
        if (!memberId) {
          stopWithError(failureMessage);
          return;
        }
        openingFeed.current = feed;
        void listen(true);
        const timer = setTimeout(() => feed.abort(), 15_000);
        try {
          claim = await claimedCallRun(
            ({ cursor }, options) => rpc.threads.subscribe({ ...target, cursor }, options),
            memberId,
            before,
            sent.steeringId,
            feed.signal,
          );
        } finally {
          clearTimeout(timer);
        }
        if (!alive.current || own !== generation.current) return;
        if (!claim) {
          stopWithError(failureMessage);
          return;
        }
        if (group) {
          runIds.clear();
          groupSpeakers.set(claim.runId, memberId);
        }
        runIds.add(claim.runId);
      }
      if (!runIds.size) {
        stopWithError(failureMessage);
        return;
      }
      if (group && !claim) {
        runIds.clear();
        checkingGroup = true;
        openingFeed.current = feed;
        void followGroupVoiceRuns(
          () =>
            rpc.threads.subscribe({ ...target, cursor: before.cursor }, { signal: feed.signal }),
          {
            before,
            sent,
            clientNonce,
            signal: feed.signal,
            read: () => rpc.threads.get(target, { signal: feed.signal }),
          },
          (id, botId, cursor) => {
            if (feed.signal.aborted || !speakers.current.has(botId)) return;
            groupSpeakers.set(id, botId);
            groupCursor = Math.max(groupCursor, cursor);
            runIds.add(id);
            changed();
          },
        ).finally(() => {
          checkingGroup = false;
          changed();
        });
      }
      let spoke = false;
      const newRun = !claim && !priorRuns.some((run) => run?.id === sent.runId);
      if (quickReply && sent.runId && newRun) {
        openingFeed.current = feed;
        void followVoiceOpening(
          () => rpc.threads.subscribe({ ...target, cursor: before.cursor }, { signal: feed.signal }),
          { runId: sent.runId, botId: bot.id, after: before.cursor, signal: feed.signal },
          antseedReplies ? (text) => {
            if (!alive.current || generation.current !== own || feed.signal.aborted) return;
            let confirm!: (value: VoiceOpeningConfirmation) => void;
            const confirmOpening = new Promise<VoiceOpeningConfirmation>(resolve => { confirm = resolve; });
            const playback = speak(text, own, bot.id, confirmOpening);
            opening = { text, confirm, playback };
          } : undefined,
          changed,
        );
      }
      if (!claim) void listen(true);
      while (alive.current && own === generation.current && Date.now() < deadline) {
        durableReply = false;
        if (!runIds.size) {
          if (!checkingGroup || feed.signal.aborted) {
            stopWithError(failureMessage);
            return;
          }
          await waitForSnapshot();
          continue;
        }
        const snapshot = await rpc.threads.get(target, { signal: abort.current.signal });
        if (!alive.current || own !== generation.current) return;
        if (snapshot.threadId !== before.threadId) {
          stopWithError(failureMessage);
          return;
        }
        if (group && !claim) {
          if (snapshot.cursor < groupCursor) {
            if (!durableReply) await waitForSnapshot();
            continue;
          }
          const accepted = snapshot.messages.some(
            (m) =>
              m.role === "user" &&
              m.threadId === before.threadId &&
              m.id === sent.messageId &&
              m.seq === sent.seq &&
              m.callId === sessionCallId.current &&
              m.runId === sent.runId,
          );
          if (!accepted) {
            stopWithError(failureMessage);
            return;
          }
        }
        const matchesRun = (run: { id: string }) => runIds.has(run.id);
        const run = snapshot.run && matchesRun(snapshot.run) ? snapshot.run : null;
        const activeRuns = snapshot.activeRuns?.filter(matchesRun) ?? [];
        const messages = snapshot.messages.filter(
          (m) =>
            m.role === "bot" &&
            !seen.current.has(m.id) &&
            m.runId &&
            runIds.has(m.runId) &&
            (!group ||
              (m.threadId === before.threadId &&
                m.seq > sent.seq &&
                m.botId === groupSpeakers.get(m.runId) &&
                (!m.replyToMessageId || m.replyToMessageId === sent.messageId))) &&
            !(run?.id === m.runId && (run.status === "cancelled" || run.status === "failed")) &&
            !m.progress &&
            !m.interrupted &&
            !m.id.startsWith("progress:") &&
            !m.id.startsWith("subagent:") &&
            (!m.callId || m.callId === sessionCallId.current) &&
            (!claim || m.runId !== claim.runId || m.seq >= claim.minSeq),
        );
        const waitingForInput =
          run?.status === "waiting_input" ||
          activeRuns.some((active) => active.status === "waiting_input");
        const stillWorking =
          checkingGroup ||
          isRunWorking(run?.status) ||
          activeRuns.some((active) => isRunWorking(active.status));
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
          const first = messages[0];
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
          const ready = finishedGroupReplies(
            messages,
            runIds,
            seen.current,
            workingRunIds([run, ...activeRuns]),
          );
          ready.forEach((m) => {
            seen.current.add(m.id);
          });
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
        // Stop removes the run from the snapshot. Only retire an empty turn once
        // this snapshot actually contains our accepted message or completion.
        const finished =
          run?.status === "completed" ||
          (snapshot.lastCompletedUserRunId && runIds.has(snapshot.lastCompletedUserRunId)) ||
          (!run &&
            !activeRuns.length &&
            sent.messageId &&
            snapshot.messages.some((m) => m.id === sent.messageId));
        if (
          (group ? snapshot.cursor >= groupCursor : snapshot.cursor >= sent.seq) &&
          !checkingGroup &&
          (waitingForInput || (!stillWorking && (finished || messages.length || spoke)))
        ) {
          messages.forEach((m) => {
            seen.current.add(m.id);
          });
          const text = group
            ? ""
            : messages
                .map((m) => speechFromBlocks(m.blocks))
                .filter(Boolean)
                .join("\n\n");
          failureMessage = t`Could not play the reply. You can read it in the chat.`;
          // The Mico hung up (end_call): read its farewell and close, as a call does.
          const farewell = messages.flatMap(m => m.blocks).find(b => b.kind === "voice_call");
          const spokenText = farewell?.kind === "voice_call" && farewell.farewell ? [text, farewell.farewell].filter(Boolean).join("\n\n") : text;
          await readReply(spokenText);
          if (farewell && own === generation.current) { end(); return; }
          if (own === generation.current) { setCaption(""); setLevel(0); await listen(); }
          return;
        }
        if (!durableReply) await waitForSnapshot();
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
    if (!alive.current || wantsLive.current) return;
    const own = ++generation.current;
    retries.current = 0;
    setError(null); setPhase("starting"); endCall();
    try {
      enabled.current = true;
      // Listen at once; the chat read only marks earlier replies as already seen.
      void rpc.threads.get(target, { signal: abort.current.signal }).then(snapshot => {
        if (alive.current && own === generation.current) snapshot.messages.forEach(m => { seen.current.add(m.id); });
      }, () => {});
      await listen();
    } catch { if (alive.current && own === generation.current) stopWithError(t`Could not open this chat for voice. Try again.`); }
  }
  async function prepare() {
    if (!native || !alive.current || wantsLive.current || preparationTimer.current !== undefined)
      return;
    const own = ++generation.current;
    setPhase("preparing"); setError(null);
    const timer = setInterval(() => void refresh(own).catch(() => {}), 1000);
    preparationTimer.current = timer;
    try {
      // Returning to standard voice can reuse a download, never its previous permission to listen.
      preparing.current ??= (
        networkDictation && localReplies && native.prepareModel
          ? native.prepareModel("tts")
          : !localReplies && native.prepareModel
            ? native.prepareModel("asr")
            : native.prepare()
      ).finally(() => {
        preparing.current = null;
      });
      await preparing.current;
      if (!currentStandard(own)) return;
      await refresh(own);
      if (currentStandard(own)) await start();
    } catch {
      if (currentStandard(own)) stopWithError(t`Could not prepare local voice. Try again.`);
    } finally {
      if (preparationTimer.current === timer) stopPreparationPolling();
    }
  }
  // While live (or connecting to it) nothing on this PC is needed.
  const waitingForStatus = !group && !realtime;
  const retryLive = liveChosen && phase === "ready" && hint ? () => void startLive() : undefined;
  const turnBased = !retryLive && !waitingForStatus && !isLive && !(wantsLive.current && phase === "starting");
  const needsModels = turnBased && Boolean(native && !modelsReady(model));
  const canStart = native ? modelsReady(model) : canCapture;
  const download = localReplies ? model : model?.models?.asr ?? model;
  const listening = phase === "listening" && !muted;
  const audible = listening || phase === "speaking";
  function toggleMute() {
    mute.current = !mute.current;
    setMuted(mute.current);
    if (live.current) {
      live.current.setMuted(mute.current);
      return;
    }
    if (
      !enabled.current ||
      retryLive ||
      waitingForStatus ||
      (wantsLive.current && phase === "starting")
    )
      return;
    silence();
    if (!mute.current) void listen();
  }
  const status =
    phase === "listening"
      ? muted
        ? t`Microphone off`
        : t`Listening`
      : phase === "speaking"
        ? t`Speaking`
        : phase === "thinking"
          ? t`Thinking`
          : phase === "preparing"
            ? t`Preparing local voice…`
            : phase === "starting"
              ? t`Starting voice…`
              : t`Voice`;
  const downloaded = download?.total ? Math.min(1, (download.downloaded ?? 0) / download.total) : 0;
  const note = needsModels && phase !== "preparing"
    ? (localReplies ? t`Parakeet and Supertonic 3. Download once, then process audio on this computer without credits.` : t`Download Parakeet to transcribe on this computer.`)
    : turnBased && !canStart && !needsModels ? t`Connect a transcription provider in Voice settings, or use local voice in Desktop.` : null;
  // Ending stops the microphone and any reply at once; the pill then drips back into the header.
  useEffect(() => { if (leaving) releaseVoice.current(); }, [leaving]);
  const end = () => setEnding(true);
  // Desktop mirrors the conversation in a small floating pill while the app is behind another window.
  const overlay = desktopBridge()?.voiceOverlay;
  const overlayActions = useRef({ toggleMute, end });
  overlayActions.current = { toggleMute, end };
  const overlayLevel = audible ? Math.round(level * 8) / 8 : 0;
  const overlayCaption = caption && (phase === "listening" || phase === "speaking") ? overlayTail(caption) : "";
  const overlayName = group?.name ?? bot.name, overlayVoiceName = voice.name, overlayColor = voice.color;
  useEffect(() => {
    if (!overlay || leaving || !OVERLAY_PHASES.has(phase)) { void overlay?.update(null).catch(() => {}); return; }
    void overlay.update({
      name: group && overlayVoiceName !== overlayName ? `${overlayName} · ${overlayVoiceName}` : overlayName,
      color: /^#[0-9a-f]{3,8}$/i.test(overlayColor ?? "") ? overlayColor! : "#7cc9aa",
      phase: phase as DesktopVoiceOverlayState["phase"], status, caption: overlayCaption, muted, level: overlayLevel,
      labels: { mute: t`Mute microphone`, unmute: t`Turn microphone on`, end: t`End voice conversation`, open: t`Open Mycellios` },
    }).catch(() => {});
  }, [overlay, leaving, phase, status, overlayCaption, muted, overlayLevel, overlayName, overlayVoiceName, overlayColor, group, t]);
  useEffect(() => {
    if (!overlay) return;
    const stop = overlay.onAction(action => {
      if (action === "mute") overlayActions.current.toggleMute();
      else if (action === "end") overlayActions.current.end();
    });
    return () => { stop(); void overlay.update(null).catch(() => {}); };
  }, [overlay]);
  const immersive = liveChosen && realtime?.qwen && !group && !leaving;
  const expanded = immersive && !compact;
  const covered = hidden && !immersive;
  const maxMinutes = live.current?.maxMinutes ?? realtime?.maxMinutes ?? 15;
  useEffect(() => {
    if (compact && immersive) expandButton.current?.focus();
  }, [compact, immersive]);
  const limitInfo = realtime?.omni
    ? t`Qwen Omni · Up to ${live.current?.maxMinutes ?? realtime.maxMinutes ?? 15} min · Up to 0.20 Credits including the 4% fee`
    : realtime?.payer === "credits"
    ? t`Live voice answers as you speak. Uses your Credits at cost, up to ${live.current?.maxMinutes ?? realtime.maxMinutes ?? 15} minutes per call.`
    : t`Live voice answers as you speak. Uses your OpenAI voice key.`;
  return <>
  {immersive && <div hidden={compact}>
    <LiveCall retry={retryLive} bot={bot} phase={reconnecting ? "reconnecting" : phase} status={reconnecting ? t`Reconnecting` : status}
      active={!compact} caption={caption} speaker={captionSpeaker} lines={lines} notice={hint}
      work={work} limitInfo={limitInfo} maxMinutes={maxMinutes}
      openChat={onOpenChat && (() => { setCompact(true); onOpenChat(); })} level={audible ? level : 0} muted={muted}
      controller={live.current} mute={toggleMute} minimize={() => setCompact(true)} end={end} settings={onSettings} standard={toggleLive} />
  </div>}
  <div style={{ display: expanded || covered ? "none" : undefined, ...(anchor ? { left: anchor.x, top: anchor.y, width: anchor.width } : {}) }} aria-hidden={covered || undefined}
    className={`pointer-events-none fixed z-40 px-4 [--voice-fill:color-mix(in_oklab,var(--muted),var(--foreground)_4%)] ${anchor ? "" : "inset-x-0 top-[50px]"}`}>
    <LiquidDrop className={immersive ? "mico-live-dock" : ""} open={!leaving} onClosed={onClose} fill="var(--voice-fill)" below={(caption && (phase === "listening" || phase === "speaking")) || error || hint || note ? <>
    {caption && (phase === "listening" || phase === "speaking") ? <p className="pointer-events-auto max-h-24 max-w-full overflow-y-auto rounded-2xl bg-[var(--voice-fill)] px-3.5 py-2 text-center text-sm text-muted-foreground" dir="auto">{caption}</p> : null}
    {hint && !error ? <p role="status" className="pointer-events-auto max-w-full rounded-2xl bg-[var(--voice-fill)] px-3.5 py-2 text-center text-sm text-muted-foreground">{hint}</p> : null}
    {error ? <p role="alert" className="pointer-events-auto max-w-full rounded-2xl bg-[var(--voice-fill)] px-3.5 py-2 text-center text-sm text-destructive">{error}</p> : null}
    {note ? <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-1 rounded-2xl bg-[var(--voice-fill)] px-3.5 py-2 text-center text-xs text-muted-foreground">
      <p>{note}</p>
      {needsModels ? <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={onSettings}>{t`Or use a professional cloud voice`}</button> : null}
    </div> : null}
    </> : null}>
    <section role="dialog" data-continuous-voice aria-label={t`Voice conversation`} data-phase={phase} data-muted={muted || undefined}
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); if (!immersive) end(); } }}
      className={`pointer-events-auto flex h-12 max-w-full items-center gap-1 rounded-full ps-1.5 pe-1.5 ${immersive ? "mico-live-compact" : ""}`}>
      <span data-testid="voice-panel-header" className="sr-only">{group?.name ?? bot.name}</span>
      {immersive ? <Button ref={expandButton} variant="ghost" size="icon" aria-label={t`Expand`} onClick={() => setCompact(false)}>
        <BotAvatar identity={voice.id} color={voice.color} size={32} />
      </Button> : <span className={`flex size-9 shrink-0 items-center justify-center transition-[transform,opacity] duration-150 motion-reduce:transition-none ${muted ? "opacity-50" : ""}`} style={{ transform: `scale(${1 + (audible ? level : 0) * .14})` }}>
        <BotAvatar identity={voice.id} color={voice.color} size={32} />
      </span>}
      {group ? <span data-testid="voice-member" className="max-w-24 shrink truncate text-xs font-medium">{voice.name}</span> : null}
      <span aria-live="polite" className="sr-only">{status}</span>
      <div className={`flex h-8 items-center justify-center px-1.5 ${liveChosen && realtime?.qwen ? "w-[136px] min-w-0 overflow-hidden" : "w-[136px] shrink-0"}`}>
        {retryLive ? <Button size="sm" className="h-7 w-full rounded-full px-3 text-xs" onClick={retryLive}>{t`Retry`}</Button> : needsModels
          ? phase === "preparing"
            ? <div role="progressbar" aria-label={t`Preparing local voice…`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(downloaded * 100)}
                className="relative flex h-7 w-full items-center justify-center overflow-hidden rounded-full bg-background/60 text-[11px] tabular-nums text-muted-foreground">
                <span className="absolute inset-y-0 start-0 bg-foreground/15 transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${downloaded * 100}%` }} />
                <span className="relative">{`${Math.round((download?.downloaded ?? 0)/1024/1024)} / ${Math.round((download?.total ?? 0)/1024/1024)} MB`}</span>
              </div>
            : <Button size="sm" className="h-7 w-full rounded-full px-3 text-xs" onClick={() => void prepare()}>{t`Activate local voice`}</Button>
          : phase === "ready"
            ? canStart
              ? <Button size="sm" className="h-7 w-full rounded-full px-3 text-xs" onClick={() => void start()}>{t`Start talking`}</Button>
              : <Button size="sm" className="h-7 w-full rounded-full px-3 text-xs" onClick={onSettings}>{t`Choose a voice`}</Button>
            : <VoiceLevels level={audible ? level : 0} thinking={phase === "thinking" || phase === "starting"} speaking={phase === "speaking"} />}
      </div>
      {!immersive && !group && realtime?.enabled && (realtime.payer || liveChosen) ? <IconTooltip side="bottom" label={limitInfo}>
        <Button className={`h-8 gap-1 rounded-full px-2.5 text-xs font-medium ${liveChosen ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background" : "text-muted-foreground hover:text-foreground"}`}
          variant="ghost" aria-label={t`Live voice`} aria-pressed={liveChosen} onClick={toggleLive}>
          <Zap className="size-3.5"/>{t`Live`}{realtime.qwen && liveChosen ? ` · ${t`Credits`}` : ""}
        </Button>
      </IconTooltip> : null}
      {!turnBased ? null : <IconTooltip side="bottom" label={t`Playback speed`}><Button className="h-8 min-w-8 rounded-full px-1.5 text-xs tabular-nums text-muted-foreground hover:text-foreground" variant="ghost" aria-label={t`Playback speed`} onClick={() => { rate.current = rate.current === 1 ? 1.25 : rate.current === 1.25 ? 1.5 : 1; setSpeed(rate.current); }}>{speed}×</Button></IconTooltip>}
      <IconTooltip side="bottom" label={muted ? t`Turn microphone on` : t`Mute microphone`}><Button className={`size-8 rounded-full ${muted ? "bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive" : "text-muted-foreground hover:text-foreground"}`} variant="ghost" size="icon" aria-label={muted ? t`Turn microphone on` : t`Mute microphone`} aria-pressed={muted} onClick={toggleMute}>{muted ? <MicOff className="size-4"/> : <Mic className="size-4"/>}</Button></IconTooltip>
      <IconTooltip side="bottom" label={t`Interrupt reply`}><Button className="size-8 rounded-full text-muted-foreground hover:text-foreground" variant="ghost" size="icon" aria-label={t`Interrupt reply`} disabled={phase !== "speaking" && phase !== "thinking"} onClick={() => { if (live.current) { live.current.interrupt(); return; } silence(); void listen(); }}><Square className="size-3.5 fill-current"/></Button></IconTooltip>
      {!immersive && <IconTooltip side="bottom" label={t`Voice settings`}><Button className="size-8 rounded-full text-muted-foreground hover:text-foreground" variant="ghost" size="icon" aria-label={t`Voice settings`} onClick={onSettings}><Settings2 className="size-4"/></Button></IconTooltip>}
      <IconTooltip side="bottom" label={t`End voice conversation`}><Button className="size-8 rounded-full text-muted-foreground hover:text-foreground" variant="ghost" size="icon" aria-label={t`End voice conversation`} onClick={end}>{immersive ? <PhoneOff className="size-4 text-destructive"/> : <X className="size-4"/>}</Button></IconTooltip>
    </section>
    </LiquidDrop>
  </div></>;
}

const VOICE_BARS = 16;
/** The floating pill shows the last words, cut at a word so it reads naturally. */
function overlayTail(text: string, max = 240) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const tail = clean.slice(clean.length - (max - 1));
  const space = tail.indexOf(" ");
  return `…${space > 0 && space < 40 ? tail.slice(space + 1) : tail}`;
}
const OVERLAY_PHASES = new Set(["starting", "listening", "thinking", "speaking", "ready", "preparing"]);

/** The pill's waveform: the last moments of sound scroll in from the right; silence is a row of dots. */
function VoiceLevels({ level, thinking, speaking }: { level: number; thinking: boolean; speaking: boolean }) {
  const [levels, setLevels] = useState(() => Array<number>(VOICE_BARS).fill(0));
  const latest = useRef(level);
  latest.current = level;
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = Math.max(0, Math.min(1, latest.current));
      setLevels(previous => next === 0 && previous.every(sample => sample === 0) ? previous : [...previous.slice(1), next]);
    }, 80);
    return () => window.clearInterval(timer);
  }, []);
  return <span dir="ltr" aria-hidden="true" className={`flex h-6 w-full items-center justify-center gap-[3px] transition-colors duration-200 ${speaking ? "text-primary" : "text-foreground/75"} ${thinking ? "motion-safe:animate-pulse" : ""}`}>
    {levels.map((sample, index) => <span key={index} className="w-[3px] shrink-0 rounded-full bg-current transition-[height] duration-100 motion-reduce:transition-none" style={{ height: `${3 + Math.round(Math.min(1, sample * 1.5) * 19)}px` }} />)}
  </span>;
}
