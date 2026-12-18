// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { startDive } from "./dive";

vi.mock("./app-path", () => ({ appPath: (path: string) => path }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(surface?: string, textStatus?: (value: "reading" | "ready" | "error") => void, hybrid=false) {
  const track = () => ({ getSettings: () => ({ displaySurface: surface }), enabled: true, muted: false, stop: vi.fn(), onended: () => {} });
  const screen = track(), audio = track();
  const display = { getTracks: () => [screen], getVideoTracks: () => [screen] };
  const devices = {
    getDisplayMedia: vi.fn(async () => display),
    getUserMedia: vi.fn(async () => ({ getTracks: () => [audio], getAudioTracks: () => [audio] })),
  };
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValue("data:image/jpeg;base64,/9j/" + "A".repeat(80_000));
  const ws = {
    send: vi.fn(), close: vi.fn(), readyState: 1, bufferedAmount: 0,
    onmessage: (_: { data: string }) => {},
  };
  const port = { onmessage: (_: { data: ArrayBuffer }) => {} };
  vi.stubGlobal("WebSocket", Object.assign(vi.fn(function () { return ws; }), { OPEN: 1 }));
  vi.stubGlobal("AudioWorkletNode", class { port = port; disconnect() {} });
  vi.stubGlobal("AudioContext", class {
    resume = async () => {};
    close = async () => {};
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  const state = vi.fn();
  const session = startDive("bot", "space", state, vi.fn(), surface ? vi.fn() : undefined, textStatus, "normal", hybrid ? vi.fn() : undefined);
  return { ws, screen, audio, devices, session, port, state, encode };
}

it("stops a late display permission result before requesting the microphone", async () => {
  const { session, devices, screen } = setup();
  session.stop();
  await vi.waitFor(() => expect(screen.stop).toHaveBeenCalledOnce());
  expect(devices.getUserMedia).not.toHaveBeenCalled();
});

it("sends only requested frames, respects pause and mute, and releases tracks when sharing ends", async () => {
  const { session, ws, screen, audio, encode, port, state } = setup();
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalledOnce());
  ws.onmessage({ data: "ready" });
  expect(encode).not.toHaveBeenCalled();
  ws.onmessage({ data: "frame:1" });
  expect(ws.send).toHaveBeenCalledTimes(2);
  expect(ws.send.mock.calls[0]![0].length).toBeLessThan(65536);
  expect(ws.send.mock.calls[1]![0].startsWith("1:.")).toBe(true);
  session.pause(true);
  expect(screen.enabled).toBe(false);
  ws.onmessage({ data: "frame:2" });
  session.pause(false);
  session.mute(true);
  expect(audio.enabled).toBe(false);
  ws.onmessage({ data: "frame:3" });
  expect(encode).toHaveBeenCalledOnce();
  port.onmessage({ data: new Uint8Array(1280).fill(1).buffer });
  expect(new Uint8Array(ws.send.mock.calls[2]![0]).every(v => v === 0)).toBe(true);
  screen.onended();
  session.stop();
  expect(ws.close).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(screen.stop).toHaveBeenCalledOnce();
  expect(state).toHaveBeenLastCalledWith("ended");
});

it.each(["browser", "window", "monitor"])("requires full screen and revokes control once on pause for %s", async surface => {
  const { ws, session } = setup(surface);
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalled());
  expect(vi.mocked(WebSocket).mock.calls[0]![0].toString().includes("control=workspace")).toBe(surface === "monitor");
  ws.onmessage({ data: "ready" });
  session.pause(true);
  session.pause(false);
  session.mute(true);
  expect(ws.send.mock.calls).toEqual(surface === "monitor" ? [["control:off"]] : []);
  session.stop();
});

it("ends the pending control connection if Escape precedes the handshake", async () => {
  const {ws, screen, state} = setup("monitor");
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalled());
  ws.readyState = 0;
  window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}));
  ws.onmessage({data:"ready"});
  expect(ws.close).toHaveBeenCalledOnce();
  expect(screen.stop).toHaveBeenCalledOnce();
  expect(state).toHaveBeenLastCalledWith("ended");
});

it.each([true,false])("waits for server revocation or ends the session, ack=%s",async acknowledged=>{
  const {ws,session}=setup("monitor");
  await vi.waitFor(()=>expect(WebSocket).toHaveBeenCalled());
  vi.useFakeTimers();
  try {
    ws.onmessage({data:"ready"});
    session.revoke();
    if(acknowledged) ws.onmessage({data:"control:off"});
    vi.advanceTimersByTime(1600);
    expect(ws.close).toHaveBeenCalledTimes(acknowledged?0:1);
    session.stop();
  } finally { vi.useRealTimers(); }
});

