import { randomUUID } from "node:crypto";
import type { ConnectorTool } from "@mycellios/adapter-kit";
import { z } from "zod";
import { CLOUD_APP_TEXT_LIMIT, CLOUD_APP_TTL_MS, type CloudAppReply } from "./cloud-app-session.js";
import { signDesktopRelay } from "./desktop-relay.js";

/** This marker only restricts routing. The API alone owns a live, non-persistent grant. */
export const CLOUD_APP_RUN_PREFIX = "chat-apps:";
export const CLOUD_APP_SIGNATURE_CONTEXT = "mycellios/interactive-apps/1\n";
const id = z.string().min(1).max(200);
const ref = z.string().regex(/^@[a-z0-9]{4,64}:e\d{1,6}$/);
const actions = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("ready") }),
  z.strictObject({ op: z.literal("windows") }),
  z.strictObject({ op: z.literal("snapshot"), windowId: z.string().regex(/^w-\d{1,20}$/) }),
  z.strictObject({ op: z.literal("canPropose"), ref }),
  z.strictObject({
    op: z.literal("act"),
    effectId: id,
    ref,
    action: z.literal("set_value"),
    text: z.string().min(1).max(CLOUD_APP_TEXT_LIMIT),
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

/** Narrow the product's enabled tools. Never manufacture a tool disabled by policy. */
export function cloudChatTools(
  builtins: readonly ConnectorTool[],
  maxText: number,
): ConnectorTool[] {
  const tools: ConnectorTool[] = [];
  const schema = { type: "object", additionalProperties: false };
  for (const tool of builtins) {
    if (tool.name === "pc_windows")
      tools.push({
        ...tool,
        description: "List only the document window the owner selected on this PC.",
        inputSchema: { ...schema, properties: {} },
      });
    if (tool.name === "pc_snapshot")
      tools.push({
        ...tool,
        description: "Read the selected window. Use its current editable field ref for a proposal.",
        inputSchema: {
          ...schema,
          properties: { window_id: { type: "string" } },
          required: ["window_id"],
        },
      });
    if (tool.name === "pc_act")
      tools.push({
        ...tool,
        description:
          "Propose replacing one editable field with the complete text. A change needs explicit one-time approval. Only confirmed:true means it was verified. Never replay an uncertain change.",
        inputSchema: {
          ...schema,
          properties: {
            action: { type: "string", enum: ["set_value"] },
            ref: { type: "string" },
            text: {
              type: "string",
              minLength: 1,
              maxLength: Math.min(maxText, CLOUD_APP_TEXT_LIMIT),
            },
          },
          required: ["action", "ref", "text"],
        },
      });
  }
  return tools;
}
