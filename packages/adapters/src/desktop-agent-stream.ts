import { HOST_COMPUTER_MAX_BYTES } from "./host-computer-protocol.js";
import { getLogger } from "@mycellios/logging";
import { ComputerUpdatingError, DesktopUnreachableError } from "./computer-errors.js";
import { desktopFailureCode, desktopLegacyFailureCode, desktopDiagnosticMessage, desktopDiagnosticStage, desktopOperationId, parseDesktopDiagnostic, type DesktopFailureCode, type DesktopDiagnosticStage } from "@mycellios/contracts";

const NOT_RECEIVED: ReadonlySet<DesktopFailureCode> = new Set(["desktop_disconnected", "relay_restarted"]);

type Phase = "callback" | "run";
export type DesktopStreamFailure = (code: DesktopFailureCode, stage: DesktopDiagnosticStage, frameId?: unknown) => Error;

/** Logs an interrupted native stream and returns its diagnostic error (fixed words and ids only). */
export function desktopStreamFailure(phase: Phase, operationId: string | undefined, started = Date.now()): DesktopStreamFailure {
  return (code, stage, frameId) => {
    const diagnostic = { code, phase, stage, operationId: operationId ?? desktopOperationId(frameId) };
    // A full queue before dispatch is an expected wait; sendWhenPcHasRoom logs it once.
    if (!(code === "desktop_busy" && stage === "dispatch")) getLogger().warn("desktop.relay.stream_interrupted", { "desktop.phase": phase, "desktop.reason": code,
      "desktop.stage": stage, "desktop.operation.id": diagnostic.operationId, "desktop.elapsed_ms": Date.now() - started });
    return Error(desktopDiagnosticMessage(diagnostic));
  };
}

type Frame = { value?: unknown; done?: boolean; heartbeat?: boolean; error?: string; code?: string; dispatched?: boolean; stage?: unknown; operationId?: unknown };

/**
 * The native NDJSON frames of one operation, fed in chunks that may split a line. A complete
 * stream ends with exactly one `done`; anything after it, or an EOF before it, is a failure.
 */
export class DesktopAgentFrameDecoder {
  private pending = "";
  private readonly text = new TextDecoder();
  private done = false;
  constructor(private readonly phase: Phase, private readonly failure: DesktopStreamFailure) {}

  /** The values in this chunk's complete lines; an error frame throws its own error. */
  *push(chunk: Uint8Array): Generator<unknown> {
    this.pending += this.text.decode(chunk, { stream: true });
    if (Buffer.byteLength(this.pending) > HOST_COMPUTER_MAX_BYTES) throw this.failure("invalid_frame", "native_stream");
    let newline: number;
    while ((newline = this.pending.indexOf("\n")) >= 0) {
      const line = this.pending.slice(0, newline); this.pending = this.pending.slice(newline + 1);
      if (!line) continue;
      let frame: Frame;
      try { frame = JSON.parse(line); if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw Error(); }
      catch { throw this.failure("invalid_frame", "native_stream"); }
      if (this.done) throw this.failure("invalid_frame", "native_stream");
      if (frame.error) throw this.errorFrame(frame);
      if (frame.done === true) { this.done = true; continue; }
      if (frame.heartbeat === true) continue;
      if (!Object.hasOwn(frame, "value")) throw this.failure("invalid_frame", "native_stream");
      yield frame.value;
    }
  }

  /** The error an `{error}` frame stands for, from the PC or from the relay itself. */
  errorFrame(frame: Frame): Error {
    if (frame.code === "desktop_updating") return new ComputerUpdatingError(frame.dispatched !== false);
    const reason = desktopFailureCode(frame.code) ?? (frame.code === "desktop_session_missing" ? "native_session_missing" : desktopLegacyFailureCode(frame.error));
    // The start never reached the PC, so nothing ran there. A relay restart is waited out
    // like an update; a PC that never picked it up (asleep, closed) ends the run now.
    if (this.phase === "run" && frame.dispatched === false && reason === "desktop_disconnected") return new DesktopUnreachableError();
    if (this.phase === "run" && frame.dispatched === false && NOT_RECEIVED.has(reason)) return new ComputerUpdatingError(false);
    return this.failure(reason, desktopDiagnosticStage(frame.stage) ?? "native_stream", frame.operationId);
  }

  /** The stream reached its `done` frame with nothing left over. */
  complete() { return this.done && !this.pending.trim(); }
}

/** A complete native stream is required; EOF is never a successful run or callback. */
export async function* desktopAgentFrames(response: Response, signal: AbortSignal, phase: Phase = "run"): AsyncIterable<unknown> {
  const operationId = desktopOperationId(response.headers.get("x-mycellios-desktop-operation"));
  const started = Date.now();
  const failure = desktopStreamFailure(phase, operationId, started);
  if (!response.ok || !response.body) {
    const code = response.headers.get("x-mycellios-desktop-error");
    await response.body?.cancel();
    if (code === "desktop_updating") throw new ComputerUpdatingError(false);
    // No connected PC took the start: nothing ran there. An asleep or closed PC is not an
    // update, so the run ends now with the PC sentence instead of waiting for it forever.
    if (phase === "run" && code === "desktop_disconnected") throw new DesktopUnreachableError();
    throw failure(desktopFailureCode(code) ?? "relay_stream_failure", "dispatch");
  }
  getLogger().info("desktop.relay.stream_started", { "desktop.phase": phase, "desktop.operation.id": operationId });
  const reader = response.body.getReader();
  const frames = new DesktopAgentFrameDecoder(phase, failure);
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read(); signal.throwIfAborted();
      if (chunk.done) break;
      yield* frames.push(chunk.value);
    }
    if (!frames.complete()) throw failure("stream_incomplete", "native_stream");
    getLogger().info("desktop.relay.stream_completed", { "desktop.phase": phase, "desktop.operation.id": operationId, "desktop.elapsed_ms": Date.now() - started });
  } catch (error) {
    if (signal.aborted || error instanceof ComputerUpdatingError || error instanceof DesktopUnreachableError ||
      (error instanceof Error && parseDesktopDiagnostic(error.message))) throw error;
    throw failure("native_transport_interrupted", "native_stream");
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
