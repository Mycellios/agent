import {
  HOSTED_WEB_CAPABILITIES,
  HOSTED_WEB_CONSENT_CAPABILITIES,
  HOSTED_WEB_FILE_DEFAULTS,
  HOSTED_WEB_STORAGE_MESSAGE,
  HOSTED_WEB_USE_MESSAGE,
  type HostedWebCapability,
  HostedWebDataKey,
  HOSTED_WEB_PROFILE_LIMIT,
  HostedWebPersonId,
  HostedWebDbDeleteInput,
  HostedWebDbGetInput,
  HostedWebDbQueryInput,
  HostedWebDbSetInput,
  HostedWebDbUpdateInput,
  HostedWebConnectorServer,
  HostedWebConnectorTool,
  type HostedWebConnectorDescription,
  HostedWebModelInput,
  HostedWebSelfFile,
  HOSTED_WEB_ROOM_LIMITS,
} from "@mycellios/contracts";
import { type RefObject, useEffect, useRef } from "react";
import * as z from "zod";
import { appPath } from "../../lib/app-path";
import type { createSpaceRpc } from "../../lib/rpc";

/**
 * Capability bridge between a sandboxed Hifa Store app and its host page
 * (specs/hosted-web-platform/spec.md, Page API). The app posts `{ type, id, ... }` to
 * `parent`; the host answers `{ type, id, ok, ... | error }`.
 * - `mycellios.use` `{ name }`: whether this revision declared the capability, the
 *   deployment offers it and the viewer accepted it. Replies `available`; while the
 *   viewer is being asked the host first sends `state: "asking"`.
 * - `mycellios.storage` `storage` ops: get/set/delete/list with `key`, `value`, `prefix`.
 * - `mycellios.storage` `files` ops: file.put (`name`, `mimeType`, `data` Blob/ArrayBuffer),
 *   file.get (replies `mimeType` + transferred `data` ArrayBuffer), file.delete, file.list.
 * - `mycellios.storage` `user` ops: user.get (replies `viewer`: isOwner, role and an opaque
 *   per-app id, or null), user.profiles (`ids`; replies display names of people with access).
 *   `user` is available only to viewers the app knows: never to public-only visitors.
 * - `mycellios.storage` `db` ops (hosted-web-db.ts): db.get (`path`, `etag`), db.set (`path`,
 *   `value`, `ifVersion`), db.update (`path`, `fields`, `ifVersion`), db.delete (`path`, `ifVersion`)
 *   and db.query (`path`, `where`, `orderBy`, `limit`, `etag`). Errors carry `code` (`conflict`,
 *   `forbidden`, `not_found`, `invalid`). The server rechecks the viewer's role and the rules.
 * - `mycellios.storage` `connectors` op: connectors.call (`server`, `tool`, `input`; replies
 *   `result`). The first call per server asks the viewer, listing its allowlisted tools.
 * - `mycellios.storage` `model` op: model.ask (`input` text or messages; replies `result.text`).
 *   The first ask asks the viewer, because it spends their Credits.
 *   Refusals of those two reply `{ ok: false, error, code }` with a stable `code`.
 * Raw storage/file messages keep working for existing apps without the runtime, unless the
 * viewer refused that capability during this page load.
 */
export const APP_STORAGE_MESSAGE = HOSTED_WEB_STORAGE_MESSAGE;
export const APP_USE_MESSAGE = HOSTED_WEB_USE_MESSAGE;
/** Realm-independent: structured clones may come from another global object. */
const tag = (value: unknown) => Object.prototype.toString.call(value);
const isBlob = (value: unknown): value is Blob =>
  tag(value) === "[object Blob]" || tag(value) === "[object File]";
