import { setTimeout as delay } from "node:timers/promises";
import { getLogger } from "@mycellios/logging";
import { desktopFailureCode, desktopOperationId, parseDesktopDiagnostic, type DesktopFailureCode } from "@mycellios/contracts";
import { ComputerUpdatingError } from "./computer-errors.js";
import { HOST_COMPUTER_MAX_BYTES } from "./host-computer-protocol.js";
import { DesktopAgentFrameDecoder, desktopAgentFrames, desktopStreamFailure, type DesktopStreamFailure } from "./desktop-agent-stream.js";

/**
 * How long the worker keeps a resumable Desktop run while its stream to the relay is broken
 * (specs/desktop-relay-resume/spec.md). It matches the relay's own grace.
 */
export const DESKTOP_AGENT_RESUME_GRACE_MS = 120_000;
const RESUME_HEADER = "x-mycellios-desktop-resume";

/** What the worker knows about one agent run's link to its PC. */
export type DesktopAgentLink = {
  /** The relay operation of the run, from its answer. */
  operationId?: string;
  /** The relay marked the run resumable: its answer numbers the PC's frames. */
  resumable: boolean;
  /** The answer reached its end: the relay closed the run. */
  finished: boolean;
};

type Position = { last: number };

/**
 * Reads one answer stream of a resumable run: `{seq,data}` lines carry the PC's frames in order,
 * `{error}` is the relay ending the run, `{detached:1}` a relay handing it to the next one.
 * Returns "done" at the run's end and "lost" when the stream broke before it.
 */
async function* readNumbered(response: Response, signal: AbortSignal, frames: DesktopAgentFrameDecoder, failure: DesktopStreamFailure, position: Position): AsyncGenerator<unknown, "done" | "lost"> {
  const reader = response.body!.getReader();
  const text = new TextDecoder();
  let pending = "";
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      let chunk: ReadableStreamReadResult<Uint8Array>;
      // A break after the run's last frame loses nothing: the run is complete.
      try { chunk = await reader.read(); } catch { signal.throwIfAborted(); return frames.complete() ? "done" : "lost"; }
      signal.throwIfAborted();
      // Only whole lines count: a line cut off by the break comes again after the resume.
      if (chunk.done) return frames.complete() ? "done" : "lost";
      pending += text.decode(chunk.value, { stream: true });
      if (pending.length > 2 * HOST_COMPUTER_MAX_BYTES) throw failure("invalid_frame", "native_stream");
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
        if (!line) continue;
        let outer: { seq?: unknown; data?: unknown; detached?: unknown; keepalive?: unknown; error?: unknown };
        try { outer = JSON.parse(line); if (!outer || typeof outer !== "object" || Array.isArray(outer)) throw Error(); }
        catch { throw failure("invalid_frame", "native_stream"); }
        if (outer.seq !== undefined) {
          if (typeof outer.seq !== "number" || !Number.isSafeInteger(outer.seq) || typeof outer.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(outer.data))
            throw failure("invalid_frame", "native_stream");
          // A frame this worker already read, sent again across a resume: never applied twice.
          if (outer.seq <= position.last) continue;
          // A missing frame would silently lose work the PC did: refuse it.
          if (outer.seq !== position.last + 1) throw failure("invalid_frame", "native_stream");
          for (const value of frames.push(Buffer.from(outer.data, "base64"))) yield value;
          position.last = outer.seq;
          continue;
        }
        if (outer.detached === 1) return "lost";
        if (outer.keepalive === 1) continue;
        if (outer.error) throw frames.errorFrame(outer as Parameters<DesktopAgentFrameDecoder["errorFrame"]>[0]);
        throw failure("invalid_frame", "native_stream");
      }
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * The frames of a Desktop agent run. A run the relay marked resumable survives a broken stream
 * (an API restart, a dropped internal connection): the worker reattaches with `reopen(fromSeq)`
 * within the grace and continues after the last frame it read. Nothing is sent to the PC again
 * and nothing runs again; the PC resends only frames this worker has not read. A run that cannot
 * be reattached in time fails as an interrupted transport, as before. Other answers are read as
 * a plain stream.
 */
