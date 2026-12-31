import { randomUUID } from "node:crypto";
import type { ConnectorTool } from "@mycellios/adapter-kit";
import { z } from "zod";
import { CLOUD_APP_TTL_MS, cloudAppCallSchema, type CloudAppReply } from "./cloud-app-session.js";
import { signDesktopRelay } from "./desktop-relay.js";

/** This marker only restricts routing. The API alone owns a live, non-persistent grant. */
export const CLOUD_APP_RUN_PREFIX = "chat-apps:";
export const CLOUD_APP_SIGNATURE_CONTEXT = "mycellios/interactive-apps/1\n";
const id = z.string().min(1).max(200);
const actions = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("ready") }),
  z.strictObject({ op: z.literal("read"), call: cloudAppCallSchema }),
  // Names the window and the element for the approval card. It never reaches the PC.
  z.strictObject({ op: z.literal("describe"), args: z.record(z.string(), z.unknown()) }),
  // The recorded action travels as approved. The API compares it before asking the PC.
  z.strictObject({
    op: z.literal("act"),
    effectId: id,
    args: z.record(z.string(), z.unknown()),
  }),
]);
export const cloudAppWorkerRequest = z.strictObject({
  spaceId: id,
  userId: id,
  botId: id,
  threadId: id,
  runId: id,
  sourceMessageId: id,
  leaseOwner: id,
  leaseFence: z.number().int().positive(),
  action: actions,
});
export const cloudAppEnvelope = z.strictObject({ nonce: z.uuid(), request: cloudAppWorkerRequest });
export type CloudAppWorkerRequest = z.infer<typeof cloudAppWorkerRequest>;
export type CloudAppClient = (
  request: CloudAppWorkerRequest,
  signal: AbortSignal,
) => Promise<CloudAppReply>;

export function appUnavailable(): CloudAppReply {
  return {
    ok: false,
    code: "unavailable",
    error:
      "This PC session ended. Keep the request for the owner. Do not retry or substitute another computer.",
  };
}

// Domain separation prevents reusing an envelope from the general Desktop executor.
// No retry: loss after a write is an uncertain outcome that the owner must check.
export function cloudAppClient(url: string, key: string, send = fetch): CloudAppClient {
  return async (request, signal) => {
    const body = JSON.stringify({
      nonce: randomUUID(),
      request: cloudAppWorkerRequest.parse(request),
    });
    const timestamp = String(Date.now());
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-desktop-time": timestamp,
        "x-desktop-signature": signDesktopRelay(key, timestamp, CLOUD_APP_SIGNATURE_CONTEXT + body),
      },
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLOUD_APP_TTL_MS)]),
    });
    if (!response.ok) return appUnavailable();
    return (await response.json()) as CloudAppReply;
  };
}

/**
 * The product's own PC tools, plus opening an app and restoring a window, which a local
 * Mico does through other tools. Never manufacture a tool disabled by policy.
 */
export function cloudChatTools(builtins: readonly ConnectorTool[]): ConnectorTool[] {
  return builtins.flatMap((tool) => {
    if (tool.name === "pc_windows" || tool.name === "pc_snapshot") return [tool];
    if (tool.name !== "pc_act") return [];
    const schema = tool.inputSchema as { properties: Record<string, Record<string, unknown>> };
    const action = schema.properties.action!;
    return [
      {
        ...tool,
        description: `${tool.description} Also: action open_app with the Start menu name of an app in text, and action restore with window_id for a minimized window.`,
        inputSchema: {
          ...schema,
          properties: {
            ...schema.properties,
            action: { ...action, enum: [...(action.enum as string[]), "open_app", "restore"] },
          },
        },
      },
    ];
  });
}

/** Remembers what the Mico read, so an approval card can name it instead of showing a ref. */
export function rememberPcElements(into: Map<string, string>, data: unknown) {
  if (into.size > 10_000) into.clear();
  const record = (value: unknown) =>
    (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const label = (...parts: unknown[]) => parts.filter(Boolean).join(" · ").slice(0, 200);
  if (Array.isArray(data)) {
    for (const item of data.map(record)) into.set(String(item.id), label(item.app, item.title));
    return;
  }
  const root = record(data);
  const window = label(root.app, record(root.window).title);
  const pending = [root.tree];
  while (pending.length) {
    const node = record(pending.pop());
    if (typeof node.ref_id === "string")
      into.set(node.ref_id, `${window}\n${label(node.role, node.name)}`);
    if (Array.isArray(node.children)) pending.push(...node.children);
  }
}

export function pcActionDetail(args: Record<string, unknown>, known: Map<string, string>) {
  return [
    known.get(String(args.ref ?? args.window_id)),
    [args.action, args.keys].filter(Boolean).join(" "),
    args.text,
  ]
    .filter((line) => line !== undefined && line !== "")
    .map(String)
    .join("\n");
}
