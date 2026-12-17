import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { ChevronDown, Footprints, Mic, MicOff, PhoneOff, Settings2, Volume2, VolumeX, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RealtimeCallController } from "../../lib/realtime-call";
import "./live-call.css";

type Props = {
  bot: { id: string; name: string; color: string };
  phase: string; status: string; caption: string; level: number; muted: boolean;
  controller: RealtimeCallController | null;
  retry?: (() => void) | undefined; mute(): void; end(): void; minimize(): void; settings(): void; standard(): void;
};

export function LiveCall({ retry, bot, phase, status, caption, level, muted, controller, mute, end, minimize, settings, standard }: Props) {
  const { t } = useLingui();
  const [seconds, setSeconds] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [walking, setWalking] = useState(false);
  const [error, setError] = useState("");
  const actions = useRef({ mute, end });
  actions.current = { mute, end };
  useEffect(() => {
    if (!controller) return;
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
  const canInterrupt = phase === "speaking" || phase === "thinking";
  const clock = [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, "0")).join(":");
  return <section className="mico-live" data-continuous-voice data-phase={phase} data-muted={muted || undefined}
    role="dialog" aria-label={t`Voice conversation`} onKeyDown={event => { if (event.key === "Escape") minimize(); }}>
    <header className="flex w-full items-center justify-between">
      <Button autoFocus variant="ghost" size="icon" aria-label={t`Minimize call`} onClick={minimize}><ChevronDown /></Button>
      <Button variant="ghost" className="gap-1.5 text-xs" aria-label={t`Live voice`} aria-pressed onClick={standard}>
        <Zap className="size-4"/>{t`Live`} · {t`Credits`}
      </Button>
      <Button variant="ghost" size="icon" aria-label={t`Voice settings`} onClick={settings}><Settings2 /></Button>
    </header>
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
      <h2 data-testid="voice-panel-header" className="max-w-full truncate text-2xl font-semibold">{bot.name}</h2>
      {controller && <span className="text-sm tabular-nums text-muted-foreground">{clock}</span>}
      <Button variant="ghost" className="mico-orb" disabled={!canInterrupt} aria-label={t`Interrupt reply`} onClick={() => controller?.interrupt()}>
        <span className="mico-pulse" style={{ transform: `scale(${1 + level * .19})` }}>
          <BotAvatar identity={bot.id} color={bot.color} size={108} />
        </span>
      </Button>
      <span role="status" className="font-medium">{status}</span>
      <p dir="auto" className="mico-caption">{retry ? caption : error || caption}</p>
      {retry && <Button onClick={retry}>{t`Retry`}</Button>}
    </div>
    {navigator.wakeLock && <Button variant={walking ? "default" : "ghost"} className="mb-4 gap-2 rounded-full text-sm"
      aria-pressed={walking} onClick={() => setWalking(!walking)}><Footprints className="size-4"/>{t`Walk mode · keep screen on`}</Button>}
    <footer className="flex items-center justify-center gap-5">
      <Button variant="secondary" size="icon" aria-label={t`Mute microphone`} aria-pressed={muted} onClick={mute}>{muted ? <MicOff/> : <Mic/>}</Button>
      <Button variant="destructive" size="icon" aria-label={t`End voice conversation`} onClick={end}><PhoneOff/></Button>
      <Button variant="secondary" size="icon" disabled={!controller} aria-label={controller?.selectOutput ? t`Output` : t`Mute audio`}
        aria-pressed={controller?.selectOutput ? undefined : quiet} onClick={async () => {
          setError("");
          if (controller?.selectOutput) {
            try { await controller.selectOutput(); } catch (e) {
              if (!(e instanceof DOMException && e.name === "NotAllowedError")) setError(t`Could not play the sound. Check your audio output.`);
            }
          } else { controller?.silenceOutput?.(!quiet); setQuiet(!quiet); }
        }}>{quiet ? <VolumeX/> : <Volume2/>}</Button>
    </footer>
  </section>;
}
