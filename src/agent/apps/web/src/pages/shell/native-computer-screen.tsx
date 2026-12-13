import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { NativeScreenInput, NativeScreenRequest, NativeScreenResult } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { MousePointer2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LocalComputerState } from "./computer-view";

export type NativeScreenCall = (request: NativeScreenRequest, signal?: AbortSignal) => Promise<NativeScreenResult>;
type Command = "open" | "control" | "release";
type Viewer = { id: string; life: AbortController; input: Promise<void>; queued: number; inputEpoch: number; call: NativeScreenCall };

export function NativeComputerScreen({ call, running, onClose }: {
  call: NativeScreenCall;
  running: boolean;
  onClose(): void;
}) {
  const [connection, setConnection] = useState<"checking" | "available" | "unsupported" | "unavailable" | "no-picture">("checking");
  const [frame, setFrame] = useState<NativeScreenResult>();
  const [control, setControl] = useState(false);
  const [pending, setPending] = useState<Command>();
  const [message, setMessage] = useState<string>();
  const [active, setActive] = useState(false);
  const viewer = useRef<Viewer | undefined>(undefined);
  const pointer = useRef<{ id: number; x: number; y: number } | undefined>(undefined);
  const click = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; send(): void } | undefined>(undefined);
  const callRef = useRef(call);
  callRef.current = call;

  function close() {
    clearTimeout(click.current?.timer);
    click.current = undefined;
    pointer.current = undefined;
    const current = viewer.current;
    if (current) {
      viewer.current = undefined;
      current.life.abort();
      void current.call({ action: "close", sessionId: current.id }).catch(() => undefined);
    }
  }

  function clear() {
    close();
    setPending(undefined);
    setControl(false);
    setActive(false);
    setFrame(undefined);
  }

  useEffect(() => {
    const probe = new AbortController();
    const check = () => {
      setConnection("checking");
      void callRef.current({ action: "status" }, probe.signal).then(result => {
        if (!probe.signal.aborted) setConnection(result.state === "available" || result.state === "unsupported" || result.state === "no-picture" ? result.state : "unavailable");
      }).catch(error => {
        if (probe.signal.aborted) return;
        setConnection(error?.code === "NOT_FOUND" ? "unsupported" : "unavailable");
      });
    };
    const stopHidden = () => { if (document.hidden && viewer.current) clear(); };
    const pageHide = () => clear();
    check();
    document.addEventListener("visibilitychange", stopHidden);
    window.addEventListener("pagehide", pageHide);
    return () => {
      probe.abort();
      close();
      document.removeEventListener("visibilitychange", stopHidden);
      window.removeEventListener("pagehide", pageHide);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const current = viewer.current;
    if (!current) return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const poll = async () => {
      const result: NativeScreenResult = await current.call({ action: "frame", sessionId: current.id }, current.life.signal)
        .catch(() => ({ state: "unavailable" }));
      if (cancelled || viewer.current !== current) return;
      if (result.state !== "viewing" && result.state !== "controlling") {
        clear();
        setMessage(result.state === "closed" ? t`Screen sharing ended.`
          : result.state === "no-picture" ? noPictureMessage()
          : t`Screen sharing lost its connection to the PC.`);
        return;
      }
      setFrame(result.jpeg ? result : undefined);
      timer = setTimeout(poll, 750);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active]);

  async function command(action: Command) {
    if (pending) return;
    if (action === "open") {
      close();
      viewer.current = { id: crypto.randomUUID(), life: new AbortController(), input: Promise.resolve(), queued: 0, inputEpoch: 0, call };
    }
    const current = viewer.current;
    if (!current) return;
    setPending(action);
    setMessage(undefined);
    if (action === "control") setFrame(undefined);
    if (action === "release") {
      setControl(false);
      current.inputEpoch++;
      clearTimeout(click.current?.timer);
      click.current = undefined;
      pointer.current = undefined;
    }
    const result: NativeScreenResult = await current.call({ action, sessionId: current.id }, current.life.signal)
      .catch(() => ({ state: "unavailable" }));
    if (viewer.current !== current) return;
    setPending(undefined);
    if (result.state === "viewing" || result.state === "controlling") {
      setActive(true);
      setControl(result.state === "controlling");
      return;
    }
    if (action !== "control" || result.state === "closed") clear();
    setMessage(result.state === "denied" ? t`Permission was not granted on the PC.`
      : result.state === "no-picture" ? noPictureMessage()
      : result.state === "busy" ? t`The PC is busy. Finish other work or close the other viewer.`
      : t`Could not reach the PC screen. Check that Mycellios Desktop is open.`);
  }

  function send(input: NativeScreenInput) {
    const current = viewer.current;
    if (!current || !control || pending || !frame?.jpeg || current.queued >= 16) return;
    const epoch = current.inputEpoch;
    current.queued++;
    current.input = current.input.then(async () => {
      if (viewer.current !== current || current.inputEpoch !== epoch) return;
      const result = await current.call({ action: "input", sessionId: current.id, input }, current.life.signal)
        .catch(() => ({ state: "unavailable" }));
      if (viewer.current === current && result.state === "unavailable")
        setMessage(t`The PC did not accept that input.`);
    }).finally(() => { current.queued--; });
  }

  if (connection === "unsupported") {
    return <div className="grid h-full place-items-center py-6"><LocalComputerState>
      <Button type="button" variant="outline" size="sm" onClick={onClose}><Trans>Back to chat</Trans></Button>
    </LocalComputerState></div>;
  }
  if (!active && pending !== "open") return (
    <div className="grid h-full place-items-center px-6 py-6">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <p className="text-sm font-medium"><Trans>PC screen</Trans></p>
        <p className="text-sm text-muted-foreground" role="status">
          {message ?? (connection === "checking" ? t`Checking the connection to the PC…`
            : connection === "unavailable" ? t`Open Mycellios Desktop on the paired PC, then try again.`
            : connection === "no-picture" ? noPictureMessage()
            : t`Approve screen sharing on the PC to see its main display here.`)}
        </p>
        {connection !== "checking" && <Button type="button" variant="outline" size="sm" onClick={() => void command("open")}>
          <Trans>View screen</Trans>
        </Button>}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}><Trans>Back to chat</Trans></Button>
      </div>
    </div>
  );
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sidebar-border px-4 py-2">
        <p className="text-sm text-muted-foreground" role="status">
          {pending === "open" || pending === "control" ? t`Waiting for approval on the PC…`
            : control ? t`You have control` : t`View only`}
        </p>
        <div className="flex gap-2">
          {active && (control
            ? <Button type="button" variant="outline" size="sm" disabled={!!pending} onClick={() => void command("release")}><Trans>Release control</Trans></Button>
            : <Button type="button" variant="outline" size="sm" disabled={!!pending || running || !frame?.jpeg} onClick={() => void command("control")}><Trans>Take control</Trans></Button>)}
          <Button type="button" variant="ghost" size="sm" onClick={() => { clear(); setMessage(undefined); }}><Trans>Stop sharing</Trans></Button>
        </div>
      </div>
      {message && <p className="px-4 py-2 text-sm text-muted-foreground" role="alert">{message}</p>}
      <div className="grid min-h-0 flex-1 place-items-center overflow-hidden [container-type:size]">
        {frame?.jpeg && pending !== "control" ? (
          <div
            aria-label={t`Live PC screen`}
            tabIndex={control ? 0 : undefined}
            className="relative max-h-full max-w-full"
            onKeyDown={event => {
              if (!control || event.repeat || event.nativeEvent.isComposing || event.metaKey || event.key === "Tab") return;
              if (["Shift", "Alt", "Control", "Dead", "Unidentified"].includes(event.key)) return;
              event.preventDefault();
              send({ kind: "key", key: event.key, code: event.code, shift: event.shiftKey, control: event.ctrlKey, alt: event.altKey });
            }}
          >
            <img
              draggable={false}
              src={`data:image/jpeg;base64,${frame.jpeg}`}
              alt={t`Live PC screen`}
              className={`block max-h-[100cqh] max-w-full select-none ${control ? "touch-none cursor-crosshair" : ""}`}
              onPointerDown={event => {
                if (!control || event.button !== 0) return;
                event.currentTarget.parentElement?.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
              }}
              onPointerCancel={() => { pointer.current = undefined; }}
              onPointerUp={event => {
                const start = pointer.current;
                pointer.current = undefined;
                if (!control || !start || start.id !== event.pointerId) return;
                const to = position(event.currentTarget, event.clientX, event.clientY);
                if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
                  send({ kind: "drag", from: position(event.currentTarget, start.x, start.y), to });
                  return;
                }
                const previous = click.current;
                if (previous) {
                  clearTimeout(previous.timer);
                  click.current = undefined;
                  if (Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 5) {
                    send({ kind: "click", ...to, button: "left", count: 2 });
                    return;
                  }
                  previous.send();
                }
                const singleClick = () => send({ kind: "click", ...to, button: "left", count: 1 });
                const timer = setTimeout(() => {
                  click.current = undefined;
                  singleClick();
                }, 220);
                click.current = { timer, x: event.clientX, y: event.clientY, send: singleClick };
              }}
              onContextMenu={event => {
                if (!control) return;
                event.preventDefault();
                send({ kind: "click", ...position(event.currentTarget, event.clientX, event.clientY), button: "right", count: 1 });
              }}
              onWheel={event => {
                if (!control || !event.deltaY) return;
                send({ kind: "wheel", ...position(event.currentTarget, event.clientX, event.clientY), steps: Math.sign(event.deltaY) });
              }}
            />
            {frame.cursor && <MousePointer2 aria-hidden className="pointer-events-none absolute size-4 fill-black text-white" style={{
              left: `${frame.cursor.x * 100}%`, top: `${frame.cursor.y * 100}%`,
            }} />}
          </div>
        ) : <p className="px-6 text-center text-sm text-muted-foreground" role="status">
          {pending === "open" || pending === "control" ? t`Confirm the request in Mycellios Desktop on the PC.` : t`Waiting for the PC screen…`}
        </p>}
      </div>
    </section>
  );
}

function noPictureMessage() {
  return t`The PC is not sending a picture. Check that its screen is on and Windows is unlocked.`;
}

function position(image: HTMLImageElement, x: number, y: number) {
  const bounds = image.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (x - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (y - bounds.top) / bounds.height)),
  };
}
