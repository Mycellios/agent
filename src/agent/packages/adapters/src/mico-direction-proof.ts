import { hash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AdapterContext } from "@mycellios/adapter-kit";
import { scriptDeliveryText } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";

const tools = new Set(["jarvis_direction_read", "jarvis_tasks_create", "jarvis_tasks_transition"]);
const gymReads = new Set(["jarvis_jgym_read", "jarvis_jgym_exercises"]);
export const gymBot = "cmwt9a3hchxohy4v0wsr14hsx";
export const verifyDelivery = "jarvis_jgym_verify_delivery";
export const gymTools = new Set([...gymReads, "jarvis_jgym_inspect", "jarvis_jgym_propose", "jarvis_jgym_mutate"]);

type GymRun = {
  leaseOwner: string; leaseFence: number; threadId: string; sourceMessageId: string;
  trigger: string; prompt: string;
};
const active = new WeakMap<AdapterContext, GymRun>();
export function bindGymRun(context: AdapterContext, run: GymRun) {
  if (context.botId === gymBot) {
    verified.delete(context);
    active.set(context, run);
  }
}
export function gymRun(context: AdapterContext) {
  return active.get(context);
}

export type GymScope = {
  serverId: string; revision: number; allowed: string[];
  delivery?: { text: string; id: string; keyDigest: string; requestDigest: string };
};
const verified = new WeakMap<AdapterContext, GymScope>();
export function bindGymScope(context: AdapterContext, scope: GymScope) {
  verified.set(context, scope);
}

export function gymAction(
  scope: GymScope | undefined,
  route: { connectorId: string; resourceId: string; resourceRevision?: string | number; toolName: string } | undefined,
  args: Record<string, unknown>, readOnly: boolean | undefined, explicitPreview: boolean,
) {
  if (!scope || !route || route.connectorId !== "mcp" || route.resourceId !== scope.serverId ||
      route.resourceRevision !== scope.revision || !scope.allowed.includes(route.toolName)) return;
  if (route.toolName === "jarvis_jgym_mutate")
    return explicitPreview && Object.hasOwn(args, "dryRun") && args.dryRun === true ? "preview" : "write";
  if (route.toolName === "jarvis_jgym_propose") return "write";
  if ((gymReads.has(route.toolName) || route.toolName === "jarvis_jgym_inspect") && readOnly === true) return "read";
}

