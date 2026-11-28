import { describe, expect, it } from "vitest";
import { installServiceWorker, type ServiceWorkerScope } from "./service-worker.js";
import {
  isShareTargetRequest,
  SHARE_CACHE,
  SHARE_TTL_MS,
  storeSharedForm,
  takeSharedContent,
} from "./share-target.js";

const ORIGIN = "https://app.example.com";
const ID = "3f2b0c9e-1d2a-4c5b-8e7f-0a1b2c3d4e5f";

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  return {
    stores,
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (key: string) => store.get(key)?.clone(),
        put: async (key: string, response: Response) => { store.set(key, response); },
        delete: async (key: string) => store.delete(key),
      } as unknown as Cache;
    },
    delete: async (name: string) => stores.delete(name),
    keys: async () => [...stores.keys()],
  };
}

function shareRequest(form: FormData, path = "/share-target", headers?: Record<string, string>) {
  return new Request(`${ORIGIN}${path}`, { method: "POST", body: form, headers });
}

describe("PWA share target", () => {
  it("matches only a same-origin POST to the share action inside the base", () => {
    expect(isShareTargetRequest({ method: "POST", url: `${ORIGIN}/share-target` }, ORIGIN, "")).toBe(true);
    expect(isShareTargetRequest({ method: "POST", url: `${ORIGIN}/agent/share-target` }, ORIGIN, "/agent")).toBe(true);
    expect(isShareTargetRequest({ method: "GET", url: `${ORIGIN}/share-target` }, ORIGIN, "")).toBe(false);
    expect(isShareTargetRequest({ method: "POST", url: `${ORIGIN}/share-target` }, ORIGIN, "/agent")).toBe(false);
    expect(isShareTargetRequest({ method: "POST", url: "https://evil.example/share-target" }, ORIGIN, "")).toBe(false);
    expect(isShareTargetRequest({ method: "POST", url: `${ORIGIN}/share-target/x` }, ORIGIN, "")).toBe(false);
  });

  it("keeps the share in its own cache and opens the app, which reads it exactly once", async () => {
    const caches = fakeCaches();
    const form = new FormData();
    form.set("title", "Article");
    form.set("text", "Look at this");
    form.set("url", "https://example.org/a");
    form.append("files", new File(["hello"], "notes.txt", { type: "text/plain" }));
    const response = await storeSharedForm(caches, shareRequest(form, "/agent/share-target"), ORIGIN, "/agent", 1000, ID);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/agent/app?share=${ID}`);
    expect([...caches.stores.keys()]).toEqual([SHARE_CACHE]);

    const content = await takeSharedContent(ID, ORIGIN, "/agent", caches, 2000);
    expect(content).toMatchObject({ title: "Article", text: "Look at this", url: "https://example.org/a" });
    expect(content?.files).toHaveLength(1);
    expect(content?.files[0]?.name).toBe("notes.txt");
    expect(await content?.files[0]?.text()).toBe("hello");
    expect(caches.stores.has(SHARE_CACHE)).toBe(false);
    expect(await takeSharedContent(ID, ORIGIN, "/agent", caches, 2000)).toBeNull();
  });

  it("bounds text, file count, total size and file names", async () => {
    const caches = fakeCaches();
    const form = new FormData();
    form.set("text", "x".repeat(40_000));
    for (let index = 0; index < 25; index++) form.append("files", new File(["a"], `../f\u0000${index}.txt`, { type: "text/plain" }));
    form.append("files", new File([new Uint8Array(51 * 1024 * 1024)], "huge.zip", { type: "application/zip" }));
    await storeSharedForm(caches, shareRequest(form), ORIGIN, "", 0, ID);
    const content = await takeSharedContent(ID, ORIGIN, "", caches, 0);
    expect(content?.text).toHaveLength(32_000);
    expect(content?.files).toHaveLength(20);
    expect(content?.files.every((file) => !file.name.includes("/") && !file.name.includes("\u0000"))).toBe(true);
    expect(content?.files.some((file) => file.name === "huge.zip")).toBe(false);
  });

  it("refuses an oversized body unread and ignores empty, expired or unknown shares", async () => {
    const caches = fakeCaches();
    const big = await storeSharedForm(caches, shareRequest(new FormData(), "/share-target", { "content-length": String(60 * 1024 * 1024) }), ORIGIN, "", 0, ID);
    expect(big.headers.get("location")).toBe(`${ORIGIN}/app?share=rejected`);
    const empty = await storeSharedForm(caches, shareRequest(new FormData()), ORIGIN, "", 0, ID);
    expect(empty.headers.get("location")).toBe(`${ORIGIN}/app?share=rejected`);
    expect(caches.stores.size).toBe(0);

    const form = new FormData();
    form.set("text", "later");
    await storeSharedForm(caches, shareRequest(form), ORIGIN, "", 0, ID);
    expect(await takeSharedContent("not a valid id", ORIGIN, "", caches, 0)).toBeNull();
    expect(await takeSharedContent(ID, ORIGIN, "", caches, SHARE_TTL_MS + 1)).toBeNull();
    expect(await takeSharedContent(ID, ORIGIN, "", undefined, 0)).toBeNull();
  });

  it("replaces a share that was never opened", async () => {
    const caches = fakeCaches();
    const first = new FormData(); first.set("text", "first");
    const second = new FormData(); second.set("text", "second");
    await storeSharedForm(caches, shareRequest(first), ORIGIN, "", 0, ID);
    const other = "aaaaaaaa-1111-2222-3333-444444444444";
    await storeSharedForm(caches, shareRequest(second), ORIGIN, "", 0, other);
    expect(await takeSharedContent(ID, ORIGIN, "", caches, 0)).toBeNull();
    expect((await takeSharedContent(other, ORIGIN, "", caches, 0))?.text).toBe("second");
  });

  it("is answered by the installed service worker, while other POSTs pass through", async () => {
    const caches = fakeCaches();
    const listeners = new Map<string, (event: unknown) => void>();
    installServiceWorker({
      location: { origin: ORIGIN },
      caches: caches as unknown as CacheStorage,
      clients: { matchAll: async () => [], openWindow: async () => undefined },
      registration: { waiting: null },
      skipWaiting: async () => undefined,
      fetch: async () => new Response("network"),
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    } as unknown as ServiceWorkerScope, ["/agent/"], "shell-cache-agent-20261128000000");
    const dispatch = (request: Request) => {
      let response: Promise<Response> | undefined;
      listeners.get("fetch")!({ request, respondWith: (value: Promise<Response>) => { response = value; }, waitUntil: () => undefined });
      return response;
    };
    const form = new FormData();
    form.set("text", "hi");
    const answered = await dispatch(shareRequest(form, "/agent/share-target"));
    expect(answered?.status).toBe(303);
    expect(answered?.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/agent/app\\?share=[a-f0-9-]{36}$`));
    expect(dispatch(new Request(`${ORIGIN}/agent/api/upload`, { method: "POST", body: "x" }))).toBeUndefined();
  });
});
