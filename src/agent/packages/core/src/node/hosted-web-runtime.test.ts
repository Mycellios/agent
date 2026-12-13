import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HOSTED_WEB_RUNTIME_SCRIPT, HOSTED_WEB_USE_MESSAGE } from "./hosted-web-runtime.js";
import { staticFilePath } from "./hosted-web-bundle.js";

type Message = Record<string, unknown> & { type: string; id: string };
type Listener = (event: { source: unknown; data: unknown }) => void;

/** Runs the served script against a fake page global whose parent records every message. */
function page() {
  const sent: Message[] = [];
  const listeners: Listener[] = [];
  const host = { postMessage: vi.fn((message: Message) => sent.push(message)) };
  const g = {
    parent: host,
    setTimeout,
    clearTimeout,
    Blob,
    addEventListener: (type: string, listener: Listener) => {
      if (type === "message") listeners.push(listener);
    },
  } as Record<string, unknown>;
  new Function("globalThis", HOSTED_WEB_RUNTIME_SCRIPT)(g);
  const runtime = g.mycellios as { version: number; use: (name: unknown) => Promise<unknown> };
  const reply = (data: unknown, source: unknown = host) => {
    for (const listener of listeners) listener({ source, data });
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { g, host, runtime, sent, reply, settle };
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.useRealTimers());

it("resolves a declared capability to a frozen namespace that calls the existing storage ops", async () => {
  const { runtime, sent, reply, settle } = page();
  expect(Object.isFrozen(runtime)).toBe(true);
  const using = runtime.use("storage");
  await settle();
  expect(sent).toEqual([{ type: HOSTED_WEB_USE_MESSAGE, id: expect.any(String), name: "storage" }]);
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const store = (await using) as Record<string, (...args: unknown[]) => Promise<unknown>>;
  expect(Object.isFrozen(store)).toBe(true);
  expect(Object.keys(store).sort()).toEqual(["delete", "get", "list", "set"]);
  // The same capability is asked once per page load.
  expect(await runtime.use("storage")).toBe(store);
  expect(sent).toHaveLength(1);

  const value = store.get!("prefs/theme");
  await settle();
  expect(sent[1]).toEqual({ type: "mycellios.storage", id: expect.any(String), op: "get", key: "prefs/theme" });
  reply({ type: "mycellios.storage", id: sent[1]!.id, ok: true, found: true, value: "dark" });
  expect(await value).toBe("dark");

  const failing = store.set!("k", 1);
  await settle();
  reply({ type: "mycellios.storage", id: sent[2]!.id, ok: false, error: "Full." });
  await expect(failing).rejects.toThrow("Full.");
});

it("resolves null for unknown names, refusals, other windows and a silent host", async () => {
  vi.useFakeTimers();
  const { runtime, sent, reply } = page();
  expect(await runtime.use("unknown-capability")).toBeNull();
  expect(await runtime.use({ name: "storage" })).toBeNull();
  expect(sent).toEqual([]);

  const files = runtime.use("files");
  await vi.advanceTimersByTimeAsync(0);
  // A reply from any other window is ignored, even with the right id.
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true }, {});
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: false });
  expect(await files).toBeNull();

  const downloads = runtime.use("downloads");
  await vi.advanceTimersByTimeAsync(5_001);
  expect(await downloads).toBeNull();
});

it("waits for the viewer while the host reports that it is asking", async () => {
  vi.useFakeTimers();
  const { runtime, sent, reply } = page();
  const storage = runtime.use("storage");
  await vi.advanceTimersByTimeAsync(0);
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, state: "asking" });
  await vi.advanceTimersByTimeAsync(60_000);
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  expect(await storage).not.toBeNull();
});

it("reserves the runtime folder so a bundle cannot shadow the host script", () => {
  expect(staticFilePath("_mycellios/runtime.js")).toBe(false);
  expect(staticFilePath("docs/_Mycellios/runtime.js")).toBe(false);
  expect(staticFilePath("app/runtime.js")).toBe(true);
});

