import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AdapterContext } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";

const tools = new Set(["jarvis_direction_read", "jarvis_tasks_create", "jarvis_tasks_transition"]);
const gymReads = new Set(["jarvis_jgym_read", "jarvis_jgym_exercises"]);
const gymTools = new Set([...gymReads, "jarvis_jgym_propose", "jarvis_jgym_inspect",
  "jarvis_jgym_mutate", "jarvis_jgym_preview_import"]);

// A shared OAuth connection identifies its owner, not the author of a turn.
// Resolve the origin from the current lease, never a tool argument or message text.
async function gymOrigin(prisma: PrismaClient, context: AdapterContext, name: string) {
  const { botId, userId, spaceId, runId } = context;
  if (!botId || !runId || context.signal.aborted) throw Error();
  const scope = { botId, spaceId, userId };
  const run = await prisma.run.findFirst({
    where: {
      ...scope, id: runId, status: "running", requestedByUserId: null,
      leaseOwner: { not: null }, leaseExpiresAt: { gt: new Date() },
      bot: { archivedAt: null, userId, spaceId },
    },
    select: {
      trigger: true, routineId: true, threadId: true, sourceMessageId: true,
      thread: { select: { botId: true, spaceId: true, userId: true, memberUserId: true,
        deleteAfter: true, groupId: true, taskBotId: true, externalConversationId: true } },
      sourceMessage: { select: { role: true, threadId: true, authorUserId: true } },
    },
  });
  if (!run || context.signal.aborted) throw Error();
  if (run.trigger === "routine" && run.routineId && gymReads.has(name))
    return ["routine", run.routineId] as const;
  const { thread, sourceMessage } = run;
  if (run.routineId || thread.botId !== botId || thread.spaceId !== spaceId || thread.userId !== userId ||
      thread.memberUserId || thread.deleteAfter || thread.groupId || thread.taskBotId || thread.externalConversationId ||
      !run.sourceMessageId || sourceMessage?.threadId !== run.threadId || sourceMessage.role !== "user" ||
      sourceMessage.authorUserId !== null) throw Error();
  if (run.trigger === "user") return ["owner", runId] as const;
  if (run.trigger !== "webhook") throw Error();
  // An unattended script is still untrusted. Jarvis must match the delivery to
  // an authenticated JGym submission before it can authorize this tool call.
  const delivery = await prisma.micoScriptDelivery.findFirst({
    where: { ...scope, messageId: run.sourceMessageId, threadId: run.threadId, kind: "message", routineId: null },
    select: { id: true },
  });
  if (!delivery || context.signal.aborted) throw Error();
  return ["script", delivery.id] as const;
}

// Only the trusted worker config selects the endpoint, connector and signing key.
// Neither the model's arguments nor a shared session can supply the acting bot.
export async function directionProof(
  server: { id: string; spaceId: string; endpoint?: string | null },
  context: AdapterContext,
  name: string,
  args: unknown,
  prisma: PrismaClient,
) {
  const gym = gymTools.has(name);
  if ((!gym && !tools.has(name)) || server.id !== process.env.MYCELLIOS_DIRECTION_SERVER_ID) return;
  try {
    if (gym && server.spaceId !== context.spaceId) throw Error();
    const turn = gym ? await gymOrigin(prisma, context, name) : undefined;
    if (!process.env.MYCELLIOS_DIRECTION_CONFIG_FILE) throw Error();
    const config = JSON.parse(readFileSync(process.env.MYCELLIOS_DIRECTION_CONFIG_FILE, "utf8"));
    if (server.id !== config.server || context.userId !== config.user) throw Error();
    if (!context.botId || !server.endpoint || server.endpoint !== config.endpoint ||
        new URL(server.endpoint).protocol !== "https:" || !config.connection) throw Error();
    const key = createPrivateKey(config.privateKey);
    if (key.asymmetricKeyType !== "ed25519") throw Error();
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