function isBinary(value: unknown): value is Blob | ArrayBuffer {
  return isBlob(value) || tag(value) === "[object ArrayBuffer]";
}
const id = z.string().min(1).max(64);
const base = {
  type: z.literal(APP_STORAGE_MESSAGE),
  id,
};
const Request = z.discriminatedUnion("op", [
  z.object({ ...base, op: z.literal("assets.open"), assetId: z.string().uuid() }).strict(),
  z.object({
    ...base, op: z.literal("assets.put"),
    data: z.custom<Blob | ArrayBuffer>(isBinary),
  }).strict(),
  z.object({ ...base, op: z.literal("get"), key: HostedWebDataKey }).strict(),
  z.object({ ...base, op: z.literal("set"), key: HostedWebDataKey, value: z.json() }).strict(),
  z.object({ ...base, op: z.literal("delete"), key: HostedWebDataKey }).strict(),
  z.object({ ...base, op: z.literal("list"), prefix: z.string().max(200).optional() }).strict(),
  z
    .object({
      ...base,
      op: z.literal("file.put"),
      name: HostedWebDataKey,
      mimeType: z.string().max(120),
      data: z.custom<Blob | ArrayBuffer>(isBinary),
    })
    .strict(),
  z.object({ ...base, op: z.literal("file.get"), name: HostedWebDataKey }).strict(),
  z.object({ ...base, op: z.literal("file.delete"), name: HostedWebDataKey }).strict(),
  z.object({ ...base, op: z.literal("file.list") }).strict(),
  z.object({ ...base, op: z.literal("user.get") }).strict(),
  z
    .object({
      ...base,
      op: z.literal("connectors.call"),
      server: HostedWebConnectorServer,
      tool: HostedWebConnectorTool,
      input: z.record(z.string(), z.json()),
    })
    .strict(),
  z.object({ ...base, op: z.literal("model.ask"), input: HostedWebModelInput }).strict(),
  z
    .object({
      ...base,
      op: z.literal("self.save"),
      files: z.array(HostedWebSelfFile).min(1).max(100),
    })
    .strict(),
  z
    .object({ ...base, op: z.literal("room.poll"), after: z.string().datetime().optional() })
    .strict(),
  z
    .object({
      ...base,
      op: z.literal("room.post"),
      text: z.string().trim().min(1).max(HOSTED_WEB_ROOM_LIMITS.messageChars),
    })
    .strict(),
  z
    .object({
      ...base,
      op: z.literal("user.profiles"),
      ids: z.array(HostedWebPersonId).max(HOSTED_WEB_PROFILE_LIMIT),
    })
    .strict(),
  z.object({ ...base, op: z.literal("db.get"), ...HostedWebDbGetInput.omit({ id: true, preview: true }).shape }).strict(),
  z.object({ ...base, op: z.literal("db.set"), ...HostedWebDbSetInput.omit({ id: true, preview: true }).shape }).strict(),
  z
    .object({ ...base, op: z.literal("db.update"), ...HostedWebDbUpdateInput.omit({ id: true, preview: true }).shape })
    .strict(),
  z
    .object({ ...base, op: z.literal("db.delete"), ...HostedWebDbDeleteInput.omit({ id: true, preview: true }).shape })
    .strict(),
  z.object({ ...base, op: z.literal("db.query"), ...HostedWebDbQueryInput.omit({ id: true, preview: true }).shape }).strict(),
]);
type Request = z.infer<typeof Request>;
type CallRequest = Extract<Request, { op: "connectors.call" | "model.ask" }>;
const UseRequest = z
  .object({ type: z.literal(APP_USE_MESSAGE), id, name: z.string().max(40) })
  .strict();
const MAX_PENDING = 32;
/** Large payloads are held in memory while encoding; keep very few in flight. */
const MAX_PENDING_FILES = 2;

type WebsClient = Pick<
  ReturnType<typeof createSpaceRpc>["webs"],
  "data" | "files" | "viewer" | "profiles" | "db" | "connectors" | "model" | "self" | "room" | "assets"
