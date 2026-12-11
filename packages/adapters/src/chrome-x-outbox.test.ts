import { describe, expect, it, vi } from "vitest";
// @ts-expect-error The extension is plain JavaScript without declarations.
import * as outbox from "../../../apps/browser-extension/x-outbox.js";
// @ts-expect-error The extension is plain JavaScript without declarations.
import { deliverReply, isXAddress, readStatus } from "../../../apps/browser-extension/x-bridge.js";

const ID = "11111111-1111-4111-8111-111111111111";
const MIN = 60_000;
const HOUR = 3_600_000;

function setup(results: Array<Record<string, unknown> | Error>) {
  let clock = 1_000_000;
  let saved: unknown[] = [];
  const alarms = { create: vi.fn(async () => {}), clear: vi.fn(async () => true) };
  const notify = vi.fn(async () => {});
  const deliver = vi.fn(async () => {
    const next = results.shift() ?? { outcome: "delivered" };
    if (next instanceof Error) throw next;
    return next;
  });
  const box = outbox.createOutbox({
    store: { get: async () => structuredClone(saved), set: async (items: unknown[]) => { saved = structuredClone(items); } },
    alarms,
    notify,
    deliver,
    now: () => clock,
  });
  return { box, alarms, notify, deliver, advance: (ms: number) => { clock += ms; }, items: () => saved as Array<Record<string, any>>, hand: (items: unknown[]) => { saved = items; } };
}

describe("the outbox ladder", () => {
  it("waits 30 s, 1 min, 2 min, 5 min, 10 min, then 30 min between attempts", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(outbox.retryDelay)).toEqual([30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 1_800_000, 1_800_000]);
  });

  it("delivers at once and keeps nothing", async () => {
    const { box, items, alarms, notify } = setup([{ outcome: "delivered" }]);
    await box.enqueue(ID, { post: {} });
    expect(items()).toEqual([]);
    expect(alarms.clear).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps a failed reply, schedules the next attempt on the ladder and notifies on late delivery", async () => {
    const t = setup([{ outcome: "retry", error: "http_401", maybeArrived: false }, { outcome: "retry", error: "http_401", maybeArrived: false }, { outcome: "delivered" }]);
    await t.box.enqueue(ID, { post: {} });
    expect(t.items()).toHaveLength(1);
    expect(t.items()[0]).toMatchObject({ id: ID, attempts: 1, error: "http_401" });
    expect(t.items()[0]!.reachedAt).toBeUndefined();
    const first = t.items()[0]!.nextAt - 1_000_000;
    expect(first).toBe(30_000);
    expect(t.alarms.create).toHaveBeenLastCalledWith("mycellios-x-outbox", { when: 1_030_000 });
    // Not due yet: a flush does nothing; once due it tries again with a longer wait.
    await t.box.flush();
    expect(t.deliver).toHaveBeenCalledTimes(1);
    t.advance(30_000);
    await t.box.flush();
    expect(t.deliver).toHaveBeenCalledTimes(2);
    expect(t.items()[0]!.nextAt - 1_030_000).toBe(60_000);
    t.advance(60_000);
    await t.box.flush();
    expect(t.items()).toEqual([]);
    expect(t.notify).toHaveBeenCalledWith("delivered", expect.objectContaining({ id: ID, attempts: 3 }));
  });

  it("tries everything when the side panel connects, due or not", async () => {
    const t = setup([{ outcome: "retry", error: "network", maybeArrived: false }, { outcome: "delivered" }]);
    await t.box.enqueue(ID, {});
    await t.box.flush({ force: true });
    expect(t.deliver).toHaveBeenCalledTimes(2);
    expect(t.items()).toEqual([]);
  });

  it("keeps one copy of an id", async () => {
    const t = setup([{ outcome: "retry", error: "network", maybeArrived: false }]);
    await t.box.enqueue(ID, { a: 1 });
    await t.box.enqueue(ID, { a: 2 });
    expect(t.items()).toHaveLength(1);
    expect(t.items()[0]!.payload).toEqual({ a: 1 });
  });

  it("does not run two flushes at once", async () => {
    let release: (() => void) | undefined;
    const t = setup([]);
    t.deliver.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ outcome: "delivered" }); }));
    const first = t.box.enqueue(ID, {});
    const second = t.box.flush({ force: true });
    await vi.waitFor(() => expect(release).toBeDefined());
    release?.();
    await Promise.all([first, second]);
    expect(t.deliver).toHaveBeenCalledTimes(1);
  });

  it("drops a rejected reply at once and says so", async () => {
    const t = setup([{ outcome: "rejected", error: "invalid_request" }]);
    await t.box.enqueue(ID, { post: { name: "Alice", handle: "alice" } });
    expect(t.items()).toEqual([]);
    expect(t.notify).toHaveBeenCalledWith("dropped", expect.objectContaining({ error: "invalid_request" }));
  });
});

