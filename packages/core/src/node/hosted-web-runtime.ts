/**
 * Host-served page runtime for hosted apps (`_mycellios/runtime.js`, same origin as the
 * sandboxed files). It only wraps `postMessage` to the parent host and awaits replies
 * by id; the host stays the authority for every capability and every call.
 *
 * `mycellios.use(name)` resolves to a frozen namespace, or `null` when the capability is
 * unknown, not declared by this revision, unavailable, refused or the host never answers.
 */
import {
  HOSTED_WEB_RUNTIME_DIR,
  HOSTED_WEB_RUNTIME_PATH,
  HOSTED_WEB_STORAGE_MESSAGE,
  HOSTED_WEB_USE_MESSAGE,
} from "@mycellios/contracts";

/** Reserved for host files (`HOSTED_WEB_RUNTIME_DIR`): bundles cannot ship a path there. */
export { HOSTED_WEB_RUNTIME_DIR, HOSTED_WEB_RUNTIME_PATH, HOSTED_WEB_USE_MESSAGE };

// Written only against `globalThis` so tests can run it with a fake global.
export const HOSTED_WEB_RUNTIME_SCRIPT = `((g) => {
  "use strict";
  if (g.mycellios && typeof g.mycellios.use === "function") return;
  const host = g.parent;
  const STORAGE = "${HOSTED_WEB_STORAGE_MESSAGE}";
  const USE = "${HOSTED_WEB_USE_MESSAGE}";
  const pending = new Map();
  let next = 0;
  g.addEventListener("message", (event) => {
    if (!host || event.source !== host) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.id !== "string") return;
    const waiting = pending.get(data.id);
    if (!waiting || waiting.type !== data.type) return;
    if (data.state === "asking") {
      g.clearTimeout(waiting.timer);
      waiting.timer = g.setTimeout(waiting.expire, 600000);
      return;
    }
    pending.delete(data.id);
    g.clearTimeout(waiting.timer);
    waiting.resolve(data);
  });
  const ask = (type, body, timeoutMs) =>
    new Promise((resolve) => {
      if (!host || host === g) return resolve(null);
      const id = "m" + ++next + "-" + Math.random().toString(36).slice(2, 10);
      const expire = () => {
        pending.delete(id);
        resolve(null);
      };
      pending.set(id, { type, resolve, expire, timer: g.setTimeout(expire, timeoutMs) });
      try {
        host.postMessage(Object.assign({}, body, { type, id }), "*");
      } catch {
        g.clearTimeout(pending.get(id).timer);
        expire();
      }
    });
  const call = async (body) => {
    const reply = await ask(STORAGE, body, 60000);
    if (!reply) throw new Error("The app host did not answer.");
    if (reply.ok !== true)
      throw new Error(typeof reply.error === "string" ? reply.error : "The request failed.");
    return reply;
  };
  const toBlob = (data, mimeType) =>
    data instanceof g.Blob ? data : new g.Blob([data], { type: mimeType || "application/octet-stream" });
  const factories = {
    storage: () =>
      Object.freeze({
        get: async (key) => {
          const reply = await call({ op: "get", key });
          return reply.found ? reply.value : null;
        },
        set: async (key, value) => (await call({ op: "set", key, value })).usage,
        delete: async (key) => (await call({ op: "delete", key })).usage,
        list: async (prefix) => {
          const reply = await call(typeof prefix === "string" ? { op: "list", prefix } : { op: "list" });
          return { entries: reply.entries, usage: reply.usage };
        },
      }),
    files: () =>
      Object.freeze({
        put: async (name, data, mimeType) => {
          const blob = toBlob(data, mimeType);
          const type = String(mimeType || blob.type || "application/octet-stream").slice(0, 120);
          return (await call({ op: "file.put", name, mimeType: type, data: blob })).usage;
        },
        get: async (name) => {
          const reply = await call({ op: "file.get", name });
          return new g.Blob([reply.data], { type: reply.mimeType });
        },
        delete: async (name) => (await call({ op: "file.delete", name })).usage,
        list: async () => {
          const reply = await call({ op: "file.list" });
          return { entries: reply.entries, usage: reply.usage };
        },
      }),
    // Each call asks the host again, so a withdrawn share or a changed role shows at once.
    user: () => {
      const viewer = async () => (await call({ op: "user.get" })).viewer || null;
      return Object.freeze({
        isOwner: async () => {
          const current = await viewer();
          return current ? current.isOwner === true : false;
        },
        role: async () => {
          const current = await viewer();
          return current ? current.role : null;
        },
        id: async () => {
          const current = await viewer();
          return current ? current.id : null;
        },
        profiles: async (ids) => {
          const list = Array.isArray(ids) ? ids.filter((id) => typeof id === "string").slice(0, 50) : [];
          return (await call({ op: "user.profiles", ids: list })).profiles;
        },
      });
    },
    downloads: () =>
      Object.freeze({
        save: async (name, data, mimeType) => {
          const url = g.URL.createObjectURL(toBlob(data, mimeType));
          const link = g.document.createElement("a");
          link.href = url;
          link.download = String(name || "download");
          link.rel = "noopener";
          (g.document.body || g.document.documentElement).append(link);
          link.click();
          link.remove();
          g.setTimeout(() => g.URL.revokeObjectURL(url), 30000);
          return true;
        },
      }),
  };
  const granted = new Map();
  const use = (name) => {
    if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(factories, name))
      return Promise.resolve(null);
    if (!granted.has(name))
      granted.set(
        name,
        ask(USE, { name }, 5000).then((reply) =>
          reply && reply.ok === true && reply.available === true ? factories[name]() : null,
        ),
      );
    return granted.get(name);
  };
  Object.defineProperty(g, "mycellios", {
    value: Object.freeze({ version: 1, use }),
    enumerable: true,
  });
})(globalThis);
`;
