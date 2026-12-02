import { randomUUID } from "node:crypto";
import type { NativeScreenRequest } from "@mycellios/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { NativeScreenSession } from "./native-screen-session.js";

function fixture() {
  const approve = vi.fn<ConstructorParameters<typeof NativeScreenSession>[0]["approve"]>().mockResolvedValue(true);
  const capture = vi.fn<() => Promise<{ jpeg: string }>>().mockResolvedValue({ jpeg: "dGVzdA==" });
  const input = vi.fn(() => true);
  const end = vi.fn();
  const busy = vi.fn(() => false);
  const interactive = vi.fn(() => true);
  const session = new NativeScreenSession({
    available: () => true, interactive, source: () => ({ capture, input }), approve, start: () => true, end,
  });
  const id = randomUUID();
  const signal = new AbortController().signal;
  const send = (request: NativeScreenRequest, bot = "mico") => session.handle(bot, request, signal, busy);
  const key = { action: "input", sessionId: id, input: { kind: "key", key: "a", code: "KeyA", control: false, alt: false, shift: false } } as const;
  return { approve, busy, capture, end, id, input, interactive, key, send, session };
}

afterEach(() => vi.useRealTimers());

it("starts in view-only, isolates the viewer, and requires separate approval for input", async () => {
  const { approve, capture, id, input, key, send, session } = fixture();
  try {
    expect(await send({ action: "open", sessionId: id })).toEqual({ state: "viewing" });
    expect(approve).toHaveBeenCalledWith("view", expect.any(AbortSignal));
    expect(await send({ action: "frame", sessionId: id }, "other-mico")).toEqual({ state: "closed" });
    expect(await send({ action: "frame", sessionId: randomUUID() })).toEqual({ state: "closed" });
    expect(capture).not.toHaveBeenCalled();
    expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "viewing", jpeg: "dGVzdA==" });
    expect(await send(key)).toEqual({ state: "viewing" });
    expect(input).not.toHaveBeenCalled();
    expect(await send({ action: "control", sessionId: id })).toEqual({ state: "controlling" });
    expect(approve).toHaveBeenLastCalledWith("control", expect.any(AbortSignal));
    expect(await send(key)).toEqual({ state: "controlling" });
    expect(input).toHaveBeenCalledExactlyOnceWith(key.input);
    expect(await send({ action: "release", sessionId: id })).toEqual({ state: "viewing" });
    expect(await send(key)).toEqual({ state: "viewing" });
    expect(input).toHaveBeenCalledOnce();
  } finally { session.stop(); }
});

it("withholds frames during approval and closes on an inactive viewer", async () => {
  vi.useFakeTimers();
  const { approve, capture, end, id, send, session } = fixture();
  await send({ action: "open", sessionId: id });
  await send({ action: "frame", sessionId: id });
  capture.mockClear();
  let answer!: (approved: boolean) => void;
  approve.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const control = send({ action: "control", sessionId: id });
  expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "viewing" });
  expect(capture).not.toHaveBeenCalled();
  const promptSignal = approve.mock.lastCall![1];
  await vi.advanceTimersByTimeAsync(12_001);
  expect(promptSignal.aborted).toBe(true);
  answer(true);
  expect(await control).toEqual({ state: "denied" });
  expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "closed" });
  expect(session.controlling()).toBe(false);
  expect(end).toHaveBeenCalledOnce();
});

it("rechecks ongoing native work after the local owner accepts control", async () => {
  const { approve, busy, id, send, session } = fixture();
  try {
    await send({ action: "open", sessionId: id });
    await send({ action: "frame", sessionId: id });
    approve.mockImplementationOnce(async () => {
      busy.mockReturnValue(true);
      return true;
    });
    expect(await send({ action: "control", sessionId: id })).toEqual({ state: "busy" });
    expect(session.controlling()).toBe(false);
  } finally { session.stop(); }
});

it("withholds input immediately after a missing frame and ends a pictureless session", async () => {
  vi.useFakeTimers();
  const { capture, id, input, key, send, session } = fixture();
  try {
    await send({ action: "open", sessionId: id });
    await send({ action: "frame", sessionId: id });
    await send({ action: "control", sessionId: id });
    capture.mockResolvedValue({ jpeg: "" });
    await vi.advanceTimersByTimeAsync(750);
    expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "controlling" });
    expect(await send(key)).toEqual({ state: "no-picture" });
    expect(input).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(750);
    await send({ action: "frame", sessionId: id });
    await vi.advanceTimersByTimeAsync(750);
    expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "no-picture" });
    expect(session.controlling()).toBe(false);
  } finally { session.stop(); }
});

it("ends the viewer when Windows locks and refuses a new request while locked", async () => {
  const { approve, id, interactive, send, session } = fixture();
  try {
    await send({ action: "open", sessionId: id });
    interactive.mockReturnValue(false);
    expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "no-picture" });
    expect(await send({ action: "open", sessionId: randomUUID() })).toEqual({ state: "no-picture" });
    expect(approve).toHaveBeenCalledOnce();
    interactive.mockReturnValue(true);
    expect(await send({ action: "frame", sessionId: id })).toEqual({ state: "closed" });
  } finally { session.stop(); }
});