>;
export type StorageTarget = {
  id: string;
  preview: boolean;
  storage: boolean;
  files: boolean;
  /** Declared `downloads`: the iframe sandbox then carries `allow-downloads`. */
  downloads?: boolean;
  /** Declared `user`: who is viewing, answered by the server for this viewer and app. */
  user?: boolean;
  /** Declared `db`: shared documents, checked by the server against the role and the rules. */
  db?: boolean;
  /** Declared `connectors`: the viewer's own connector tools on the revision's allowlist. */
  connectors?: boolean;
  /** Declared `model`: the default model, paid from the viewer's Credits. */
  model?: boolean;
  /** Declared `self`: interactors save the page as a new live revision. */
  self?: boolean;
  /** Declared `room`: presence and short-lived text among the people viewing the app. */
  room?: boolean;
  assets?: boolean;
  /** The live revision the frame rendered; `self.save` is refused once it changes. */
  revision?: number;
};
export type ConsentCapability = (typeof HOSTED_WEB_CONSENT_CAPABILITIES)[number];
/** Consent asked on first use rather than at `use()`: the model, or one connector server. */
export type CallConsent = "model" | `connector:${string}`;
export type ConsentKey = ConsentCapability | CallConsent;
/**
 * The viewer's decision for one app. `remembered` answers without asking; `ask` shows the
 * host's prompt and remembers an acceptance. Without it the bridge asks nothing (owner previews).
 * A connector prompt receives the server's description (its allowlisted tools).
 */
export type CapabilityConsent = {
  remembered: (name: ConsentKey) => boolean;
  ask: (name: ConsentKey, connector?: HostedWebConnectorDescription) => Promise<boolean>;
};
const needsConsent = (name: HostedWebCapability): name is ConsentCapability =>
  (HOSTED_WEB_CONSENT_CAPABILITIES as readonly string[]).includes(name);

