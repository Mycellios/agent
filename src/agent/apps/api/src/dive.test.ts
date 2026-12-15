import { EventEmitter } from "node:events";
import { DiveSession, diveCost } from "@mycellios/adapters";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { mountDive } from "./dive.js";

const usage = {
  input_tokens: 1123, output_tokens: 44, total_tokens: 1167,
  input_tokens_details: { text_tokens: 776, audio_tokens: 35, video_tokens: 312 },
  output_tokens_details: { text_tokens: 11, audio_tokens: 33 },
};

function fixture() {
  const socket = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, readyState: 1, send: vi.fn(), terminate: vi.fn(),
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const release = vi.fn();
  const session = new DiveSession(socket as never, peer, "Mico", release);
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
  expect(peer.close).toHaveBeenCalledWith(4003);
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
