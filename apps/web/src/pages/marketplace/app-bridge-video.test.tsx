// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  APP_STORAGE_MESSAGE,
  APP_USE_MESSAGE,
  type CapabilityConsent,
  type StorageTarget,
  useAppStorageBridge,
} from "./app-storage-bridge";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const video = { status: vi.fn(), quote: vi.fn(), start: vi.fn(), list: vi.fn(), poll: vi.fn(), file: vi.fn(), release: vi.fn() };
function Frame({ target, consent }: { target: StorageTarget; consent?: CapabilityConsent }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useAppStorageBridge(ref, target, { video } as never, consent);
  return <iframe ref={ref} title="app" />;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  for (const fn of Object.values(video)) fn.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(target: StorageTarget, consent?: CapabilityConsent) {
  await act(async () => root.render(<Frame target={target} consent={consent} />));
  const frame = host.querySelector("iframe")!.contentWindow!;
  const replies: Array<Record<string, unknown>> = [];
  vi.spyOn(frame, "postMessage").mockImplementation(((message: Record<string, unknown>) => {
    replies.push(message);
  }) as never);
  return { frame, replies };
}
async function send(source: Window | null, body: unknown) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: body, source }));
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const site = (grants: Partial<StorageTarget> = {}): StorageTarget => ({ id: "site-a", preview: false, storage: false, files: false, ...grants });
const screenplay = { url: "https://example.com/", scenes: [{ caption: "Hi" }] };
const op = (name: string, id: string, extra: Record<string, unknown> = {}) => ({ type: APP_STORAGE_MESSAGE, id, op: name, ...extra });
const RECORDING = "11111111-2222-4333-8444-555555555555";
const goodQuote = (over: Record<string, unknown> = {}) => ({
  ok: true,
  result: { maximumMicrounits: 520_000, seconds: 180, expiresAt: Date.now() + 60_000, ttlMs: 60_000, token: "signed", serviceFeeBasisPoints: 400, ...over },
});
const consentWith = (answer: boolean, card = true) => {
  const remembered = new Set<string>();
  return {
    remembered: vi.fn((name: string) => remembered.has(name)),
    ask: vi.fn(async (name: string) => {
      if (answer) remembered.add(name);
      return answer;
    }),
    confirmRecording: vi.fn(async () => card),
  } as unknown as CapabilityConsent & { ask: ReturnType<typeof vi.fn>; confirmRecording: ReturnType<typeof vi.fn> };
};

it("offers video only when declared and the server reports it available", async () => {
  const consent = consentWith(true);
  const { frame, replies } = await mount(site(), consent);
  await send(frame, { type: APP_USE_MESSAGE, id: "u0", name: "video" });
  expect(replies.at(-1)).toMatchObject({ id: "u0", ok: true, available: false });
  expect(video.status).not.toHaveBeenCalled();
  await act(async () => root.render(<Frame target={site({ video: true })} consent={consent} />));
  video.status.mockResolvedValue({ available: false, maxSeconds: 180, serviceFeeBasisPoints: 400 });
  await send(frame, { type: APP_USE_MESSAGE, id: "u1", name: "video" });
  expect(replies.at(-1)).toMatchObject({ id: "u1", available: false });
  video.status.mockResolvedValue({ available: true, maxSeconds: 180, serviceFeeBasisPoints: 400 });
  // The answer is kept for this page load; a reload asks again.
  await act(async () => host.querySelector("iframe")!.dispatchEvent(new Event("load")));
  await send(frame, { type: APP_USE_MESSAGE, id: "u2", name: "video" });
  expect(replies.at(-1)).toMatchObject({ id: "u2", available: true });
});

it("ignores messages from any frame but the one it rendered", async () => {
  const { replies } = await mount(site({ video: true }), consentWith(true));
  const other = document.createElement("iframe");
  document.body.append(other);
  await send(other.contentWindow, op("video.list", "x1"));
  await send(window, op("video.record", "x2", { screenplay }));
  expect(replies).toEqual([]);
  expect(video.list).not.toHaveBeenCalled();
  expect(video.quote).not.toHaveBeenCalled();
  other.remove();
});

it("refuses every video op without the capability and never reaches the server", async () => {
  const { frame, replies } = await mount(site({ storage: true }), consentWith(true));
  for (const [name, extra] of [
    ["video.quote", { screenplay }],
    ["video.record", { screenplay }],
    ["video.status", { recording: RECORDING }],
    ["video.file", { recording: RECORDING }],
    ["video.release", { recording: RECORDING }],
    ["video.list", {}],
  ] as const) {
    await send(frame, op(name, name, extra));
    expect(replies.at(-1)).toMatchObject({ id: name, ok: false, code: "not_allowed" });
  }
  for (const fn of Object.values(video)) expect(fn).not.toHaveBeenCalled();
});