it("asks the host again on every user call, so a withdrawn share shows at once", async () => {
  const { runtime, sent, reply, settle } = page();
  const using = runtime.use("user");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const user = (await using) as Record<string, (...args: unknown[]) => Promise<unknown>>;
  expect(Object.isFrozen(user)).toBe(true);
  expect(Object.keys(user).sort()).toEqual(["id", "isOwner", "profiles", "role"]);

  const role = user.role!();
  await settle();
  expect(sent[1]).toEqual({ type: "mycellios.storage", id: expect.any(String), op: "user.get" });
  reply({
    type: "mycellios.storage",
    id: sent[1]!.id,
    ok: true,
    viewer: { isOwner: false, role: "edit", id: "a".repeat(32) },
  });
  expect(await role).toBe("edit");

  const owner = user.isOwner!();
  await settle();
  reply({ type: "mycellios.storage", id: sent[2]!.id, ok: true, viewer: null });
  expect(await owner).toBe(false);

  const names = user.profiles!(["a".repeat(32), 7, "b".repeat(32)]);
  await settle();
  expect(sent[3]).toMatchObject({ op: "user.profiles", ids: ["a".repeat(32), "b".repeat(32)] });
  reply({ type: "mycellios.storage", id: sent[3]!.id, ok: true, profiles: [{ id: "a".repeat(32), name: "Ada" }] });
  expect(await names).toEqual([{ id: "a".repeat(32), name: "Ada" }]);
});

async function useDb() {
  const page_ = page();
  const using = page_.runtime.use("db");
  await page_.settle();
  page_.reply({ type: HOSTED_WEB_USE_MESSAGE, id: page_.sent[0]!.id, ok: true, available: true });
  const db = (await using) as {
    doc: (path: string) => Record<string, (...args: unknown[]) => Promise<unknown>> & { path: string };
    collection: (path: string) => Record<string, (...args: unknown[]) => Promise<unknown>>;
    query: (path: string, options?: unknown) => { kind: string; path: string; get: () => Promise<unknown> };
    subscribe: (target: unknown, handler: (value: unknown) => void, onError?: (error: unknown) => void) => () => void;
  };
  return { ...page_, db };
}
const last = (sent: Message[]) => sent.at(-1)!;

it("wraps db documents and queries, passing versions and the host's error codes", async () => {
  const { db, sent, reply, settle } = await useDb();
  expect(Object.isFrozen(db)).toBe(true);
  expect(Object.keys(db).sort()).toEqual(["collection", "doc", "query", "subscribe"]);
  const task = db.doc("tasks/t1");
  const saving = task.set!({ title: "Milk" }, { ifVersion: 0 });
  await settle();
  expect(last(sent)).toEqual({
    type: "mycellios.storage",
    id: expect.any(String),
    op: "db.set",
    path: "tasks/t1",
    value: { title: "Milk" },
    ifVersion: 0,
  });
  reply({ type: "mycellios.storage", id: last(sent).id, ok: false, error: "Changed.", code: "conflict" });
  await expect(saving).rejects.toMatchObject({ message: "Changed.", code: "conflict" });

  const listing = db.collection("tasks").query!({ where: ["done", "==", false], orderBy: ["n", "desc"], limit: 10 });
  await settle();
  expect(last(sent)).toMatchObject({
    op: "db.query",
    path: "tasks",
    where: [{ field: "done", op: "==", value: false }],
    orderBy: [{ field: "n", direction: "desc" }],
    limit: 10,
  });
  reply({ type: "mycellios.storage", id: last(sent).id, ok: true, result: { etag: "e", docs: [{ id: "t1" }] } });
  expect(await listing).toEqual([{ id: "t1" }]);

  const missing = task.get!();
  await settle();
  reply({ type: "mycellios.storage", id: last(sent).id, ok: true, result: { etag: "e", doc: null } });
  expect(await missing).toBeNull();
});

