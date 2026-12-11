import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import type { LiveTranscriptionHandlers, LiveTranscriptionSession } from "@mycellios/adapter-kit";
import * as adapters from "@mycellios/adapters";
import { createNoServerWebSocketServer } from "@mycellios/adapters";
import { LIVE_CLOSE, LIVE_LIMITS, type Actor, type LiveServerMessage } from "@mycellios/contracts";
import * as db from "@mycellios/db";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  liveTranscriptionStatus,
  liveUpgradeRefusal,
  LiveTranscriptionRelay,
  mountLiveTranscriptionRoutes,
  persistLiveTranscriptionCredential,
} from "./voice-live-transcription.js";
import type { VoiceDeps } from "./voice.js";

const KEY = "AIza-live-secret-key";
const actor = { userId: "user-1", spaceId: "space-1" } as Actor;
const trusted = (origin: string) => origin === "https://app.example";
const ENABLED = { liveTranscription: { provider: "gemini" as const, model: "gemini-transcribe-live-1" } };

describe("liveUpgradeRefusal", () => {
  const url = "https://app.example/api/voice/live-transcription?v=1&space=space-1&bot=bot_1";
  const headers = (extra: Record<string, string> = {}) =>
    new Headers({ upgrade: "websocket", connection: "Upgrade", origin: "https://app.example", ...extra });

  it.each([
    ["a valid request", url, {}, null],
    ["a request without a Space", "https://app.example/x?v=1&bot=b1", {}, null],
    ["no Upgrade header", url, { upgrade: "" }, 426],
    ["an Upgrade header without a Connection upgrade token", url, { connection: "keep-alive" }, 426],
    ["a Connection list carrying the upgrade token", url, { connection: "keep-alive, Upgrade" }, null],
    ["a wrong version", url.replace("v=1", "v=2"), {}, 400],
    ["no bot", url.replace("&bot=bot_1", ""), {}, 400],
    ["a malformed bot", url.replace("bot_1", "bot%201"), {}, 400],
    ["a malformed space", url.replace("space-1", "a.b"), {}, 400],
    ["no Origin", url, { origin: "" }, 403],
    ["a null Origin", url, { origin: "null" }, 403],
    ["an untrusted Origin", url, { origin: "https://evil.example" }, 403],
  ])("handles %s", (_name, target, extra, status) => {
    const h = headers(extra as Record<string, string>);
    if (extra && "origin" in extra && extra.origin === "") h.delete("origin");
    if (extra && "upgrade" in extra && extra.upgrade === "") h.delete("upgrade");
    const refusal = liveUpgradeRefusal({ headers: h, url: target }, trusted);
    expect(refusal?.status ?? null).toBe(status);
  });
});

describe("liveTranscriptionStatus", () => {
  it("is disabled without the flag and never reads the database", async () => {
    const prisma = { userVoiceCredential: { findFirst: vi.fn() } };
    const deps = { prisma, env: {} } as unknown as VoiceDeps;
    await expect(liveTranscriptionStatus(deps, actor)).resolves.toEqual({ enabled: false, provider: null, connected: false });
    expect(prisma.userVoiceCredential.findFirst).not.toHaveBeenCalled();
  });

  it("reports whether a Gemini key is connected without decrypting it", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce({ id: "c1" }).mockResolvedValueOnce(null);
    const deps = { prisma: { userVoiceCredential: { findFirst } }, env: ENABLED, secrets: { load: vi.fn() } } as unknown as VoiceDeps;
    await expect(liveTranscriptionStatus(deps, actor)).resolves.toEqual({ enabled: true, provider: "gemini", connected: true });
    await expect(liveTranscriptionStatus(deps, actor)).resolves.toEqual({ enabled: true, provider: "gemini", connected: false });
    expect(findFirst.mock.calls[0]![0].where).toEqual({ userId: "user-1", provider: "gemini" });
    expect(deps.secrets.load).not.toHaveBeenCalled();
  });
});

