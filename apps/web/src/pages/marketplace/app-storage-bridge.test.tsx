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
const data = { get: vi.fn(), set: vi.fn(), delete: vi.fn(), list: vi.fn() };
const files = { put: vi.fn(), get: vi.fn(), delete: vi.fn(), list: vi.fn(), status: vi.fn() };
const viewerFn = vi.fn();
const profiles = vi.fn();
const db = { get: vi.fn(), set: vi.fn(), update: vi.fn(), delete: vi.fn(), query: vi.fn() };
function Frame({ target, consent }: { target: StorageTarget | null; consent?: CapabilityConsent }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useAppStorageBridge(ref, target, { data, files, viewer: viewerFn, profiles, db } as never, consent);
  return <iframe ref={ref} title="app" />;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  for (const fn of [...Object.values(data), ...Object.values(files), ...Object.values(db), viewerFn, profiles]) fn.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(target: StorageTarget | null, consent?: CapabilityConsent) {
  await act(async () => root.render(<Frame target={target} consent={consent} />));
  const frame = host.querySelector("iframe")!.contentWindow!;
  const replies: unknown[] = [];
  const transfers: unknown[] = [];
  vi.spyOn(frame, "postMessage").mockImplementation(((
    message: unknown,
    _origin: string,
    transfer?: unknown[],
  ) => {
    replies.push(message);
    transfers.push(transfer ?? []);
  }) as never);
  return { frame, replies, transfers };
}
async function send(source: Window | null, body: unknown) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: body, source }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const message = (body: object) => ({ type: APP_STORAGE_MESSAGE, id: "r1", ...body });
const site = (grants: Partial<StorageTarget> = {}): StorageTarget => ({
  id: "site-a",
  preview: false,
  storage: true,
  files: false,
  ...grants,
});

it("answers the rendered app with data scoped by the host, not by the message", async () => {
  const { frame, replies } = await mount(site());
  data.get.mockResolvedValue({ found: true, value: { zoom: 2 } });
  await send(frame, message({ op: "get", key: "projects/a" }));
  expect(data.get).toHaveBeenCalledWith({ id: "site-a", preview: false, key: "projects/a" });
  expect(replies).toEqual([
    { type: APP_STORAGE_MESSAGE, id: "r1", ok: true, found: true, value: { zoom: 2 } },
  ]);
  data.set.mockResolvedValue({ keys: 1, bytes: 10 });
  await send(frame, message({ op: "set", key: "k", value: [1, null], id: "r2" }));
  expect(data.set).toHaveBeenCalledWith({
    id: "site-a",
    preview: false,
    key: "k",
    value: [1, null],
  });
  expect(replies.at(-1)).toMatchObject({ id: "r2", ok: true, usage: { keys: 1, bytes: 10 } });
});
it("ignores other windows, malformed requests and apps without grants", async () => {
  const { frame, replies } = await mount(site({ preview: true }));
  await send(window, message({ op: "get", key: "k" }));
  await send(null, message({ op: "get", key: "k" }));
  await send(frame, message({ op: "get", key: "bad key" }));
  await send(frame, message({ op: "get", key: "k", siteId: "other" }));
  await send(frame, message({ op: "delete" }));
  await send(frame, { type: "other", op: "get" });
  expect(data.get).not.toHaveBeenCalled();
  expect(replies).toEqual([]);

  const disabled = await mount(site({ storage: false, files: false }));
  await send(disabled.frame, message({ op: "get", key: "k" }));
  expect(data.get).not.toHaveBeenCalled();
  expect(disabled.replies).toEqual([]);
});
it("reports server errors back to the app without throwing in the host", async () => {
  const { frame, replies } = await mount(site());
  data.set.mockRejectedValue(new Error("Esta app ya usa sus 5 MB de datos."));
  await send(frame, message({ op: "set", key: "k", value: "x" }));
  expect(replies).toEqual([
    { type: APP_STORAGE_MESSAGE, id: "r1", ok: false, error: "Esta app ya usa sus 5 MB de datos." },
  ]);
});
it("keeps each grant separate: files need the files grant and vice versa", async () => {
  const dataOnly = await mount(site());
  await send(dataOnly.frame, message({ op: "file.list" }));
  expect(files.list).not.toHaveBeenCalled();
  expect(dataOnly.replies).toEqual([
    { type: APP_STORAGE_MESSAGE, id: "r1", ok: false, error: "Esta app no tiene ese permiso." },
  ]);
  const filesOnly = await mount(site({ storage: false, files: true }));
  await send(filesOnly.frame, message({ op: "get", key: "k" }));
  expect(data.get).not.toHaveBeenCalled();
  expect(filesOnly.replies.at(-1)).toMatchObject({
    ok: false,
    error: "Esta app no tiene ese permiso.",
  });
});
it("uploads bytes as base64 and returns downloaded bytes as a transferred buffer", async () => {
  const { frame, replies, transfers } = await mount(site({ storage: false, files: true }));
  files.put.mockResolvedValue({ files: 1, bytes: 3 });
  const buffer = new TextEncoder().encode("abc").buffer;
  await send(
    frame,
    message({ op: "file.put", name: "clips/a.mp4", mimeType: "video/mp4", data: buffer }),
  );
  expect(files.put).toHaveBeenCalledWith({
    id: "site-a",
    preview: false,
    name: "clips/a.mp4",
    mimeType: "video/mp4",
    contentBase64: btoa("abc"),
  });
  expect(replies.at(-1)).toMatchObject({ ok: true, usage: { files: 1, bytes: 3 } });
  files.get.mockResolvedValue({ mimeType: "video/mp4", contentBase64: btoa("xyz") });
  await send(frame, message({ op: "file.get", name: "clips/a.mp4", id: "r2" }));
  const reply = replies.at(-1) as { data: ArrayBuffer; mimeType: string; ok: boolean };
  expect(reply.ok).toBe(true);
  expect(reply.mimeType).toBe("video/mp4");
  expect(new TextDecoder().decode(reply.data)).toBe("xyz");
  expect(transfers.at(-1)).toEqual([reply.data]);
});

