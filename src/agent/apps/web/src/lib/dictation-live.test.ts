import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readiness = vi.hoisted(() => ({
  microphoneDeliversSignal: vi.fn(async (): Promise<boolean | undefined> => undefined),
  transcriptionProblem: vi.fn(async () => null),
}));
vi.mock("./dictation-readiness", () => ({
  MICROPHONE_SILENT: "silent",
  microphoneDeliversSignal: readiness.microphoneDeliversSignal,
  transcriptionProblem: readiness.transcriptionProblem,
}));
vi.mock("./rpc.js", () => ({
  selectedSpaceId: () => "space-1",
  withSpaceHeaders: (headers: Record<string, string>, spaceId: string | null) =>
    spaceId ? { ...headers, "x-space-id": spaceId } : headers,
}));

import { Dictation } from "./dictation.js";
import {
  blockLiveTranscription,
  forgetLiveTranscriptionStatus,
  LIVE_TRANSCRIPTION_STOPPED,
  liveTranscriptionReady,
  primeLiveTranscription,
} from "./live-transcription";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  closedWith: number | undefined;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
  }
  ready() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
    this.say({ type: "ready", v: 1, maxSessionMs: 570000 });
  }
  say(body: unknown) {
    this.onmessage?.({ data: JSON.stringify(body) } as MessageEvent);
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

class FakeWorkletNode {
  static all: FakeWorkletNode[] = [];
  port: { onmessage: ((event: { data: unknown }) => void) | null; closed: boolean; close: () => void } = {
    onmessage: null,
    closed: false,
    close() {
      this.closed = true;
    },
  };
  disconnected = false;
  constructor(readonly context: unknown, readonly name: string, readonly options: unknown) {
    FakeWorkletNode.all.push(this);
  }
  disconnect() {
    this.disconnected = true;
  }
  pcm(bytes = 3200) {
    this.port.onmessage?.({ data: new ArrayBuffer(bytes) });
  }
}

class FakeRecorder {
  static all: FakeRecorder[] = [];
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeRecorder.all.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["clip"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

const level = { current: 0.6 };
const mediaSources: Array<{ connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; connectedTo: unknown[] }> = [];
const addModule = vi.fn(async (_url: string) => undefined);
const track = { stop: vi.fn(), readyState: "live", enabled: true, muted: false };
const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));

class FakeContext {
  state = "running";
  audioWorklet = { addModule };
  createMediaStreamSource() {
    const source = { connect: vi.fn(), disconnect: vi.fn(), connectedTo: [] as unknown[] };
    source.connect.mockImplementation((destination: unknown) => void source.connectedTo.push(destination));
    mediaSources.push(source);
    return source;
  }
  createAnalyser() {
    return {
      fftSize: 2048,
      getByteTimeDomainData(data: Uint8Array) {
        data.fill(Math.round(128 + level.current * 127));
      },
    };
  }
  close() {
    return Promise.resolve();
  }
  resume() {
    return Promise.resolve();
  }
}

function stubBrowser(options: { preferences?: unknown; android?: boolean; transcribeText?: string } = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/voice/live-transcription/status")) {
      return Response.json({ enabled: true, provider: "gemini", connected: true });
    }
    if (url.endsWith("/api/voice/transcribe")) return Response.json({ text: options.transcribeText ?? "from the clip" });
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia }, language: "en-US" });
  vi.stubGlobal("window", {
    location: { protocol: "https:", host: "app.test" },
    ...(options.android ? { MycelliosNative: { postMessage: () => undefined } } : {}),
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "mycellios.general.v1" && options.preferences ? JSON.stringify(options.preferences) : null),
    setItem: () => undefined,
  });
  return fetchMock;
}

async function primed() {
  primeLiveTranscription("space-1");
  await vi.waitFor(() => expect(liveTranscriptionReady("space-1")).toBe(true));
}

const transcribeCalls = (fetchMock: ReturnType<typeof stubBrowser>) =>
  (fetchMock.mock.calls as unknown as [RequestInfo | URL, RequestInit | undefined][]).filter(([input]) =>
    String(input).endsWith("/api/voice/transcribe"),
  );

