// X replies: the service worker's outbox. A reply the person sent is kept in chrome.storage.local
// under a stable id (also the server's clientMessageId) until the server accepts it, so a closed
// laptop, a signed-out session or an unreachable server cannot lose it. The server answers a repeated
// id with its first receipt for a day, which is why a retry can never start a second conversation.
export const OUTBOX_KEY = "mycellios.x.outbox";
export const OUTBOX_ALARM = "mycellios-x-outbox";
/** Wait after the 1st, 2nd, ... failed attempt; the last step repeats. */
export const RETRY_LADDER_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000];
/** An item no attempt can have reached the server with is dropped after this long. */
export const NEVER_SENT_TTL_MS = 7 * 24 * 3_600_000;
/** An item an attempt may have delivered is dropped this long after that attempt: the server's receipt lasts a day. */
export const POSSIBLY_SENT_TTL_MS = 23 * 3_600_000;
export const OUTBOX_MAX_ITEMS = 100;

export const retryDelay = (attempts) => RETRY_LADDER_MS[Math.min(Math.max(attempts, 1), RETRY_LADDER_MS.length) - 1];

/** Why an item should go: never sent for 7 days, or 23 hours after an attempt that may have arrived. */
export function expiry(item, at) {
  if (typeof item.reachedAt === "number") return at - item.reachedAt >= POSSIBLY_SENT_TTL_MS ? "possibly-sent" : null;
  return at - item.createdAt >= NEVER_SENT_TTL_MS ? "never-sent" : null;
}

/**
 * `store` reads and writes the item list, `alarms` is chrome.alarms, `notify(kind, item)` tells the person,
 * and `deliver(item)` makes one attempt and answers one of:
 *   { outcome: "delivered" }
 *   { outcome: "rejected", error }                 the server will never accept it
 *   { outcome: "retry", error, maybeArrived }      not accepted; maybeArrived when it may have reached the server
 */
export function createOutbox({ store, alarms, notify, deliver, now = Date.now }) {
  let chain = Promise.resolve();
  const exclusive = (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };

  async function schedule(items) {
    if (!items.length) return alarms.clear(OUTBOX_ALARM);
    const next = Math.min(...items.map((item) => item.nextAt));
    // Chrome does not fire an alarm sooner than 30 seconds after it is set.
    return alarms.create(OUTBOX_ALARM, { when: Math.max(next, now() + 1_000) });
  }

  async function attempt(items, item) {
    const at = now();
    // An attempt that never reports back (the worker is stopped mid-request) must count as possibly
    // delivered, so the intent is saved before the request leaves.
    item.inFlight = at;
    await store.set(items);
    let result;
    try {
      result = await deliver(item);
    } catch {
      result = { outcome: "retry", error: "failed", maybeArrived: true };
    }
    delete item.inFlight;
    item.attempts += 1;
    item.lastAttemptAt = at;
    if (result.outcome === "delivered") {
      items.splice(items.indexOf(item), 1);
      if (item.attempts > 1) await notify("delivered", item);
    } else if (result.outcome === "rejected") {
      items.splice(items.indexOf(item), 1);
      await notify("dropped", { ...item, error: result.error });
    } else {
      item.error = String(result.error ?? "failed").slice(0, 120);
      if (result.maybeArrived && typeof item.reachedAt !== "number") item.reachedAt = at;
      item.nextAt = now() + retryDelay(item.attempts);
    }
    await store.set(items);
  }

  async function run({ force = false, only } = {}) {
    const items = await store.get();
    const at = now();
    // Items an earlier worker life left mid-request may have arrived.
    for (const item of items) {
      if (typeof item.inFlight === "number") {
        item.reachedAt ??= item.inFlight;
        delete item.inFlight;
      }
    }
    for (const item of [...items]) {
      if (expiry(item, at)) {
        items.splice(items.indexOf(item), 1);
        await store.set(items);
        await notify(item.reachedAt ? "unconfirmed" : "dropped", { ...item, error: "expired" });
      }
    }
    for (const item of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
      if (only !== undefined && item.id !== only) continue;
      if (!force && item.nextAt > now()) continue;
      await attempt(items, item);
    }
    await store.set(items);
    await schedule(items);
    return items.length;
  }

  return {
    /** Keeps a reply and makes its first attempt now. The same id is kept once. */
    enqueue: (id, payload) =>
      exclusive(async () => {
        const items = await store.get();
        if (!items.some((item) => item.id === id)) {
          if (items.length >= OUTBOX_MAX_ITEMS) await notify("dropped", { ...items.shift(), error: "capacity" });
          items.push({ id, payload, createdAt: now(), attempts: 0, nextAt: now(), error: "" });
          await store.set(items);
        }
        return run({ only: id });
      }),
    /** Tries every due item; `force` also tries the ones still waiting (the side panel just opened). */
    flush: (options) => exclusive(() => run(options)),
    list: () => store.get(),
  };
}

/** The outbox kept in chrome.storage.local. */
export const chromeStore = (storage = globalThis.chrome?.storage?.local) => ({
  async get() {
    const saved = (await storage.get(OUTBOX_KEY))[OUTBOX_KEY];
    return Array.isArray(saved) ? saved : [];
  },
  set: (items) => storage.set({ [OUTBOX_KEY]: items }),
});
