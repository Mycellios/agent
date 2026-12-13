/**
 * Host-served page runtime for hosted apps (`_mycellios/runtime.js`, same origin as the
 * sandboxed files). It only wraps `postMessage` to the parent host and awaits replies
 * by id; the host stays the authority for every capability and every call.
 *
 * `mycellios.use(name)` resolves to a frozen namespace, or `null` when the capability is
 * unknown, not declared by this revision, unavailable, refused or the host never answers.
 */
import {
  HOSTED_WEB_DB_LIMITS,
  HOSTED_WEB_RUNTIME_DIR,
  HOSTED_WEB_RUNTIME_PATH,
  HOSTED_WEB_ROOM_LIMITS,
  HOSTED_WEB_SELF_LIMITS,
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
  // Refusals carry a stable code (connectors and model): "not_connected", "allowance_exhausted".
  const call = async (body, timeoutMs) => {
    const reply = await ask(STORAGE, body, timeoutMs || 60000);
    if (!reply) {
      const error = new Error("The app host did not answer.");
      error.code = "timeout";
      throw error;
    }
    if (reply.ok !== true) {
      const error = new Error(typeof reply.error === "string" ? reply.error : "The request failed.");
      if (typeof reply.code === "string") error.code = reply.code;
      throw error;
    }
    return reply;
  };
  const version = (options) =>
    options && typeof options.ifVersion === "number" ? { ifVersion: options.ifVersion } : {};
  const clause = (item) =>
    Array.isArray(item) ? { field: item[0], op: item[1], value: item[2] } : item;
  const order = (item) =>
    typeof item === "string"
      ? { field: item, direction: "asc" }
      : Array.isArray(item)
        ? { field: item[0], direction: item[1] || "asc" }
        : { field: item && item.field, direction: (item && item.direction) || "asc" };
  // orderBy: "field", ["field", "desc"], { field, direction } or a list of those.
  const orders = (value) =>
    value == null
      ? []
      : typeof value === "string" || (Array.isArray(value) && typeof value[0] === "string")
        ? [order(value)]
        : (Array.isArray(value) ? value : [value]).map(order);
  const queryBody = (path, options) => {
    const body = { op: "db.query", path };
    const o = options || {};
    if (o.where) body.where = (Array.isArray(o.where) && !Array.isArray(o.where[0]) && typeof o.where[0] === "string" ? [o.where] : [].concat(o.where)).map(clause);
    if (o.orderBy) body.orderBy = orders(o.orderBy);
    if (typeof o.limit === "number") body.limit = o.limit;
    return body;
  };
  const randomId = () => {
    const bytes = new Uint8Array(10);
    g.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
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
    // Documents and collections shared with the people who can open the app; the host checks
    // the viewer's role against the author's rules on every call.
    db: () => {
      const docRef = (path) =>
        Object.freeze({
          kind: "doc",
          path,
          get: async () => (await call({ op: "db.get", path })).result.doc || null,
          set: async (value, options) =>
            (await call(Object.assign({ op: "db.set", path, value }, version(options)))).result,
          update: async (fields, options) =>
            (await call(Object.assign({ op: "db.update", path, fields }, version(options)))).result,
          delete: async (options) =>
            (await call(Object.assign({ op: "db.delete", path }, version(options)))).result,
        });
      const queryRef = (path, options) =>
        Object.freeze({
          kind: "query",
          path,
          options: options || {},
          get: async () => (await call(queryBody(path, options))).result.docs || [],
        });
      const collectionRef = (path) =>
        Object.freeze({
          kind: "query",
          path,
          options: {},
          doc: (id) => docRef(path + "/" + id),
          add: async (value) => {
            const ref = docRef(path + "/" + randomId());
            await ref.set(value, { ifVersion: 0 });
            return ref;
          },
          query: (options) => queryRef(path, options).get(),
          get: () => queryRef(path).get(),
        });
      const live = new Set();
      // Polls while the page is visible and calls the handler only when the answer changed.
      const subscribe = (target, handler, onError) => {
        if (!target || (target.kind !== "doc" && target.kind !== "query") || typeof handler !== "function")
          throw new TypeError("subscribe(docOrQuery, handler)");
        if (live.size >= ${HOSTED_WEB_DB_LIMITS.subscriptions}) throw new Error("Too many live subscriptions.");
        let etag;
        let timer;
        let busy = false;
        let stopped = false;
        const body = () =>
          target.kind === "doc" ? { op: "db.get", path: target.path } : queryBody(target.path, target.options);
        const schedule = () => {
          if (!stopped) timer = g.setTimeout(poll, ${HOSTED_WEB_DB_LIMITS.pollMs});
        };
        const poll = async () => {
          g.clearTimeout(timer);
          if (stopped) return;
          if (busy) return;
          if (g.document && g.document.visibilityState === "hidden") return schedule();
          busy = true;
          try {
            const reply = await call(Object.assign(body(), etag ? { etag } : {}));
            const result = reply.result;
            if (!stopped && !result.unchanged) {
              etag = result.etag;
              handler(target.kind === "doc" ? result.doc || null : result.docs || []);
            }
          } catch (error) {
            if (!stopped && typeof onError === "function") onError(error);
          } finally {
            busy = false;
          }
          schedule();
        };
        const onVisible = () => {
          if (!g.document || g.document.visibilityState !== "hidden") poll();
        };
        g.addEventListener("visibilitychange", onVisible);
        const stop = () => {
          stopped = true;
          g.clearTimeout(timer);
          g.removeEventListener("visibilitychange", onVisible);
          live.delete(stop);
        };
        live.add(stop);
        poll();
        return stop;
      };
      return Object.freeze({ doc: docRef, collection: collectionRef, query: queryRef, subscribe });
    },
    // Calls one allowlisted tool with the viewer's own connection; the result is plain data.
    connectors: () =>
      Object.freeze({
        call: async (server, tool, input) => {
          const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
          return (await call({ op: "connectors.call", server: String(server), tool: String(tool), input: args }, 60000))
            .result;
        },
      }),
    // Asks the default model (text, or [{ role, content }] ending with the user); paid by the viewer.
    // The whole answer arrives at once; onText, when given, receives it before ask resolves.
    model: () =>
      Object.freeze({
        ask: async (input, options) => {
          const reply = await call({ op: "model.ask", input }, 150000);
          const text = reply.result && typeof reply.result.text === "string" ? reply.result.text : "";
          if (options && typeof options.onText === "function") {
            try {
              options.onText(text);
            } catch {}
          }
          return text;
        },
      }),
    // Narrated demo videos of a public website, paid from the viewer's Credits. The host shows its
    // own price card for every record(); the page never sees the purchase key.
    video: () =>
      Object.freeze({
        quote: async (screenplay) => (await call({ op: "video.quote", screenplay }, 60000)).result,
        record: async (screenplay) => (await call({ op: "video.record", screenplay }, 180000)).result,
        status: async (id) => (await call({ op: "video.status", recording: String(id) })).result,
        file: async (id) => {
          const reply = await call({ op: "video.file", recording: String(id) }, 120000);
          return new g.Blob([reply.data], { type: reply.mimeType });
        },
        list: async () => (await call({ op: "video.list" })).result.recordings,
        release: async (id) => (await call({ op: "video.release", recording: String(id) }, 60000)).result.released === true,
      }),
    assets: () => Object.freeze({
      put: async (data) => (await call({ op: "assets.put", data }, 60000)).result,
      open: async (assetId) => (await call({ op: "assets.open", assetId: String(assetId) })).result,
    }),
    // Presence and short text among the people viewing the app; posting needs interact.
    room: () => {
      let after;
      let present = 0;
      const take = (result) => {
        present = typeof result.present === "number" ? result.present : 0;
        if (result.messages && result.messages.length) after = result.messages[result.messages.length - 1].at;
        return result;
      };
      return Object.freeze({
        poll: async () => take((await call({ op: "room.poll", ...(after ? { after } : {}) })).result),
        post: async (text) => (await call({ op: "room.post", text: String(text == null ? "" : text) })).result,
        present: () => present,
        subscribe: (handler, onError) => {
          let timer;
          let busy = false;
          let stopped = false;
          const schedule = () => {
            if (!stopped) timer = g.setTimeout(poll, ${HOSTED_WEB_ROOM_LIMITS.pollMs});
          };
          const poll = async () => {
            if (stopped || busy) return;
            if (g.document && g.document.visibilityState === "hidden") return schedule();
            busy = true;
            try {
              const result = take((await call({ op: "room.poll", ...(after ? { after } : {}) })).result);
              if (!stopped && result.messages.length && typeof handler === "function")
                handler(result.messages, result.present);
            } catch (error) {
              if (!stopped && typeof onError === "function") onError(error);
            } finally {
              busy = false;
            }
            schedule();
          };
          poll();
          return () => {
            stopped = true;
            g.clearTimeout(timer);
          };
        },
      });
    },
    // The page as the record: interactors replace its files as a new live revision.
    self: () =>
      Object.freeze({
        save: async (input) => {
          const files = (Array.isArray(input) ? input : [])
            .slice(0, ${HOSTED_WEB_SELF_LIMITS.files})
            .map((file) => {
              if (!file || typeof file !== "object") return null;
              const path = typeof file.path === "string" ? file.path : "";
              if (!path) return null;
              if (typeof file.content === "string") return { path, content: file.content };
              if (typeof file.base64 === "string") return { path, base64: file.base64 };
              return null;
            })
            .filter(Boolean);
          if (!files.length) throw new Error("self.save(files) needs at least one {path, content}.");
          return (await call({ op: "self.save", files }, 30000)).result;
        },
      }),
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