/** Speech, then enough silence for the 240 ms endpoint to end the utterance. */
async function speakAndPause() {
  level.current = 0.6;
  await vi.advanceTimersByTimeAsync(400);
  level.current = 0;
  await vi.advanceTimersByTimeAsync(400);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  FakeSocket.all = [];
  FakeWorkletNode.all = [];
  FakeRecorder.all = [];
  mediaSources.length = 0;
  level.current = 0.6;
  addModule.mockClear().mockResolvedValue(undefined);
  getUserMedia.mockClear();
  track.stop.mockClear();
  readiness.microphoneDeliversSignal.mockClear();
  readiness.transcriptionProblem.mockClear();
  forgetLiveTranscriptionStatus();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function startLive(
  dictation: Dictation,
  onFinal: (text: string) => void,
  extra: { transcribe?: boolean } = {},
) {
  await dictation.listen({
    mode: "endpoint",
    botId: "bot-1",
    spaceId: "space-1",
    endpointMs: 240,
    transcribe: extra.transcribe ?? true,
    liveTranscription: true,
    onFinal,
  });
  await vi.advanceTimersByTimeAsync(0);
}

describe("Dictation live transcription", () => {
  it("streams PCM, shows partials as the transcript and delivers only the final text", async () => {
    const fetchMock = stubBrowser();
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);

    expect(FakeSocket.all).toHaveLength(1);
    const socket = FakeSocket.all[0]!;
    expect(socket.url).toBe("wss://app.test/api/voice/live-transcription?v=1&bot=bot-1&space=space-1");
    expect(addModule).toHaveBeenCalledWith("/audio/pcm16-capture-v1.js");
    const node = FakeWorkletNode.all[0]!;
    expect(node.name).toBe("pcm16-capture");
    expect(node.options).toMatchObject({ numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });

    node.pcm();
    socket.ready();
    expect(socket.frames).toHaveLength(1);
    socket.say({ type: "partial", turn: 0, text: "hola" });
    expect(dictation.state).toMatchObject({ status: "listening", transcript: "hola" });
    socket.say({ type: "partial", turn: 0, text: "hola mundo" });
    expect(dictation.state.transcript).toBe("hola mundo");
    expect(onFinal).not.toHaveBeenCalled();

    await speakAndPause();
    // The utterance ended: one end frame, a transcribing state and still no text delivered.
    expect(socket.texts).toEqual([{ type: "end" }]);
    expect(dictation.state.status).toBe("transcribing");
    expect(onFinal).not.toHaveBeenCalled();
    expect(node.disconnected).toBe(true);

    socket.say({ type: "final", turn: 0, text: "hola mundo, ¿qué tal?", language: "es" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onFinal).toHaveBeenCalledExactlyOnceWith("hola mundo, ¿qué tal?");
    expect(transcribeCalls(fetchMock)).toHaveLength(0);
    expect(socket.closedWith).toBe(1000);
  });

  it("keeps a live noise-suppressed input open until the caller starts speaking", async () => {
    stubBrowser();
    await primed();
    level.current = 0;
    readiness.microphoneDeliversSignal.mockResolvedValueOnce(false);
    const dictation = new Dictation();
    const onFinal = vi.fn();
    await startLive(dictation, onFinal);
    expect(dictation.state).toMatchObject({ status: "listening", silentInput: true });
    level.current = 0.6;
    await vi.advanceTimersByTimeAsync(120);
    expect(dictation.state.silentInput).toBe(false);
    expect(onFinal).not.toHaveBeenCalled();
    dictation.stop();
  });

  it("only checks the microphone in live mode, never the default voice provider", async () => {
    stubBrowser();
    await primed();
    const dictation = new Dictation();
    await startLive(dictation, vi.fn());
    expect(readiness.microphoneDeliversSignal).toHaveBeenCalledWith(expect.anything(), 15_000);
    expect(readiness.transcriptionProblem).not.toHaveBeenCalled();
    dictation.stop("cancel");
  });

  it("falls back to the recorded clip on a mid-utterance failure without prepending the partial", async () => {
    const fetchMock = stubBrowser({ transcribeText: "the whole sentence" });
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal, { transcribe: true });
    const socket = FakeSocket.all[0]!;
    socket.ready();
    socket.say({ type: "partial", turn: 0, text: "the whole" });
    expect(dictation.state.transcript).toBe("the whole");

    socket.say({ type: "error", code: "upstream_closed" });
    socket.serverClose(4502);
    // The stale partial is gone from the caption and the recording goes on.
    expect(dictation.state.transcript).toBe("");
    expect(FakeRecorder.all[0]!.state).toBe("recording");

    await speakAndPause();
    await vi.waitFor(() => expect(onFinal).toHaveBeenCalled());
    expect(onFinal).toHaveBeenCalledExactlyOnceWith("the whole sentence");
    const [, init] = transcribeCalls(fetchMock)[0]!;
    expect(JSON.parse(init?.body as string)).toMatchObject({ mimeType: "audio/webm" });
    expect(socket.texts).toEqual([]);
    // The failure blocks live transcription for a while.
    expect(liveTranscriptionReady("space-1")).toBe(false);
  });

  it("falls back when the final never arrives (timeout)", async () => {
    const fetchMock = stubBrowser({ transcribeText: "recovered" });
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    FakeSocket.all[0]!.ready();
    FakeSocket.all[0]!.say({ type: "partial", turn: 0, text: "stuck" });
    await speakAndPause();
    expect(dictation.state.status).toBe("transcribing");
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(onFinal).toHaveBeenCalledExactlyOnceWith("recovered"));
    expect(transcribeCalls(fetchMock)).toHaveLength(1);
  });

  it("without a transcription provider, a failure shows the error, blocks live and the next listen takes the ordinary path", async () => {
    stubBrowser();
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal, { transcribe: false });
    const socket = FakeSocket.all[0]!;
    socket.ready();
    socket.say({ type: "partial", turn: 0, text: "half a sentence" });
    socket.say({ type: "error", code: "key_rejected" });
    socket.serverClose(4502);

    await speakAndPause();
    expect(onFinal).not.toHaveBeenCalled();
    expect(dictation.state).toMatchObject({ status: "idle", error: LIVE_TRANSCRIPTION_STOPPED });
    expect(liveTranscriptionReady("space-1")).toBe(false);

    await startLive(dictation, onFinal, { transcribe: false });
    expect(FakeSocket.all).toHaveLength(1);
    dictation.stop("cancel");
  });

  it("relistens when the final is empty and nothing was heard", async () => {
    const fetchMock = stubBrowser();
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    const first = FakeSocket.all[0]!;
    first.ready();
    await speakAndPause();
    first.say({ type: "final", turn: 0, text: "" });
    await vi.advanceTimersByTimeAsync(0);

    expect(onFinal).not.toHaveBeenCalled();
    expect(transcribeCalls(fetchMock)).toHaveLength(0);
    expect(FakeRecorder.all).toHaveLength(2);
    expect(FakeSocket.all).toHaveLength(2);
    expect(dictation.state).toMatchObject({ status: "listening", transcript: "" });
    dictation.stop("cancel");
  });

  it("falls back to the clip when the final is empty after a partial was heard", async () => {
    const fetchMock = stubBrowser({ transcribeText: "from the clip" });
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    const socket = FakeSocket.all[0]!;
    socket.ready();
    socket.say({ type: "partial", turn: 0, text: "something" });
    await speakAndPause();
    socket.say({ type: "final", turn: 0, text: "" });
    await vi.waitFor(() => expect(onFinal).toHaveBeenCalledExactlyOnceWith("from the clip"));
    expect(transcribeCalls(fetchMock)).toHaveLength(1);
  });

  it("requests a fresh turn after a dropped upload without resending the clip", async () => {
    const fetchMock = stubBrowser();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const dictation = new Dictation();
    const onFinal = vi.fn();
    await dictation.listen({ mode: "endpoint", endpointMs: 240, transcribe: true, preferServer: true, onFinal });
    await speakAndPause();
    await vi.waitFor(() => expect(dictation.state.error).toBe("Could not turn that recording into text. Record again."));
    expect(onFinal).not.toHaveBeenCalled();
    expect(transcribeCalls(fetchMock)).toHaveLength(1);
    dictation.stop();
  });

  it("blocks live transcription when the AudioWorklet cannot load and still records", async () => {
    const fetchMock = stubBrowser({ transcribeText: "plain recording" });
    await primed();
    addModule.mockRejectedValue(new Error("blocked"));
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    expect(liveTranscriptionReady("space-1")).toBe(false);
    await speakAndPause();
    await vi.waitFor(() => expect(onFinal).toHaveBeenCalledExactlyOnceWith("plain recording"));
    expect(transcribeCalls(fetchMock)).toHaveLength(1);
  });

  it("a recorder error mid-utterance never delivers the live partial", async () => {
    stubBrowser();
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    const socket = FakeSocket.all[0]!;
    socket.ready();
    socket.say({ type: "partial", turn: 1, text: "yes" });
    expect(dictation.state.transcript).toBe("yes");
    FakeRecorder.all.at(-1)!.onerror?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(onFinal).not.toHaveBeenCalled();
    expect(dictation.state).toMatchObject({ status: "idle", error: "Could not record audio." });
    expect(socket.closedWith).toBe(1000);
  });

  it("releases the microphone source and the worklet port when the live audio detaches", async () => {
    stubBrowser();
    await primed();
    const dictation = new Dictation();
    await startLive(dictation, vi.fn());
    const socket = FakeSocket.all[0]!;
    socket.ready();
    const node = FakeWorkletNode.all[0]!;
    const source = mediaSources.find((candidate) => candidate.connectedTo.includes(node))!;
    expect(source).toBeDefined();
    socket.say({ type: "error", code: "upstream_closed" });
    expect(node.disconnected).toBe(true);
    expect(node.port.closed).toBe(true);
    expect(source.disconnect).toHaveBeenCalled();
    dictation.stop("cancel");
  });

  it("fails immediately, before the person speaks, when live became unavailable and there is no fallback", async () => {
    const fetchMock = stubBrowser();
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal, { transcribe: false });
    const first = FakeSocket.all[0]!;
    first.ready();
    await speakAndPause();
    blockLiveTranscription("key_rejected");
    first.say({ type: "final", turn: 1, text: "" });
    await vi.advanceTimersByTimeAsync(50);
    expect(dictation.state).toMatchObject({ status: "idle", error: LIVE_TRANSCRIPTION_STOPPED });
    expect(onFinal).not.toHaveBeenCalled();
    expect(FakeRecorder.all.filter((recorder) => recorder.state === "recording")).toHaveLength(0);
    expect(transcribeCalls(fetchMock)).toHaveLength(0);
  });

  it("relistens on the ordinary path when live became unavailable and a fallback exists", async () => {
    const fetchMock = stubBrowser({ transcribeText: "from the clip" });
    await primed();
    const onFinal = vi.fn();
    const dictation = new Dictation();
    await startLive(dictation, onFinal);
    const first = FakeSocket.all[0]!;
    first.ready();
    await speakAndPause();
    blockLiveTranscription("key_rejected");
    first.say({ type: "final", turn: 1, text: "" });
    await vi.advanceTimersByTimeAsync(50);
    expect(FakeSocket.all).toHaveLength(1);
    expect(FakeRecorder.all).toHaveLength(2);
    await speakAndPause();
    await vi.waitFor(() => expect(onFinal).toHaveBeenCalledExactlyOnceWith("from the clip"));
    expect(transcribeCalls(fetchMock)).toHaveLength(1);
  });

  it("stop('cancel') closes the socket and disconnects the worklet", async () => {
    stubBrowser();
    await primed();
    const dictation = new Dictation();
    await startLive(dictation, vi.fn());
    const socket = FakeSocket.all[0]!;
    socket.ready();
    dictation.stop("cancel");
    expect(socket.closedWith).toBe(1000);
    expect(FakeWorkletNode.all[0]!.disconnected).toBe(true);
    expect(dictation.state.status).toBe("idle");
    // A late chunk from the closed worklet goes nowhere.
    FakeWorkletNode.all[0]!.pcm();
    expect(socket.frames).toHaveLength(0);
  });

  it("does not stream for explicit local or device engines", async () => {
    for (const engine of ["local", "device"]) {
      FakeSocket.all = [];
      stubBrowser({ preferences: { dictationEngine: engine } });
      await primed();
      const dictation = new Dictation();
      await startLive(dictation, vi.fn());
      expect(FakeSocket.all).toHaveLength(0);
      dictation.stop("cancel");
      vi.unstubAllGlobals();
      forgetLiveTranscriptionStatus();
    }
  });

  it("does not stream on the Android host, in hold mode or without a Mico", async () => {
    stubBrowser({ android: true });
    await primed();
    const android = new Dictation();
    await startLive(android, vi.fn());
    expect(FakeSocket.all).toHaveLength(0);
    android.stop("cancel");
    vi.unstubAllGlobals();

    stubBrowser();
    await primed();
    const hold = new Dictation();
    await hold.listen({ mode: "hold", botId: "bot-1", spaceId: "space-1", transcribe: true, liveTranscription: true, onFinal: vi.fn() });
    expect(FakeSocket.all).toHaveLength(0);
    hold.stop("cancel");

    const noBot = new Dictation();
    await noBot.listen({ mode: "endpoint", spaceId: "space-1", transcribe: true, liveTranscription: true, onFinal: vi.fn() });
    expect(FakeSocket.all).toHaveLength(0);
    noBot.stop("cancel");
  });

  it("does not stream when the caller did not ask or the key is not connected", async () => {
    stubBrowser();
    await primed();
    const plain = new Dictation();
    await plain.listen({ mode: "endpoint", botId: "bot-1", spaceId: "space-1", transcribe: true, onFinal: vi.fn() });
    expect(FakeSocket.all).toHaveLength(0);
    plain.stop("cancel");

    forgetLiveTranscriptionStatus();
    const unprimed = new Dictation();
    await startLive(unprimed, vi.fn());
    expect(FakeSocket.all).toHaveLength(0);
    unprimed.stop("cancel");
  });
});