it("refuses to record when the viewer cannot be asked, and when they decline", async () => {
  video.quote.mockResolvedValue(goodQuote());
  const { frame, replies } = await mount(site({ video: true }));
  await send(frame, op("video.record", "r1", { screenplay }));
  expect(replies.at(-1)).toMatchObject({ id: "r1", ok: false, code: "refused" });
  expect(video.start).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(host);
  // They allow the app, then decline the price card.
  const consent = consentWith(true, false);
  const again = await mount(site({ video: true }), consent);
  await send(again.frame, op("video.record", "r2", { screenplay }));
  expect(consent.confirmRecording).toHaveBeenCalledOnce();
  expect(again.replies.at(-1)).toMatchObject({ id: "r2", ok: false, code: "refused" });
  expect(video.start).not.toHaveBeenCalled();
  // A refused app permission is final for the page load and spends nothing.
  const denied = consentWith(false);
  await act(async () => root.render(<Frame target={site({ video: true, id: "site-b" })} consent={denied} />));
  await send(again.frame, op("video.record", "r3", { screenplay }));
  expect(again.replies.at(-1)).toMatchObject({ id: "r3", ok: false, code: "refused" });
  expect(video.start).not.toHaveBeenCalled();
});

it("shows the price card for every recording and starts only after confirmation, without a key from the page", async () => {
  video.quote.mockResolvedValue(goodQuote());
  video.start.mockResolvedValue({ ok: true, result: { id: RECORDING, status: "recording" } });
  const consent = consentWith(true);
  const { frame, replies } = await mount(site({ video: true }), consent);
  // The page tries to choose the purchase key and the price: extra fields are refused outright.
  await send(frame, op("video.record", "bad", { screenplay, key: "attacker-key-0001", quoteToken: "x" }));
  expect(replies).toEqual([]);
  expect(video.quote).not.toHaveBeenCalled();
  await send(frame, op("video.record", "r1", { screenplay }));
  await send(frame, op("video.record", "r2", { screenplay }));
  // The capability is asked once; the card is shown for each recording.
  expect(consent.ask.mock.calls.filter(([name]) => name === "video")).toHaveLength(1);
  expect(consent.confirmRecording).toHaveBeenCalledTimes(2);
  expect(consent.confirmRecording).toHaveBeenCalledWith({ maximumMicrounits: 520_000, seconds: 180, serviceFeeBasisPoints: 400 }, expect.any(AbortSignal));
  expect(replies).toContainEqual({ type: APP_STORAGE_MESSAGE, id: "r1", state: "asking" });
  expect(replies.filter((reply) => reply.id === "r1").at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "r1", ok: true, result: { id: RECORDING } });
  expect(video.start).toHaveBeenCalledWith({
    id: "site-a",
    preview: false,
    screenplay: JSON.stringify(screenplay),
    quoteToken: "signed",
    expiresAt: expect.any(Number),
  });
});

it("quotes in Credits for the app without any consent", async () => {
  video.quote.mockResolvedValue(goodQuote());
  const { frame, replies } = await mount(site({ video: true }));
  await send(frame, op("video.quote", "q1", { screenplay }));
  expect(replies.at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "q1", ok: true, result: { maximumCredits: 0.52, seconds: 180 } });
  video.quote.mockResolvedValue({ ok: false, error: "invalid", message: "This screenplay cannot be recorded." });
  await send(frame, op("video.quote", "q2", { screenplay }));
  expect(replies.at(-1)).toMatchObject({ id: "q2", ok: false, code: "invalid" });
});

it("renews a quote that expired while the viewer decided and asks again only if it got dearer", async () => {
  video.quote
    .mockResolvedValueOnce(goodQuote({ expiresAt: Date.now() - 1000, ttlMs: 0 }))
    .mockResolvedValueOnce(goodQuote({ maximumMicrounits: 520_000 }));
  video.start.mockResolvedValue({ ok: true, result: { id: RECORDING, status: "recording" } });
  const consent = consentWith(true);
  const { frame } = await mount(site({ video: true }), consent);
  await send(frame, op("video.record", "r1", { screenplay }));
  expect(video.quote).toHaveBeenCalledTimes(2);
  expect(consent.confirmRecording).toHaveBeenCalledTimes(1);
  expect(video.start).toHaveBeenCalledWith(expect.objectContaining({ quoteToken: "signed" }));
  video.quote
    .mockResolvedValueOnce(goodQuote({ expiresAt: Date.now() - 1000, ttlMs: 0 }))
    .mockResolvedValueOnce(goodQuote({ maximumMicrounits: 900_000 }));
  await send(frame, op("video.record", "r2", { screenplay }));
  expect(consent.confirmRecording).toHaveBeenCalledTimes(3);
});

