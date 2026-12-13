import type { SecretStore } from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { uncachedSecretStore, withSecretLoadCache } from "./secret-load-cache.js";

function fakeStore() {
  const listeners: Array<(ref: string) => void> = [];
  const load = vi.fn(async (ref: string) => `plain:${ref}`);
  const store = {
    describe: () => ({ id: "test", capabilities: { rotate: false } }),
    put: vi.fn(),
    load,
    delete: vi.fn(),
    redact: (value: string) => value,
    onChange: (listener: (ref: string) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    start: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  } as unknown as SecretStore;
  return { store, load, changed: (ref: string) => { for (const listener of listeners) listener(ref); } };
}

describe("secret load cache", () => {
  it("opens the same sealed value of the same record once", async () => {
    const { store, load } = fakeStore();
    const cached = withSecretLoadCache(store);
    expect(await cached.load("v1:sealed", "secret-1")).toBe("plain:v1:sealed");
    expect(await cached.load("v1:sealed", { recordId: "secret-1" })).toBe("plain:v1:sealed");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("opens again for a rotated value, another record or after its lifetime", async () => {
    let now = 0;
    const { store, load } = fakeStore();
    const cached = withSecretLoadCache(store, { ttlMs: 1_000, now: () => now });
    await cached.load("v1:sealed", "secret-1");
    await cached.load("v1:rotated", "secret-1");
    await cached.load("v1:sealed", "secret-2");
    now = 2_000;
    await cached.load("v1:sealed", "secret-1");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("never keeps a failure and clears everything on a change notice", async () => {
    const { store, load, changed } = fakeStore();
    load.mockRejectedValueOnce(new Error("unavailable"));
    const cached = withSecretLoadCache(store);
    await expect(cached.load("v1:sealed", "secret-1")).rejects.toThrow("unavailable");
    await cached.load("v1:sealed", "secret-1");
    changed("v1:sealed");
    await cached.load("v1:sealed", "secret-1");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("passes remote references and fencing reads straight through", async () => {
    const { store, load } = fakeStore();
    const cached = withSecretLoadCache(store);
    await cached.load("infisical:v1:ref", "secret-1");
    await cached.load("infisical:v1:ref", "secret-1");
    await cached.load("v1:sealed", "secret-1");
    await uncachedSecretStore(cached).load("v1:sealed", "secret-1");
    expect(load).toHaveBeenCalledTimes(4);
    expect(uncachedSecretStore(store)).toBe(store);
  });

  it("keeps the rest of the store unchanged", async () => {
    const { store } = fakeStore();
    const cached = withSecretLoadCache(store);
    expect(cached.describe().id).toBe("test");
    await cached.close();
    expect(store.close).toHaveBeenCalled();
  });
});
