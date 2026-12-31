import { z } from "zod";
import { parseDesktopAccount } from "../../../../contracts/desktop-executor.js";
import { appControlRequest } from "./app-control.js";

/** One foreground chat turn. Deliberately separate from DesktopExecutorOperation and any PC binding. */
export const CLOUD_APP_TTL_MS = 30 * 60_000;
/** The owner has to answer on the PC itself within this time. */
export const CLOUD_APP_CONSENT_MS = 4 * 60_000;
export const CLOUD_APP_TEXT_LIMIT = 4000;
export type CloudAppEnd =
  | "revoked"
  | "expired"
  | "stopped"
  | "disconnected"
  | "completed"
  | "declined"
  | "unavailable";
export type CloudAppState = "pending" | "active" | CloudAppEnd;
export type CloudAppScope = { userId: string; spaceId: string };
export type CloudAppDevice = { deviceKey: string; name: string };
/** Everything a local Mico can do with apps, plus opening one and bringing back a minimized window. */
export const cloudAppCallSchema = z.union([
  appControlRequest,
  z.strictObject({
    op: z.literal("open"),
    app: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^\P{Cc}+$/u),
  }),
  z.strictObject({ op: z.literal("restore"), windowId: z.string().regex(/^w-\d{1,20}$/) }),
]);
export type CloudAppCall = z.infer<typeof cloudAppCallSchema>;
/** The worker, the API and Desktop derive the same call from what the owner approved. */
export function cloudAppCall(tool: string, args: Record<string, unknown>) {
  return cloudAppCallSchema.safeParse(
    tool === "pc_windows"
      ? { op: "windows", ...(args.app ? { app: args.app } : {}) }
      : tool === "pc_snapshot"
        ? {
            op: "snapshot",
            windowId: args.window_id,
            ...(args.root ? { root: args.root } : {}),
            ...(args.skeleton === true ? { skeleton: true } : {}),
          }
        : args.action === "open_app"
          ? { op: "open", app: args.text }
          : args.action === "restore"
            ? { op: "restore", windowId: args.window_id }
            : args.keys !== undefined
              ? { op: "press", windowId: args.window_id, keys: args.keys }
              : {
                  op: "act",
                  ref: args.ref,
                  action: args.action,
                  ...(args.text !== undefined ? { text: args.text } : {}),
                },
  );
}
export type CloudAppBinding = CloudAppScope & {
  sessionId: string;
  runId: string;
  botId: string;
  threadId: string;
  sourceMessageId: string;
  deviceKey: string;
  expiresAt: number;
};
export type CloudAppMessage = CloudAppBinding &
  (
    | { kind: "open"; botName: string; deviceName: string; prompt: string }
    | { kind: "call"; call: CloudAppCall }
    | { kind: "close"; reason: CloudAppEnd }
  );
export type CloudAppReply =
  | { ok: true; data: unknown; confirmed?: boolean; note?: string }
  | {
      ok: false;
      code: string;
      error: string;
      ended?: CloudAppEnd;
      newSnapshot?: boolean;
      retry?: "safe" | "unsafe";
    };
export interface CloudAppController {
  available(): boolean;
  handle(
    message: CloudAppMessage,
    signal: AbortSignal,
    revoke: (reason: CloudAppEnd) => void,
  ): Promise<CloudAppReply>;
}
export interface CloudAppRelay {
  cloudAppDevices(scope: CloudAppScope): CloudAppDevice[];
  cloudAppRequest(
    scope: CloudAppScope,
    message: CloudAppMessage,
    signal: AbortSignal,
    onEnd: (reason: CloudAppEnd) => void,
  ): Promise<CloudAppReply>;
}

// The pinned Engine still owns the base account parser. Extend only this negotiated
// registration and pass every other field through that parser, including unknown ones.
export function parseCloudAppAccount(
  value: unknown,
): ReturnType<typeof parseDesktopAccount> & { cloudApps?: 1; arch?: "x64" } {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Desktop account");
  const { cloudApps, arch, ...base } = value as Record<string, unknown>;
  const account = parseDesktopAccount(base);
  if (cloudApps === undefined && arch === undefined) return account;
  if (
    cloudApps !== 1 ||
    arch !== "x64" ||
    account.platform !== "windows" ||
    account.agentExecution !== 1
  )
    throw new Error("Invalid Desktop app capability");
  return { ...account, cloudApps: 1, arch: "x64" };
}
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256;
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    throw new Error("Invalid Desktop message");
  return value as Record<string, unknown>;
}
const appKeys = [
  "userId",
  "spaceId",
  "sessionId",
  "runId",
  "botId",
  "threadId",
  "sourceMessageId",
  "deviceKey",
  "expiresAt",
] as const;
const appEnd = (value: unknown): value is CloudAppEnd =>
  typeof value === "string" &&
  [
    "revoked",
    "expired",
    "stopped",
    "disconnected",
    "completed",
    "declined",
    "unavailable",
  ].includes(value);