describe("persistLiveTranscriptionCredential", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function depsFor(env: VoiceDeps["env"]) {
    const tx = {
      userVoiceCredential: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: "cred-1", provider: "gemini" }),
        update: vi.fn(),
      },
      secret: { create: vi.fn().mockResolvedValue({ id: "secret-1" }) },
    };
    const deps = {
      env,
      prisma: { $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)) },
      secrets: { put: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "cipher" }), load: vi.fn() },
    } as unknown as VoiceDeps;
    return { deps, tx };
  }

  it("refuses when the flag is off", async () => {
    const { deps } = depsFor({});
    await expect(
      persistLiveTranscriptionCredential(deps, actor, { provider: "gemini", plaintext: KEY }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(deps.secrets.put).not.toHaveBeenCalled();
  });

  it("stores the key as a transcription-only credential with no default voice", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const select = vi.spyOn(db, "selectVoicePreference");
    const { deps, tx } = depsFor(ENABLED);
    const saved = await persistLiveTranscriptionCredential(deps, actor, { provider: "gemini", plaintext: KEY });
    expect(saved).toEqual({
      id: "cred-1",
      provider: "gemini",
      hasKey: true,
      isDefault: false,
      voiceId: "",
      speechModel: "",
      transcribe: true,
      endpoint: "",
      ttsModel: "",
      sttModel: "",
    });
    expect(tx.userVoiceCredential.create).toHaveBeenCalledWith({
      data: { userId: "user-1", provider: "gemini", secretId: "secret-1" },
    });
    expect(select).not.toHaveBeenCalled();
    expect(JSON.stringify(saved)).not.toContain(KEY);
  });

  it("does not store a key Google rejects", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    const { deps } = depsFor(ENABLED);
    await expect(
      persistLiveTranscriptionCredential(deps, actor, { provider: "gemini", plaintext: KEY }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(deps.secrets.put).not.toHaveBeenCalled();
  });
});

type FakeUpstream = {
  handlers: LiveTranscriptionHandlers;
  audio: Uint8Array[];
  ended: number;
  closed: number;
};

function relayHarness(options: { isEcho?: (text: string) => boolean } = {}) {
  vi.useFakeTimers();
  const sent: LiveServerMessage[] = [];
  const closes: number[] = [];
  const outcomes: Array<{ outcome: string; durationMs: number; turns: number }> = [];
  const upstream = {} as FakeUpstream;
  const relay = new LiveTranscriptionRelay({
    open: (handlers) => {
      Object.assign(upstream, { handlers, audio: [], ended: 0, closed: 0 });
      const session: LiveTranscriptionSession = {
        sendAudio: (pcm) => void upstream.audio.push(pcm),
        end: () => void (upstream.ended += 1),
        close: () => void (upstream.closed += 1),
      };
      return session;
    },
    send: (message) => void sent.push(message),
    close: (code) => void closes.push(code),
    now: () => Date.now(),
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    onClosed: (outcome) => void outcomes.push(outcome),
    ...options,
  });
  return { relay, sent, closes, outcomes, upstream };
}

const frame = (bytes = 3200) => new ArrayBuffer(bytes);

