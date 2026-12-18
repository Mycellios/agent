import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button, Input, Switch, ToggleGroup, ToggleGroupItem } from "@mycellios/ui-web";
import { Power, PictureInPicture2, ArrowUp, ChevronDown, Keyboard, Info, LoaderCircle, Mic, MicOff, MonitorUp, MousePointer2, RotateCcw, MonitorPause, MonitorPlay, ScanEye, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./lens.css";
import { appPath } from "../lib/app-path";
import { startDive, type DiveActionStatus, type DiveState } from "../lib/dive";

export function Dive({ bot, space }: {
  bot: { id: string; name: string; color: string }; space: string;
}) {
  const { t } = useLingui();
  const [floating, setFloating] = useState<Window | null>(null);
  const [floatFailed, setFloatFailed] = useState(false);
  const pip = (window as Window & { documentPictureInPicture?: {
    requestWindow(options: {width:number; height:number}): Promise<Window>;
  } }).documentPictureInPicture;
  const [files, setFiles] = useState(false);
  const [note, setNote] = useState(false);
  const [shortcut, setShortcut] = useState(false);
  const [shortcutError, setShortcutError] = useState(false);
  const [modeError, setModeError] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [draft, setDraft] = useState("");
  const [inputState, setInputState] = useState<"reading" | "ready" | "error">("ready");
  const [compact, setCompact] = useState(false);
  const [speed, setSpeed] = useState("normal");
  const [dock, setDock] = useState<"left" | "center" | "right">("right");
  const drag = useRef<number | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [credits,setCredits]=useState(false);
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
      setCredits(value?.credits===true);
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

  useEffect(() => {
    if (!live && floating) { floating.close(); setFloating(null); }
    return () => { if (floating && !floating.closed) floating.close(); };
  }, [live, floating]);

  async function togglePanel() {
    if (floating) { floating.close(); setFloating(null); return; }
    if (!pip) return;
    setFloatFailed(false);
    let popup: Window | undefined;
    try {
      popup = await pip.requestWindow({width:360,height:textMode?302:250});
      if (!panel.current || !session.current) { popup.close(); return; }
      const doc = popup.document;
      doc.title = "Mycellios Lens";
      for (const attr of document.documentElement.attributes)
        if (["lang","dir","class","data-theme","style"].includes(attr.name)) doc.documentElement.setAttribute(attr.name,attr.value);
      for (const sheet of document.styleSheets) {
        try {
          const style = doc.createElement("style");
          style.textContent = Array.from(sheet.cssRules, rule => rule.cssText).join("\n");
          doc.head.append(style);
        } catch {
          if (sheet.href) {
            const link = doc.createElement("link");
            link.rel = "stylesheet";
            link.href = sheet.href;
            doc.head.append(link);
          }
        }
      }
      doc.body.className = document.body.className;
      popup.addEventListener("pagehide", () => {
        setFloating(prev => prev === popup ? null : prev);
      }, {once:true});
      setFloating(popup);
    } catch { popup?.close(); setFloatFailed(true); }
  }

  async function switchMode() {
    const active = session.current;
    if (!active || !available || !live) return;
    const ok = await active.keyboard(!keyboard);
    if (active !== session.current) return;
    setModeError(!ok);
    if (ok) { setMuted(false); setKeyboard(!keyboard); setInputState("ready"); }
  }
  useEffect(() => {
    if (!live || !available) return;
    const target = floating ?? window;
    const key = (e: KeyboardEvent) => {
      if (e.code !== "KeyD" || !(e.metaKey || e.ctrlKey) || e.repeat) return;
      e.preventDefault();
      void switchMode();
    };
    target.addEventListener("keydown",key);
    return () => target.removeEventListener("keydown",key);
  }, [live,available,keyboard,floating]);

  useEffect(() => {
    if (!shortcut || !enabled || !available) return;
    const url = new URL(appPath("/api/dive/live"),location.href);
    url.protocol = location.protocol==="https:"?"wss:":"ws:";
    url.search = new URLSearchParams({v:"1",bot:bot.id,space,shortcut:"1"}).toString();
    const ws = new WebSocket(url);
    let restore: (()=>void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ws.onmessage = event => {
      if (event.data !== "open") return;
      restore?.();
      clearTimeout(timer);
      const title = document.title;
      const label = "Mycellios Lens Dev · "+title;
      document.title = label;
      restore = () => { if (document.title===label) document.title=title; };
      if (!panel.current || session.current) trigger.current?.click();
      window.focus();
      ws.send("focus");
      timer=setTimeout(restore,1800);
    };
    ws.onclose = () => { setShortcut(false); setShortcutError(true); };
    return () => {
      ws.onmessage = ws.onclose = null;
      clearTimeout(timer);
      restore?.();
      ws.close();
    };
  }, [shortcut,enabled,available,space,bot.id]);

  if (!enabled) return null;
  const actions = {
    retry: t`Action skipped. Hold the screen steady and repeat your request.`,
    revoking: t`Turning off control…`,
    active: t`Control on`,
    pending: t`Working…`,
    checking: t`Checking the screen…`,
    sent: t`Ready for your next request`,
    denied: t`Outside automatic control`,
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
    permission: available && keyboard ? t`Allow screen sharing to start Lens.` : t`Allow screen sharing and microphone access to start Lens.`,
    failed: t`Lens disconnected. Check your connection and try again.`,
    ended: t`Lens ended`,
    funds: t`Credits unavailable. Check your balance.`,
    quota: credits ? t`Lens could not continue. Try again.` : t`Lens free quota exhausted.`,
    limit: credits ? t`Lens is busy or the session limit was reached.` : t`Lens is busy or a trial limit was reached.`,
  };
  function start() {
    setSeconds(0);
    setUsd(0);
    setMuted(false);
    setPaused(false);
    setPhase("connecting");
    setDetails(false);
    setCompact(false);
    setFloatFailed(false);
    setModeError(false);
    setInputState("ready");
    setStatus("off");
    session.current = startDive(bot.id, space, setPhase, setUsd, available && control ? setStatus : undefined,
      available && keyboard ? setInputState : undefined, speed, available ? setInputState : undefined, files, setNote, credits);
  }
  function begin() {
    setDraft("");
    setNote(false);
    setFiles(false);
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
  const textMode = available && keyboard;
  const working = speaking || status === "active" || status === "pending" || status === "checking" || inputState === "reading";
  const position = dock === "left" ? "left-3" : dock === "center" ? "left-1/2 -translate-x-1/2" : "right-3";
  return <>
    <Button ref={trigger} variant="ghost" size="sm" className="app-no-drag gap-1.5" aria-expanded={!!phase}
      onClick={() => !phase ? begin() : live ? setCompact(!compact) : dismiss()}>
      <ScanEye size={16} aria-hidden />Lens
    </Button>
    {phase && createPortal(
      <section aria-label="Mycellios Lens" ref={panel} tabIndex={-1}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (live) { session.current?.interrupt(); session.current?.revoke(); }
          else if (details) setDetails(false);
          else dismiss();
        }}
        className={`lens-panel fixed z-50 ${floating ? "lens-floating" : "top-16 "+position} ${compact && live ? "w-[min(260px,calc(100vw-24px))] p-2" : "w-[min(340px,calc(100vw-24px))] p-4"} overflow-y-auto rounded-2xl border border-border bg-card text-sm text-foreground shadow-lg outline-none`}>
        <div className="flex items-center gap-2.5">
          <BotAvatar color={bot.color} identity={bot.id} size={40} />
          <div className="min-w-0 flex-1 cursor-grab touch-none select-none active:cursor-grabbing"
            onPointerDown={e => { drag.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerCancel={() => { drag.current = null; }}
            onPointerUp={e => {
              if (drag.current !== null && Math.abs(drag.current-e.clientX)>12) {
                setDock(e.clientX < innerWidth/3 ? "left" : e.clientX > innerWidth*2/3 ? "right" : "center");
              }
              drag.current = null;
            }}>
            <strong className="block truncate text-base font-semibold" title={bot.name}>{bot.name}</strong>
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs tabular-nums text-muted-foreground">
              {credits ? (intro || busy ? t`10 min · Up to 0.10 Credits` : <>{time} · {usd.toFixed(6)} {t`Credits`}</>)
                : intro || busy ? t`10 min · $0.10 limit` : <>{time} · ≈ ${usd.toFixed(5)}</>}
            </div>
          </div>
          {live && working && <Button size="icon" variant="destructive" title={t`Stop task`} aria-label={t`Stop task`}
            onClick={() => session.current?.interrupt()}><Square className="fill-current" /></Button>}
          {live && <Button size="icon" variant="ghost" aria-label={compact ? t`Expand` : t`Minimize`} onClick={() => setCompact(!compact)}>
            <ChevronDown className={compact ? "rotate-180" : ""} />
          </Button>}
          {intro && available && <Button size="icon" variant={keyboard ? "secondary" : "ghost"} aria-pressed={keyboard}
            title={t`Type without microphone`} aria-label={t`Type without microphone`} onClick={() => setKeyboard(!keyboard)}>
            <Keyboard />
          </Button>}
          {intro && <Button size="icon" variant="ghost" aria-label={t`More information`} aria-expanded={details}
            onClick={() => setDetails(!details)}><Info /></Button>}
          {!live && <Button size="icon" variant="ghost" aria-label={t`Close`} onClick={dismiss}><X /></Button>}
        </div>
        {!(compact && live) && <>
        {intro ? <>
          {credits && <p className="mt-2 text-xs leading-5 text-muted-foreground">
            {t`Voice and screen guidance only. Audio and screenshots are processed online. Pay for usage plus a 4% fee, included in the limit.`}
          </p>}
          {textMode && <p className="mt-2 text-xs text-muted-foreground">{t`Text mode · Microphone off`}</p>}
          {details && <p className="lens-reveal mt-2 text-xs leading-5 text-muted-foreground">
            {textMode ? t`Typed requests, locally generated speech and screenshots are processed online. Hide sensitive data. Charges may be delayed.` : t`Your microphone audio and screen snapshots are processed online. Hide sensitive data. Usage charges may be delayed.`}
          </p>}
          {details && available && <label className="mt-2 flex min-h-10 items-center justify-between gap-2 text-xs">
            <span>{shortcutError ? t`Shortcut unavailable` : t`Open Lens · Ctrl + Alt + Space`}</span>
            <Switch checked={shortcut} onCheckedChange={value=>{setShortcutError(false);setShortcut(value);}} />
          </label>}
          {details && available && control && <label className="mt-2 flex min-h-10 items-center justify-between gap-2 text-xs">
            <span>{t`Move selected files into subfolders`}</span>
            <Switch checked={files} onCheckedChange={setFiles} />
          </label>}
          {details && available && <ToggleGroup aria-label={t`Cursor speed`} value={[speed]}
            onValueChange={([value]) => { if (value) setSpeed(value); }}
            className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-background p-1">
            <ToggleGroupItem value="slow">{t`Slow`}</ToggleGroupItem>
            <ToggleGroupItem value="normal">{t`Normal`}</ToggleGroupItem>
            <ToggleGroupItem value="fast">{t`Fast cursor`}</ToggleGroupItem>
          </ToggleGroup>}
          {available && <>
            <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 font-medium">
              <MousePointer2 aria-hidden size={16} />
              <span className="flex-1">{t`Automatic control`}</span>
              <Switch checked={control} onCheckedChange={value=>{setControl(value); if (!value) setFiles(false);}} aria-label={t`Automatic control`} />
            </label>
            {control && <p className="lens-reveal mb-2 text-xs leading-5 text-muted-foreground">
              {t`Lens sees screen updates and can navigate, edit, copy and move windows. Ctrl + Alt + L stops control.`}
            </p>}
          </>}
          <Button className="sticky bottom-0 mt-3 h-11 w-full rounded-xl" onClick={start}>
            <MonitorUp />{t`Choose what to share`}
          </Button>
        </> : <>
          <div className="mt-3 flex items-center gap-2 text-[0.8125rem]" role="status">
            {busy && <LoaderCircle aria-hidden size={16} className="motion-safe:animate-spin" />}
            {live && <span aria-hidden className="lens-wave" data-speaking={speaking && !paused} data-quiet={paused || (!speaking && (muted || textMode))}>
              <i/><i/><i/><i/><i/>
            </span>}
            <span>{live && textMode && !paused && !speaking ? (inputState === "reading" ? t`Reading your request…` : inputState === "error" ? t`Could not read the request. Try again.` : t`Text mode · Microphone off`) : live && paused && muted ? t`Microphone muted · Screen paused` : labels[phase]}</span>
          </div>
          {retry && <Button className="mt-3 h-11 w-full" variant="secondary" onClick={begin}><RotateCcw />{t`Retry`}</Button>}
        </>}
        {live && control && <div className="mt-2 flex flex-wrap items-center gap-x-1">
          <p role="status" className="text-xs leading-5 text-muted-foreground">{actions[status]}</p>
          {status !== "off" && status !== "revoking" && <Button className="ms-auto h-10" variant="ghost" onClick={() => session.current?.revoke()}>
            {t`Turn off control`}
          </Button>}
        </div>}
        {live && textMode && <form className="mt-2 flex items-center gap-2" onSubmit={event => {
          event.preventDefault();
          if (session.current?.submit(draft)) {
            setDraft("");
            setInputState("reading");
          }
        }}>
          <Input aria-label={t`Ask Lens`} placeholder={t`Ask Lens`} value={draft} maxLength={300}
            onChange={event => setDraft(event.target.value)} />
          <Button type="submit" size="icon" aria-label={t`Send`} disabled={!draft.trim() || paused}><ArrowUp /></Button>
        </form>}
        {live && note && <Button variant="secondary" className="mt-2" onClick={()=>session.current?.clearNote()}>{t`Clear marker`}</Button>}
        {live && modeError && <p role="status" className="mt-2 text-xs">{t`Microphone unavailable`}</p>}
        {live && <div className="mt-4 flex flex-wrap items-center gap-1">
          {available && <Button size="icon" className="size-10 rounded-full" variant="secondary"
            title={textMode ? t`Use voice` : t`Type without microphone`} aria-label={textMode ? t`Use voice` : t`Type without microphone`}
            onClick={switchMode}>{textMode ? <Mic /> : <Keyboard />}</Button>}
          {!textMode && <Button size="icon" className="size-11 rounded-full" variant={muted ? "destructive" : "secondary"} title={mic} aria-label={mic} aria-pressed={muted}
            onClick={() => { session.current?.mute(!muted); setMuted(!muted); }}>
            {muted ? <MicOff /> : <Mic />}
          </Button>}
          <Button size="icon" className="size-11 rounded-full" variant={paused ? "destructive" : "secondary"} title={screen} aria-label={screen} aria-pressed={paused}
            onClick={() => { session.current?.pause(!paused); setPaused(!paused); }}>
            {paused ? <MonitorPlay /> : <MonitorPause />}
          </Button>
          {pip && <Button size="icon" className="size-11 rounded-full" variant="secondary"
            aria-label={t`Floating panel`} title={t`Floating panel`} aria-pressed={!!floating} onClick={togglePanel}>
            <PictureInPicture2 />
          </Button>}
          <Button variant="destructive" aria-label={t`End Lens`} title={t`End Lens`} className="ms-auto h-11 rounded-full px-3" onClick={() => session.current?.stop()}>
            <Power /><span className={available && !textMode ? "sr-only" : ""}>{t`End Lens`}</span>
          </Button>
        </div>}
        {live && floatFailed && <p role="status" className="mt-2 text-xs">{t`Could not open the floating panel.`}</p>}
        </>}
      </section>, floating?.document.body ?? document.body)}
  </>;
}