describe("outbox expiry", () => {
  it("drops a never-sent item after 7 days", async () => {
    const t = setup([{ outcome: "retry", error: "http_401", maybeArrived: false }]);
    await t.box.enqueue(ID, {});
    t.advance(7 * 24 * HOUR - 1);
    expect(outbox.expiry(t.items()[0], 1_000_000 + 7 * 24 * HOUR - 1)).toBeNull();
    t.advance(1);
    await t.box.flush();
    expect(t.deliver).toHaveBeenCalledTimes(1);
    expect(t.items()).toEqual([]);
    expect(t.notify).toHaveBeenCalledWith("dropped", expect.objectContaining({ id: ID, error: "expired" }));
  });

  it("drops a possibly delivered item 23 hours after that attempt, not 7 days", async () => {
    const t = setup([{ outcome: "retry", error: "network", maybeArrived: true }, { outcome: "retry", error: "http_401", maybeArrived: false }]);
    await t.box.enqueue(ID, {});
    expect(t.items()[0]!.reachedAt).toBe(1_000_000);
    // A later clean refusal does not move the doubt: it is still the first attempt that counts.
    t.advance(HOUR);
    await t.box.flush({ force: true });
    expect(t.items()[0]!.reachedAt).toBe(1_000_000);
    t.advance(22 * HOUR - 1);
    expect(outbox.expiry(t.items()[0], 1_000_000 + 23 * HOUR - 1)).toBeNull();
    t.advance(2);
    await t.box.flush();
    expect(t.items()).toEqual([]);
    // It may have arrived, so the notice says it could not be confirmed rather than that it was lost.
    expect(t.notify).toHaveBeenCalledWith("unconfirmed", expect.objectContaining({ error: "expired" }));
  });

  it("treats an attempt a stopped worker never reported as possibly delivered", async () => {
    const t = setup([]);
    t.hand([{ id: ID, payload: {}, createdAt: 1_000_000, attempts: 0, nextAt: 1_000_000, error: "", inFlight: 1_000_000 }]);
    t.deliver.mockResolvedValueOnce({ outcome: "retry", error: "http_401", maybeArrived: false });
    await t.box.flush({ force: true });
    expect(t.items()[0]!.reachedAt).toBe(1_000_000);
    expect(t.items()[0]!.inFlight).toBeUndefined();
  });
});

describe("delivery and status", () => {
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  const item = { id: ID, payload: { post: {} } };

  it("posts the id with the extension header and the session cookie", async () => {
    const fetchImpl = vi.fn(reply(200, { ok: true }));
    expect(await deliverReply(item, { fetchImpl })).toEqual({ outcome: "delivered" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.mycellios.com/agent/api/browser-x/send");
    expect(init.credentials).toBe("include");
    expect((init.headers as Record<string, string>)["x-mycellios-extension"]).toBe("1");
    expect(JSON.parse(init.body as string)).toEqual({ clientMessageId: ID, payload: { post: {} } });
  });

  it("separates what cannot have arrived from what may have", async () => {
    expect(await deliverReply(item, { fetchImpl: reply(400, { ok: false, error: "invalid_request" }) })).toEqual({ outcome: "rejected", error: "invalid_request" });
    expect(await deliverReply(item, { fetchImpl: reply(401, { ok: false, error: "signed_out", reached: false }) })).toMatchObject({ outcome: "retry", maybeArrived: false });
    expect(await deliverReply(item, { fetchImpl: reply(502, { ok: false, error: "failed", reached: true }) })).toMatchObject({ outcome: "retry", maybeArrived: true });
    expect(await deliverReply(item, { fetchImpl: reply(503, {}) })).toMatchObject({ outcome: "retry", maybeArrived: true });
    const broken = async () => { throw new TypeError("network"); };
    expect(await deliverReply(item, { fetchImpl: broken, online: true })).toMatchObject({ outcome: "retry", maybeArrived: true });
    expect(await deliverReply(item, { fetchImpl: broken, online: false })).toMatchObject({ outcome: "retry", maybeArrived: false });
  });

  it("asks for the status with a POST, which carries the extension's origin", async () => {
    const fetchImpl = vi.fn(reply(200, { ready: true }));
    await readStatus(fetchImpl);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.mycellios.com/agent/api/browser-x/status");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect((init.headers as Record<string, string>)["x-mycellios-extension"]).toBe("1");
  });

  it("maps the server's answers to ready or one of three blocked reasons", async () => {
    expect(await readStatus(reply(200, { ready: true }))).toEqual({ ready: true });
    expect(await readStatus(reply(200, { ready: false, reason: "no-x-agent", hint: "Add it" }))).toEqual({ ready: false, reason: "no-x-agent", hint: "Add it" });
    expect(await readStatus(reply(401, { ready: false, reason: "signed-out", hint: "" }))).toMatchObject({ reason: "signed-out" });
    expect(await readStatus(reply(401, "nope"))).toMatchObject({ reason: "signed-out" });
    expect(await readStatus(reply(500, { error: "x" }))).toMatchObject({ reason: "server-failed" });
    expect(await readStatus(async () => { throw new Error("down"); })).toMatchObject({ reason: "server-failed" });
  });

  it("accepts only X's own pages as the content script's origin", () => {
    expect(isXAddress("https://x.com/home")).toBe(true);
    expect(isXAddress("https://twitter.com/a/status/1")).toBe(true);
    expect(isXAddress("https://x.com.evil.example/")).toBe(false);
    expect(isXAddress("http://x.com/")).toBe(false);
    expect(isXAddress("https://www.mycellios.com/")).toBe(false);
  });
});

it("notifies when a full outbox drops its oldest reply", async () => {
  const { createOutbox, OUTBOX_MAX_ITEMS } = outbox;
  let items: unknown[] = [];
  const notify = vi.fn();
  const box = createOutbox({ store: { get: async () => structuredClone(items), set: async (next: unknown[]) => { items = next; } },
    alarms: { create: vi.fn(), clear: vi.fn() }, notify, deliver: async () => ({ ok: false, error: "down", reached: false }) });
  for (let i = 0; i <= OUTBOX_MAX_ITEMS; i++) await box.enqueue(`id-${i}`, {});
  expect(notify).toHaveBeenCalledWith("dropped", expect.objectContaining({ id: "id-0", error: "capacity" }));
  expect(items).toHaveLength(OUTBOX_MAX_ITEMS);
});