it.each([[4004,"receipt"],[4007,"quota"]] as const)("prefers close reason %i over the generic websocket error",async (code,reason)=>{
  const {ws,state}=setup();
  await vi.waitFor(()=>expect(WebSocket).toHaveBeenCalled());
  const events=ws as unknown as {onerror():void;onclose(e:{code:number}):void};
  events.onerror();
  events.onclose({code});
  expect(state).toHaveBeenLastCalledWith(reason);
});

it("releases both devices when the server never becomes ready", async () => {
  vi.useFakeTimers();
  try {
    const { ws, screen, audio, state } = setup("monitor");
    await vi.advanceTimersByTimeAsync(21000);
    ws.onmessage({ data: "ready" });
    expect(state.mock.calls).toEqual([["failed"]]);
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(ws.close).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("revokes control before sending a frame from a changed surface", async () => {
  const { ws, screen, session, encode } = setup("monitor");
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalled());
  ws.onmessage({ data: "ready" });
  screen.getSettings = () => ({ displaySurface: "window" });
  ws.onmessage({ data: "frame:1" });
  expect(ws.send.mock.calls).toEqual([["control:off"]]);
  expect(encode).not.toHaveBeenCalled();
  session.stop();
});

it("captures follow-ups only under active control and never after revocation", async () => {
  const { ws, session, encode } = setup("monitor");
  await vi.waitFor(()=>expect(WebSocket).toHaveBeenCalled());
  ws.onmessage({data:"ready"});
  ws.onmessage({data:"frame:41"});
  expect(encode).toHaveBeenCalledOnce();
  session.revoke();
  ws.onmessage({data:"frame:42"});
  expect(encode).toHaveBeenCalledOnce();
  session.stop();
});

it("sends typed tasks without requesting mic permission and can interrupt without closing", async () => {
  const status = vi.fn();
  const { session, devices, ws } = setup(undefined, status);
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalledOnce());
  expect(String(vi.mocked(WebSocket).mock.calls[0]![0])).toContain("input=direct");
  expect(devices.getUserMedia).not.toHaveBeenCalled();
  ws.onmessage({data:"ready"});
  expect(session.submit("  Buscar cafés  ")).toBe(true);
  expect(ws.send).toHaveBeenCalledWith("text:Buscar cafés");
  ws.onmessage({data:"task:reading"});
  session.interrupt();
  expect(ws.send).toHaveBeenCalledWith("task:stop");
  ws.onmessage({data:"task:stopped"});
  expect(status).toHaveBeenLastCalledWith("ready");
  expect(ws.close).not.toHaveBeenCalled();
  session.pause(true);
  expect(session.submit("cancelado")).toBe(false);
  session.stop();
});

it("switches to voice and back without reopening capture or keeping the mic",async()=>{
  const {session,devices,ws,screen,audio,port} = setup("monitor",vi.fn(),true);
  await vi.waitFor(()=>expect(WebSocket).toHaveBeenCalledOnce());
  ws.onmessage({data:"ready"});
  expect(devices.getUserMedia).not.toHaveBeenCalled();
  expect(await session.keyboard(false)).toBe(true);
  expect(ws.send).toHaveBeenLastCalledWith("mode:voice");
  expect(session.submit("stale")).toBe(false);
  expect(devices.getUserMedia).toHaveBeenCalledOnce();
  port.onmessage({data:new ArrayBuffer(1280)});
  expect(ws.send).toHaveBeenLastCalledWith(expect.any(ArrayBuffer));
  expect(await session.keyboard(true)).toBe(true);
  expect(audio.stop).toHaveBeenCalledOnce();
  port.onmessage({data:new ArrayBuffer(1280)});
  expect(ws.send.mock.calls.slice(-2)).toEqual([["task:stop"],["mode:text"]]);
  expect(session.submit("prueba")).toBe(true);
  expect(devices.getDisplayMedia).toHaveBeenCalledOnce();
  expect(screen.stop).not.toHaveBeenCalled();
  session.stop();
});

it("keeps keyboard mode when microphone permission is denied",async()=>{
  const {session,devices,ws} = setup(undefined,vi.fn(),true);
  await vi.waitFor(()=>expect(WebSocket).toHaveBeenCalledOnce());
  ws.onmessage({data:"ready"});
  devices.getUserMedia.mockRejectedValueOnce(new Error("denied"));
  expect(await session.keyboard(false)).toBe(false);
  expect(session.submit("prueba")).toBe(true);
  session.stop();
});