const use = (name: unknown, id = "u1") => ({ type: APP_USE_MESSAGE, id, name });
const viewer = (answer: boolean | null, remembered: string[] = []) => ({
  remembered: vi.fn((name: string) => remembered.includes(name)),
  ask: vi.fn(() => (answer === null ? new Promise<boolean>(() => {}) : Promise.resolve(answer))),
});

it("answers mycellios.use with the frozen revision's grants only, for its own iframe", async () => {
  const consent = viewer(true, ["storage"]);
  const { frame, replies } = await mount(site({ downloads: true }), consent);
  await send(frame, use("storage"));
  await send(frame, use("downloads", "u2"));
  await send(frame, use("files", "u3"));
  await send(frame, use("db", "u4"));
  await send(window, use("storage", "u5"));
  expect(replies).toEqual([
    { type: APP_USE_MESSAGE, id: "u1", ok: true, available: true },
    { type: APP_USE_MESSAGE, id: "u2", ok: true, available: true },
    { type: APP_USE_MESSAGE, id: "u3", ok: true, available: false },
    { type: APP_USE_MESSAGE, id: "u4", ok: true, available: false },
  ]);
  // Downloads need no prompt; an undeclared capability is never offered to the viewer.
  expect(consent.ask).not.toHaveBeenCalled();
  expect(files.status).not.toHaveBeenCalled();
});

it("offers files only when declared and enabled by the deployment", async () => {
  files.status.mockResolvedValue({ available: false });
  const off = await mount(site({ storage: false, files: true }), viewer(true));
  await send(off.frame, use("files"));
  expect(off.replies).toEqual([{ type: APP_USE_MESSAGE, id: "u1", ok: true, available: false }]);
  files.status.mockResolvedValue({ available: true });
  const on = await mount(site({ id: "site-b", storage: false, files: true }), viewer(true));
  await send(on.frame, use("files"));
  expect(on.replies.at(-1)).toEqual({ type: APP_USE_MESSAGE, id: "u1", ok: true, available: true });
});

it("asks the viewer once, reports that it is asking and honours a refusal for the page load", async () => {
  const consent = viewer(false);
  const { frame, replies } = await mount(site(), consent);
  await send(frame, use("storage"));
  await send(frame, use("storage", "u2"));
  expect(consent.ask).toHaveBeenCalledTimes(1);
  expect(replies).toEqual([
    { type: APP_USE_MESSAGE, id: "u1", state: "asking" },
    { type: APP_USE_MESSAGE, id: "u1", ok: true, available: false },
    { type: APP_USE_MESSAGE, id: "u2", ok: true, available: false },
  ]);
  // Raw messages cannot bypass the refusal.
  await send(frame, message({ op: "get", key: "k" }));
  expect(data.get).not.toHaveBeenCalled();
  expect(replies.at(-1)).toMatchObject({ type: APP_STORAGE_MESSAGE, id: "r1", ok: false });
  // A new page load in the same frame asks again.
  await act(async () => host.querySelector("iframe")!.dispatchEvent(new Event("load")));
  await send(frame, use("storage", "u3"));
  expect(consent.ask).toHaveBeenCalledTimes(2);
});

it("keeps old storage messages working without the runtime or a prompt", async () => {
  const consent = viewer(null);
  const { frame, replies } = await mount(site(), consent);
  data.get.mockResolvedValue({ found: false, value: null });
  await send(frame, message({ op: "get", key: "k" }));
  expect(consent.ask).not.toHaveBeenCalled();
  expect(replies).toEqual([
    { type: APP_STORAGE_MESSAGE, id: "r1", ok: true, found: false, value: null },
  ]);
});

it("does not prompt in the owner's draft preview, which passes no consent", async () => {
  const { frame, replies } = await mount(site({ preview: true }));
  await send(frame, use("storage"));
  expect(replies).toEqual([{ type: APP_USE_MESSAGE, id: "u1", ok: true, available: true }]);
});