export async function* resumableAgentFrames(response: Response, signal: AbortSignal, options: {
  reopen?: (fromSeq: number) => Promise<Response>;
  graceMs?: number;
  link?: DesktopAgentLink;
  runId?: string;
} = {}): AsyncIterable<unknown> {
  const link = options.link ?? { resumable: false, finished: false };
  if (!options.reopen || !response.ok || !response.body || response.headers.get(RESUME_HEADER) !== "1") {
    yield* desktopAgentFrames(response, signal, "run");
    link.finished = true;
    return;
  }
  const operationId = desktopOperationId(response.headers.get("x-mycellios-desktop-operation"));
  link.resumable = true; link.operationId = operationId;
  const started = Date.now();
  const failure = desktopStreamFailure("run", operationId, started);
  const frames = new DesktopAgentFrameDecoder("run", failure);
  const position: Position = { last: -1 };
  const grace = options.graceMs ?? DESKTOP_AGENT_RESUME_GRACE_MS;
  let current = response;
  getLogger().info("desktop.relay.stream_started", { "desktop.phase": "run", "desktop.operation.id": operationId, "desktop.resumable": true });
  for (;;) {
    const outcome = yield* readNumbered(current, signal, frames, failure, position);
    if (outcome === "done") {
      link.finished = true;
      getLogger().info("desktop.relay.stream_completed", { "desktop.phase": "run", "desktop.operation.id": operationId, "desktop.elapsed_ms": Date.now() - started });
      return;
    }
    current = await reattach(options.reopen, position, signal, grace, failure, { runId: options.runId, operationId });
  }
}

async function reattach(reopen: (fromSeq: number) => Promise<Response>, position: Position, signal: AbortSignal, grace: number, failure: DesktopStreamFailure,
  log: { runId?: string; operationId?: string }): Promise<Response> {
  const lost = Date.now();
  getLogger().warn("desktop.agent.stream_lost", { "run.id": log.runId, "desktop.operation.id": log.operationId, "desktop.last_sequence": position.last });
  let attempts = 0;
  for (let pause = 250; ; pause = Math.min(pause * 2, 2_000)) {
    if (Date.now() - lost + pause > grace) {
      getLogger().warn("desktop.agent.resume_expired", { "run.id": log.runId, "desktop.operation.id": log.operationId, "desktop.attempts": attempts });
      throw failure("native_transport_interrupted", "native_stream");
    }
    await delay(pause, undefined, { signal });
    attempts += 1;
    let next: Response;
    try { next = await reopen(position.last + 1); }
    catch (error) { if (signal.aborted) throw error; continue; } // the relay is still restarting
    if (next.ok && next.body && next.headers.get(RESUME_HEADER) === "1") {
      getLogger().info("desktop.agent.stream_resumed", { "run.id": log.runId, "desktop.operation.id": log.operationId,
        "desktop.from_sequence": position.last + 1, "desktop.attempts": attempts, "desktop.elapsed_ms": Date.now() - lost });
      return next;
    }
    const code = next.headers.get("x-mycellios-desktop-error");
    await next.body?.cancel().catch(() => undefined);
    // Not there yet (the PC has not reconnected, or the relay is still starting or moving): ask again.
    if (next.status >= 500 || next.status === 429 || code === "desktop_resume_pending" || code === "desktop_updating") continue;
    // Refused: the run ended, moved or lost its owner. It is never started again.
    throw failure(desktopFailureCode(code) ?? "native_transport_interrupted", "native_stream");
  }
}

/** Relay failures that a resent agent message survives: the PC applies each message id once. */
const TRANSIENT: ReadonlySet<DesktopFailureCode> = new Set([
  "desktop_disconnected", "relay_restarted", "response_disconnected", "native_transport_interrupted",
  "stream_incomplete", "relay_stream_failure", "delivery_lost",
]);
export function transientRelayFailure(error: unknown): boolean {
  if (error instanceof ComputerUpdatingError) return true;
  if (!(error instanceof Error) || error.name === "AbortError") return false;
  const diagnostic = parseDesktopDiagnostic(error.message);
  // A refusal before dispatch (an unknown Mico, a bad request) is an answer, not a lost connection.
  if (diagnostic) return TRANSIENT.has(diagnostic.code) && !(diagnostic.code === "relay_stream_failure" && diagnostic.stage === "dispatch");
  // fetch itself failed: the relay is restarting or the internal connection dropped.
  return error instanceof TypeError;
}

/**
 * Sends one message of a resumable run again while the relay restarts or the PC reconnects,
 * within the grace. Safe because the PC's DesktopAgentRpc applies a message id once: a result
 * it already has is ignored and a call it already ran answers with its first result.
 */
export async function sendWhileResuming(send: () => Promise<void>, link: DesktopAgentLink, runId: string, signal: AbortSignal, graceMs = DESKTOP_AGENT_RESUME_GRACE_MS): Promise<void> {
  const started = Date.now();
  let waited = false;
  for (let pause = 250; ; pause = Math.min(pause * 2, 2_000)) {
    try {
      await send();
      if (waited) getLogger().info("desktop.agent.message_resent", { "run.id": runId, "desktop.elapsed_ms": Date.now() - started });
      return;
    } catch (error) {
      if (!link.resumable || link.finished || signal.aborted || !transientRelayFailure(error) || Date.now() - started + pause > graceMs) throw error;
      if (!waited) getLogger().warn("desktop.agent.message_waiting", { "run.id": runId });
      waited = true;
      await delay(pause, undefined, { signal });
    }
  }
}
