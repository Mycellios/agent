import { EventEmitter } from "node:events";
import { DiveSession, diveCost, type DiveControl } from "@mycellios/adapters";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { mountDive } from "./dive.js";

const usage = {
  input_tokens: 1123, output_tokens: 44, total_tokens: 1167,
  input_tokens_details: { text_tokens: 776, audio_tokens: 35, video_tokens: 312 },
  output_tokens_details: { text_tokens: 11, audio_tokens: 33 },
};

function fixture(control?: DiveControl) {
  const socket = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, readyState: 1, send: vi.fn(), terminate: vi.fn(),
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const release = vi.fn();
  const session = new DiveSession(socket as never, peer, "Mico", release, control);
  const emit = (type: string, response?: object) => socket.emit("message", JSON.stringify({ type, response }));
  emit("session.updated");
  return { socket, session, emit, peer, release };
}

it("requires an explicit owner and key and checks origin before credentials", async () => {
  const app = new Hono();
  const auth = vi.fn(async () => ({ userId: "other" } as never));
  const deps = { prisma: {} as never, trustedOrigin: (s: string) => s === "https://example.org" };
  mountDive(app, deps, auth, { MYCELLIOS_DIVE_API_KEY: "test", MYCELLIOS_DIVE_USER_ID: "owner" });
  const req = (origin: string) => app.request("/api/dive/live?v=1&bot=mico", {
    headers: { origin, upgrade: "websocket", connection: "Upgrade" },
  });
  expect((await req("https://other.org")).status).toBe(403);
  expect(auth).not.toHaveBeenCalled();
  expect((await req("https://example.org")).status).toBe(404);
  expect(await (await app.request("/api/dive/status")).json()).toEqual({ enabled: false });
  const off = new Hono();
  mountDive(off, deps, auth, {});
  expect(await (await off.request("/api/dive/status")).json()).toEqual({ enabled: false });
});

it("only forwards one JPEG during the current speech window, even when fragmented", () => {
  const { socket, session, emit, peer } = fixture();
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_started");
  expect(peer.send).toHaveBeenCalledWith("frame:1");
  session.receive("1:+/9j/");
  session.receive("1:.AAAA");
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_started");
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_stopped");
  session.receive("2:./9j/AAAA");
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(socket.send.mock.calls[0]![0])).toMatchObject({ type: "input_image_buffer.append", image: "/9j/AAAA" });
  session.close();
});

it("prices completed turns including history and fails closed on missing usage", () => {
  const { session, emit, peer, release } = fixture();
  expect(diveCost(usage)).toBe(35220);
  expect(() => diveCost({ ...usage, total_tokens: 1 })).toThrow();
  emit("response.done", { usage });
  emit("response.done", { usage });
  expect(peer.send).toHaveBeenCalledWith("cost:70440");
  emit("response.done", {});
  expect(peer.close).toHaveBeenCalledWith(4004);
  session.close();
  expect(release).toHaveBeenCalledOnce();
});

it("limits duration and malformed PCM without opening a fallback call", () => {
  vi.useFakeTimers();
  try {
    const a = fixture();
    a.session.receive(new ArrayBuffer(1920));
    expect(a.peer.close).toHaveBeenCalledWith(4003);
    const b = fixture();
    vi.advanceTimersByTime(600_000);
    expect(b.peer.close).toHaveBeenCalledWith(4001);
  } finally { vi.useRealTimers(); }
});

it("stops on the first usage report over the threshold and rejects further audio", () => {
  const { session, peer, emit, socket } = fixture();
  emit("response.done", { usage: {
    ...usage, total_tokens: 61_123, output_tokens: 60_000,
    output_tokens_details: { text_tokens: 0, audio_tokens: 60_000 },
  } });
  expect(peer.close).toHaveBeenCalledWith(4001);
  session.receive(new ArrayBuffer(1280));
  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.terminate).toHaveBeenCalledOnce();
});

function desktop(control?: DiveControl) {
  const f = fixture(control);
  function request(args: object, id = "call") {
    f.socket.emit("message", JSON.stringify({ type: "response.function_call_arguments.done",
      call_id: id, name: "desktop", arguments: JSON.stringify(args) }));
  }
  const speech = () => {
    f.emit("input_audio_buffer.speech_started");
    f.session.receive("1:./9j/AAAA");
    f.emit("input_audio_buffer.speech_stopped");
    f.emit("response.created");
  };
  const done = () => f.emit("response.done", { status: "completed", usage });
  return { ...f, request, speech, done };
}