it("answers user only when declared, from the server, for its own iframe", async () => {
  viewerFn.mockResolvedValue({ isOwner: false, role: "interact", id: "a".repeat(32) });
  profiles.mockResolvedValue({ profiles: [{ id: "a".repeat(32), name: "Ada" }] });
  const { frame, replies } = await mount(site({ storage: false, user: true }));
  await send(frame, use("user"));
  expect(replies.at(-1)).toEqual({ type: APP_USE_MESSAGE, id: "u1", ok: true, available: true });
  await send(frame, message({ op: "user.get" }));
  expect(viewerFn).toHaveBeenLastCalledWith({ id: "site-a", preview: false });
  expect(replies.at(-1)).toEqual({
    type: APP_STORAGE_MESSAGE,
    id: "r1",
    ok: true,
    viewer: { isOwner: false, role: "interact", id: "a".repeat(32) },
  });
  await send(frame, message({ op: "user.profiles", ids: ["a".repeat(32)], id: "r2" }));
  expect(profiles).toHaveBeenCalledWith({ id: "site-a", preview: false, ids: ["a".repeat(32)] });
  expect(replies.at(-1)).toMatchObject({ id: "r2", ok: true, profiles: [{ name: "Ada" }] });
  // Ids are opaque hex only; anything else never reaches the server.
  await send(frame, message({ op: "user.profiles", ids: ["user-1"], id: "r3" }));
  expect(profiles).toHaveBeenCalledTimes(1);
  await send(window, message({ op: "user.get", id: "r4" }));
  expect(viewerFn).toHaveBeenCalledTimes(2);
});
it("reports user unavailable to public-only visitors and to apps that did not declare it", async () => {
  viewerFn.mockResolvedValue(null);
  const visitor = await mount(site({ storage: false, user: true }));
  await send(visitor.frame, use("user"));
  expect(visitor.replies.at(-1)).toEqual({ type: APP_USE_MESSAGE, id: "u1", ok: true, available: false });
  viewerFn.mockReset();
  const undeclared = await mount(site({ storage: true }));
  await send(undeclared.frame, use("user"));
  await send(undeclared.frame, message({ op: "user.get" }));
  expect(undeclared.replies).toEqual([
    { type: APP_USE_MESSAGE, id: "u1", ok: true, available: false },
    { type: APP_STORAGE_MESSAGE, id: "r1", ok: false, error: "Esta app no tiene ese permiso." },
  ]);
  expect(viewerFn).not.toHaveBeenCalled();
});

it("forwards db ops for its own iframe with the host target, and reports error codes", async () => {
  const { frame, replies } = await mount(site({ storage: false, db: true }));
  db.set.mockResolvedValue({ path: "tasks/t1", version: 1 });
  await send(frame, message({ op: "db.set", path: "tasks/t1", value: { title: "Milk" }, ifVersion: 0 }));
  expect(db.set).toHaveBeenCalledWith({ id: "site-a", preview: false, path: "tasks/t1", value: { title: "Milk" }, ifVersion: 0 });
  expect(replies.at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "r1", ok: true, result: { path: "tasks/t1", version: 1 } });

  db.query.mockResolvedValue({ etag: "e", docs: [] });
  await send(frame, message({ op: "db.query", path: "tasks", where: [{ field: "done", op: "==", value: false }], id: "r2" }));
  expect(db.query).toHaveBeenCalledWith({
    id: "site-a",
    preview: false,
    path: "tasks",
    where: [{ field: "done", op: "==", value: false }],
    orderBy: [],
    limit: 50,
  });

  db.update.mockRejectedValue(Object.assign(new Error("This document changed."), { code: "CONFLICT" }));
  await send(frame, message({ op: "db.update", path: "tasks/t1", fields: { done: true }, ifVersion: 3, id: "r3" }));
  expect(replies.at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "r3", ok: false, error: "This document changed.", code: "conflict" });

  // Malformed paths and a target named by the page never reach the server.
  const before = replies.length;
  await send(frame, message({ op: "db.get", path: "people/someone/x/y", id: "r4" }));
  await send(frame, message({ op: "db.get", path: "tasks/t1", id: "r5", siteId: "other" }));
  await send(window, message({ op: "db.get", path: "tasks/t1", id: "r6" }));
  expect(db.get).not.toHaveBeenCalled();
  expect(replies).toHaveLength(before);
});
it("refuses db ops and reports db unavailable when the revision did not declare it", async () => {
  const { frame, replies } = await mount(site());
  await send(frame, message({ op: "db.get", path: "tasks/t1" }));
  expect(db.get).not.toHaveBeenCalled();
  expect(replies.at(-1)).toMatchObject({ ok: false });
  await send(frame, { type: APP_USE_MESSAGE, id: "u1", name: "db" });
  expect(replies.at(-1)).toEqual({ type: APP_USE_MESSAGE, id: "u1", ok: true, available: false });
});
it("reports db available when the revision declared it", async () => {
  const { frame, replies } = await mount(site({ db: true }));
  await send(frame, { type: APP_USE_MESSAGE, id: "u2", name: "db" });
  expect(replies.at(-1)).toEqual({ type: APP_USE_MESSAGE, id: "u2", ok: true, available: true });
});
