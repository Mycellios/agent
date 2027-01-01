import { createHash } from "node:crypto";
import { isCallClientNonce } from "@mycellios/core";
import { Prisma, withTransactionRetry, type PrismaClient } from "@mycellios/db";
import { z } from "zod";
import { fingerprint, privateMain, type Db, type Owner } from "./assistance-store.js";
import { DAY, IDLE } from "./follow-up-policy.js";
import { access, inputs, latest, manualPlanKey, planStatus } from "./follow-ups.js";
import { sanitizeReviewText } from "./local-memory-review.js";
import { requestedItem } from "./proactivity-command.js";
import { privateChatOffers } from "./assistance.js";

const request = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("list"),
    offset: z.number().int().min(0).max(1_000_000).optional(),
  }),
  z.strictObject({
    action: z.enum(["complete", "snooze", "dismiss"]),
    ref: z.string().regex(/^(?:offer|plan):[a-f0-9]{64}$/),
  }),
]);
type Turn = Owner & {
  threadId: string;
  botId: string;
  runId: string;
  sourceMessageId: string;
  fence: number;
};
type Summary = { ref: string; title: string; due: string | null; laterUntil: number | null };
type Plan = {
  summary: Summary;
  key: string;
  scope: Session["scope"];
  source: string;
  cursor: string;
};
type Session = NonNullable<Awaited<ReturnType<typeof access>>>;
const unavailable = { error: "Private follow-ups unavailable for this turn." };
const stale = { error: "Follow-up unavailable or changed. List again before acting." };

function safeTitle(value: string) {
  const title = value
    .replace(
      /^(?:tengo que|debo|necesito|me toca|voy a|i (?:must|need to|have to|will)|preciso|tenho que|una idea|mi idea|se me ocurre|my idea|an idea|uma ideia)[: ,]+/i,
      "",
    )
    .trim()
    .slice(0, 140);
  if (
    !title ||
    sanitizeReviewText(value) !== value ||
    /[\r\n<>\[\]\x60@]|https?:|www\./i.test(value)
  )
    return;
  return title;
}

