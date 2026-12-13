import { createHash } from "node:crypto";
import type { SecretContext, SecretStore } from "@mycellios/adapter-kit";
import { INFISICAL_REF_PREFIX } from "./infisical-secret-store.js";

const UNCACHED = Symbol("uncached secret store");

/**
 * The store behind the cache, for reads that fence a write against the row's current value
 * (an OAuth refresh being persisted or a credential being retired): those always open again.
 */
export function uncachedSecretStore<T extends Pick<SecretStore, "load">>(store: T): T {
  return ((store as unknown as Record<symbol, T | undefined>)[UNCACHED]) ?? store;
}

/**
 * Opening a locally sealed secret derives its key with scrypt (tens of milliseconds on the
 * shared thread pool), and a turn opens several: the model credential, the Mico's
 * environment, command secrets and saved login redactions. The same sealed value for the same
 * record always opens to the same plaintext, so the worker keeps the opened value briefly,
 * keyed by record id and a digest of the sealed value (specs/warm-turn-context/spec.md).
 *
 * The secret row is still read on every turn by its caller, so a deleted or revoked
 * credential is never loaded, and a rotated one has a different sealed value. Remote
 * references (Infisical) keep their own cache and invalidation and pass straight through.
 * A failed open is never kept, and any change notification clears everything.
 */
export function withSecretLoadCache(
  store: SecretStore,
  options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
): SecretStore {
  const ttlMs = options.ttlMs ?? 10 * 60_000;
  const maxEntries = options.maxEntries ?? 512;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { at: number; value: Promise<string> }>();
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = store.onChange?.(() => entries.clear());
  } catch {
    unsubscribe = undefined;
  }
  const load = (ref: string, context: SecretContext): Promise<string> => {
    const recordId = typeof context === "string" ? context : context?.recordId;
    if (!recordId || typeof ref !== "string" || ref.startsWith(INFISICAL_REF_PREFIX)) return store.load(ref, context);
    const key = `${recordId}\n${createHash("sha256").update(ref).digest("hex")}`;
    const cached = entries.get(key);
    if (cached && now() - cached.at < ttlMs) return cached.value;
    entries.delete(key);
    const value = Promise.resolve(store.load(ref, context));
    const current = { at: now(), value };
    entries.set(key, current);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    value.catch(() => {
      if (entries.get(key) === current) entries.delete(key);
    });
    return value;
  };
  return new Proxy(store, {
    get(target, property, receiver) {
      if (property === "load") return load;
      if (property === UNCACHED) return target;
      if (property === "close") {
        return async () => {
          entries.clear();
          unsubscribe?.();
          return target.close();
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
