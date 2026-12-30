import { hash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { AdapterContext } from "@mycellios/adapter-kit";
import { MessageBlock, QUESTION_SKIPPED, encodeQuestionnaireAnswers, readQuestionnaireAnswers } from "@mycellios/contracts";
import { callIdFromClientNonce, isApprovalAskBlock, messageReaction, resolveAskChoice, scriptDeliveryText } from "@mycellios/core";
import { gymBot, isOrdinaryMicoScriptQuestion, resumePrompt, type PrismaClient } from "@mycellios/db";

export { gymBot };

const tools = new Set(["jarvis_direction_read", "jarvis_tasks_create", "jarvis_tasks_transition"]);
const gymReads = new Set(["jarvis_jgym_read", "jarvis_jgym_exercises"]);
export const verifyDelivery = "jarvis_jgym_verify_delivery";
export const gymTools = new Set([...gymReads, "jarvis_jgym_inspect", "jarvis_jgym_propose", "jarvis_jgym_mutate"]);

type GymRun = {
  leaseOwner: string; leaseFence: number; threadId: string; sourceMessageId: string;
  trigger: string; prompt: string; original?: string;
  clarifications?: GymClarification[];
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

type GymClarification = { question: string; answer: string | string[] };

export type GymScope = {
  clarifications?: GymClarification[];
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

// Replay the same prompt transformation as commitAnswerRunInput. An approval changes
// its external effect, never the task prompt. Generated labels stay on the question side.
function clarification(ask: Extract<MessageBlock, { kind: "ask" }>, composerText?: string) {
  if (!isOrdinaryMicoScriptQuestion(ask) || ask.media || ask.appLaunch || ask.connector ||
      ask.dismissed || !ask.answer?.trim() || ask.answer === QUESTION_SKIPPED) throw Error();
  if (ask.questionnaireAnswers) {
    if (!ask.questions) throw Error();
    const entries = readQuestionnaireAnswers(composerText ?? encodeQuestionnaireAnswers(ask.questionnaireAnswers), ask.questions);
    if (!entries || !isDeepStrictEqual(entries, ask.questionnaireAnswers)) throw Error();
    const questionnaireAnswers = entries.map((entry, index) => ({ ...entry, question: ask.questions![index]!.question }));
    if (ask.answer !== questionnaireAnswers.map(entry =>
      `${entry.question}\n${entry.values.join("; ") || QUESTION_SKIPPED}`).join("\n\n")) throw Error();
    return { resume: JSON.stringify({ questionnaireAnswers }),
      pairs: questionnaireAnswers.map(({ question, values }) => ({ question, answer: values })) };
  }
  const choice = resolveAskChoice(composerText ?? ask.answer, ask.actions);
  if ((choice && choice.id !== ask.answer) || (!choice && composerText !== undefined && composerText !== ask.answer)) throw Error();
  return {
    resume: choice ? `Selected choice ${choice.id}: ${choice.label}` : ask.answer,
    pairs: [{ question: choice ? `${ask.text} (${choice.id}: ${choice.label})` : ask.text, answer: ask.answer }],
  };
}

async function nativeAnswers(
  prisma: PrismaClient, bound: GymRun, scope: { botId: string; spaceId: string; runId: string },
  original: string, sourceSeq: number,
) {
  const { threadId, sourceMessageId, trigger } = bound;
  const [messages, updates] = await Promise.all([
    prisma.message.findMany({
      where: { threadId, runId: scope.runId, role: { in: ["bot", "user"] } }, orderBy: { seq: "asc" },
      select: { id: true, threadId: true, runId: true, role: true, seq: true, blocks: true,
        botId: true, authorUserId: true, clientNonce: true, replyToMessageId: true },
    }),
    prisma.event.findMany({
      where: { ...scope, threadId, type: "thread.message.updated" }, orderBy: { seq: "asc" },
      select: { payload: true },
    }),
  ]);
  const receipts = updates.flatMap(({ payload }) => {
    if (!payload || typeof payload !== "object" || !("gymAnswer" in payload)) return [];
    if (!("messageId" in payload) || !("blocks" in payload) || !("role" in payload) || payload.role !== "bot") throw Error();
    return [payload];
  });
  let prompt = original;
  let cursor = 0;
  let lastSeq = sourceSeq;
  const pairs: GymClarification[] = [];
  const replies = new Map(messages.filter(row => row.role === "user" && row.id !== sourceMessageId)
    .map(row => [row.id, row]));
  for (const row of messages) {
    if (row.runId !== scope.runId || row.threadId !== threadId) throw Error();
    if (row.role !== "bot") continue;
    const asks = MessageBlock.array().parse(row.blocks).filter(block => block.kind === "ask");
    if (!asks.length) continue;
    const ask = asks[0]!;
    if (asks.length !== 1 || row.botId !== scope.botId || row.seq <= lastSeq || ask.status !== "answered") throw Error();
    lastSeq = row.seq;
    if (isApprovalAskBlock(ask)) continue;
    const receipt = receipts[cursor++];
    if (!receipt || receipt.messageId !== row.id || !isDeepStrictEqual(receipt.blocks, row.blocks) ||
        receipt.gymAnswer !== (ask.answerMessageId ? "composer" : "card")) throw Error();
    let text: string | undefined;
    if (ask.answerMessageId) {
      const reply = replies.get(ask.answerMessageId);
      if (!reply || reply.seq <= lastSeq || reply.authorUserId !== null || reply.botId !== null ||
          callIdFromClientNonce(reply.clientNonce) || reply.clientNonce?.startsWith("mico-script:")) throw Error();
      const blocks = MessageBlock.array().parse(reply.blocks);
      if (blocks.length !== 1 || blocks[0]?.kind !== "text" || !blocks[0].text.trim() ||
          messageReaction({ role: reply.role, blocks, replyToMessageId: reply.replyToMessageId })) throw Error();
      text = blocks[0].text.trim();
      lastSeq = reply.seq;
      replies.delete(reply.id);
    }
    const answer = clarification(ask, text);
    prompt = resumePrompt({ trigger, task: { prompt } }, ask.text, answer.resume);
    pairs.push(...answer.pairs);
  }
  if (trigger !== "webhook" || cursor !== receipts.length || replies.size || prompt !== bound.prompt) throw Error();
  if (bound.clarifications && !isDeepStrictEqual(bound.clarifications, pairs)) throw Error();
  bound.clarifications = pairs;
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
      trigger: true, routineId: true, threadId: true, sourceMessageId: true, task: { select: { prompt: true } },
      thread: { select: { botId: true, spaceId: true, userId: true, memberUserId: true,
        deleteAfter: true, groupId: true, taskBotId: true, externalConversationId: true } },
      sourceMessage: { select: { seq: true, role: true, threadId: true, authorUserId: true, botId: true, clientNonce: true, blocks: true } },
      steeringMessages: { select: { messageId: true, originTrigger: true, botId: true, userId: true,
        message: { select: { role: true, threadId: true, authorUserId: true, botId: true, clientNonce: true, blocks: true } } } },
    },
  });
  if (!run || context.signal.aborted) throw Error();
  if (run.trigger === "routine" && run.routineId && gymReads.has(name))
    return ["routine", run.routineId] as const;
  const { thread, sourceMessage } = run;
  if (!bound || run.trigger !== bound.trigger || run.threadId !== bound.threadId ||
      run.sourceMessageId !== bound.sourceMessageId || run.routineId || thread.botId !== botId || thread.spaceId !== spaceId || thread.userId !== userId ||
      thread.memberUserId || thread.deleteAfter || thread.groupId || thread.taskBotId || thread.externalConversationId ||
      !run.sourceMessageId || sourceMessage?.threadId !== run.threadId || sourceMessage.role !== "user" ||
      sourceMessage.authorUserId !== null) throw Error();
  const fromOwner = (message: Omit<NonNullable<typeof sourceMessage>, "seq">) => message.role === "user" &&
    message.threadId === run.threadId && message.authorUserId === null && message.botId === null &&
    !message.clientNonce?.startsWith("mico-script:") && Array.isArray(message.blocks) &&
    !message.blocks.some(block => block && typeof block === "object" && "kind" in block && block.kind === "channel_message");
  if (run.trigger === "user" || run.trigger === "follow_up") {
    if (name === verifyDelivery || !fromOwner(sourceMessage) || run.steeringMessages.some(item =>
        item.botId !== botId || item.userId !== userId ||
        (item.originTrigger !== null && item.originTrigger !== "queued_user") || !fromOwner(item.message))) throw Error();
    // A native turn resumes with just the answer (including voice, files and reactions).
    // Script credentials can answer only their own delivery's source message.
    if (run.task?.prompt !== bound.prompt || context.signal.aborted) throw Error();
    return ["owner", runId] as const;
  }
  if (run.trigger !== "webhook" || sourceMessage.botId !== null ||
      !Array.isArray(sourceMessage.blocks) || sourceMessage.blocks.length !== 1 ||
      run.steeringMessages.some(item => item.messageId !== run.sourceMessageId ||
        item.originTrigger !== "webhook" || item.botId !== botId || item.userId !== userId)) throw Error();
  const block = sourceMessage.blocks[0];
  const original = bound.original ?? bound.prompt;
  const text = scriptDeliveryText(original);
  if (!text || !block || typeof block !== "object" || !("kind" in block) || block.kind !== "text" ||
      !("text" in block) || block.text !== original || run.task?.prompt !== bound.prompt) throw Error();
  await nativeAnswers(prisma, bound, { botId, spaceId, runId }, original, sourceMessage.seq);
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

const privateGym = z.strictObject({
  server: z.string().regex(/^\S+$/),
  connection: z.uuid(),
});

const workerSchema = z.object({
  server: z.string().min(1), connection: z.string().min(1), user: z.string().min(1),
  endpoint: z.string(), privateKey: z.string().min(1), gym: z.unknown().optional(),
});

function workerConfig() {
  const file = process.env.MYCELLIOS_DIRECTION_CONFIG_FILE;
  if (!file) throw Error();
  const config = workerSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  if (config.server !== process.env.MYCELLIOS_DIRECTION_SERVER_ID) throw Error();
  return config;
}

// Only gym callers parse the optional assignment. A broken mapping must neither
// fall back to the shared connection nor disable unrelated Dirección calls.
function gymTarget(config: ReturnType<typeof workerConfig>) {
  if (!Object.hasOwn(config, "gym")) return { server: config.server, connection: config.connection };
  const target = privateGym.parse(config.gym);
  if (target.server === config.server || target.connection.toLowerCase() === config.connection.toLowerCase()) throw Error();
  return target;
}

export function gymServerId(): string {
  return gymTarget(workerConfig()).server;
}

function directionConfig(server: { id: string; endpoint?: string | null }, context: AdapterContext, gym: boolean) {
  const config = workerConfig();
  const target = gym ? gymTarget(config) : config;
  if (server.id !== target.server || context.userId !== config.user || (gym && context.botId !== gymBot)) throw Error();
  if (!context.botId || !server.endpoint || server.endpoint !== config.endpoint ||
      new URL(server.endpoint).protocol !== "https:") throw Error();
  const key = createPrivateKey(config.privateKey);
  if (key.asymmetricKeyType !== "ed25519") throw Error();
  return { connection: target.connection, key };
}

export function checkDirectionServer(server: { id: string; endpoint?: string | null }, context: AdapterContext) {
  directionConfig(server, context, true);
}

export async function privateGymAssignment(prisma: PrismaClient, context: AdapterContext, serverId: string) {
  if (context.botId !== gymBot || serverId === process.env.MYCELLIOS_DIRECTION_SERVER_ID) throw Error();
  const rows = await prisma.botMcpServer.findMany({
    where: { serverId, userId: context.userId, spaceId: context.spaceId }, include: { server: true }, take: 2,
  });
  const row = rows[0];
  if (rows.length !== 1 || !row || "inherited" in row || row.botId !== gymBot || row.serverId !== serverId ||
      row.userId !== context.userId || row.spaceId !== context.spaceId) throw Error();
  const { server } = row;
  if (server.id !== serverId || server.userId !== context.userId || server.spaceId !== context.spaceId ||
      !server.enabled || server.allMicos !== false || server.accountWide !== false || server.networkId !== null ||
      server.transport !== "streamable_http" || !server.secretId) throw Error();
  checkDirectionServer(server, context);
  return row;
}

// Only the trusted worker config selects the endpoint, connector and signing key.
// Neither the model's arguments nor a shared session can supply the acting bot.
export async function directionProof(
  server: { id: string; spaceId: string; revision?: number; endpoint?: string | null; secretId?: string | null },
  context: AdapterContext,
  name: string,
  args: unknown,
  prisma: PrismaClient,
  hasPrivateOAuth: (current: Awaited<ReturnType<typeof privateGymAssignment>>) => boolean,
) {
  const gym = gymTools.has(name) || name === verifyDelivery;
  const main = process.env.MYCELLIOS_DIRECTION_SERVER_ID;
  if (!main || (!gym && (!tools.has(name) || server.id !== main))) return;
  try {
    if (gym && server.spaceId !== context.spaceId) throw Error();
    const binding = gym ? verified.get(context) : undefined;
    if (binding && (binding.serverId !== server.id || binding.revision !== server.revision ||
        !binding.allowed.includes(name))) throw Error();
    const turn = gym ? await gymOrigin(prisma, context, name) : undefined;
    if (server.id !== main) {
      const current = await privateGymAssignment(prisma, context, server.id);
      if (!hasPrivateOAuth(current) || current.server.revision !== server.revision || current.server.secretId !== server.secretId ||
          (!current.allowAllTools && (!Array.isArray(current.allowedTools) || !current.allowedTools.includes(name)))) throw Error();
    }
    const { connection, key } = directionConfig(server, context, gym);
    if (context.signal.aborted) throw Error();
    const at = Date.now();
    const nonce = randomUUID();
    const payload = [turn ? "mycellios.jgym.v1" : "mycellios.direction.v1",
      connection, server.id, context.userId, context.botId, at, nonce, name, args ?? {},
      ...(turn ? [turn] : [])];
    return {
      mico: context.botId, at, nonce, ...(turn ? { turn } : {}),
      signature: sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64url"),
    };
  } catch {
    throw new Error("Direction identity unavailable");
  }
}
