import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Mic, MicOff, MonitorPause, MonitorPlay, ScanEye, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { appPath } from "../lib/app-path";
import { startDive, type DiveState } from "../lib/dive";

export function Dive({ bot, space }: {
  bot: { id: string; name: string; color: string }; space: string;
}) {
  const { t } = useLingui();
  const [enabled, setEnabled] = useState(false);
  const [phase, setPhase] = useState<DiveState | "intro" | null>(null);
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
      if (!controller.signal.aborted) setEnabled(value?.enabled === true);
    }).catch(() => {});
    return () => {
      controller.abort();
      session.current?.stop();
    };
  }, [space]);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live]);

  if (!enabled) return null;
  const labels = {
    intro: t`Choose a window or tab. Dive sends microphone audio and a snapshot when you speak to Alibaba Cloud. Hide sensitive information first.`,
    connecting: t`Connecting to Dive…`,
    live: paused ? t`Screen paused` : muted ? t`Microphone muted` : t`Listening · Screen shared`,
    speaking: paused ? t`Screen paused` : t`Speaking · Screen shared`,
    permission: t`Allow screen sharing and microphone access to start Dive.`,
    failed: t`Dive disconnected. Check your connection and try again.`,
    ended: t`Dive ended`,
    limit: t`Dive is busy or a trial limit was reached.`,
  };
  function start() {
    setSeconds(0);
    setUsd(0);
    setMuted(false);
    setPaused(false);
    setPhase("connecting");
    started.current = Date.now();
    session.current = startDive(bot.id, space, setPhase, setUsd);
  }
  const dismiss = () => { session.current?.stop(); setPhase(null); };
  const mic = muted ? t`Unmute microphone` : t`Mute microphone`;
  const screen = paused ? t`Resume screen sharing` : t`Pause screen sharing`;
  return <>
    <Button variant="ghost" size="sm" className="app-no-drag gap-1.5" aria-expanded={!!phase}
      onClick={() => { if (!phase) setPhase("intro"); else if (phase === "intro") dismiss(); }}>
      <ScanEye size={16} aria-hidden />Dive
    </Button>
    {phase && createPortal(
      <section aria-label="Mycellios Dive" className="fixed end-4 top-16 z-50 w-[min(360px,calc(100vw-32px))] rounded-2xl border border-border bg-card p-4 text-sm text-foreground shadow-lg">
        <div className="flex items-center gap-3">
          <BotAvatar color={bot.color} identity={bot.id} size={36} />
          <div className="min-w-0 flex-1">
            <strong className="block truncate">Dive · {bot.name}</strong>
            <span className="text-xs tabular-nums text-muted-foreground">
              {phase === "intro" ? t`Trial · 10 min · Stop at $0.10 reported usage` :
                String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0") + " · ≈ $" + usd.toFixed(5)}
            </span>
          </div>
          {!live && <Button size="icon-sm" variant="ghost" aria-label={t`Close`} onClick={dismiss}><X size={16}/></Button>}
        </div>
        <p role="status" className="mt-3 text-sm">{labels[phase]}</p>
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
            <Square size={14}/>{t`End Dive`}
          </Button>
        </div>}
      </section>, document.body)}
  </>;
}
