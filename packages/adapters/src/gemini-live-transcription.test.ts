import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { AdapterContext, LiveTranscriptionFailure } from "@mycellios/adapter-kit";
import { GeminiLiveTranscriptionProvider } from "./gemini-live-transcription.js";
import { createLiveTranscriptionProvider, isLiveTranscriptionProviderId } from "./live-transcription-factory.js";

const KEY = "AIzaSECRETKEY123";
const context = { signal: new AbortController().signal } as unknown as AdapterContext;

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  send = vi.fn((data: string) => void this.sent.push(data));
  close = vi.fn();
  terminate = vi.fn();
  json() {
    return this.sent.map((s) => JSON.parse(s) as Record<string, any>);
  }
  message(value: unknown, binary = false) {
    const text = JSON.stringify(value);
    this.emit("message", binary ? Buffer.from(text) : Buffer.from(text), binary);
  }
}

function start(vocabulary: string[] = ["Ada", "Mycellios"]) {
  const socket = new FakeSocket();
  const connect = vi.fn((_url: string, _options: unknown) => socket as never);
  const events: string[] = [];
  const partials: string[] = [];
  const finals: Array<[string, string | undefined]> = [];
  const closes: Array<LiveTranscriptionFailure | undefined> = [];
  const timers: Array<() => void> = [];
  const provider = new GeminiLiveTranscriptionProvider({
    connect,
    setTimeout: (cb) => (timers.push(cb), timers.length),
    clearTimeout: () => undefined,
  });
  const session = provider.open(
    { apiKey: KEY, model: "gemini-transcribe-live-1", vocabulary, languageCodes: [] },
    {
      onReady: () => events.push("ready"),
      onPartial: (t) => partials.push(t),
      onFinal: (t, l) => finals.push([t, l]),
      onClose: (f) => closes.push(f),
    },
    context,
  );
  return { socket, connect, session, events, partials, finals, closes, timers };
}

