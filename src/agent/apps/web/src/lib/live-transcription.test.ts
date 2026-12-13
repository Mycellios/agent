import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./rpc.js", () => ({
  selectedSpaceId: () => null,
  withSpaceHeaders: (headers: Record<string, string>, spaceId: string | null) =>
    spaceId ? { ...headers, "x-space-id": spaceId } : headers,
}));

import {
  blockLiveTranscription,
  forgetLiveTranscriptionStatus,
  LIVE_BUFFER_LIMIT_BYTES,
  LIVE_FINALIZE_TIMEOUT_MS,
  LIVE_READY_TIMEOUT_MS,
  LIVE_STATUS_TTL_MS,
  LiveTranscriptionStream,
  liveTranscriptionReady,
  liveTranscriptionSocketUrl,
  primeLiveTranscription,
  readLiveTranscriptionStatus,
} from "./live-transcription";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

class FakeSocket {
  static last: FakeSocket;
  readyState = 0;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  closedWith: number | undefined;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }
  message(body: unknown) {
    this.onmessage?.({ data: typeof body === "string" ? body : JSON.stringify(body) } as MessageEvent);
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
  get texts(): unknown[] {
    return this.sent.filter((item): item is string => typeof item === "string").map((item) => JSON.parse(item));
  }
  get frames(): ArrayBuffer[] {
    return this.sent.filter((item): item is ArrayBuffer => typeof item !== "string");
  }
}

const pcm = (bytes = 3200) => new ArrayBuffer(bytes);

function stream(overrides: Partial<ConstructorParameters<typeof LiveTranscriptionStream>[0]> = {}) {
  const onPartial = vi.fn();
  const onFailure = vi.fn();
  const live = new LiveTranscriptionStream({
    url: "wss://app.test/api/voice/live-transcription?v=1&bot=bot-1",
    onPartial,
    onFailure,
    socket: (url) => new FakeSocket(url) as unknown as WebSocket,
    ...overrides,
  });
  return { live, onPartial, onFailure, socket: FakeSocket.last };
}

beforeEach(() => {
  forgetLiveTranscriptionStatus();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live transcription status", () => {
  it("parses the status and treats a refusal or an older server as disabled", async () => {
    const ok = vi.fn(async () => jsonResponse({ enabled: true, provider: "gemini", connected: true }));
    await expect(readLiveTranscriptionStatus("space-1", undefined, ok as never)).resolves.toEqual({
      enabled: true,
      provider: "gemini",
      connected: true,
    });
    const [url, init] = ok.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/voice/live-transcription/status");
    expect(init.credentials).toBe("include");
    expect(init.headers).toMatchObject({ "x-space-id": "space-1" });

    const disabled = { enabled: false, provider: null, connected: false };
    await expect(
      readLiveTranscriptionStatus(null, undefined, (async () => new Response("", { status: 404 })) as never),
    ).resolves.toEqual(disabled);
    await expect(
      readLiveTranscriptionStatus(null, undefined, (async () => jsonResponse({}, 401)) as never),
    ).resolves.toEqual(disabled);
    await expect(
      readLiveTranscriptionStatus(null, undefined, (async () => {
        throw new Error("offline");
      }) as never),
    ).resolves.toEqual(disabled);
    await expect(
      readLiveTranscriptionStatus(null, undefined, (async () =>
        jsonResponse({ enabled: "yes", provider: "other", connected: 1 })) as never),
    ).resolves.toEqual(disabled);
  });

  it("caches the status for 60 seconds and is ready only when enabled and connected", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ enabled: true, provider: "gemini", connected: true }));
    vi.stubGlobal("fetch", fetchMock);
    expect(liveTranscriptionReady("space-1")).toBe(false);

    const startedAt = Date.now();
    primeLiveTranscription("space-1");
    primeLiveTranscription("space-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(liveTranscriptionReady("space-1")).toBe(true));

    primeLiveTranscription("space-1", startedAt + LIVE_STATUS_TTL_MS - 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A stale answer still counts while a background read refreshes it.
    expect(liveTranscriptionReady("space-1", startedAt + LIVE_STATUS_TTL_MS + 5_000)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Another Space has its own entry.
    expect(liveTranscriptionReady("space-2")).toBe(false);
  });

  it("is not ready when the key is not connected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ enabled: true, provider: "gemini", connected: false })));
    primeLiveTranscription(null);
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(liveTranscriptionReady(null)).toBe(false);
  });

  it("blocks for 30 minutes after a repeating failure and 60 seconds after a transient one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ enabled: true, provider: "gemini", connected: true })));
    primeLiveTranscription(null);
    await vi.waitFor(() => expect(liveTranscriptionReady(null)).toBe(true));
    const now = Date.now();

    blockLiveTranscription("upstream_closed", now);
    expect(liveTranscriptionReady(null, now + 59_000)).toBe(false);
    expect(liveTranscriptionReady(null, now + 61_000)).toBe(true);

    for (const code of ["key_rejected", "quota", "config_rejected", "unsupported"]) {
      forgetLiveTranscriptionStatus();
      primeLiveTranscription(null);
      await vi.waitFor(() => expect(liveTranscriptionReady(null)).toBe(true));
      const at = Date.now();
      blockLiveTranscription(code, at);
      expect(liveTranscriptionReady(null, at + 29 * 60_000)).toBe(false);
      expect(liveTranscriptionReady(null, at + 31 * 60_000)).toBe(true);
    }
  });

  it("forgetting the status lifts a block and drops the cache", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ enabled: true, provider: "gemini", connected: true })));
    primeLiveTranscription(null);
    await vi.waitFor(() => expect(liveTranscriptionReady(null)).toBe(true));
    blockLiveTranscription("key_rejected");
    expect(liveTranscriptionReady(null)).toBe(false);
    forgetLiveTranscriptionStatus();
    expect(liveTranscriptionReady(null)).toBe(false);
    primeLiveTranscription(null);
    await vi.waitFor(() => expect(liveTranscriptionReady(null)).toBe(true));
  });
});

