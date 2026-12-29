// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { setGeneralPreferences } from "./general-preferences";
import { connectQwenCall, qwenCallUrl } from "./qwen-call";

afterEach(() => localStorage.clear());

it("uses the selected Qwen voice on the next call and keeps older defaults compatible", () => {
  const first = qwenCallUrl("ada", "home");
  expect(first.searchParams.has("voice")).toBe(false);
  setGeneralPreferences({ qwenVoice: "brisa" });
  const next = qwenCallUrl("ada", "home");
  expect(Object.fromEntries(next.searchParams)).toEqual({ v: "1", bot: "ada", space: "home", voice: "brisa" });
  expect(first.searchParams.has("voice")).toBe(false);
  setGeneralPreferences({ qwenVoice: "default" });
  expect(qwenCallUrl("ada").searchParams.has("voice")).toBe(false);
});

it("reattaches without opening another paid call, repeating the greeting or unmuting the mic", async () => {
  vi.useFakeTimers();
  const { sockets, track, hooks, mic } = mockAudio();
  try {
    const starting = connectQwenCall({ botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.onclose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(250);
    const first = sockets[1]!;
    first.onmessage({ data: '{"type":"ready","link":"only-this-call"}' });
    const controller = await starting;
    controller.setMuted(true);
    first.onclose({ code: 1006 });
    mic.onmessage({ data: new ArrayBuffer(1920) });
    expect(hooks.reconnecting).toHaveBeenCalledWith(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(3);
    const second = sockets[2]!;
    expect(second.url.searchParams.get("resume")).toBe("only-this-call");
    second.onmessage({ data: '{"type":"resumed"}' });
    expect(hooks.reconnecting).toHaveBeenLastCalledWith(false);
    expect(track.enabled).toBe(false);
    expect(second.send).not.toHaveBeenCalled();
    controller.setMuted(false);
    const sent = new ArrayBuffer(1920);
    mic.onmessage({ data: sent });
    expect(second.send).toHaveBeenCalledWith(sent);
    second.onclose({ code: 1006 });
    const pending = new ArrayBuffer(1920);
    mic.onmessage({ data: pending });
    await vi.advanceTimersByTimeAsync(200);
    sockets[3]!.onclose({ code: 1013 });
    await vi.advanceTimersByTimeAsync(400);
    const resumed = sockets[4]!;
    expect(resumed.url.searchParams.get("resume")).toBe("only-this-call");
    resumed.onmessage({ data: '{"type":"resumed"}' });
    expect(resumed.send).toHaveBeenCalledOnce();
    expect(resumed.send.mock.calls[0]![0]).toBe(pending);
    resumed.onmessage({ data: '{"type":"committed","id":"turn"}' });
    resumed.onmessage({ data: '{"type":"bot","text":"Roma"}' });
    resumed.onmessage({ data: '{"type":"user","id":"turn","text":"Italia"}' });
    expect(hooks.user).toHaveBeenCalledWith("Italia", true);
    resumed.onclose({ code: 4008 });
    await vi.advanceTimersByTimeAsync(12000);
    expect(sockets).toHaveLength(5);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(hooks.ended).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});


function mockAudio() {
  const track = Object.assign(new EventTarget(), { enabled: true, stop: vi.fn() });
  const sources: { onended?: () => void }[] = [];
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    send = vi.fn();
    close = vi.fn();
    onmessage!: (e: { data: string | ArrayBuffer }) => void;
    onclose!: (e: { code: number }) => void;
    constructor(public url: URL) { sockets.push(this); }
  }
  const hooks = { phase: vi.fn(), user: vi.fn(), bot: vi.fn(), ended: vi.fn(), reconnecting: vi.fn() };
  const resume = vi.fn(async () => {});
  const addModule = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    createBuffer() { return { duration: 0.04, getChannelData: () => new Float32Array(960) }; }
    createBufferSource() {
      const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: undefined };
      sources.push(source);
      return source;
    }
    audioWorklet = { addModule };
    resume = resume;
    close = close;
    createGain() { return { connect: vi.fn(), gain: { value: 1 } }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  const mic = {} as { onmessage(e: { data: ArrayBuffer }): void };
  vi.stubGlobal("AudioWorkletNode", class { port = mic; disconnect() {} });
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  return { sockets, track, hooks, mic, sources, getUserMedia, resume, addModule, close };
}

it.each(["resume", "audio worklet", "hang up"])("releases stalled audio before opening the microphone or reserving a call (%s)", async mode => {
  vi.useFakeTimers();
  const { resume, addModule, close, getUserMedia, sockets, hooks } = mockAudio();
  const abort = new AbortController();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  (mode === "audio worklet" ? addModule : resume).mockReturnValue(pending);
  try {
    const result = connectQwenCall({
      botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never, signal: abort.signal,
    }).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    if (mode === "hang up") abort.abort();
    else await vi.advanceTimersByTimeAsync(8000);
    expect(await result).toBeInstanceOf(Error);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledOnce();
    if (mode !== "audio worklet") expect(addModule).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
    expect(hooks.ended).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it("respects mute during pickup and keeps tools available through the last second of the negotiated session", async () => {
  vi.useFakeTimers();
  const { track, sockets, hooks, mic } = mockAudio();
  const get = vi.fn(async () => ({ messages: [], cursor: 0 }));
  let muted = false;
  try {
    const starting = connectQwenCall({
      botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: { threads: { get } } as never,
      muted: () => muted, greeting: false,
    });
    muted = true;
    await vi.advanceTimersByTimeAsync(9000);
    expect(track.enabled).toBe(false);
    const socket = sockets[0]!;
    socket.onmessage({ data: '{"type":"ready","maxMinutes":30,"serial":true}' });
    mic.onmessage({ data: new Int16Array(960).fill(1500).buffer });
    const controller = await starting;
    expect(new Int16Array(socket.send.mock.calls[0]![0])).toEqual(new Int16Array(960));
    controller.setMuted(false);
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1000);
    socket.onmessage({ data: '{"type":"tool","id":"last","name":"read_conversation","args":"{}"}' });
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledOnce();
    expect(socket.send).toHaveBeenLastCalledWith(expect.stringContaining('"id":"last"'));
    controller.close();
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it.each(["complete", "interrupted", "partial", "late transcript", "late onset", "gap", "manual", "prelude", "failed", "drained", "muted output", 749, 750, 15000, 15001])(
  "requires the last Qwen playback frame and full prompt before a decision (%s)", async mode => {
    vi.useFakeTimers();
    const { sockets, hooks, sources } = mockAudio();
    const text = "¿Enviar el correo a Ana?";
    const answer = vi.fn(async () => ({}));
    const get = vi.fn(async () => ({
      run: { id: "r", status: "waiting_input" },
      messages: [{ id: "ask", runId: "r", role: "bot", blocks: [{
        kind: "ask", text, approvalEffectId: "effect", status: "pending",
        actions: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }],
      }] }],
    }));
    try {
      const starting = connectQwenCall({
        botId: "mico", micoName: "Mico", callId: "call", hooks, greeting: false,
        rpc: { threads: { get, answer } } as never,
      });
      await vi.advanceTimersByTimeAsync(0);
      const emit = (event: object) => sockets[0]!.onmessage({ data: JSON.stringify(event) });
      emit({ type: "ready" });
      const controller = await starting;
      const frame = () => sockets[0]!.onmessage({ data: new ArrayBuffer(1920) });
      if (mode === "prelude" || mode === "failed") {
        frame();
        emit({ type: "bot", text: "Un momento" });
        const previous = sources.shift()!;
        if (mode === "prelude") previous.onended!();
        emit({ type: "audio_discarded" });
        if (mode === "failed") previous.onended!();
      }
      emit({ type: "tool", name: "read_conversation", id: "read", args: "{}" });
      await vi.advanceTimersByTimeAsync(0);
      if (mode === "muted output") controller.silenceOutput?.(true);
      frame();
      if (mode === "drained") {
        sources[0]!.onended!();
        await vi.advanceTimersByTimeAsync(1000);
      }
      frame();
      if (mode !== "late transcript") emit({ type: "bot", text: mode === "partial" ? "¿Enviar?" : text });
      if (mode !== "gap" && mode !== "drained") emit({ type: "audio_complete" });
      if (mode !== "drained") sources[0]!.onended!();
      if (mode !== "interrupted") sources[1]!.onended!();
      if (mode === "drained") emit({ type: "audio_complete" });
      if (mode === "manual") controller.interrupt();
      await vi.advanceTimersByTimeAsync(typeof mode === "number" ? mode : mode === "late onset" ? 200 : 1000);
      emit({ type: "listening" });
      if (mode === "late transcript") emit({ type: "bot", text });
      emit({ type: "committed", id: "reply" });
      emit({ type: "user", id: "reply", text: "Sí" });
      emit({ type: "audio_discarded" });
      emit({ type: "tool", name: "answer_request", id: "answer", args: '{"decision":"allow"}' });
      await vi.advanceTimersByTimeAsync(0);
      controller.close();
      expect(sockets[0]!.send).toHaveBeenCalledTimes(mode === "manual" ? 3 : 2);
      const accepted = ["complete", "drained", "prelude", "failed", 750, 15000].includes(mode);
      expect(answer).toHaveBeenCalledTimes(accepted ? 1 : 0);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

it("recovers the ended device on the same call while muted and releases late replacement streams", async () => {
  vi.useFakeTimers();
  const { track, hooks, getUserMedia, sockets, mic } = mockAudio();
  try {
    const starting = connectQwenCall({ botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never, greeting: false });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.onmessage({ data: '{"type":"ready","maxMinutes":30}' });
    const controller = await starting;
    expect(controller.maxMinutes).toBe(30);
    controller.setMuted(true);
    const replacement = Object.assign(new EventTarget(), { enabled: true, stop: vi.fn() });
    getUserMedia.mockResolvedValueOnce({ getTracks: () => [replacement], getAudioTracks: () => [replacement] });
    track.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(replacement.enabled).toBe(false);
    const noise = new Int16Array(960).fill(3200);
    mic.onmessage({ data: noise.buffer });
    expect(sockets[0]!.send).toHaveBeenCalledOnce();
    expect(new Int16Array(sockets[0]!.send.mock.calls[0]![0])).toEqual(new Int16Array(960));
    let release!: () => void;
    const late = Object.assign(new EventTarget(), { enabled: true, stop: vi.fn() });
    getUserMedia.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ getTracks: () => [late], getAudioTracks: () => [late] });
    }));
    replacement.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(8000);
    expect(hooks.ended).toHaveBeenCalledExactlyOnceWith("microphone");
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(late.stop).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it("finishes a tool once across a socket gap and acknowledges playback only after physical queue drain", async () => {
  vi.useFakeTimers();
  const { sockets, hooks, sources } = mockAudio();
  let release!: () => void;
  const get = vi.fn(() => new Promise<null>(resolve => { release = () => resolve(null); }));
  try {
    const starting = connectQwenCall({
      botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: { threads: { get } } as never, greeting: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0]!;
    first.onmessage({ data: '{"type":"ready","link":"same","serial":true}' });
    const controller = await starting;
    first.onmessage({ data: '{"type":"tool","id":"one","name":"read_conversation","args":"{}"}' });
    first.onclose({ code: 1006 });
    release();
    await vi.advanceTimersByTimeAsync(200);
    const second = sockets[1]!;
    second.onmessage({ data: '{"type":"resumed"}' });
    const sent = second.send.mock.calls.map(([msg]) => JSON.parse(msg));
    expect(sent.filter(x => x.type === "result")).toEqual([expect.objectContaining({ id: "one", seq: 1 })]);
    second.onmessage({ data: '{"type":"ack","seq":1}' });
    second.onmessage({ data: new ArrayBuffer(1920) });
    second.onmessage({ data: '{"type":"playback_boundary","token":4}' });
    expect(second.send).not.toHaveBeenCalledWith('{"type":"played","token":4}');
    sources[0]!.onended!();
    expect(second.send).toHaveBeenCalledWith('{"type":"played","token":4}');
    second.onmessage({ data: "invalid" });
    expect(hooks.ended).toHaveBeenCalledExactlyOnceWith("lost");
    expect(get).toHaveBeenCalledOnce();
    controller.close();
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it("waits out the stale peer idle deadline and reports only running tools on resume", async () => {
  vi.useFakeTimers();
  const { sockets, hooks } = mockAudio();
  try {
    const get = vi.fn(() => new Promise<null>(() => {}));
    const starting = connectQwenCall({
      botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: { threads: { get } } as never, greeting: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0]!;
    first.onmessage({ data: '{"type":"ready","serial":true,"link":"live","heartbeat":true}' });
    const controller = await starting;
    first.onclose({ code: 1006 });
    for (const wait of [200, 400, 800, 1600, 2000, 2000, 2000]) {
      await vi.advanceTimersByTimeAsync(wait);
      sockets.at(-1)!.onclose({ code: 1013 });
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(9);
    const second = sockets.at(-1)!;
    expect(second.url.searchParams.get("resume")).toBe("live");
    second.onmessage({ data: '{"type":"resumed"}' });
    expect(hooks.ended).not.toHaveBeenCalled();
    second.onmessage({ data: '{"type":"tool","id":"lookup","name":"read_conversation","args":"{}"}' });
    second.onclose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(200);
    const third = sockets.at(-1)!;
    third.onmessage({ data: '{"type":"resumed"}' });
    expect(third.send).toHaveBeenCalledWith('{"type":"resume_delivery","running":["lookup"]}');
    expect(get).toHaveBeenCalledOnce();
    controller.close();
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it.each(["frozen", "congested", "muted"])("recovers a %s socket without a browser close event or a second reservation", async mode => {
  vi.useFakeTimers();
  const { mic, sockets, hooks, track } = mockAudio();
  try {
    const starting = connectQwenCall({
      botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never, greeting: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0]!;
    first.onmessage({ data: '{"type":"ready","serial":true,"link":"live","heartbeat":true}' });
    const controller = await starting;
    expect(first.send).toHaveBeenLastCalledWith('{"type":"ping"}');
    for (let i = 0; i < 6; i++) {
      first.onmessage({ data: '{"type":"pong"}' });
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(first.close).not.toHaveBeenCalled();
    controller.setMuted(mode === "muted");
    const unsent = new Int16Array(960).fill(2100).buffer;
    if (mode === "frozen") await vi.advanceTimersByTimeAsync(12_000);
    else first.bufferedAmount = 100_000;
    mic.onmessage({ data: unsent });
    expect(first.close).toHaveBeenCalledExactlyOnceWith(4100);
    expect(hooks.reconnecting).toHaveBeenCalledWith(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toHaveLength(2);
    const second = sockets[1]!;
    expect(second.url.searchParams.get("resume")).toBe("live");
    second.onmessage({ data: '{"type":"resumed"}' });
    first.onmessage({ data: '{"type":"hang_up"}' });
    first.onclose({ code: 1000 });
    expect(hooks.ended).not.toHaveBeenCalled();
    expect(hooks.reconnecting).toHaveBeenLastCalledWith(false);
    expect(second.send.mock.calls.filter(([data]) => data === unsent)).toHaveLength(mode === "muted" ? 0 : 1);
    expect(track.enabled).toBe(mode !== "muted");
    controller.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it.each(["NotReadableError", "NotAllowedError"])("bounds microphone startup recovery before opening a paid socket (%s)", async name => {
  vi.useFakeTimers();
  const { getUserMedia, sockets, hooks } = mockAudio();
  try {
    getUserMedia.mockRejectedValueOnce(new DOMException("device", name));
    const result = connectQwenCall({ botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never })
      .then(controller => controller, error => error as Error);
    await vi.advanceTimersByTimeAsync(0);
    if (name === "NotAllowedError") {
      expect(sockets).toHaveLength(0);
      expect(getUserMedia).toHaveBeenCalledOnce();
      expect(await result).toMatchObject({ message: "Could not use the microphone." });
    } else {
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(1);
      sockets[0]!.onmessage({ data: '{"type":"ready"}' });
      const controller = await result;
      if (controller instanceof Error) throw controller;
      expect(controller.maxMinutes).toBe(15);
      controller.close();
    }
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});