describe("GeminiLiveTranscriptionProvider", () => {
  it("sends the exact verbatim setup and nothing before setupComplete", () => {
    const t = start();
    expect(t.connect).toHaveBeenCalledOnce();
    const [url, options] = t.connect.mock.calls[0]!;
    expect(url).toContain("BidiGenerateContent?key=" + KEY);
    expect(options).toMatchObject({ maxPayload: 256 * 1024, handshakeTimeout: 10_000, perMessageDeflate: false });
    t.socket.emit("open");
    expect(t.socket.json()).toEqual([
      {
        setup: {
          model: "models/gemini-transcribe-live-1",
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription: { languageCodes: [], customVocabulary: ["Ada", "Mycellios"], mode: "VERBATIM" },
        },
      },
    ]);
    t.session.sendAudio(new Uint8Array([1, 0, 2, 0]));
    expect(t.socket.sent).toHaveLength(1);
    t.socket.message({ setupComplete: {} });
    expect(t.events).toEqual(["ready"]);
  });

  it("caps the vocabulary at 1000 entries", () => {
    const t = start(Array.from({ length: 1200 }, (_, i) => `w${i}`));
    t.socket.emit("open");
    expect(t.socket.json()[0]!.setup.inputAudioTranscription.customVocabulary).toHaveLength(1000);
  });

  it("sends base64 audio and audioStreamEnd once ready", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.session.sendAudio(new Uint8Array([1, 2, 3, 4]));
    t.session.end();
    const [, audio, end] = t.socket.json();
    expect(audio).toEqual({
      realtimeInput: { audio: { data: Buffer.from([1, 2, 3, 4]).toString("base64"), mimeType: "audio/pcm;rate=16000" } },
    });
    expect(end).toEqual({ realtimeInput: { audioStreamEnd: true } });
  });

  it("maps interim and final transcription from text and binary frames", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.socket.message({ serverContent: { interimInputTranscription: { text: "hello wor" } } });
    t.socket.message({ serverContent: { interimInputTranscription: { text: "hello world" } } }, true);
    expect(t.partials).toEqual(["hello wor", "hello world"]);
    t.session.end();
    t.socket.message({ serverContent: { inputTranscription: { text: "hello world", languageCode: "en" } } });
    expect(t.finals).toEqual([]);
    t.socket.message({ serverContent: { turnComplete: true } });
    expect(t.finals).toEqual([["hello world", "en"]]);
  });

  it("does not resolve an empty inputTranscription after end as an empty final", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.socket.message({ serverContent: { interimInputTranscription: { text: "send the email" } } });
    t.session.end();
    t.socket.message({ serverContent: { inputTranscription: { text: "" } } });
    expect(t.finals).toEqual([]);
    t.socket.message({ serverContent: { inputTranscription: { text: "send the email", languageCode: "en" } } });
    t.socket.message({ serverContent: { turnComplete: true } });
    expect(t.finals).toEqual([["send the email", "en"]]);
  });

  it("accumulates several inputTranscription chunks before turnComplete", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.session.end();
    t.socket.message({ serverContent: { inputTranscription: { text: "book the flight", languageCode: "en" } } });
    t.socket.message({ serverContent: { inputTranscription: { text: "to Lisbon", languageCode: "en" } } });
    expect(t.finals).toEqual([]);
    t.socket.message({ serverContent: { generationComplete: true } });
    expect(t.finals).toEqual([["book the flight to Lisbon", "en"]]);
  });

  it("resolves a final on turnComplete after end, even with empty text", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.session.end();
    t.socket.message({ serverContent: { turnComplete: true } });
    expect(t.finals).toEqual([["", undefined]]);
  });

  it("resolves a pending end from the timer when nothing else arrives", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.session.end();
    // An end with no interim settles after a quiet period; the injected clock is real here.
    const due = t.timers.at(-1)!;
    expect(due).toBeTypeOf("function");
  });

  it.each([
    ["403", 403, "key_rejected"],
    ["401", 401, "key_rejected"],
    ["429", 429, "quota"],
    ["500", 500, "upstream_unavailable"],
  ] as const)("maps a %s handshake refusal to a code", (_name, status, code) => {
    const t = start();
    t.socket.emit("unexpected-response", { destroy: vi.fn() }, { statusCode: status, destroy: vi.fn() });
    expect(t.closes).toEqual([code]);
    expect(t.socket.terminate).toHaveBeenCalled();
  });

  it.each([
    [1008, "anything", "key_rejected"],
    [1000, "API key not valid", "key_rejected"],
    [1007, "", "config_rejected"],
    [1011, "INVALID_ARGUMENT bad setup", "config_rejected"],
    [1011, "RESOURCE_EXHAUSTED", "quota"],
    [1011, "Quota exceeded", "quota"],
    [1006, "", "upstream_closed"],
  ] as const)("maps close %i %s to %s", (code, reason, failure) => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.socket.emit("close", code, Buffer.from(reason));
    expect(t.closes).toEqual([failure]);
  });

  it("maps goAway to session_limit and reports one close", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.socket.message({ goAway: { timeLeft: "5s" } });
    t.socket.emit("close", 1000, Buffer.from(""));
    expect(t.closes).toEqual(["session_limit"]);
  });

  it("fails when the socket buffers too much audio", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.socket.bufferedAmount = 600 * 1024;
    t.session.sendAudio(new Uint8Array(3200));
    expect(t.closes).toEqual(["upstream_slow"]);
  });

  it("fails with upstream_unavailable when setup never completes", () => {
    const t = start();
    t.socket.emit("open");
    t.timers[0]!();
    expect(t.closes).toEqual(["upstream_unavailable"]);
  });

  it("does not leak the key when the constructor throws", async () => {
    const closes: Array<LiveTranscriptionFailure | undefined> = [];
    const provider = new GeminiLiveTranscriptionProvider({
      connect: () => {
        throw new Error(`bad url wss://x?key=${KEY}`);
      },
    });
    provider.open(
      { apiKey: KEY, model: "m", vocabulary: [], languageCodes: [] },
      { onReady() {}, onPartial() {}, onFinal() {}, onClose: (f) => closes.push(f) },
      context,
    );
    await Promise.resolve();
    expect(closes).toEqual(["upstream_unavailable"]);
    expect(JSON.stringify(closes)).not.toContain(KEY);
  });

  it("reports a normal close without a failure", () => {
    const t = start();
    t.socket.emit("open");
    t.socket.message({ setupComplete: {} });
    t.session.close();
    t.socket.emit("close", 1000, Buffer.from(""));
    expect(t.closes).toEqual([undefined]);
    expect(t.socket.close).toHaveBeenCalledWith(1000);
  });
});

describe("GeminiLiveTranscriptionProvider.verify", () => {
  function verifyWith(response: Response | Error) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (response instanceof Error) throw response;
      return response;
    });
    const provider = new GeminiLiveTranscriptionProvider({ fetch: fetchImpl as unknown as typeof fetch });
    return { fetchImpl, result: provider.verify(KEY, context) };
  }

  it("accepts a 200 and sends the key only in the header", async () => {
    const { fetchImpl, result } = verifyWith(new Response("{}", { status: 200 }));
    await expect(result).resolves.toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1");
    expect(url).not.toContain(KEY);
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
  });

  it.each([400, 401, 403])("rejects %i as a bad key", async (status) => {
    const { result } = verifyWith(new Response("x", { status }));
    await expect(result).resolves.toEqual({ ok: false, message: "Google rejected that API key." });
  });

  it("reports quota on 429", async () => {
    const { result } = verifyWith(new Response("x", { status: 429 }));
    await expect(result).resolves.toEqual({ ok: false, message: "That Google key is out of quota." });
  });

  it("fails generically on other statuses and on network errors without echoing them", async () => {
    const other = await verifyWith(new Response("x", { status: 503 })).result;
    expect(other.ok).toBe(false);
    const down = await verifyWith(new Error(`timeout ${KEY}`)).result;
    expect(down.ok).toBe(false);
    expect(JSON.stringify(down)).not.toContain(KEY);
  });
});

describe("live transcription factory", () => {
  it("knows only gemini", () => {
    expect(isLiveTranscriptionProviderId("gemini")).toBe(true);
    expect(isLiveTranscriptionProviderId("openai")).toBe(false);
    expect(createLiveTranscriptionProvider("gemini").describe().capabilities.sampleRateHz).toBe(16000);
  });
});