describe("live transcription socket url", () => {
  it("uses wss on https and ws on http, under the deployment base path", () => {
    expect(liveTranscriptionSocketUrl({ spaceId: "space-1", botId: "bot-1" }, { protocol: "https:", host: "www.test.com" })).toBe(
      "wss://www.test.com/api/voice/live-transcription?v=1&bot=bot-1&space=space-1",
    );
    expect(liveTranscriptionSocketUrl({ spaceId: null, botId: "bot-1" }, { protocol: "http:", host: "127.0.0.1:5173" })).toBe(
      "ws://127.0.0.1:5173/api/voice/live-transcription?v=1&bot=bot-1",
    );
  });

  it("follows the /agent/ deployment prefix", async () => {
    vi.resetModules();
    vi.stubEnv("BASE_URL", "/agent/");
    const fresh = await import("./live-transcription");
    expect(fresh.liveTranscriptionSocketUrl({ spaceId: null, botId: "b" }, { protocol: "https:", host: "x.test" })).toBe(
      "wss://x.test/agent/api/voice/live-transcription?v=1&bot=b",
    );
    vi.unstubAllEnvs();
  });
});

describe("LiveTranscriptionStream", () => {
  it("buffers audio until the server is ready, then sends it in order as binary frames", () => {
    const { live, socket } = stream();
    expect(socket.binaryType).toBe("arraybuffer");
    socket.open();
    live.push(pcm(3200));
    live.push(pcm(1600));
    expect(socket.frames).toHaveLength(0);
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    expect(socket.frames.map((frame) => frame.byteLength)).toEqual([3200, 1600]);
    live.push(pcm(3200));
    expect(socket.frames).toHaveLength(3);
  });

  it("fails with 'buffer' once more than 10 seconds queue before ready", () => {
    const { live, socket, onFailure } = stream();
    socket.open();
    const chunks = LIVE_BUFFER_LIMIT_BYTES / 3200;
    for (let i = 0; i < chunks; i++) live.push(pcm(3200));
    expect(onFailure).not.toHaveBeenCalled();
    live.push(pcm(3200));
    expect(onFailure).toHaveBeenCalledWith("buffer");
    expect(live.failed).toBe(true);
    expect(socket.closedWith).toBe(1000);
  });

  it("fails when the server is not ready within 10 seconds", () => {
    vi.useFakeTimers();
    const { onFailure, socket } = stream();
    socket.open();
    vi.advanceTimersByTime(LIVE_READY_TIMEOUT_MS - 1);
    expect(onFailure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFailure).toHaveBeenCalledWith("ready_timeout");
  });

  it("reports partials, never as final, and resolves finish with the final text", async () => {
    const { live, socket, onPartial } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    socket.message({ type: "partial", turn: 0, text: "hola" });
    socket.message({ type: "partial", turn: 0, text: "hola mundo" });
    expect(onPartial.mock.calls.map((call) => call[0])).toEqual(["hola", "hola mundo"]);
    expect(live.sawPartial).toBe(true);

    const result = live.finish();
    expect(socket.texts).toEqual([{ type: "end" }]);
    // A partial that arrives after the end is not a caption any more.
    socket.message({ type: "partial", turn: 0, text: "hola mundo late" });
    expect(onPartial).toHaveBeenCalledTimes(2);
    socket.message({ type: "final", turn: 0, text: "hola mundo", language: "es" });
    await expect(result).resolves.toEqual({ text: "hola mundo" });
    expect(socket.closedWith).toBe(1000);
  });

  it("shares one in-flight finish between repeated calls", async () => {
    const { live, socket } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    const first = live.finish();
    const second = live.finish();
    expect(second).toBe(first);
    expect(socket.texts).toEqual([{ type: "end" }]);
    socket.message({ type: "final", turn: 0, text: "hola" });
    await expect(first).resolves.toEqual({ text: "hola" });
    await expect(second).resolves.toEqual({ text: "hola" });
  });

  it("sends the end only after ready when finish is called early", async () => {
    const { live, socket } = stream();
    socket.open();
    live.push(pcm(3200));
    const result = live.finish();
    expect(socket.sent).toHaveLength(0);
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    expect(socket.sent.map((item) => (typeof item === "string" ? "text" : "audio"))).toEqual(["audio", "text"]);
    socket.message({ type: "final", turn: 0, text: "" });
    await expect(result).resolves.toEqual({ text: "" });
    expect(live.sawPartial).toBe(false);
  });

  it("times out finalizing after 5 seconds with a failure", async () => {
    vi.useFakeTimers();
    const { live, socket, onFailure } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    const result = live.finish();
    vi.advanceTimersByTime(LIVE_FINALIZE_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ failure: "finalize_timeout" });
    expect(onFailure).toHaveBeenCalledWith("finalize_timeout");
  });

  it.each([
    [4000, "session_limit"],
    [4400, "protocol"],
    [4408, "idle"],
    [4413, "frame_too_large"],
    [4429, "rate_exceeded"],
    [4502, "upstream_closed"],
    [1012, "server_restart"],
  ])("maps close code %i to %s", async (code, failure) => {
    const { live, socket, onFailure } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    const result = live.finish();
    socket.serverClose(code);
    await expect(result).resolves.toEqual({ failure });
    expect(onFailure).toHaveBeenCalledWith(failure);
  });

  it("prefers the error message that precedes the close", () => {
    const { socket, onFailure } = stream();
    socket.open();
    socket.message({ type: "error", code: "key_rejected" });
    socket.serverClose(4502);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith("key_rejected");
  });

  it("reports a refusal before the upgrade as unavailable and never reconnects", () => {
    const sockets: FakeSocket[] = [];
    const { socket, onFailure } = stream({
      socket: (url) => {
        const next = new FakeSocket(url);
        sockets.push(next);
        return next as unknown as WebSocket;
      },
    });
    socket.serverClose(1006);
    expect(onFailure).toHaveBeenCalledWith("unavailable");
    expect(sockets).toHaveLength(1);
  });

  it("reports a constructor failure instead of throwing", () => {
    const { live, onFailure } = stream({
      socket: () => {
        throw new Error("bad url");
      },
    });
    expect(onFailure).toHaveBeenCalledWith("unavailable");
    expect(live.failed).toBe(true);
    expect(() => live.push(pcm())).not.toThrow();
  });

  it("answers finish with the failure once it already failed", async () => {
    const { live, socket } = stream();
    socket.open();
    socket.serverClose(4408);
    await expect(live.finish()).resolves.toEqual({ failure: "idle" });
  });

  it("close releases the socket without reporting a failure", async () => {
    const { live, socket, onFailure } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    const result = live.finish();
    live.close();
    expect(socket.closedWith).toBe(1000);
    await expect(result).resolves.toEqual({ failure: "closed" });
    expect(onFailure).not.toHaveBeenCalled();
    live.push(pcm());
    expect(socket.frames).toHaveLength(0);
  });

  it("ignores keepalives, malformed frames and binary messages", () => {
    const { live, socket, onPartial, onFailure } = stream();
    socket.open();
    socket.message({ type: "ready", v: 1, maxSessionMs: 570000 });
    socket.message({ type: "keepalive" });
    socket.message("not json");
    socket.onmessage?.({ data: new ArrayBuffer(4) } as MessageEvent);
    expect(onPartial).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(live.failed).toBe(false);
  });
});