describe("LiveTranscriptionRelay", () => {
  afterEach(() => vi.useRealTimers());

  it("sends ready only after the provider is ready and refuses audio before", () => {
    const h = relayHarness();
    h.relay.clientMessage(frame());
    expect(h.sent).toEqual([{ type: "error", code: "protocol" }]);
    expect(h.closes).toEqual([LIVE_CLOSE.protocol]);
    expect(h.upstream.audio).toEqual([]);
  });

  it("relays audio and one partial/final per end", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    expect(h.sent[0]).toEqual({ type: "ready", v: 1, maxSessionMs: LIVE_LIMITS.maxSessionMs });
    h.relay.clientMessage(frame());
    expect(h.upstream.audio).toHaveLength(1);
    h.upstream.handlers.onPartial("hello");
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    expect(h.upstream.ended).toBe(1);
    h.upstream.handlers.onFinal("hello world", "en");
    expect(h.sent.slice(1)).toEqual([
      { type: "partial", turn: 1, text: "hello" },
      { type: "final", turn: 1, text: "hello world", language: "en" },
    ]);
  });

  it("ignores a second end and audio after end", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    h.relay.clientMessage(frame());
    expect(h.upstream.ended).toBe(1);
    expect(h.upstream.audio).toEqual([]);
  });

  it("throttles partials to one per 100 ms and keeps the newest", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.upstream.handlers.onPartial("a");
    h.upstream.handlers.onPartial("ab");
    h.upstream.handlers.onPartial("abc");
    expect(h.sent.filter((m) => m.type === "partial")).toEqual([{ type: "partial", turn: 1, text: "a" }]);
    vi.advanceTimersByTime(100);
    expect(h.sent.filter((m) => m.type === "partial")).toEqual([
      { type: "partial", turn: 1, text: "a" },
      { type: "partial", turn: 1, text: "abc" },
    ]);
  });

  it("replaces a vocabulary echo with an empty final", () => {
    const h = relayHarness({ isEcho: (text) => text === "Ada, Mycellios" });
    h.upstream.handlers.onReady();
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    h.upstream.handlers.onFinal("Ada, Mycellios");
    expect(h.sent.at(-1)).toEqual({ type: "final", turn: 1, text: "" });
  });

  it("truncates long text", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    h.upstream.handlers.onFinal("x".repeat(5000));
    expect((h.sent.at(-1) as { text: string }).text).toHaveLength(LIVE_LIMITS.maxTextChars);
  });

  it.each([
    ["an oversized frame", frame(LIVE_LIMITS.maxFrameBytes + 2), "frame_too_large", LIVE_CLOSE.frameTooLarge],
    ["an odd frame", frame(3), "protocol", LIVE_CLOSE.protocol],
    ["a tiny frame", frame(0), "protocol", LIVE_CLOSE.protocol],
    ["an unknown text frame", JSON.stringify({ type: "audio" }), "protocol", LIVE_CLOSE.protocol],
    ["extra keys", JSON.stringify({ type: "end", x: 1 }), "protocol", LIVE_CLOSE.protocol],
    ["bad JSON", "{nope", "protocol", LIVE_CLOSE.protocol],
    ["a long text frame", JSON.stringify({ type: "end", pad: "x".repeat(300) }), "protocol", LIVE_CLOSE.protocol],
  ])("closes on %s", (_name, data, code, close) => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.relay.clientMessage(data as string | ArrayBuffer);
    expect(h.sent.at(-1)).toEqual({ type: "error", code });
    expect(h.closes).toEqual([close]);
    expect(h.upstream.closed).toBe(1);
  });

  it("limits text frames to five per second", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    for (let i = 0; i < 6; i += 1) h.relay.clientMessage(JSON.stringify({ type: "end" }));
    expect(h.closes).toEqual([LIVE_CLOSE.protocol]);
  });

  it("enforces the audio token bucket", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    // Capacity 384000 B: 120 frames of 3200 B pass at once, the next exceeds the bucket.
    for (let i = 0; i < 120; i += 1) h.relay.clientMessage(frame());
    expect(h.closes).toEqual([]);
    h.relay.clientMessage(frame());
    expect(h.sent.at(-1)).toEqual({ type: "error", code: "rate_exceeded" });
    expect(h.closes).toEqual([LIVE_CLOSE.rate]);
  });

  it("refills the bucket over time", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    for (let i = 0; i < 120; i += 1) h.relay.clientMessage(frame());
    vi.advanceTimersByTime(1_000);
    for (let i = 0; i < 10; i += 1) h.relay.clientMessage(frame());
    expect(h.closes).toEqual([]);
  });

  it("closes an idle connection after 15 s and keeps a busy one open", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    vi.advanceTimersByTime(10_000);
    h.relay.clientMessage(frame());
    vi.advanceTimersByTime(10_000);
    expect(h.closes).toEqual([]);
    vi.advanceTimersByTime(5_000);
    expect(h.sent.at(-1)).toEqual({ type: "error", code: "idle" });
    expect(h.closes).toEqual([LIVE_CLOSE.idle]);
  });

  it("sends keepalives and ends the session at 570 s", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    // Audio keeps the connection from idling out while keepalives and the cap are timed.
    for (let t = 0; t < 25_000; t += 5_000) {
      vi.advanceTimersByTime(5_000);
      h.relay.clientMessage(frame(2));
    }
    expect(h.sent.filter((m) => m.type === "keepalive")).toHaveLength(1);
    for (let t = 25_000; t < 570_000; t += 5_000) {
      vi.advanceTimersByTime(5_000);
      h.relay.clientMessage(frame(2));
    }
    expect(h.sent.at(-1)).toEqual({ type: "error", code: "session_limit" });
    expect(h.closes).toEqual([LIVE_CLOSE.sessionLimit]);
  });

  it("maps a provider failure to an error then the 4502 close", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.upstream.handlers.onClose("key_rejected");
    expect(h.sent.at(-1)).toEqual({ type: "error", code: "key_rejected" });
    expect(h.closes).toEqual([LIVE_CLOSE.upstream]);
    expect(h.outcomes[0]).toMatchObject({ outcome: "key_rejected", turns: 0 });
  });

  it("maps a provider session limit to close 4000", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.upstream.handlers.onClose("session_limit");
    expect(h.closes).toEqual([LIVE_CLOSE.sessionLimit]);
  });

  it("shuts down with 1012 and a server_restart error", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.relay.shutdown(1012);
    expect(h.sent.at(-1)).toEqual({ type: "error", code: "server_restart" });
    expect(h.closes).toEqual([1012]);
    h.relay.shutdown(1012);
    expect(h.closes).toEqual([1012]);
  });

  it("re-arms the idle timer when end is accepted so finalization is not cut off by 4408", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    vi.advanceTimersByTime(LIVE_LIMITS.idleMs - 500);
    h.relay.clientMessage(JSON.stringify({ type: "end" }));
    vi.advanceTimersByTime(1_000);
    expect(h.closes).toEqual([]);
    expect(h.sent.at(-1)).not.toEqual({ type: "error", code: "idle" });
    h.upstream.handlers.onFinal("done", "en");
    expect(h.sent.at(-1)).toMatchObject({ type: "final", text: "done" });
  });

  it("releases everything when the browser leaves and reports the outcome once", () => {
    const h = relayHarness();
    h.upstream.handlers.onReady();
    h.relay.clientClosed();
    h.relay.clientClosed();
    expect(h.upstream.closed).toBe(1);
    expect(h.outcomes).toHaveLength(1);
    expect(h.outcomes[0]!.outcome).toBe("client_closed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("mountLiveTranscriptionRoutes", () => {
  afterEach(() => vi.restoreAllMocks());

  function setup(overrides: { actor?: Actor | null; bot?: unknown; credential?: boolean; env?: VoiceDeps["env"] } = {}) {
    const bot = overrides.bot === undefined ? { id: "bot_1" } : overrides.bot;
    const prisma = {
      bot: { findFirst: vi.fn().mockResolvedValue(bot), findMany: vi.fn().mockResolvedValue([]) },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "c" }) },
      userVoiceCredential: { findFirst: vi.fn().mockResolvedValue({ id: "c1" }) },
    };
    vi.spyOn(db, "findVoiceCredential").mockResolvedValue(
      (overrides.credential === false ? null : { id: "c1", secretId: "secret-1", provider: "gemini" }) as never,
    );
    const secrets = { load: vi.fn().mockResolvedValue(KEY), put: vi.fn() };
    const deps = { prisma, secrets, env: overrides.env ?? ENABLED, trustedOrigin: trusted } as unknown as Parameters<
      typeof mountLiveTranscriptionRoutes
    >[1];
    const app = new Hono();
    const authenticate = vi.fn(async () => (overrides.actor === undefined ? actor : overrides.actor));
    const live = mountLiveTranscriptionRoutes(app, deps, authenticate);
    return { app, live, prisma, authenticate };
  }

  const upgrade = (app: Hono, extra: Record<string, string> = {}) =>
    app.request("https://app.example/api/voice/live-transcription?v=1&space=space-1&bot=bot_1", {
      headers: { upgrade: "websocket", connection: "Upgrade", origin: "https://app.example", ...extra },
    });

  it("reports status, 401 signed out, and stays mounted with the flag off", async () => {
    const on = setup();
    const res = await on.app.request("https://app.example/api/voice/live-transcription/status");
    expect(await res.json()).toEqual({ enabled: true, provider: "gemini", connected: true });
    const out = setup({ actor: null });
    expect((await out.app.request("https://app.example/api/voice/live-transcription/status")).status).toBe(401);
    const off = setup({ env: {} });
    const body = await (await off.app.request("https://app.example/api/voice/live-transcription/status")).json();
    expect(body).toEqual({ enabled: false, provider: null, connected: false });
    // No socket route with the flag off.
    expect((await upgrade(off.app)).status).toBe(404);
  });

  it("never lets the status response be cached", async () => {
    const res = await setup().app.request("https://app.example/api/voice/live-transcription/status");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses before authentication when the request itself is wrong", async () => {
    const t = setup();
    expect((await upgrade(t.app, { origin: "https://evil.example" })).status).toBe(403);
    expect((await t.app.request("https://app.example/api/voice/live-transcription?v=1&bot=bot_1")).status).toBe(426);
    expect(t.authenticate).not.toHaveBeenCalled();
  });

  it("answers 401, 404 and 409 with plain statuses", async () => {
    expect((await upgrade(setup({ actor: null }).app)).status).toBe(401);
    const other = setup({ bot: null });
    expect((await upgrade(other.app)).status).toBe(404);
    expect(other.prisma.bot.findFirst.mock.calls[0]![0].where).toMatchObject({
      id: "bot_1",
      userId: "user-1",
      spaceId: "space-1",
      archivedAt: null,
    });
    expect((await upgrade(setup({ credential: false }).app)).status).toBe(409);
  });
});

