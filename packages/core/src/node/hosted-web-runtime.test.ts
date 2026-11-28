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
  expect(await runtime.use("db")).toBeNull();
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