it("polls a subscription while visible, skips unchanged answers and stops on unsubscribe", async () => {
  // Only the timers the runtime uses; the page helper settles with setImmediate.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { g, db, sent, reply } = await useDb();
  const visibility: Array<() => void> = [];
  const document = { visibilityState: "visible" };
  g.document = document;
  g.addEventListener = (type: string, listener: () => void) => {
    if (type === "visibilitychange") visibility.push(listener);
  };
  g.removeEventListener = () => undefined;
  const seen: unknown[] = [];
  const stop = db.subscribe(db.query("tasks", { where: [["done", "==", false]] }), (docs) => seen.push(docs));
  await vi.advanceTimersByTimeAsync(0);
  expect(last(sent)).toMatchObject({ op: "db.query", path: "tasks", where: [{ field: "done", op: "==", value: false }] });
  expect(last(sent).etag).toBeUndefined();
  reply({ type: "mycellios.storage", id: last(sent).id, ok: true, result: { etag: "a".repeat(32), docs: [{ id: "1" }] } });
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual([[{ id: "1" }]]);

  await vi.advanceTimersByTimeAsync(4_000);
  expect(last(sent).etag).toBe("a".repeat(32));
  reply({ type: "mycellios.storage", id: last(sent).id, ok: true, result: { etag: "a".repeat(32), unchanged: true } });
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toHaveLength(1);

  // Hidden pages do not ask the host; becoming visible asks at once.
  document.visibilityState = "hidden";
  const before = sent.length;
  await vi.advanceTimersByTimeAsync(12_000);
  expect(sent).toHaveLength(before);
  document.visibilityState = "visible";
  for (const listener of visibility) listener();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(before + 1);
  reply({ type: "mycellios.storage", id: last(sent).id, ok: true, result: { etag: "b".repeat(32), docs: [] } });
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual([[{ id: "1" }], []]);

  stop();
  const stopped = sent.length;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent).toHaveLength(stopped);
});

it("calls connector tools and the model as data, with refusal codes and null when unavailable", async () => {
  const { runtime, sent, reply, settle } = page();
  const using = runtime.use("connectors");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const connectors = (await using) as { call: (...args: unknown[]) => Promise<unknown> };
  expect(Object.isFrozen(connectors)).toBe(true);
  const result = connectors.call("mcp:notes", "search", { q: "x" });
  await settle();
  expect(sent[1]).toEqual({
    type: "mycellios.storage",
    id: expect.any(String),
    op: "connectors.call",
    server: "mcp:notes",
    tool: "search",
    input: { q: "x" },
  });
  reply({ type: "mycellios.storage", id: sent[1]!.id, ok: true, result: { hits: [1] } });
  expect(await result).toEqual({ hits: [1] });
  // A non-object input goes as an empty object; the host validates the rest.
  const refused = connectors.call("mcp:notes", "search", "oops");
  await settle();
  expect(sent[2]).toMatchObject({ input: {} });
  reply({ type: "mycellios.storage", id: sent[2]!.id, ok: false, error: "Connect it.", code: "not_connected" });
  await expect(refused).rejects.toMatchObject({ message: "Connect it.", code: "not_connected" });

  const usingModel = runtime.use("model");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[3]!.id, ok: true, available: true });
  const model = (await usingModel) as { ask: (...args: unknown[]) => Promise<unknown> };
  const seen: unknown[] = [];
  const answer = model.ask("2+2?", { onText: (text: unknown) => seen.push(text) });
  await settle();
  expect(sent[4]).toMatchObject({ op: "model.ask", input: "2+2?" });
  reply({ type: "mycellios.storage", id: sent[4]!.id, ok: true, result: { text: "4" } });
  expect(await answer).toBe("4");
  expect(seen).toEqual(["4"]);
  const spent = model.ask([{ role: "user", content: "again" }]);
  await settle();
  reply({ type: "mycellios.storage", id: sent[5]!.id, ok: false, error: "Limit.", code: "allowance_exhausted" });
  await expect(spent).rejects.toMatchObject({ code: "allowance_exhausted" });
});

it("resolves null for connectors and model when the host says unavailable", async () => {
  const { runtime, sent, reply, settle } = page();
  const connectors = runtime.use("connectors");
  const model = runtime.use("model");
  await settle();
  for (const message of sent) reply({ type: HOSTED_WEB_USE_MESSAGE, id: message.id, ok: true, available: false });
  expect(await connectors).toBeNull();
  expect(await model).toBeNull();
});

it("saves the page through self with text or base64 files", async () => {
  const { runtime, sent, reply, settle } = page();
  const using = runtime.use("self");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const self = (await using) as { save: (files: unknown) => Promise<unknown> };
  expect(Object.isFrozen(self)).toBe(true);
  const saving = self.save([
    { path: "index.html", content: "<h1>x</h1>" },
    { path: "bg.png", base64: "AAAA" },
    { bad: true },
  ]);
  await settle();
  expect(sent[1]).toMatchObject({
    op: "self.save",
    files: [
      { path: "index.html", content: "<h1>x</h1>" },
      { path: "bg.png", base64: "AAAA" },
    ],
  });
  reply({ type: "mycellios.storage", id: sent[1]!.id, ok: true, result: { revision: 3 } });
  expect(await saving).toEqual({ revision: 3 });
  await expect(self.save([])).rejects.toThrow("self.save");
});

