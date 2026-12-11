import {
  LIVE_CLOSE,
  LIVE_LIMITS,
  LIVE_TRANSCRIPTION_PATH,
  LIVE_TRANSCRIPTION_PROTOCOL_VERSION,
  LIVE_TRANSCRIPTION_STATUS_PATH,
  type LiveServerMessage,
  type LiveTranscriptionStatus,
} from "@mycellios/contracts";
import { useEffect, useState } from "react";
import { appPath } from "./app-path";
import { selectedSpaceId, withSpaceHeaders } from "./rpc.js";

/**
 * Live transcription of a turn-based call: the browser streams microphone PCM to the Agent
 * API over a same-origin WebSocket and shows interim words while the person is still talking.
 * Only the final text is ever acted on; partials are captions. The recorded clip keeps
 * recording in parallel, so every failure here falls back to the ordinary transcription.
 */

/** Shown when live transcription fails and no recorded-clip fallback exists; callers say it again. */
export const LIVE_TRANSCRIPTION_STOPPED = "Live transcription stopped. Say that again.";
export { LIVE_TRANSCRIPTION_PATH };
export type { LiveTranscriptionStatus };

/** Browser PCM buffered before the server says ready: 10 s of 16 kHz s16le mono. */
export const LIVE_BUFFER_LIMIT_BYTES = LIVE_LIMITS.clientBufferBytes;
/** How long the server may take to open the upstream session. */
export const LIVE_READY_TIMEOUT_MS = 10_000;
/** How long the server may take to answer `end` with the final text. */
export const LIVE_FINALIZE_TIMEOUT_MS = 5_000;
export const LIVE_STATUS_TTL_MS = 60_000;
const SHORT_BLOCK_MS = 60_000;
const LONG_BLOCK_MS = 30 * 60_000;
/** Reasons that repeat until the person or operator changes something. */
const LONG_BLOCK_CODES = new Set(["key_rejected", "quota", "config_rejected", "unsupported"]);

const DISABLED: LiveTranscriptionStatus = { enabled: false, provider: null, connected: false };

/** What the server reports about this account; any refusal, and an older server, mean disabled. */
export async function readLiveTranscriptionStatus(
  spaceId: string | null,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<LiveTranscriptionStatus> {
  try {
    const res = await fetchImpl(appPath(LIVE_TRANSCRIPTION_STATUS_PATH), {
      credentials: "include",
      headers: withSpaceHeaders({}, spaceId),
      signal,
    });
    if (!res.ok) return DISABLED;
    const body = (await res.json()) as Partial<LiveTranscriptionStatus> | null;
    if (!body || typeof body !== "object") return DISABLED;
    return {
      enabled: body.enabled === true,
      provider: body.provider === "gemini" ? "gemini" : null,
      connected: body.connected === true,
    };
  } catch {
    return DISABLED;
  }
}

type Cached = { status: LiveTranscriptionStatus; at: number };
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<LiveTranscriptionStatus>>();
let blockedUntil = 0;
// Bumped by forget so a read that started earlier never repopulates the cache.
let generation = 0;

function cacheKey(spaceId: string | null | undefined): string {
  return (spaceId === undefined ? selectedSpaceId() : spaceId) ?? "";
}

/** Reads the status once per Space, sharing a request already in flight. */
export function refreshLiveTranscriptionStatus(
  spaceId: string | null | undefined,
): Promise<LiveTranscriptionStatus> {
  const resolved = spaceId === undefined ? selectedSpaceId() : spaceId;
  const key = resolved ?? "";
  const pending = inFlight.get(key);
  if (pending) return pending;
  const mine = generation;
  const request = readLiveTranscriptionStatus(resolved).then((status) => {
    if (generation === mine) cache.set(key, { status, at: Date.now() });
    return status;
  });
  inFlight.set(key, request);
  void request.finally(() => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  });
  return request;
}

/** Fetches the status ahead of the first utterance (during ringing); cached for 60 s. */
export function primeLiveTranscription(spaceId: string | null | undefined, now = Date.now()): void {
  const entry = cache.get(cacheKey(spaceId));
  if (entry && now - entry.at < LIVE_STATUS_TTL_MS) return;
  void refreshLiveTranscriptionStatus(spaceId);
}

/**
 * Whether the next utterance may stream: the cached status says enabled and connected and no
 * recent failure blocked it. A stale answer still counts (a long call must not drop to the
 * recorded path every minute) while a background read refreshes it.
 */