async function currentPlans(
  tx: Db,
  owner: Owner,
  actor: Session,
  revision: number,
  now: Date,
  eligiblePlans?: ReadonlySet<string>,
) {
  const sessions = [actor];
  if (actor.selected?.data.includeOtherMicos) {
    const peers = await tx.thread.findMany({
      where: {
        ...owner,
        ...privateMain,
        id: { not: actor.scope.threadId },
        botId: { not: null },
        localMemoryReviews: { some: { ...owner, generation: { lt: 0 }, status: "completed" } },
      },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    for (const peer of peers) {
      const session = await access(tx, peer.id, now);
      if (
        session &&
        session.scope.userId === owner.userId &&
        session.scope.spaceId === owner.spaceId
      )
        sessions.push(session);
    }
  }
  const plans: Plan[] = [];
  for (const session of sessions) {
    const { scope } = session;
    const { row, state } = await latest(tx, session, now, "list");
    if (!row || !state.items.length) continue;
    const batch = await inputs(
      tx,
      session,
      -1,
      now,
      "",
      true,
      state.items.map((i) => i.source),
    );
    for (const item of state.items) {
      if (session.selected && eligiblePlans && !eligiblePlans.has(item.id)) continue;
      const evidence = batch.messages.find((m) => m.id === item.source);
      if (
        !evidence ||
        evidence.at !== item.at ||
        createHash("sha256").update(evidence.text).digest("hex") !== item.evidenceHash
      )
        continue;
      const key = manualPlanKey(scope, item);
      const { feedback, hidden } = planStatus(session, item);
      if (hidden) continue;
      const projected = fingerprint([
        item.topic,
        [{ id: evidence.id, at: evidence.at, quote: evidence.text }],
        item.due,
        undefined,
      ]);
      const history = session.selected?.data.history ?? [];
      if (
        history.some(
          (h) =>
            h.kind === item.topic &&
            (h.action === "stop" ||
              (h.id === projected && h.action === "dismiss" && h.at > +now - 14 * DAY)),
        )
      )
        continue;
      const later = history.findLast((h) => h.id === projected && h.action === "later");
      const until = Math.max(feedback?.later ?? 0, later ? later.at + 120 * IDLE : 0);
      // Local extraction can use the entire owner message as a title. Strip the
      // first-person lead-in, never return the evidence fields or unbounded text.
      const title = safeTitle(item.title);
      if (!title || title === evidence.text) continue;
      const ref =
        "plan:" +
        fingerprint([actor.scope, actor.primaryVersion, revision, scope, row.id, item, until]);
      plans.push({
        key,
        scope,
        source: item.source,
        cursor: row.id,
        summary: { ref, title, due: item.due, laterUntil: until > +now ? until : null },
      });
    }
  }
  return plans;
}

async function reviewing(tx: Db, scope: Session["scope"]) {
  return tx.localMemoryReview.findFirst({
    where: { ...scope, status: { in: ["reserved", "submitted", "pending"] } },
    select: { id: true },
  });
}

export async function proactivityItems(db: PrismaClient, turn: Turn, raw: unknown) {
  const parsed = request.safeParse(raw);
  if (!parsed.success) return { error: "Use list or a single action with its current ref." };
  const change = parsed.data;
  const { userId, spaceId, botId, threadId, sourceMessageId, runId, fence } = turn;
  const owner = { userId, spaceId };
  return withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        if (change.action !== "list") {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM messages WHERE id = ${sourceMessageId} FOR SHARE`;
        }
        const now = new Date();
        const run = await tx.run.findFirst({
          where: {
            ...owner,
            id: runId,
            botId,
            threadId,
            sourceMessageId,
            trigger: "user",
            routineId: null,
            status: "running",
            leaseFence: fence,
            leaseExpiresAt: { gt: now },
            OR: [{ requestedByUserId: null }, { requestedByUserId: userId }],
          },
          select: { bot: { select: { disabledBuiltinTools: true } } },
        });
        if (!run || run.bot.disabledBuiltinTools.includes("proactivity_items")) return unavailable;
        const actor = await access(tx, threadId, now);
        if (
          !actor ||
          actor.scope.userId !== userId ||
          actor.scope.spaceId !== spaceId ||
          actor.scope.botId !== botId
        )
          return unavailable;
        const message = await tx.message.findFirst({
          where: {
            id: sourceMessageId,
            threadId,
            role: "user",
            authorUserId: null,
            botId: null,
            seq: { gte: actor.start, lt: actor.next },
          },
          select: { clientNonce: true, blocks: true, seq: true },
        });
        if (!message || isCallClientNonce(message.clientNonce)) return unavailable;
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { micoSettingsVersion: true, micoDefaults: true },
        });
        const revision = user.micoSettingsVersion;
        const offers = actor.selected ? await privateChatOffers(tx, owner, now, revision) : null;
        const plans = await currentPlans(tx, owner, actor, revision, now, offers?.eligiblePlans);
        const items: Summary[] = plans.map((p) => p.summary);
        for (const { summary } of offers?.items ?? []) {
          const title = safeTitle(summary.title);
          if (title) items.push({ ...summary, title });
        }
        // Keep tool output bounded. Match mutations against every item, including
        // hidden duplicates, so a truncated list cannot turn ambiguity into consent.
        if (change.action === "list") {
          const start = change.offset ?? 0;
          const nextOffset = start + 40;
          return {
            items: items.slice(start, nextOffset),
            ...(items.length > nextOffset ? { nextOffset } : {}),
          };
        }

        const text = z
          .tuple([z.object({ kind: z.literal("text"), text: z.string() })])
          .safeParse(message.blocks);
        if (!items.some((item) => item.ref === change.ref)) return stale;
        if (!text.success || requestedItem(text.data[0].text, change.action, items) !== change.ref)
          return { error: "Ask the owner to explicitly name the follow-up and requested action." };
        if (
          await tx.message.findFirst({
            where: { threadId, role: "user", seq: { gt: message.seq } },
            select: { id: true },
          })
        )
          return stale;
        if (await reviewing(tx, actor.scope)) return stale;
        const plan = plans.find((p) => p.summary.ref === change.ref);
        const selected = plan ?? offers?.items.find((p) => p.summary.ref === change.ref);
        if (!selected) return stale;
        if (plan) {
          if (plan.scope.threadId !== threadId) {
            await tx.$queryRaw`SELECT id FROM threads WHERE id = ${plan.scope.threadId} FOR UPDATE`;
            if (await reviewing(tx, plan.scope)) return stale;
          }
          await tx.$queryRaw`SELECT id FROM local_memory_reviews WHERE id = ${plan.cursor} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM messages WHERE id = ${plan.source} FOR SHARE`;
        }
        const feedback = actor.planFeedback ?? [];
        const entry = feedback.find((f) => f.key === selected.key) ?? { key: selected.key };
        if (change.action === "snooze") {
          if (selected.summary.laterUntil) return stale;
          entry.later = +now + 120 * IDLE;
        } else if (change.action === "complete") entry.done = true;
        else entry.dismissed = true;
        const planFeedback = [...feedback.filter((f) => f.key !== selected.key), entry].slice(-100);
        const defaults = z.record(z.string(), z.unknown()).parse(user.micoDefaults ?? {});
        const saved = await tx.user.updateMany({
          where: { id: userId, micoSettingsVersion: revision },
          data: {
            micoSettingsVersion: { increment: 1 },
            micoDefaults: { ...defaults, planFeedback } as Prisma.InputJsonObject,
          },
        });
        if (saved.count !== 1) return stale;
        return change.action === "snooze"
          ? { action: change.action, laterUntil: entry.later }
          : { action: change.action };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
    ),
  );
}