it("polls and posts in a room", async () => {
  const { runtime, sent, reply, settle } = page();
  const using = runtime.use("room");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const room = (await using) as {
    poll: () => Promise<unknown>;
    post: (text: string) => Promise<unknown>;
  };
  const polling = room.poll();
  await settle();
  expect(sent[1]).toMatchObject({ op: "room.poll" });
  const at = "2026-11-29T12:00:00.000Z";
  reply({
    type: "mycellios.storage",
    id: sent[1]!.id,
    ok: true,
    result: { present: 3, messages: [{ id: "m1", at, role: "view", text: "hi" }] },
  });
  expect(await polling).toMatchObject({ present: 3 });
  const posting = room.post("hello");
  await settle();
  expect(sent[2]).toMatchObject({ op: "room.post", text: "hello" });
  reply({
    type: "mycellios.storage",
    id: sent[2]!.id,
    ok: true,
    result: { id: "m2", at, role: "interact", text: "hello" },
  });
  expect(await posting).toMatchObject({ text: "hello" });
});
it("wraps video as data: quote, record, status, file, list and release, with no key argument anywhere", async () => {
  const { runtime, sent, reply, settle } = page();
  const using = runtime.use("video");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: true });
  const video = (await using) as Record<string, (...args: unknown[]) => Promise<unknown>>;
  expect(Object.isFrozen(video)).toBe(true);
  expect(Object.keys(video).sort()).toEqual(["file", "list", "quote", "record", "release", "status"]);
  const screenplay = { url: "https://example.com/", scenes: [{ caption: "Hi" }] };
  const id = "11111111-2222-4333-8444-555555555555";
  const answer = async (call: Promise<unknown>, index: number, body: Record<string, unknown>) => {
    await settle();
    expect(sent[index]).toEqual({ type: "mycellios.storage", id: expect.any(String), ...body });
    return { call, id: sent[index]!.id };
  };
  const quote = await answer(video.quote!(screenplay), 1, { op: "video.quote", screenplay });
  reply({ type: "mycellios.storage", id: quote.id, ok: true, result: { maximumCredits: 0.52, seconds: 180 } });
  expect(await quote.call).toEqual({ maximumCredits: 0.52, seconds: 180 });
  // record() sends the screenplay only; extra arguments (a key, a price) are never forwarded.
  const record = await answer(video.record!(screenplay, "my-key", 0), 2, { op: "video.record", screenplay });
  reply({ type: "mycellios.storage", id: record.id, state: "asking" });
  reply({ type: "mycellios.storage", id: record.id, ok: true, result: { id } });
  expect(await record.call).toEqual({ id });
  const status = await answer(video.status!(id), 3, { op: "video.status", recording: id });
  reply({ type: "mycellios.storage", id: status.id, ok: true, result: { status: "ready", seconds: 20, credits: 0.1 } });
  expect(await status.call).toEqual({ status: "ready", seconds: 20, credits: 0.1 });
  const file = await answer(video.file!(id), 4, { op: "video.file", recording: id });
  reply({ type: "mycellios.storage", id: file.id, ok: true, mimeType: "video/mp4", data: new Uint8Array([1, 2]).buffer });
  const blob = (await file.call) as Blob;
  expect(blob.type).toBe("video/mp4");
  expect(blob.size).toBe(2);
  const list = await answer(video.list!(), 5, { op: "video.list" });
  reply({ type: "mycellios.storage", id: list.id, ok: true, result: { recordings: [{ id }] } });
  expect(await list.call).toEqual([{ id }]);
  const release = await answer(video.release!(id), 6, { op: "video.release", recording: id });
  reply({ type: "mycellios.storage", id: release.id, ok: true, result: { released: true } });
  expect(await release.call).toBe(true);
  const refused = video.record!(screenplay);
  await settle();
  reply({ type: "mycellios.storage", id: sent[7]!.id, ok: false, error: "No.", code: "refused" });
  await expect(refused).rejects.toMatchObject({ code: "refused" });
});

it("resolves null for video when the host says unavailable", async () => {
  const { runtime, sent, reply, settle } = page();
  const video = runtime.use("video");
  await settle();
  reply({ type: HOSTED_WEB_USE_MESSAGE, id: sent[0]!.id, ok: true, available: false });
  expect(await video).toBeNull();
});