// A shared OAuth connection identifies its owner, not the author of a turn.
// Resolve the origin from the current lease, never a tool argument or message text.
export async function gymOrigin(prisma: PrismaClient, context: AdapterContext, name: string) {
  const { botId, userId, spaceId, runId } = context;
  const bound = active.get(context);
  if (botId !== gymBot || !runId || context.signal.aborted) throw Error();
  const scope = { botId, spaceId, userId };
  const run = await prisma.run.findFirst({
    where: {
      ...scope, id: runId, status: "running", requestedByUserId: null,
      ...(bound ? { leaseOwner: bound.leaseOwner, leaseFence: bound.leaseFence, threadId: bound.threadId,
        sourceMessageId: bound.sourceMessageId, trigger: bound.trigger } : { leaseOwner: { not: null } }),
      leaseExpiresAt: { gt: new Date() },
      bot: { archivedAt: null, userId, spaceId },
    },
    select: {
      trigger: true, routineId: true, threadId: true, sourceMessageId: true,
      thread: { select: { botId: true, spaceId: true, userId: true, memberUserId: true,
        deleteAfter: true, groupId: true, taskBotId: true, externalConversationId: true } },
      sourceMessage: { select: { role: true, threadId: true, authorUserId: true, botId: true, clientNonce: true, blocks: true } },
      steeringMessages: { select: { messageId: true, originTrigger: true, botId: true, userId: true,
        message: { select: { role: true, threadId: true, authorUserId: true, botId: true, clientNonce: true, blocks: true } } } },
    },
  });
  if (!run || context.signal.aborted) throw Error();
  if (run.trigger === "routine" && run.routineId && gymReads.has(name))
    return ["routine", run.routineId] as const;
  const { thread, sourceMessage } = run;
  if (!bound || run.routineId || thread.botId !== botId || thread.spaceId !== spaceId || thread.userId !== userId ||
      thread.memberUserId || thread.deleteAfter || thread.groupId || thread.taskBotId || thread.externalConversationId ||
      !run.sourceMessageId || sourceMessage?.threadId !== run.threadId || sourceMessage.role !== "user" ||
      sourceMessage.authorUserId !== null) throw Error();
  const fromOwner = (message: NonNullable<typeof sourceMessage>) => message.role === "user" &&
    message.threadId === run.threadId && message.authorUserId === null && message.botId === null &&
    !message.clientNonce?.startsWith("mico-script:") && Array.isArray(message.blocks) &&
    !message.blocks.some(block => block && typeof block === "object" && "kind" in block && block.kind === "channel_message");
  if (run.trigger === "user" || run.trigger === "follow_up") {
    if (name === verifyDelivery || !fromOwner(sourceMessage) || run.steeringMessages.some(item =>
        item.botId !== botId || item.userId !== userId ||
        (item.originTrigger !== null && item.originTrigger !== "queued_user") || !fromOwner(item.message))) throw Error();
    return ["owner", runId] as const;
  }
  if (run.trigger !== "webhook" || sourceMessage.botId !== null ||
      !Array.isArray(sourceMessage.blocks) || sourceMessage.blocks.length !== 1 ||
      run.steeringMessages.some(item => item.messageId !== run.sourceMessageId ||
        item.originTrigger !== "webhook" || item.botId !== botId || item.userId !== userId)) throw Error();
  const block = sourceMessage.blocks[0];
  const text = scriptDeliveryText(bound.prompt);
  if (!text || !block || typeof block !== "object" || !("kind" in block) || block.kind !== "text" ||
      !("text" in block) || block.text !== bound.prompt) throw Error();
  const delivery = await prisma.micoScriptDelivery.findFirst({
    where: { ...scope, messageId: run.sourceMessageId, threadId: run.threadId, kind: "message", routineId: null },
    select: { id: true, keyDigest: true, requestDigest: true },
  });
  if (!delivery?.id || sourceMessage.clientNonce !== "mico-script:" + delivery.id || context.signal.aborted ||
      !delivery.keyDigest || !/^[0-9a-f]{64}$/.test(delivery.keyDigest) ||
      delivery.requestDigest !== hash("sha256", JSON.stringify(["message", text, "main"]))) throw Error();
  const prior = verified.get(context)?.delivery;
  if (name !== verifyDelivery && (!prior || prior.id !== delivery.id || prior.keyDigest !== delivery.keyDigest ||
      prior.requestDigest !== delivery.requestDigest)) throw Error();
  return ["script", delivery.id, runId, delivery.keyDigest, delivery.requestDigest] as const;
}

function directionConfig(server: { id: string; endpoint?: string | null }, context: AdapterContext) {
  if (!process.env.MYCELLIOS_DIRECTION_CONFIG_FILE) throw Error();
  const config = JSON.parse(readFileSync(process.env.MYCELLIOS_DIRECTION_CONFIG_FILE, "utf8"));
  if (server.id !== config.server || context.userId !== config.user) throw Error();
  if (!context.botId || !server.endpoint || server.endpoint !== config.endpoint ||
      new URL(server.endpoint).protocol !== "https:" || !config.connection) throw Error();
  const key = createPrivateKey(config.privateKey);
  if (key.asymmetricKeyType !== "ed25519") throw Error();
  return { config, key };
}

export function checkDirectionServer(server: { id: string; endpoint?: string | null }, context: AdapterContext) {
  directionConfig(server, context);
}

// Only the trusted worker config selects the endpoint, connector and signing key.
// Neither the model's arguments nor a shared session can supply the acting bot.
export async function directionProof(
  server: { id: string; spaceId: string; revision?: number; endpoint?: string | null },
  context: AdapterContext,
  name: string,
  args: unknown,
  prisma: PrismaClient,
) {
  const gym = gymTools.has(name) || name === verifyDelivery;
  if ((!gym && !tools.has(name)) || server.id !== process.env.MYCELLIOS_DIRECTION_SERVER_ID) return;
  try {
    if (gym && server.spaceId !== context.spaceId) throw Error();
    const binding = gym ? verified.get(context) : undefined;
    if (binding && (binding.serverId !== server.id || binding.revision !== server.revision ||
        !binding.allowed.includes(name))) throw Error();
    const turn = gym ? await gymOrigin(prisma, context, name) : undefined;
    const { config, key } = directionConfig(server, context);
    const at = Date.now();
    const nonce = randomUUID();
    const payload = [turn ? "mycellios.jgym.v1" : "mycellios.direction.v1",
      config.connection, server.id, context.userId, context.botId, at, nonce, name, args ?? {},
      ...(turn ? [turn] : [])];
    return {
      mico: context.botId, at, nonce, ...(turn ? { turn } : {}),
      signature: sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64url"),
    };
  } catch {
    throw new Error("Direction identity unavailable");
  }
}