it("only offers tools to a control session and waits for the native decision", async () => {
  for (const enabled of [false, true]) {
    const f = desktop(enabled ? vi.fn() : undefined);
    f.socket.emit("message", JSON.stringify({ type: "session.created", session: { model: "qwen3.8-omni-flash-realtime" } }));
    expect(!!JSON.parse(f.socket.send.mock.calls[0]![0]).session.tools).toBe(enabled);
    f.session.close();
  }
  const control = vi.fn<DiveControl>().mockResolvedValue("sent");
  const f = desktop(control);
  f.speech();
  f.request({ action: "browser" });
  expect(control).not.toHaveBeenCalled();
  f.done();
  await vi.waitFor(() => expect(f.peer.send).toHaveBeenCalledWith("action:sent"));
  expect(control).toHaveBeenCalledWith({action:"browser"}, expect.any(AbortSignal));
  expect(JSON.parse(f.socket.send.mock.calls.at(-2)![0]).item).toMatchObject({call_id:"call", output:'{"result":"sent"}'});
  f.request({ action: "editor" }, "again");
  f.done();
  expect(control).toHaveBeenCalledTimes(1);
  f.session.close();
});

it.each([{action:"shell"}, {action:"click", x:1001, y:200}, {action:"browser",url:"file:///"},
  {action:"search", query:"abc\nother"}, {action:"move", x:-1, y:0}])("rejects unsafe actions %j", args => {
  const control = vi.fn<DiveControl>();
  const f = desktop(control);
  f.speech(); f.request(args); f.done();
  expect(control).not.toHaveBeenCalled();
  f.session.close();
});

it("requires a fresh screen and rejects a batch or an interrupted response", () => {
  const control = vi.fn<DiveControl>();
  const f = desktop(control);
  f.request({action:"browser"}); f.done();
  f.speech(); f.request({action:"browser"}); f.request({action:"editor"}, "two"); f.done();
  f.request({action:"browser"}); f.emit("input_audio_buffer.speech_started"); f.done();
  expect(control).not.toHaveBeenCalled();
  f.session.close();
});

it.each(["off","close","interrupt"])("cancels a pending native prompt on %s", how => {
  const control = vi.fn<DiveControl>((_, signal) => new Promise(resolve =>
    signal.addEventListener("abort", () => resolve("denied"))));
  const f = desktop(control);
  f.speech(); f.request({action:"calculator"}); f.done();
  if (how === "off") f.session.receive("control:off");
  else if (how === "close") f.session.close();
  else f.emit("input_audio_buffer.speech_started");
  expect(control.mock.calls[0]![1].aborted).toBe(true);
  f.session.close();
});

it("does not act on a stale screen or after revocation", () => {
  vi.useFakeTimers();
  try {
    for (const mode of ["late", "revoked"]) {
      const control = vi.fn<DiveControl>();
      const f = desktop(control);
      f.speech();
      if (mode === "late") vi.advanceTimersByTime(16_000);
      else f.session.receive("control:off");
      f.request({action:"browser"}); f.done();
      expect(control).not.toHaveBeenCalled();
      f.session.close();
    }
  } finally { vi.useRealTimers(); }
});

it("accepts a text-only tool receipt only when every output token is accounted for", () => {
  expect(diveCost({ ...usage, output_tokens_details: { text_tokens: 44 } })).toBe(31359);
  expect(() => diveCost({ ...usage, output_tokens_details: { text_tokens: 43 } })).toThrow();
});

it("binds a missing tool name to its own output item only", async () => {
  for (const call_id of ["same", "different"]) {
    const control = vi.fn<DiveControl>().mockResolvedValue("denied");
    const f = desktop(control);
    f.speech();
    f.socket.emit("message", JSON.stringify({type:"response.output_item.added",
      item:{type:"function_call", name:"desktop", call_id:"same"}}));
    f.socket.emit("message", JSON.stringify({type:"response.function_call_arguments.done",
      call_id, arguments: JSON.stringify({action:"browser"})}));
    f.done();
    expect(control).toHaveBeenCalledTimes(call_id === "same" ? 1 : 0);
    f.session.close();
  }
});