describe("live transcription over a real socket", () => {
  let server: ReturnType<typeof serve> | undefined;
  beforeEach(() => {
    vi.spyOn(db, "findVoiceCredential").mockResolvedValue({ id: "c1", secretId: "secret-1", provider: "gemini" } as never);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function boot(connectionLimit?: number) {
    const sink = createTestSink();
    installLogger(createLogger({ service: "api", sinks: [sink] }));
    const opened: Array<{ input: { apiKey: string; model: string; vocabulary: string[] }; session: { audio: number; ended: number } }> = [];
    const createProvider = (() => ({
      describe: () => ({}),
      verify: async () => ({ ok: true }),
      open: (input: { apiKey: string; model: string; vocabulary: string[] }, handlers: LiveTranscriptionHandlers) => {
        const record = { input, session: { audio: 0, ended: 0 } };
        opened.push(record);
        queueMicrotask(() => handlers.onReady());
        return {
          sendAudio: () => {
            record.session.audio += 1;
            if (record.session.audio === 1) handlers.onPartial("hello");
          },
          end: () => {
            record.session.ended += 1;
            handlers.onFinal("hello there", "en");
          },
          close: () => undefined,
        };
      },
    })) as unknown as typeof adapters.createLiveTranscriptionProvider;
    const prisma = {
      bot: { findFirst: vi.fn().mockResolvedValue({ id: "bot_1" }), findMany: vi.fn().mockResolvedValue([]) },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "c" }) },
    };
    const secrets = { load: vi.fn().mockResolvedValue(KEY), put: vi.fn() };
    const app = new Hono();
    const live = mountLiveTranscriptionRoutes(
      app,
      { prisma, secrets, env: ENABLED, trustedOrigin: trusted, createProvider } as never,
      async () => actor,
    );
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", websocket: { server: createNoServerWebSocketServer() } });
    await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    return { port, opened, live, sink, connectionLimit };
  }

  it("goes ready -> partial -> end -> final and logs codes only", async () => {
    const { port, opened, sink } = await boot();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/live-transcription?v=1&space=space-1&bot=bot_1`, {
      headers: { origin: "https://app.example" },
    } as never);
    ws.binaryType = "arraybuffer";
    const messages: LiveServerMessage[] = [];
    ws.addEventListener("message", (event) => messages.push(JSON.parse(String(event.data)) as LiveServerMessage));
    await once(ws, "open");
    await vi.waitFor(() => expect(messages[0]).toMatchObject({ type: "ready", v: 1 }));
    ws.send(new Uint8Array(3200));
    await vi.waitFor(() => expect(messages.some((m) => m.type === "partial")).toBe(true));
    ws.send(JSON.stringify({ type: "end" }));
    await vi.waitFor(() => expect(messages.some((m) => m.type === "final")).toBe(true));
    expect(messages.find((m) => m.type === "partial")).toEqual({ type: "partial", turn: 1, text: "hello" });
    expect(messages.find((m) => m.type === "final")).toEqual({ type: "final", turn: 1, text: "hello there", language: "en" });
    expect(opened[0]!.input.apiKey).toBe(KEY);
    ws.close();
    await vi.waitFor(() => expect(JSON.stringify(sink.events)).toContain("voice.live_transcription.closed"));
    const logged = JSON.stringify(sink.events);
    for (const secret of [KEY, "hello there", "generativelanguage"]) expect(logged).not.toContain(secret);
    installLogger(createLogger({ service: "api", level: "off", sinks: [] }));
  });

  it("rejects an untrusted Origin during the real handshake", async () => {
    const { port } = await boot();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/live-transcription?v=1&space=space-1&bot=bot_1`, {
      headers: { origin: "https://evil.example" },
    } as never);
    const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
    ws.addEventListener("error", () => undefined);
    await closed;
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });
});