const appId = (value: unknown) => id(value) && !/[\s\p{Cc}]/u.test(value);
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function sameAppBinding(left: CloudAppBinding, right: CloudAppBinding) {
  return appKeys.every((key) => left[key] === right[key]);
}
export function appBinding(message: CloudAppMessage): CloudAppBinding {
  return Object.fromEntries(appKeys.map((key) => [key, message[key]])) as CloudAppBinding;
}
export function parseCloudAppMessage(value: unknown): CloudAppMessage {
  const invalid = () => new Error("Invalid Desktop app message");
  const { kind } = value as Record<string, unknown>;
  const fields =
    kind === "open" ? ["botName", "deviceName", "prompt"] : kind === "call" ? ["call"] : ["reason"];
  const m = object(value, [...appKeys, "kind", ...fields]);
  if (
    !appKeys.every((key) =>
      key === "expiresAt"
        ? Number.isSafeInteger(m[key])
        : key === "deviceKey"
          ? digest(m[key])
          : appId(m[key]),
    )
  )
    throw invalid();
  if (kind === "open") {
    if (
      ![m.botName, m.deviceName].every((name) => id(name) && !/\p{Cc}/u.test(name)) ||
      typeof m.prompt !== "string" ||
      !m.prompt.trim() ||
      m.prompt.length > CLOUD_APP_TEXT_LIMIT
    )
      throw invalid();
  } else if (kind === "close") {
    if (!appEnd(m.reason)) throw invalid();
  } else if (kind === "call") {
    const call = cloudAppCallSchema.safeParse(m.call);
    if (!call.success) throw invalid();
    return { ...m, call: call.data } as CloudAppMessage;
  } else throw invalid();
  return value as CloudAppMessage;
}
export function confirmedAppOpen(reply: CloudAppReply) {
  if (!reply.ok || reply.confirmed !== true || !reply.data || typeof reply.data !== "object")
    return false;
  return (
    Object.keys(reply.data).length === 1 && "active" in reply.data && reply.data.active === true
  );
}
export type CloudAppRoute = {
  deviceId: string;
  generation: string;
  channelId: string;
  connectionId: string;
  id: string;
  sessionId: string;
};
export type CloudAppResult = CloudAppRoute & ({ reply: CloudAppReply } | { end: CloudAppEnd });
const routeKeys = ["deviceId", "generation", "channelId", "connectionId", "id", "sessionId"];
function checkRoute(value: Record<string, unknown>) {
  if (
    ![value.deviceId, value.generation, value.channelId, value.id].every(uuid) ||
    !digest(value.connectionId) ||
    !appId(value.sessionId)
  )
    throw Error("Invalid Desktop app route");
}
export function parseCloudAppFrame(value: unknown) {
  const frame = object(value, [...routeKeys, "cloudApps", "message"]);
  checkRoute(frame);
  const message = parseCloudAppMessage(frame.message);
  if (frame.cloudApps !== 1 || message.sessionId !== frame.sessionId)
    throw Error("Invalid Desktop app frame");
  const { cloudApps, message: payload, ...route } = frame;
  return { route: route as CloudAppRoute, message };
}
export function parseCloudAppResult(value: unknown): CloudAppResult {
  const input = object(value, [...routeKeys, "reply", "end"]);
  checkRoute(input);
  const invalid = () => new Error("Invalid Desktop app result");
  if ("end" in input) {
    if ("reply" in input || !appEnd(input.end)) throw invalid();
  } else {
    const { ok } = input.reply as Record<string, unknown>;
    const r = object(
      input.reply,
      ok === true
        ? ["ok", "data", "confirmed", "note"]
        : ["ok", "code", "error", "ended", "newSnapshot", "retry"],
    );
    if (ok === true) {
      if (
        !("data" in r) ||
        (r.confirmed !== undefined && typeof r.confirmed !== "boolean") ||
        (r.note !== undefined &&
          (typeof r.note !== "string" || r.note.length > CLOUD_APP_TEXT_LIMIT))
      )
        throw invalid();
    } else if (
      ok !== false ||
      !appId(r.code) ||
      typeof r.error !== "string" ||
      r.error.length > CLOUD_APP_TEXT_LIMIT ||
      (r.ended !== undefined && !appEnd(r.ended)) ||
      (r.newSnapshot !== undefined && typeof r.newSnapshot !== "boolean") ||
      (r.retry !== undefined && r.retry !== "safe" && r.retry !== "unsafe")
    )
      throw invalid();
  }
  return value as CloudAppResult;
}
