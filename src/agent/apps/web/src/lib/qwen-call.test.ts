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
  const track = { enabled: true, stop: vi.fn() };
  const sources: { onended?: () => void }[] = [];
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    onmessage!: (e: { data: string | ArrayBuffer }) => void;
    onclose!: (e: { code: number }) => void;
    constructor(public url: URL) { sockets.push(this); }
  }
  const hooks = { phase: vi.fn(), user: vi.fn(), bot: vi.fn(), ended: vi.fn(), reconnecting: vi.fn() };
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    createBuffer() { return { duration: 0.04, getChannelData: () => new Float32Array(960) }; }
    createBufferSource() {
      const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: undefined };
      sources.push(source);
      return source;
    }
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createGain() { return { connect: vi.fn(), gain: { value: 1 } }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  const mic = {} as { onmessage(e: { data: ArrayBuffer }): void };
  vi.stubGlobal("AudioWorkletNode", class { port = mic; disconnect() {} });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({
    getTracks: () => [track], getAudioTracks: () => [track],
  }) } });
  return { sockets, track, hooks, mic, sources };
}

it.each(["complete", "interrupted", "partial", "late transcript", "late onset", "gap", "manual", "prelude", "failed", "drained", 749, 750, 15000, 15001])(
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