it("returns the recording's status, file and list as plain data and releases on request", async () => {
  video.poll.mockResolvedValue({ ok: true, result: { status: "ready", seconds: 20, creditsMicrounits: 104_000 } });
  video.file.mockResolvedValue({ ok: true, result: { data: Buffer.from("mp4!").toString("base64"), mediaType: "video/mp4" } });
  video.list.mockResolvedValue({ ok: true, result: { recordings: [{ id: RECORDING, startedAt: 1, format: "16x9" }] } });
  video.release.mockResolvedValue({ ok: true, result: { released: true } });
  const { frame, replies } = await mount(site({ video: true }));
  await send(frame, op("video.status", "s1", { recording: RECORDING }));
  expect(replies.at(-1)).toEqual({
    type: APP_STORAGE_MESSAGE,
    id: "s1",
    ok: true,
    result: { status: "ready", seconds: 20, credits: 0.104 },
  });
  await send(frame, op("video.file", "f1", { recording: RECORDING }));
  const file = replies.at(-1) as { ok: boolean; mimeType: string; data: ArrayBuffer };
  expect(file).toMatchObject({ id: "f1", ok: true, mimeType: "video/mp4" });
  expect(new TextDecoder().decode(file.data)).toBe("mp4!");
  await send(frame, op("video.list", "l1"));
  expect(replies.at(-1)).toMatchObject({ id: "l1", ok: true, result: { recordings: [{ id: RECORDING }] } });
  await send(frame, op("video.release", "d1", { recording: RECORDING }));
  expect(replies.at(-1)).toMatchObject({ id: "d1", ok: true, result: { released: true } });
  expect(video.poll).toHaveBeenCalledWith({ id: "site-a", preview: false, recording: RECORDING });
  // A recording id is a UUID; anything else never leaves the host.
  await send(frame, op("video.status", "s2", { recording: "../../etc" }));
  expect(video.poll).toHaveBeenCalledTimes(1);
});

it("is not offered where the host cannot show a price card (editor previews)", async () => {
  video.status.mockResolvedValue({ available: true, maxSeconds: 180, serviceFeeBasisPoints: 400 });
  const { frame, replies } = await mount(site({ video: true }));
  await send(frame, { type: APP_USE_MESSAGE, id: "u1", name: "video" });
  expect(replies.at(-1)).toMatchObject({ id: "u1", available: false });
  expect(video.status).not.toHaveBeenCalled();
});

it("asks the server about availability once per page load", async () => {
  video.status.mockResolvedValue({ available: true, maxSeconds: 180, serviceFeeBasisPoints: 400 });
  const { frame } = await mount(site({ video: true }), consentWith(true));
  await send(frame, { type: APP_USE_MESSAGE, id: "u1", name: "video" });
  await send(frame, { type: APP_USE_MESSAGE, id: "u2", name: "video" });
  expect(video.status).toHaveBeenCalledTimes(1);
});

it("measures the quote on its own clock, so a skewed server time does not break recording", async () => {
  // The server's absolute expiry is long past for this browser, but it lives another minute.
  video.quote.mockResolvedValue(goodQuote({ expiresAt: Date.now() - 3_600_000, ttlMs: 60_000 }));
  video.start.mockResolvedValue({ ok: true, result: { id: RECORDING, status: "recording" } });
  const { frame } = await mount(site({ video: true }), consentWith(true));
  await send(frame, op("video.record", "r1", { screenplay }));
  expect(video.quote).toHaveBeenCalledTimes(1);
  expect(video.start).toHaveBeenCalledOnce();
});

it("dismisses an open price card when the app reloads and never starts afterwards", async () => {
  video.quote.mockResolvedValue(goodQuote({ ttlMs: 60_000 }));
  let signal: AbortSignal | undefined;
  let answer!: (value: boolean) => void;
  const consent = consentWith(true);
  consent.confirmRecording = vi.fn((_card: unknown, abort?: AbortSignal) => {
    signal = abort;
    return new Promise<boolean>((resolve) => {
      answer = resolve;
      abort?.addEventListener("abort", () => resolve(false));
    });
  });
  const { frame, replies } = await mount(site({ video: true }), consent);
  await send(frame, op("video.record", "r1", { screenplay }));
  expect(signal?.aborted).toBe(false);
  await act(async () => host.querySelector("iframe")!.dispatchEvent(new Event("load")));
  expect(signal?.aborted).toBe(true);
  // Even a late "yes" cannot start anything.
  answer(true);
  await send(frame, { type: "noop" });
  expect(video.start).not.toHaveBeenCalled();
  expect(replies.filter((reply) => reply.id === "r1").at(-1)).toMatchObject({ ok: false, code: "refused" });
});

it("dismisses an open price card when the bridge unmounts", async () => {
  video.quote.mockResolvedValue(goodQuote({ ttlMs: 60_000 }));
  let signal: AbortSignal | undefined;
  const consent = consentWith(true);
  consent.confirmRecording = vi.fn((_card: unknown, abort?: AbortSignal) => {
    signal = abort;
    return new Promise<boolean>(() => undefined);
  });
  const { frame } = await mount(site({ video: true }), consent);
  await send(frame, op("video.record", "r1", { screenplay }));
  await act(async () => root.render(<div />));
  expect(signal?.aborted).toBe(true);
  expect(video.start).not.toHaveBeenCalled();
});
