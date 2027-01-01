import { createHash } from "node:crypto";
import type { Prisma } from "@mycellios/db";
import { z } from "zod";
import { privateMain } from "./assistance-store.js";
import { closeFollowUp, type State } from "./follow-up-policy.js";
import { deliveredCompletion } from "./follow-up-result.js";

type Scope = { userId: string; spaceId: string; botId: string; threadId: string };
const result = z.object({
  kind: z.literal("bot_message_received"),
  intent: z.literal("result"),
  fromBotId: z.string(),
  text: z.string().max(240),
});
const ownerText = z.array(z.object({ kind: z.literal("text"), text: z.string() }));

// A settled recipient is the server's receipt, including held multi-recipient
// answers. Neither a user-supplied block nor a model's summary is a receipt.
// Read only the requesting chat's copy. Never put peer text in the review.
export async function closeDeliveredFollowUps(db: Prisma.TransactionClient, scope: Scope, state: State) {
  const { userId, spaceId, botId, threadId } = scope;
  const owner = { userId, spaceId };
  const closed = new Set<string>();
  if (!state.items.length) return closed;
  const earliest = Math.min(...state.items.map(item => Date.parse(item.at)));
  if (!Number.isFinite(earliest)) return closed;
  const receipts = (after?: string) => db.botMessageRecipient.findMany({
    orderBy: { id: "asc" },
    take: 64,
    where: {
      ...owner,
      ...(after ? { id: { gt: after } } : {}),
      state: "replied",
      settledAt: { not: null },
      answerMessageId: { not: null },
      botId: { not: botId },
      bot: { ...owner, archivedAt: null },
      run: { ...owner, trigger: "bot_message", status: { notIn: ["failed", "cancelled"] }, thread: { ...owner, ...privateMain } },
      request: {
        ...owner, senderThreadId: threadId, senderBotId: botId, groupId: null,
        senderRunId: { not: null }, createdAt: { gte: new Date(earliest) },
      },
    },
    select: {
      id: true, botId: true, answerMessageId: true,
      run: { select: { botId: true, thread: { select: { botId: true } } } },
      request: { select: { senderRunId: true, createdAt: true } },
    },
  });
  let page = await receipts();
  if (!page.length) return closed;
  const sources = await db.message.findMany({
    where: {
      threadId, role: "user", botId: null, authorUserId: null,
      seq: { gte: state.contextStart }, id: { in: state.items.map(item => item.source) },
      sourceRuns: { none: { OR: [
        { trigger: { notIn: ["user", "follow_up", "call_end"] } },
        { requestedByUserId: { not: userId } },
      ] } },
    },
    select: { id: true, seq: true, blocks: true },
  });
  const evidence = new Map(sources.flatMap(source => {
    const blocks = ownerText.safeParse(source.blocks);
    if (!blocks.success) return [];
    const text = blocks.data.map(block => block.text).join(" ").trim();
    const hash = createHash("sha256").update(text).digest("hex");
    return [[source.id, { text, hash, seq: source.seq }] as const];
  }));
  // The owner cursor does not advance for deliveries. Replay from the oldest
  // open plan, including answers arriving before the paid review reconciled.
  while (page.length) {
    const batch = new Map(page.map(r => [r.answerMessageId, r] as const));
    const answers = await db.message.findMany({
      where: {
        threadId, role: "user", botId: null, authorUserId: null,
        id: { in: [...batch.keys()].filter((id): id is string => !!id) },
        replyTo: { threadId, role: "bot", botId, seq: { gte: state.contextStart } },
      },
      select: { id: true, seq: true, createdAt: true, blocks: true, replyTo: { select: { seq: true, runId: true } } },
    });
    for (const answer of answers) {
      const receipt = batch.get(answer.id);
      const request = answer.replyTo;
      const block = result.safeParse(Array.isArray(answer.blocks) && answer.blocks[0]);
      if (!receipt || !request || !block.success || request.runId !== receipt.request.senderRunId ||
          request.seq >= answer.seq || receipt.botId !== block.data.fromBotId ||
          receipt.run?.botId !== receipt.botId || receipt.run.thread.botId !== receipt.botId) continue;
      // Owner corrections can cancel a plan. A teammate can only complete it.
      const match = deliveredCompletion(block.data.text);
      if (!match) continue;
      const candidates = state.items.flatMap(item => {
        if (item.restoredAt && receipt.request.createdAt.getTime() <= Date.parse(item.restoredAt)) return [];
        const source = evidence.get(item.source);
        if (!source || source.seq >= request.seq || source.hash !== item.evidenceHash) return [];
        const fit = match(source.text);
        return fit ? [{ id: item.id, fit }] : [];
      });
      if (candidates.length === 1 && candidates[0]!.fit === "exact") {
        const id = candidates[0]!.id;
        const next = closeFollowUp(state,id,{id:"peer:"+answer.id,text:"Otro Mico confirmó la entrega.",at:answer.createdAt.toISOString()});
        if (next !== state) {
          Object.assign(state,next);
          closed.add(id);
        }
      }
    }
    if (page.length < 64 || !state.items.length) break;
    page = await receipts(page.at(-1)!.id);
  }
  state.items = state.items.filter(item => !closed.has(item.id));
  return closed;
}
