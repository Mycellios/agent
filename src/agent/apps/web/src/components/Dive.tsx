import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Mic, MicOff, MonitorPause, MonitorPlay, ScanEye, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  const started = useRef(0);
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
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live]);

  if (!enabled) return null;
  const actions = {
    retry: t`Action skipped. Hold the screen steady and repeat your request.`,
    revoking: t`Turning off control…`,
    active: t`Control on · Confirm each action on your computer`,
    pending: t`Check the action on your computer. Cancel if the target changed.`,
    sent: t`Action sent · Speak again to share the result`,
    denied: t`Action cancelled`,
    failed: t`Action blocked. Check the target, use one screen and allow Accessibility on Mac.`,
    off: t`View only · Restart Mico Guía and share your entire screen to enable control.`,
  };
  const labels = {
    intro: control ? t`Mico Guía sends microphone audio and a screenshot to Alibaba Cloud when you speak. Hide sensitive information first.` : t`Choose a window or tab. Mico Guía sends microphone audio and a snapshot when you speak to Alibaba Cloud. Hide sensitive information first.`,
    checking: t`Connecting to Mico Guía…`,
    connecting: t`Connecting to Mico Guía…`,
    live: paused ? t`Screen paused` : muted ? t`Microphone muted` : t`Listening · Screen shared`,
    speaking: paused ? t`Screen paused` : t`Speaking · Screen shared`,
    receipt: t`Mico Guía stopped because the cost could not be verified.`,
    tool: t`Mico Guía could not verify the requested action.`,
    provider: t`Qwen reported an error and Mico Guía stopped.`,
    permission: t`Allow screen sharing and microphone access to start Mico Guía.`,
    failed: t`Mico Guía disconnected. Check your connection and try again.`,
    ended: t`Mico Guía ended`,
    limit: t`Mico Guía is busy or a trial limit was reached.`,
  };
  function start() {
    setSeconds(0);
    setUsd(0);
    setMuted(false);
    setPaused(false);
    setPhase("connecting");
    started.current = Date.now();
    setStatus("off");
    session.current = startDive(bot.id, space, setPhase, setUsd, available && control ? setStatus : undefined);
  }
  const dismiss = () => { session.current?.stop(); setPhase(null); };
  const mic = muted ? t`Unmute microphone` : t`Mute microphone`;
  const screen = paused ? t`Resume screen sharing` : t`Pause screen sharing`;
  return <>
    <Button variant="ghost" size="sm" className="app-no-drag gap-1.5" aria-expanded={!!phase}
      onClick={() => { if (!phase) { setControl(false); setSeconds(0); setUsd(0); setPhase("checking"); } else if (phase === "intro") dismiss(); }}>
      <ScanEye size={16} aria-hidden />Mico Guía
    </Button>
    {phase && createPortal(
      <section aria-label="Mico Guía" className="fixed end-4 top-16 z-50 w-[min(360px,calc(100vw-32px))] rounded-2xl border border-border bg-card p-4 text-sm text-foreground shadow-lg">
        <div className="flex items-center gap-3">
          <BotAvatar color={bot.color} identity={bot.id} size={36} />
          <div className="min-w-0 flex-1">
            <strong className="block truncate">Mico Guía · {bot.name}</strong>
            <span className="text-xs tabular-nums text-muted-foreground">
              {phase === "intro" ? t`Trial · 10 min · Stop at $0.10 reported usage` :
                String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0") + " · ≈ $" + usd.toFixed(5)}
            </span>
          </div>
          {!live && <Button size="icon-sm" variant="ghost" aria-label={t`Close`} onClick={dismiss}><X size={16}/></Button>}
        </div>
        <p role="status" className="mt-3 text-sm">{labels[phase]}</p>
        {phase === "intro" && available && <>
          <Button className="mt-3 w-full" variant="secondary" aria-pressed={control} onClick={() => setControl(!control)}>
            {control ? t`Computer control on` : t`Enable computer control`}
          </Button>
          {control && <p className="mt-2 text-xs">{t`Share your entire screen. Mico Guía can open apps, search Google and use the mouse. Only named buttons and links can be clicked. Confirm each action locally.`}</p>}
        </>}
        {live && control && <>
          <p role="status" className="mt-2 text-xs">{actions[status]}</p>
          {status !== "off" && status !== "revoking" && <Button className="mt-2 w-full" variant="secondary" onClick={() => session.current?.revoke()}>
            {t`Turn off control`}
          </Button>}
        </>}
        {phase === "intro" && <Button className="mt-4 w-full" onClick={start}>{t`Choose what to share`}</Button>}
        {live && <div className="mt-3 flex items-center gap-2">
          <Button size="icon" variant="secondary" title={mic} aria-label={mic} aria-pressed={muted}
            onClick={() => { session.current?.mute(!muted); setMuted(!muted); }}>
            {muted ? <MicOff size={17}/> : <Mic size={17}/>}
          </Button>
          <Button size="icon" variant="secondary" title={screen} aria-label={screen} aria-pressed={paused}
            onClick={() => { session.current?.pause(!paused); setPaused(!paused); }}>
            {paused ? <MonitorPlay size={17}/> : <MonitorPause size={17}/>}
          </Button>
          <Button variant="destructive" className="ms-auto" onClick={() => session.current?.stop()}>
            <Square size={14}/>{t`End Mico Guía`}
          </Button>
        </div>}
      </section>, document.body)}
  </>;
}
