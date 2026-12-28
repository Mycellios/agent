import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@mycellios/ui-web";
import { ChevronDown, Ellipsis, Mic, MicOff, PhoneOff, Square, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RealtimeCallController } from "../../lib/realtime-call";
import type { RealtimeWorkState } from "../../lib/realtime-call-tools";
import "./live-call.css";

export type CallLine = { speaker: "user" | "bot"; text: string; interrupted?: boolean };

type Props = {
  bot: { id: string; name: string; color: string };
  phase: string; status: string; caption: string; level: number; muted: boolean;
  active: boolean; speaker: CallLine["speaker"]; lines: CallLine[]; notice: string | null;
  maxMinutes: number; limitInfo: string; work: RealtimeWorkState | null; openChat: (() => void) | undefined;
  controller: RealtimeCallController | null;
  retry?: (() => void) | undefined; mute(): void; end(): void; minimize(): void; settings(): void; standard(): void;
};

export function LiveCall({ active, speaker, lines, notice, maxMinutes, limitInfo, work, openChat, retry, bot, phase, status, caption, level, muted, controller, mute, end, minimize, settings, standard }: Props) {
  const { t } = useLingui();
  const [seconds, setSeconds] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [walking, setWalking] = useState(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const [transcript, setTranscript] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  const transcriptEnd = useRef<HTMLDivElement>(null);
  const minimizeButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const transcriptClose = useRef<HTMLButtonElement>(null);
  const currentController = useRef(controller);
  currentController.current = controller;
  const actions = useRef({ mute, end });
  actions.current = { mute, end };
  useEffect(() => {
    if (!controller) return;
    setSeconds(0); setQuiet(false); setError("");
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [controller]);
  useEffect(() => {
    const media = navigator.mediaSession;
    function bind(action: "hangup" | "togglemicrophone", handler: MediaSessionActionHandler | null) {
      try { media?.setActionHandler(action as MediaSessionAction, handler); } catch { /* optional OS controls */ }
    }
    bind("hangup", () => actions.current.end());
    bind("togglemicrophone", () => actions.current.mute());
    return () => {
      bind("hangup", null);
      bind("togglemicrophone", null);
    };
  }, []);
  useEffect(() => {
    if (!walking) return;
    let done = false;
    let lock: WakeLockSentinel | undefined;
    async function keepAwake() {
      if (document.hidden || (lock && !lock.released)) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (done) void next.release();
        else lock = next;
      } catch { if (!done) setWalking(false); }
    }
    void keepAwake();
    document.addEventListener("visibilitychange", keepAwake);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", keepAwake);
      void lock?.release().catch(() => {});
    };
  }, [walking]);
  useEffect(() => {
    if (active) minimizeButton.current?.focus();
    else { setMenu(false); setTranscript(false); }
  }, [active]);
  useEffect(() => {
    if (transcript && !menu) transcriptClose.current?.focus();
  }, [transcript, menu]);
  useEffect(() => {
    if (transcript) transcriptEnd.current?.scrollIntoView?.({ block: "nearest" });
  }, [transcript]);
  useEffect(() => {
    if (!active) return;
    function keys(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (!menu && event.key === "Tab") {
        const list = dialog.current?.querySelectorAll<HTMLElement>("button:enabled, [tabindex='0']:not(button)");
        if (!list?.length) return;
        const first = list[0]!, last = list[list.length - 1]!;
        if (!dialog.current?.contains(document.activeElement) ||
            document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (menu) { setMenu(false); moreButton.current?.focus(); }
      else if (transcript) { setTranscript(false); moreButton.current?.focus(); }
      else minimize();
    }
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [active, menu, transcript, minimize]);
  const remaining = Math.max(0, maxMinutes * 60 - seconds);
  const workLabel = work === "working" ? t`Working` : work === "waiting" ? t`Waiting for your input`
    : work === "completed" ? t`Work completed` : work === "failed" ? t`Work failed`
    : work === "uncertain" ? t`Check work in chat` : null;
  async function audioOutput() {
    if (!controller) return;
    setError("");
    if (!controller.selectOutput) {
      controller.silenceOutput?.(!quiet); setQuiet(!quiet);
      return;
    }
    try { await controller.selectOutput(); }
    catch (e) {
      if (currentController.current === controller && !(e instanceof DOMException && e.name === "NotAllowedError"))
        setError(t`Could not play the sound. Check your audio output.`);
    }
  }
  return <section ref={dialog} className="mico-live" data-continuous-voice data-phase={phase} data-muted={muted || undefined}
    role="dialog" aria-modal={active} aria-label={t`Voice conversation`}>
    <header className="mico-live-header">
      <Button ref={minimizeButton} variant="ghost" size="icon" aria-label={t`Minimize call`} onClick={minimize}><ChevronDown /></Button>
      <div className="mico-live-title">
        <h2 dir="auto" data-testid="voice-panel-header">{bot.name}</h2>
        <p><bdi dir="ltr">{clock(seconds)}</bdi> · {t`Credits`}{controller && remaining <= 60 && <> · {t`${clock(remaining)} left`}</>}</p>
      </div>
      <DropdownMenu open={menu && active} onOpenChange={setMenu}>
        <DropdownMenuTrigger render={<Button ref={moreButton} variant="ghost" size="icon" aria-label={t`More`} />}><Ellipsis /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="mico-live-menu">
          <DropdownMenuItem onClick={() => { setMenu(false); setTranscript(true); }}>{t`Transcript`}</DropdownMenuItem>
          {navigator.wakeLock && <DropdownMenuCheckboxItem checked={walking} onCheckedChange={setWalking}>{t`Walk mode · keep screen on`}</DropdownMenuCheckboxItem>}
          {openChat && <DropdownMenuItem onClick={openChat}>{t`Open in chat`}</DropdownMenuItem>}
          <DropdownMenuItem onClick={standard}>{t`Switch to standard voice`}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => { end(); settings(); }}>{t`End call and open settings`}</DropdownMenuItem>
          <p className="mico-live-info">{limitInfo}</p>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
    <div className="mico-live-body">
      {transcript ? <section className="mico-transcript">
        <header><h3>{t`Transcript`}</h3><Button ref={transcriptClose} variant="ghost" size="icon" aria-label={t`Close transcript`} onClick={() => { setTranscript(false); moreButton.current?.focus(); }}><X /></Button></header>
        {lines.length ? <ol>{lines.map((line, index) => <li key={index}>
          <strong>{line.speaker === "user" ? t`You` : bot.name}</strong>{line.interrupted && <small> · {t`Interrupted`}</small>}
          <p dir="auto">{line.text}</p>
        </li>)}</ol> : <p>{t`No transcript yet`}</p>}
        <div ref={transcriptEnd} />
      </section> : <div className="mico-live-stage">
        <div className="mico-live-identity">
          <div className="mico-orb" aria-hidden="true">
            <span style={{ transform: `scale(${1 + Math.min(1, Math.max(0, level)) * .1})` }} />
            <CallAvatar bot={bot} />
          </div>
          <h3 aria-live={phase === "reconnecting" ? "polite" : "off"}>{retry ? t`Disconnected` : status}</h3>
          <Button className="mico-interrupt" variant="ghost" disabled={!controller || (phase !== "speaking" && phase !== "thinking")} onClick={() => controller?.interrupt()}><Square />{t`Interrupt reply`}</Button>
        </div>
        <div className="mico-live-context">
        {caption && <div className="mico-caption" key={lines.length}><strong dir="auto">{speaker === "user" ? t`You` : bot.name}</strong>
          {lines.at(-1)?.interrupted && speaker === "bot" && <small> · {t`Interrupted`}</small>}
          <p dir="auto">{caption}</p></div>}
        {(notice || error) && <p role="alert" className="mico-live-notice">{notice || error}</p>}
        {retry && <><p className="mico-live-info">{limitInfo}</p><Button onClick={retry}>{t`Retry`}</Button></>}
        {workLabel && <div className="mico-work"><span role="status">{workLabel}</span>
          {openChat && <Button variant="ghost" onClick={openChat}>{work === "waiting" ? t`Review in chat` : t`Open in chat`}</Button>}
        </div>}
        </div>
      </div>}
    </div>
    <footer className="mico-live-controls">
      <Button variant="ghost" aria-label={muted ? t`Turn microphone on` : t`Mute microphone`} aria-pressed={muted} onClick={mute}><span>{muted ? <MicOff/> : <Mic/>}</span>{muted ? t`Unmute` : t`Mute`}</Button>
      <Button variant="destructive" aria-label={t`End voice conversation`} onClick={end}><span><PhoneOff/></span>{t`Hang up`}</Button>
      <Button variant="ghost" disabled={!controller} aria-label={controller?.selectOutput ? t`Output` : t`Mute audio`}
        aria-pressed={controller?.selectOutput ? undefined : quiet} onClick={audioOutput}><span>{quiet ? <VolumeX/> : <Volume2/>}</span>{controller?.selectOutput ? t`Output` : t`Audio`}</Button>
    </footer>
  </section>;
}

// The eyes can load before the body sprite on a cold start. Reveal the
// avatar together, keeping its space independent of network or decode time.
function CallAvatar({ bot }: Pick<Props, "bot">) {
  const slot = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const root = slot.current;
    if (!root) return;
    const photo = root.querySelector("img");
    const sheet = root.querySelector("image")?.getAttribute("href");
    if (!photo && !sheet) return;
    // SVG image elements have no portable decode API. Use the same cached
    // sprite as the avatar, without touching a custom photo's URL.
    const image = photo ?? new Image();
    if (typeof image.decode !== "function") return;
    if (!photo && sheet) image.src = sheet;
    let current = true;
    root.style.visibility = "hidden";
    void image.decode().then(
      () => { if (current) root.style.visibility = ""; },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, []);
  if (failed) return <strong>{Array.from(bot.name.trim())[0]}</strong>;
  return <div ref={slot}><BotAvatar identity={bot.id} color={bot.color} size={112} /></div>;
}

function clock(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(value => String(value).padStart(2, "0")).join(":");
}