const ERROR_CODES: Record<string, string> = {
  CONFLICT: "conflict",
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  BAD_REQUEST: "invalid",
};
/** A stable code for the page (`conflict` after a stale ifVersion), from the RPC error. */
function errorCode(error: unknown): { code?: string } {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && ERROR_CODES[code] ? { code: ERROR_CODES[code] } : {};
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/**
 * Answers only the exact iframe this host rendered; the app never learns the session,
 * user or Space. The target and its grants come from the host, never from the message.
 */
export function useAppStorageBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  target: StorageTarget | null,
  client: WebsClient,
  consent?: CapabilityConsent,
) {
  const siteId = target?.id;
  const preview = target?.preview;
  const storage = target?.storage ?? false;
  const files = target?.files ?? false;
  const downloads = target?.downloads ?? false;
  const user = target?.user ?? false;
  const dbGranted = target?.db ?? false;
  const connectors = target?.connectors ?? false;
  const model = target?.model ?? false;
  const selfGranted = target?.self ?? false;
  const roomGranted = target?.room ?? false;
  const assetsGranted = !preview && (target?.assets ?? false);
  // Stable for this page load; the host, not the page, chooses it (never an identity).
  const roomSession = useRef<string | null>(null);
  if (!roomSession.current && typeof crypto !== "undefined") roomSession.current = crypto.randomUUID().replace(/-/g, "");
  const revision = target?.revision;
  // RPC proxies and consent callbacks may be recreated per render; keep one listener per target.
  const latest = useRef(client);
  latest.current = client;
  const latestConsent = useRef(consent);
  latestConsent.current = consent;
  const asksConsent = consent !== undefined;
  useEffect(() => {
    if (!siteId || preview === undefined) return;
    const declared: Record<HostedWebCapability, boolean> = {
      storage,
      files,
      downloads,
      user,
      db: dbGranted,
      connectors,
      model,
      self: selfGranted,
      room: roomGranted,
      assets: assetsGranted,
    };
    let pending = 0;
    let pendingFiles = 0;
    let alive = true;
    // Decisions of this page load. A refusal lasts until the frame loads again; an
    // acceptance is also remembered by the consent store when it can save.
    type Load = {
      refused: Set<ConsentKey>;
      accepted: Set<ConsentKey>;
      asking: Map<ConsentKey, Promise<boolean>>;
    };
    const fresh = (): Load => ({ refused: new Set(), accepted: new Set(), asking: new Map() });
    let load = fresh();
    const onLoad = () => {
      load = fresh();
    };
    const element = frame.current;
    element?.addEventListener("load", onLoad);
    let filesAvailable: Promise<boolean> | null = null;
    const offered = (name: HostedWebCapability) => {
      // Known viewers only; the server answers null for public-only visitors.
      if (name === "user")
        return latest.current
          .viewer({ id: siteId!, preview: preview! })
          .then((viewer) => viewer !== null)
          .catch(() => false);
      if (name === "connectors" || name === "model")
        return latest.current[name]
          .status({ id: siteId!, preview: preview! })
          .then((status) => status.available)
          .catch(() => false);
      if (name === "assets")
        return latest.current.assets.status().then(({ available }) => available).catch(() => false);
      if (name !== "files") return Promise.resolve(true);
      filesAvailable ??= latest.current.files
        .status()
        .then((status) => status.available)
        .catch(() => {
          filesAvailable = null;
          return false;
        });
      return filesAvailable;
    };
    async function available(name: string, asked: () => void): Promise<boolean> {
      const capability = HOSTED_WEB_CAPABILITIES.find((value) => value === name);
      if (!capability || !declared[capability] || !(await offered(capability))) return false;
      const decide = latestConsent.current;
      if (!asksConsent || !decide || !needsConsent(capability)) return true;
      return decideOnce(decide, capability, asked);
    }
    /** One prompt per key and page load; a refusal lasts until the frame loads again. */
    function decideOnce(
      decide: CapabilityConsent,
      key: ConsentKey,
      asked: () => void,
      detail?: HostedWebConnectorDescription,
    ): Promise<boolean> {
      const current = load;
      if (current.refused.has(key)) return Promise.resolve(false);
      if (current.accepted.has(key) || decide.remembered(key)) return Promise.resolve(true);
      let decision = current.asking.get(key);
      if (!decision) {
        decision = decide
          .ask(key, detail)
          .catch(() => false)
          .then((accepted) => {
            (accepted ? current.accepted : current.refused).add(key);
            current.asking.delete(key);
            return accepted;
          });
        current.asking.set(key, decision);
      }
      asked();
      return decision;
    }
    /**
     * The viewer's answer before a paid or connector call: per server for connectors (the
     * prompt lists its allowlisted tools; an unconnected server answers `not_connected` without
     * asking), once per app for the model. Owner previews ask nothing.
     */
    async function callConsent(
      request: CallRequest,
      asked: () => void,
    ): Promise<"refused" | "not_connected" | "not_allowed" | null> {
      const decide = latestConsent.current;
      if (!asksConsent || !decide) return null;
      if (request.op === "model.ask")
        return (await decideOnce(decide, "model", asked)) ? null : "refused";
      const key: CallConsent = `connector:${request.server}`;
      const current = load;
      if (current.refused.has(key)) return "refused";
      if (current.accepted.has(key) || decide.remembered(key)) return null;
      let described: HostedWebConnectorDescription | undefined;
      if (!current.asking.has(key)) {
        try {
          described = await latest.current.connectors.describe({
            id: siteId!,
            preview: preview!,
            server: request.server,
          });
        } catch {
          // A server outside the frozen allowlist (or no longer offered) is never asked about.
          return "not_allowed";
        }
        if (!described.connected) return "not_connected";
      }
      return (await decideOnce(decide, key, asked, described)) ? null : "refused";
    }
    async function handle(request: Request): Promise<[Record<string, unknown>, Transferable[]]> {
      const where = { id: siteId!, preview: preview! };
      const { data, files: fileClient } = latest.current;
      switch (request.op) {
        case "get":
          return [await data.get({ ...where, key: request.key }), []];
        case "set":
          return [
            { usage: await data.set({ ...where, key: request.key, value: request.value }) },
            [],
          ];
        case "delete":
          return [{ usage: await data.delete({ ...where, key: request.key }) }, []];
        case "list":
          return [await data.list({ ...where, prefix: request.prefix ?? "" }), []];
        case "file.put": {
          const size = isBlob(request.data) ? request.data.size : request.data.byteLength;
          if (size > HOSTED_WEB_FILE_DEFAULTS.fileBytes)
            throw new Error("El archivo es demasiado grande.");
          const buffer = isBlob(request.data) ? await request.data.arrayBuffer() : request.data;
          const usage = await fileClient.put({
            ...where,
            name: request.name,
            mimeType: request.mimeType,
            contentBase64: toBase64(new Uint8Array(buffer)),
          });
          return [{ usage }, []];
        }
        case "file.get": {
          const file = await fileClient.get({ ...where, name: request.name });
          const bytes = fromBase64(file.contentBase64);
          return [{ mimeType: file.mimeType, data: bytes.buffer }, [bytes.buffer]];
        }
        case "file.delete":
          return [{ usage: await fileClient.delete({ ...where, name: request.name }) }, []];
        case "file.list":
          return [await fileClient.list(where), []];
        case "user.get":
          return [{ viewer: await latest.current.viewer(where) }, []];
        case "user.profiles":
          return [await latest.current.profiles({ ...where, ids: request.ids }), []];
        case "db.get":
        case "db.set":
        case "db.update":
        case "db.delete":
        case "db.query": {
          const { type: _type, id: _id, op, ...body } = request;
          const db = latest.current.db;
          const input = { ...where, ...body } as never;
          const result =
            op === "db.get"
              ? await db.get(input)
              : op === "db.set"
                ? await db.set(input)
                : op === "db.update"
                  ? await db.update(input)
                  : op === "db.delete"
                    ? await db.delete(input)
                    : await db.query(input);
          return [{ result }, []];
        }
        case "assets.open":
        case "assets.put": {
          const assets = latest.current.assets;
          const result = request.op === "assets.open"
            ? await assets.open({ id: siteId!, assetId: request.assetId })
            : await (async () => {
                if (!revision) throw new Error("La app no tiene una versión publicada.");
                const size = isBlob(request.data) ? request.data.size : request.data.byteLength;
                if (size > HOSTED_WEB_FILE_DEFAULTS.fileBytes)
                  throw new Error("La imagen es demasiado grande.");
                const bytes = isBlob(request.data) ? await request.data.arrayBuffer() : request.data;
                return assets.put({ id: siteId!, revision, contentBase64: toBase64(new Uint8Array(bytes)) });
              })();
          return [{ result: { id: result.id, url: new URL(appPath(result.path), window.location.origin).href,
            expiresAt: result.expiresAt } }, []];
        }
        case "room.poll":
          return [
            {
              result: await latest.current.room.poll({
                id: siteId!,
                session: roomSession.current!,
                ...(request.after ? { after: request.after } : {}),
              }),
            },
            [],
          ];
        case "room.post":
          return [
            {
              result: await latest.current.room.post({
                id: siteId!,
                session: roomSession.current!,
                text: request.text,
              }),
            },
            [],
          ];
        case "self.save":
          if (!revision) throw new Error("The app revision is not available.");
          return [
            {
              result: await latest.current.self.save({
                id: siteId!,
                baseRevision: revision,
                files: request.files,
              }),
            },
            [],
          ];
        case "connectors.call":
          return [
            await latest.current.connectors.call({
              ...where,
              server: request.server,
              tool: request.tool,
              input: request.input,
            }),
            [],
          ];
        case "model.ask":
          return [await latest.current.model.ask({ ...where, input: request.input }), []];
      }
    }
    /** Connector and model calls: declared, consented, then answered by the server as data. */
    function onCall(request: CallRequest, reply: (body: Record<string, unknown>) => void) {
      const isModel = request.op === "model.ask";
      if (!(isModel ? model : connectors))
        return reply({ ok: false, error: "Esta app no tiene ese permiso.", code: "not_allowed" });
      if (pending >= MAX_PENDING)
        return reply({ ok: false, error: "Demasiadas peticiones a la vez.", code: "rate_limited" });
      pending++;
      callConsent(request, () => reply({ state: "asking" }))
        .then(async (refusal) => {
          if (refusal === "refused")
            return reply({ ok: false, error: "Has rechazado este permiso.", code: "refused" });
          if (refusal === "not_allowed")
            return reply({ ok: false, error: "Esta app no puede usar ese servicio.", code: "not_allowed" });
          if (refusal === "not_connected")
            return reply({
              ok: false,
              error: "Conecta este servicio en Mycellios para usarlo en esta app.",
              code: "not_connected",
            });
          const [answer] = (await handle(request)) as [
            { ok: boolean; result?: unknown; error?: string; message?: string },
            Transferable[],
          ];
          return answer.ok
            ? reply({ ok: true, result: answer.result })
            : reply({ ok: false, error: answer.message ?? "No se pudo completar.", code: answer.error });
        })
        .catch(() => reply({ ok: false, error: "No se pudo completar.", code: "failed" }))
        .finally(() => {
          pending--;
        });
    }
    function onUse(source: Window, request: z.infer<typeof UseRequest>) {
      const reply = (body: Record<string, unknown>) => {
        if (alive) source.postMessage({ type: APP_USE_MESSAGE, id: request.id, ...body }, "*");
      };
      if (pending >= MAX_PENDING) return reply({ ok: true, available: false });
      pending++;
      available(request.name, () => reply({ state: "asking" }))
        .catch(() => false)
        .then((result) => reply({ ok: true, available: result }))
        .finally(() => {
          pending--;
        });
    }
    function onMessage(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source) return;
      const use = UseRequest.safeParse(event.data);
      if (use.success) return onUse(source, use.data);
      if (!storage && !files && !user && !dbGranted && !connectors && !model && !selfGranted && !roomGranted && !assetsGranted) return;
      const parsed = Request.safeParse(event.data);
      if (!parsed.success) return;
      const request = parsed.data;
      const reply = (body: Record<string, unknown>, transfer: Transferable[] = []) => {
        // The sandboxed origin is opaque ("null"), so "*" is the only valid target;
        // the reply goes to the same window object that asked.
        if (alive)
          source.postMessage({ type: APP_STORAGE_MESSAGE, id: request.id, ...body }, "*", transfer);
      };
      if (request.op === "connectors.call" || request.op === "model.ask")
        return onCall(request, reply);
      const isFile = request.op.startsWith("file.");
      const isAsset = request.op.startsWith("assets.");
      const isUpload = isFile || request.op === "assets.put";
      const isUser = request.op.startsWith("user.");
      const isDb = request.op.startsWith("db.");
      const isSelf = request.op.startsWith("self.");
      const isRoom = request.op.startsWith("room.");
      if (isAsset ? !assetsGranted : isRoom ? !roomGranted : isSelf ? !selfGranted : isDb ? !dbGranted : isUser ? !user : isFile ? !files : !storage)
        return reply({ ok: false, error: "Esta app no tiene ese permiso." });
      if (!isAsset && !isUser && !isDb && load.refused.has(isFile ? "files" : "storage"))
        return reply({ ok: false, error: "Has rechazado este permiso para esta app." });
      if (pending >= MAX_PENDING || (isUpload && pendingFiles >= MAX_PENDING_FILES))
        return reply({ ok: false, error: "Demasiadas peticiones a la vez." });
      pending++;
      if (isUpload) pendingFiles++;
      handle(request)
        .then(([result, transfer]) => reply({ ok: true, ...result }, transfer))
        .catch((error: unknown) =>
          reply({
            ok: false,
            error: error instanceof Error ? error.message : "No se pudo guardar.",
            ...errorCode(error),
          }),
        )
        .finally(() => {
          pending--;
          if (isUpload) pendingFiles--;
        });
    }
    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      element?.removeEventListener("load", onLoad);
      window.removeEventListener("message", onMessage);
    };
  }, [frame, siteId, preview, revision, storage, files, downloads, user, dbGranted, connectors, model, selfGranted, roomGranted, assetsGranted, asksConsent]);
}