export function liveTranscriptionReady(spaceId: string | null | undefined, now = Date.now()): boolean {
  if (now < blockedUntil) return false;
  const entry = cache.get(cacheKey(spaceId));
  if (!entry) return false;
  if (now - entry.at >= LIVE_STATUS_TTL_MS) primeLiveTranscription(spaceId, now);
  return entry.status.enabled && entry.status.connected;
}

/** Drops the cached status and any block: the key or the server configuration changed. */
export function forgetLiveTranscriptionStatus(): void {
  generation += 1;
  cache.clear();
  inFlight.clear();
  blockedUntil = 0;
}

/** After a failure the next utterances use the recorded path for a while. */
export function blockLiveTranscription(code: string, now = Date.now()): void {
  const until = now + (LONG_BLOCK_CODES.has(code) ? LONG_BLOCK_MS : SHORT_BLOCK_MS);
  if (until > blockedUntil) blockedUntil = until;
}

export function liveTranscriptionSocketUrl(
  input: { spaceId: string | null; botId: string },
  loc: Pick<Location, "protocol" | "host"> = window.location,
): string {
  const query = new URLSearchParams({ v: String(LIVE_TRANSCRIPTION_PROTOCOL_VERSION), bot: input.botId });
  if (input.spaceId) query.set("space", input.spaceId);
  const scheme = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${loc.host}${appPath(LIVE_TRANSCRIPTION_PATH)}?${query.toString()}`;
}

/** WebSocket close codes of protocol v1, as reasons a caller can block on. */
const CLOSE_FAILURES: Record<number, string> = {
  [LIVE_CLOSE.serverRestart]: "server_restart",
  [LIVE_CLOSE.sessionLimit]: "session_limit",
  [LIVE_CLOSE.protocol]: "protocol",
  [LIVE_CLOSE.idle]: "idle",
  [LIVE_CLOSE.frameTooLarge]: "frame_too_large",
  [LIVE_CLOSE.rate]: "rate_exceeded",
  [LIVE_CLOSE.upstream]: "upstream_closed",
};

type SocketLike = Pick<WebSocket, "send" | "close" | "readyState"> & {
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
};

const OPEN = 1;
const CONNECTING = 0;

export type LiveFinish = { text: string } | { failure: string };

export class LiveTranscriptionStream {
  private readonly socket: SocketLike;
  private readonly timers: {
    set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clear: (id: ReturnType<typeof setTimeout>) => void;
  };
  private readonly options: {
    onPartial(text: string): void;
    onFailure(code: string): void;
  };
  private ready = false;
  private closed = false;
  private endRequested = false;
  private endSent = false;
  private failure: string | null = null;
  private serverError: string | null = null;
  private partialSeen = false;
  private buffered: ArrayBuffer[] = [];
  private bufferedBytes = 0;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  private finalizeTimer: ReturnType<typeof setTimeout> | undefined;
  private settle: ((result: LiveFinish) => void) | null = null;
  private settled: LiveFinish | null = null;
  private finishing: Promise<LiveFinish> | null = null;

  constructor(o: {
    url: string;
    onPartial(text: string): void;
    onFailure(code: string): void;
    socket?: (url: string) => WebSocket;
    timers?: {
      setTimeout: typeof setTimeout;
      clearTimeout: typeof clearTimeout;
    };
  }) {
    this.options = { onPartial: o.onPartial, onFailure: o.onFailure };
    this.timers = {
      set: (fn, ms) => (o.timers?.setTimeout ?? setTimeout)(fn, ms),
      clear: (id) => (o.timers?.clearTimeout ?? clearTimeout)(id),
    };
    try {
      this.socket = (o.socket ? o.socket(o.url) : new WebSocket(o.url)) as SocketLike;
    } catch {
      // The constructor throws on a malformed URL or a blocked scheme.
      this.socket = noSocket();
      this.fail("unavailable");
      return;
    }
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = null;
    this.socket.onmessage = (event) => this.onMessage(event);
    this.socket.onerror = () => undefined;
    this.socket.onclose = (event) => this.onClose(event);
    this.readyTimer = this.timers.set(() => this.fail("ready_timeout"), LIVE_READY_TIMEOUT_MS);
  }

  get sawPartial(): boolean {
    return this.partialSeen;
  }

  get failed(): boolean {
    return this.failure !== null;
  }

  /** Queues 16 kHz PCM until the server is ready, then sends it as it arrives. */
  push(pcm: ArrayBuffer): void {
    if (this.closed || this.failure !== null || this.endRequested || !pcm.byteLength) return;
    if (this.ready && this.socket.readyState === OPEN) {
      this.send(pcm);
      return;
    }
    this.bufferedBytes += pcm.byteLength;
    if (this.bufferedBytes > LIVE_BUFFER_LIMIT_BYTES) {
      this.fail("buffer");
      return;
    }
    this.buffered.push(pcm);
  }

  /** Ends the utterance and resolves with the final text, or the reason it could not. */
  finish(): Promise<LiveFinish> {
    if (this.settled) return Promise.resolve(this.settled);
    if (this.failure !== null) return Promise.resolve({ failure: this.failure });
    if (this.closed) return Promise.resolve({ failure: "closed" });
    // A second call shares the first: one end frame, one finalize timer, one settle callback.
    if (this.finishing) return this.finishing;
    this.finishing = new Promise<LiveFinish>((resolve) => {
      this.settle = resolve;
      this.endRequested = true;
      this.finalizeTimer = this.timers.set(() => this.fail("finalize_timeout"), LIVE_FINALIZE_TIMEOUT_MS);
      if (this.ready) this.sendEnd();
    });
    return this.finishing;
  }

  /** Releases the socket without reporting anything: the caller no longer wants the result. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    this.buffered = [];
    const pending = this.settle;
    this.settle = null;
    pending?.({ failure: this.failure ?? "closed" });
    this.detach();
  }

  private onMessage(event: MessageEvent): void {
    if (this.closed || typeof event.data !== "string") return;
    let message: Partial<LiveServerMessage> & { text?: unknown; code?: unknown };
    try {
      message = JSON.parse(event.data) as typeof message;
    } catch {
      return;
    }
    switch (message.type) {
      case "ready":
        this.onReady();
        return;
      case "partial":
        if (typeof message.text === "string" && !this.endSent) {
          if (message.text.trim()) this.partialSeen = true;
          this.options.onPartial(message.text);
        }
        return;
      case "final":
        if (typeof message.text === "string") this.complete({ text: message.text });
        return;
      case "error":
        // The close that follows carries the code; remember the reason first.
        if (typeof message.code === "string") {
          this.serverError = message.code;
          this.fail(message.code);
        }
        return;
      default:
    }
  }

  private onReady(): void {
    if (this.ready) return;
    this.ready = true;
    if (this.readyTimer) this.timers.clear(this.readyTimer);
    this.readyTimer = undefined;
    const queued = this.buffered;
    this.buffered = [];
    this.bufferedBytes = 0;
    for (const chunk of queued) this.send(chunk);
    if (this.endRequested) this.sendEnd();
  }

  private onClose(event: CloseEvent): void {
    if (this.closed || this.settled) return;
    this.fail(this.serverError ?? CLOSE_FAILURES[event.code] ?? (this.ready ? "closed" : "unavailable"));
  }

  private send(data: string | ArrayBuffer): void {
    try {
      if (this.socket.readyState === OPEN) this.socket.send(data);
    } catch {
      this.fail("send");
    }
  }

  private sendEnd(): void {
    if (this.endSent) return;
    this.endSent = true;
    this.send(JSON.stringify({ type: "end" }));
  }

  private complete(result: LiveFinish): void {
    if (this.settled || this.closed) return;
    this.settled = result;
    this.clearTimers();
    const pending = this.settle;
    this.settle = null;
    pending?.(result);
    this.detach();
  }

  private fail(code: string): void {
    if (this.failure !== null || this.settled || this.closed) return;
    this.failure = code;
    this.clearTimers();
    this.buffered = [];
    const pending = this.settle;
    this.settle = null;
    this.detach();
    this.options.onFailure(code);
    pending?.({ failure: code });
  }

  private clearTimers(): void {
    if (this.readyTimer) this.timers.clear(this.readyTimer);
    if (this.finalizeTimer) this.timers.clear(this.finalizeTimer);
    this.readyTimer = undefined;
    this.finalizeTimer = undefined;
  }

  private detach(): void {
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.onerror = null;
    try {
      if (this.socket.readyState === OPEN || this.socket.readyState === CONNECTING) this.socket.close(1000);
    } catch {
      // Already closed.
    }
  }
}

function noSocket(): SocketLike {
  return {
    send: () => undefined,
    close: () => undefined,
    readyState: 3,
    binaryType: "arraybuffer",
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
}

/** The status of live transcription for this Space; null while unknown. */
export function useLiveTranscriptionStatus(
  spaceId: string | null | undefined,
): LiveTranscriptionStatus | null {
  const [status, setStatus] = useState<LiveTranscriptionStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void refreshLiveTranscriptionStatus(spaceId).then((next) => {
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
    };
  }, [spaceId]);
  return status;
}
