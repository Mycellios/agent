import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button, Switch } from "@mycellios/ui-web";
import { Info, LoaderCircle, Mic, MicOff, MonitorUp, MousePointer2, RotateCcw, MonitorPause, MonitorPlay, ScanEye, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./lens.css";
import { appPath } from "../lib/app-path";
import { startDive, type DiveActionStatus, type DiveState } from "../lib/dive";

export function Dive({ bot, space }: {
  bot: { id: string; name: string; color: string }; space: string;
}) {
  const { t } = useLingui();
  const [enabled, setEnabled] = useState(false);
  const [available, setAvailable] = useState(false);
  const [control, setControl] = useState(false);
  const [status, setStatus] = useState<DiveActionStatus>("off");
  const [phase, setPhase] = useState<DiveState | "checking" | "intro" | null>(null);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [usd, setUsd] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const session = useRef<ReturnType<typeof startDive> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [details, setDetails] = useState(false);
  const busy = phase === "checking" || phase === "connecting";
  const live = phase === "live" || phase === "speaking";
  useEffect(() => {
    if (!navigator.mediaDevices?.getDisplayMedia || !window.AudioWorkletNode) return;
    const controller = new AbortController();
    void fetch(appPath("/api/dive/status") + "?space=" + encodeURIComponent(space), {
      signal: controller.signal, cache: "no-store",
    }).then(r => r.ok ? r.json() : null).then(value => {
      if (!controller.signal.aborted) {
        setEnabled(value?.enabled === true);
        setAvailable(value?.control === true);
      }
    }).catch(() => {});
    return () => {
      controller.abort();
      session.current?.stop();
    };
  }, [space]);
  useEffect(() => {
    if (phase !== "checking") return;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); setPhase("failed"); }, 8000);
    void fetch(appPath("/api/dive/status") + "?space=" + encodeURIComponent(space), {
      signal: controller.signal, cache: "no-store",
    }).then(r => r.ok ? r.json() : null).then(value => {
      if (controller.signal.aborted) return;
      setAvailable(value?.control === true);
      setPhase(value?.enabled !== true ? "failed" : value.limited ? "limit" : "intro");
    }).catch(() => { if (!controller.signal.aborted) setPhase("failed"); });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [phase, space]);
  useEffect(() => {
    if (!live) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live]);

  useEffect(() => {
    if (phase === "checking") panel.current?.focus();
  }, [phase]);

  if (!enabled) return null;
  const actions = {
    retry: t`Action skipped. Hold the screen steady and repeat your request.`,
    revoking: t`Turning off control…`,
    active: t`Control on`,
    pending: t`Check the action on your computer. Cancel if the target changed.`,
    sent: t`Action sent · Speak again to share the result`,
    denied: t`Action cancelled`,
    failed: t`Action blocked. Check the target, use one screen and allow Accessibility on Mac.`,
    off: t`View only`,
  };
  const labels = {
    checking: t`Connecting to Lens…`,
    connecting: t`Connecting to Lens…`,
    live: paused ? t`Screen paused` : muted ? t`Microphone muted` : t`Listening · Screen shared`,
    speaking: paused ? t`Screen paused` : t`Speaking · Screen shared`,
    receipt: t`Lens stopped because the cost could not be verified.`,
    tool: t`Lens could not verify the requested action.`,
    provider: t`Lens could not continue. Try again.`,
    permission: t`Allow screen sharing and microphone access to start Lens.`,
    failed: t`Lens disconnected. Check your connection and try again.`,
    ended: t`Lens ended`,
    limit: t`Lens is busy or a trial limit was reached.`,
  };
  function start() {
    setSeconds(0);
    setUsd(0);
    setMuted(false);
    setPaused(false);
    setPhase("connecting");
    setDetails(false);
    setStatus("off");
    session.current = startDive(bot.id, space, setPhase, setUsd, available && control ? setStatus : undefined);
  }
  function begin() {
    setControl(false);
    setDetails(false);
    setSeconds(0);
    setUsd(0);
    setPhase("checking");
  }
  function dismiss() {
    session.current?.stop();
    setPhase(null);
    trigger.current?.focus();
  }
  const mic = muted ? t`Unmute microphone` : t`Mute microphone`;
  const screen = paused ? t`Resume screen sharing` : t`Pause screen sharing`;
  const intro = phase === "intro";
  const speaking = phase === "speaking";
  const time = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
  const retry = phase === "failed" || phase === "permission" || phase === "provider" || phase === "tool";
  return <>
    <Button ref={trigger} variant="ghost" size="sm" className="app-no-drag gap-1.5" aria-expanded={!!phase}
      onClick={() => !phase ? begin() : live ? panel.current?.focus() : dismiss()}>
      <ScanEye size={16} aria-hidden />Lens
    </Button>
    {phase && createPortal(
      <section aria-label="Mycellios Lens" ref={panel} tabIndex={-1}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (live) session.current?.revoke();
          else if (details) setDetails(false);
          else dismiss();
        }}
        className="lens-panel fixed end-3 top-16 z-50 w-[min(340px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-card p-4 text-sm text-foreground shadow-lg outline-none">
        <div className="flex items-center gap-2.5">
          <BotAvatar color={bot.color} identity={bot.id} size={40} />
          <div className="min-w-0 flex-1">
            <strong className="block truncate text-base font-semibold" title={bot.name}>{bot.name}</strong>
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs tabular-nums text-muted-foreground">
              {intro || busy ? t`10 min · $0.10 limit` : <>{time} · ≈ ${usd.toFixed(5)}</>}
            </div>
          </div>
          {intro && <Button size="icon" variant="ghost" aria-label={t`More information`} aria-expanded={details}
            onClick={() => setDetails(!details)}><Info /></Button>}
          {!live && <Button size="icon" variant="ghost" aria-label={t`Close`} onClick={dismiss}><X /></Button>}
        </div>
        {intro ? <>
          {details && <p className="lens-reveal mt-2 text-xs leading-5 text-muted-foreground">
            {t`Your microphone audio and screen snapshots are processed online. Hide sensitive data. Usage charges may be delayed.`}
          </p>}
          {available && <>
            <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 font-medium">
              <MousePointer2 aria-hidden size={16} />
              <span className="flex-1">{t`Computer control`}</span>
              <Switch checked={control} onCheckedChange={setControl} aria-label={t`Computer control`} />
            </label>
            {control && <p className="lens-reveal mb-2 text-xs leading-5 text-muted-foreground">
              {t`Share your entire screen. Confirm each app launch, search or mouse action.`}
            </p>}
          </>}
          <Button className="mt-3 h-11 w-full rounded-xl" onClick={start}>
            <MonitorUp />{t`Choose what to share`}
          </Button>
        </> : <>
          <div className="mt-3 flex items-center gap-2 text-[0.8125rem]" role="status">
            {busy && <LoaderCircle aria-hidden size={16} className="motion-safe:animate-spin" />}
            {live && <span aria-hidden className="lens-wave" data-speaking={speaking && !paused} data-quiet={paused || (!speaking && muted)}>
              <i/><i/><i/><i/><i/>
            </span>}
            <span>{live && paused && muted ? t`Microphone muted · Screen paused` : labels[phase]}</span>
          </div>
          {retry && <Button className="mt-3 h-11 w-full" variant="secondary" onClick={begin}><RotateCcw />{t`Retry`}</Button>}
        </>}
        {live && control && <div className="mt-2 flex flex-wrap items-center gap-x-1">
          <p role="status" className="text-xs leading-5 text-muted-foreground">{actions[status]}</p>
          {status !== "off" && status !== "revoking" && <Button className="ms-auto h-10" variant="ghost" onClick={() => session.current?.revoke()}>
            {t`Turn off control`}
          </Button>}
        </div>}
        {live && <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="icon" className="size-11 rounded-full" variant={muted ? "destructive" : "secondary"} title={mic} aria-label={mic} aria-pressed={muted}
            onClick={() => { session.current?.mute(!muted); setMuted(!muted); }}>
            {muted ? <MicOff /> : <Mic />}
          </Button>
          <Button size="icon" className="size-11 rounded-full" variant={paused ? "destructive" : "secondary"} title={screen} aria-label={screen} aria-pressed={paused}
            onClick={() => { session.current?.pause(!paused); setPaused(!paused); }}>
            {paused ? <MonitorPlay /> : <MonitorPause />}
          </Button>
          <Button variant="destructive" className="ms-auto h-11 rounded-full px-4" onClick={() => session.current?.stop()}>
            <Square className="fill-current"/>{t`End Lens`}
          </Button>
        </div>}
      </section>, document.body)}
  </>;
}
