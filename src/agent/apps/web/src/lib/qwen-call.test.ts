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
  const track = { enabled: true, stop: vi.fn() };
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    onmessage!: (e: { data: string }) => void;
    onclose!: (e: { code: number }) => void;
    constructor(public url: URL) { sockets.push(this); }
  }
  const hooks = { phase: vi.fn(), user: vi.fn(), bot: vi.fn(), ended: vi.fn(), reconnecting: vi.fn() };
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createGain() { return { connect: vi.fn(), gain: { value: 1 } }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  vi.stubGlobal("AudioWorkletNode", class { port = {}; disconnect() {} });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({
    getTracks: () => [track], getAudioTracks: () => [track],
  }) } });
  try {
    const starting = connectQwenCall({ botId: "mico", micoName: "Mico", callId: "call", hooks, rpc: {} as never });
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0]!;
    first.onmessage({ data: '{"type":"ready","link":"only-this-call"}' });
    const controller = await starting;
    controller.setMuted(true);
    first.onclose({ code: 1006 });
    expect(hooks.reconnecting).toHaveBeenCalledWith(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
    const second = sockets[1]!;
    expect(second.url.searchParams.get("resume")).toBe("only-this-call");
    second.onmessage({ data: '{"type":"resumed"}' });
    expect(hooks.reconnecting).toHaveBeenLastCalledWith(false);
    expect(track.enabled).toBe(false);
    expect(second.send).not.toHaveBeenCalled();
    second.onclose({ code: 4008 });
    await vi.advanceTimersByTimeAsync(12000);
    expect(sockets).toHaveLength(2);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(hooks.ended).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