describe("live transcription slot and relay hygiene over a real socket", () => {
  let server: ReturnType<typeof serve> | undefined;
  beforeEach(() => {
    vi.spyOn(db, "findVoiceCredential").mockResolvedValue({ id: "c1", secretId: "secret-1", provider: "gemini" } as never);
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    server?.closeAllConnections?.();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function boot(options: { open?: LiveTranscriptionProviderOpen; slowFirstHints?: boolean } = {}) {
    let releaseHints: (() => void) | undefined;
    let slow = options.slowFirstHints === true;
    let opened = 0;
    const createProvider = (() => ({
      describe: () => ({}),
      verify: async () => ({ ok: true }),
      open:
        options.open ??
        ((_input: unknown, handlers: LiveTranscriptionHandlers) => {
          opened += 1;
          queueMicrotask(() => handlers.onReady());
          return { sendAudio() {}, end() {}, close() {} };
        }),
    })) as unknown as typeof adapters.createLiveTranscriptionProvider;
    const prisma = {
      bot: {
        findFirst: vi.fn().mockResolvedValue({ id: "bot_1" }),
        findMany: vi.fn(async () => {
          if (slow) {
            slow = false;
            await new Promise<void>((resolve) => (releaseHints = resolve));
          }
          return [];
        }),
      },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "c" }) },
    };
    const secrets = { load: vi.fn().mockResolvedValue(KEY), put: vi.fn() };
    const app = new Hono();
    app.onError((error, c) => c.text(String(error), 500));
    const live = mountLiveTranscriptionRoutes(
      app,
      { prisma, secrets, env: ENABLED, trustedOrigin: trusted, createProvider } as never,
      async () => actor,
    );
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", websocket: { server: createNoServerWebSocketServer() } });
    await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const url = `ws://127.0.0.1:${port}/api/voice/live-transcription?v=1&space=space-1&bot=bot_1`;
    const openSocket = () => new WebSocket(url, { headers: { origin: "https://app.example" } } as never);
    return {
      app,
      port,
      live,
      openSocket,
      opened: () => opened,
      hintsPending: () => releaseHints !== undefined,
      releaseHints: () => releaseHints?.(),
    };
  }

  it("answers a plain GET that is not a real upgrade without holding a concurrency slot", async () => {
    const t = await boot();
    const plainGet = () =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${t.port}/api/voice/live-transcription?v=1&space=space-1&bot=bot_1`,
          { headers: { Upgrade: "websocket", Origin: "https://app.example" } },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        req.on("error", reject);
        req.end();
      });
    expect([await plainGet(), await plainGet(), await plainGet()]).toEqual([426, 426, 426]);
    const ws = t.openSocket();
    await once(ws, "open");
    ws.close();
  });

  it("does not leak a slot when the upgrade itself cannot happen", async () => {
    const t = await boot();
    // No socket behind the request (as when a proxy strips the upgrade): the handler must
    // fail without keeping the slot it reserved.
    const request = () =>
      Promise.resolve(
        t.app.request("http://127.0.0.1/api/voice/live-transcription?v=1&space=space-1&bot=bot_1", {
          headers: { upgrade: "websocket", connection: "Upgrade", origin: "https://app.example" },
        }),
      ).then((res) => res.status);
    const statuses = [await request(), await request(), await request(), await request()];
    expect(statuses).not.toContain(429);
    const ws = t.openSocket();
    await once(ws, "open");
    ws.close();
  });

  it("does not keep a relay whose provider failed synchronously", async () => {
    const shutdown = vi.spyOn(LiveTranscriptionRelay.prototype, "shutdown");
    const t = await boot({
      open: () => {
        throw new Error("sync provider failure");
      },
    });
    for (let i = 0; i < 3; i += 1) {
      const ws = t.openSocket();
      await once(ws, "close");
    }
    t.live.closeAll(1012);
    expect(shutdown).not.toHaveBeenCalled();
    // Each failed attempt gave its slot back: a fourth is not refused with 429.
    const ws = t.openSocket();
    const outcome = await Promise.race([
      once(ws, "close").then(() => "closed"),
      once(ws, "unexpected-response").then(() => "refused"),
    ]);
    expect(outcome).toBe("closed");
  });

  it("does not open an upstream for a socket whose slot already timed out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const until = async (condition: () => boolean) => {
      const stopAt = Date.now() + 5_000;
      while (!condition()) {
        if (Date.now() > stopAt) throw new Error("condition not reached");
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    const t = await boot({ slowFirstHints: true });
    const ws1 = t.openSocket();
    ws1.addEventListener("error", () => undefined);
    await until(t.hintsPending);
    // The first request stalls past the upgrade window, so its slot is given back.
    await vi.advanceTimersByTimeAsync(15_001);
    t.releaseHints();
    const sockets = [t.openSocket(), t.openSocket()];
    for (const socket of sockets) socket.addEventListener("error", () => undefined);
    await until(() => [ws1, ...sockets].every((socket) => socket.readyState !== WebSocket.CONNECTING));
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The per-user cap is two: never three upstream sessions at once.
    expect(t.opened()).toBeLessThanOrEqual(LIVE_LIMITS.maxConcurrentPerUser);
    for (const socket of [ws1, ...sockets]) socket.close();
    t.live.closeAll(1000);
  });
});

type LiveTranscriptionProviderOpen = (
  input: unknown,
  handlers: LiveTranscriptionHandlers,
) => LiveTranscriptionSession;
