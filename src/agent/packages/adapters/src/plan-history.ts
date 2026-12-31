import { createHash } from "node:crypto";
import type { AssistanceView, PlanChange } from "@mycellios/contracts";
import { type Db, type Owner, fingerprint, privateMain } from "./assistance-store.js";
import { DAY, restoreFollowUp, State } from "./follow-up-policy.js";
import { access, deliveredPlanKey, inputs, latest, planStatus } from "./follow-ups.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export const pinKey = (owner: Owner, id: string) => fingerprint([owner.spaceId, id]);

// Query only the latest encrypted cursor in the current private conversation.
// Neither a historic row nor a previously rendered client quote authorizes a restore.
export async function planHistory(
  db: Db,
  owner: Owner,
  view: AssistanceView,
  now: Date,
  restore?: { id: string; version: string },
  eligiblePlans?: ReadonlySet<string>,
) {
  if (!view.settings.enabled || view.confirm) return;
  const chats = await db.thread.findMany({
    where: {
      ...privateMain,
      userId: owner.userId,
      spaceId: owner.spaceId,
      botId: { in: view.bots.map((b) => b.id) },
    },
    select: { id: true },
  });
  const candidates = await db.localMemoryReview.findMany({
    where: {
      userId: owner.userId,
      spaceId: owner.spaceId,
      threadId: { in: chats.map((c) => c.id) },
      generation: { lt: 0 },
      status: "completed",
    },
    distinct: ["threadId"],
    select: { threadId: true },
    orderBy: { lastSeq: "desc" },
  });
  for (const { threadId } of candidates) {
    const session = await access(db, threadId, now);
    if (
      !session ||
      session.scope.spaceId !== owner.spaceId ||
      session.scope.userId !== owner.userId
    )
      continue;
    const { state, row } = await latest(db, session, now, "list");
    if (!row) continue;
    const changes = (state.changes ?? []).filter(
      (c) => session.settings[c.previous.topic] && Date.parse(c.at) > now.getTime() - 14 * DAY,
    );
    const batch = state.deliveredBatch;
    if (batch && batch.at <= now.getTime() && batch.at > (view.lastAlertAt ?? 0)) {
      view.lastAlertAt = batch.at;
    }
    if (!changes.length && (restore || !state.items.length)) continue;
    const ids = [
      ...new Set([
        ...changes.flatMap((c) => [c.previous.source, c.source]),
        ...(restore ? [] : state.items.map((i) => i.source)),
      ]),
    ];
    const evidence = new Map<string, { id: string; text: string; at: string }>();
    for (let offset = 0; offset < ids.length; offset += 60) {
      const { messages } = await inputs(
        db,
        session,
        -1,
        now,
        "",
        true,
        ids.slice(offset, offset + 60),
      );
      for (const message of messages) evidence.set(message.id, message);
    }
    const linked = new Map<string, PlanChange>();
    for (const change of changes) {
      const old = change.previous;
      const before = evidence.get(old.source);
      if (!before || hash(before.text) !== old.evidenceHash) continue;
      const after = evidence.get(change.source);
      if (change.source.startsWith("peer:")) {
        // Only a generic receipt is retained. No other agent's text is displayed.
        const receipt = await db.botMessageRecipient.findFirst({
          where: {
            userId: owner.userId,
            spaceId: owner.spaceId,
            state: "replied",
            settledAt: { not: null },
            answerMessageId: change.source.slice(5),
            request: { senderThreadId: threadId, senderBotId: session.scope.botId, groupId: null },
            run: {
              trigger: "bot_message",
              status: { notIn: ["failed", "cancelled"] },
              thread: { ...privateMain, userId: owner.userId, spaceId: owner.spaceId },
            },
          },
          select: { id: true },
        });
        if (!receipt) continue;
      } else if (!after || hash(after.text) !== change.evidenceHash) continue;
      const id = fingerprint([threadId, old.id]);
      const entry: PlanChange = {
        id,
        version: change.version,
        kind: change.kind,
        title: old.title,
        before: old.quote ?? before.text.slice(0, 240),
        after: change.quote,
        at: Date.parse(change.at),
      };
      if (restore) {
        if (id !== restore.id || entry.version !== restore.version) continue;
        await db.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
        if (
          await db.localMemoryReview.findFirst({
            where: { ...session.scope, status: { in: ["reserved", "submitted", "pending"] } },
            select: { id: true },
          })
        )
          return;
        const original = State.parse(row.result);
        const next = restoreFollowUp(original, old.id, restore.version, now);
        if (!next) return;
        await db.localMemoryReview.update({ where: { id: row.id }, data: { result: next } });
        return threadId;
      }
      if (change.kind === "completed" || change.kind === "cancelled") {
        view.planHistory ??= [];
        view.planHistory.push(entry);
      } else linked.set(old.id, entry);
    }
    if (restore) continue;
    for (const item of state.items) {
      const change = linked.get(item.id);
      const source = evidence.get(item.source);
      if (!source || source.at !== item.at || hash(source.text) !== item.evidenceHash) continue;
      const id = "plan:" + fingerprint([threadId, item.id]);
      const { feedback, hidden } = planStatus(session, item);
      const projected = fingerprint([
        item.topic,
        [{ id: source.id, at: source.at, quote: source.text }],
        item.due,
        undefined,
      ]);
      // Match a selected Mico's re-projection, never a calendar or GitHub row
      // that happens to cite the same chat message.
      const existing = session.selected && view.offers.find((o) => o.id === projected);
      if (hidden) {
        if (existing) view.offers = view.offers.filter((o) => o !== existing);
        continue;
      }
      const alertAt =
        item.notified && batch?.keys.includes(deliveredPlanKey(item)) ? batch.at : undefined;
      const later = feedback?.later ?? 0;
      if (existing) {
        if (change) existing.planChange = change;
        if (alertAt) existing.alertAt = alertAt;
        if (feedback?.useful) existing.useful = true;
        if (later > now.getTime()) existing.laterUntil = Math.max(existing.laterUntil ?? 0, later);
        continue;
      }
      // Primary evidence also knows about cancellations in other private chats,
      // invalidated chains, and waits represented by separate, verified offers.
      if (session.selected && !eligiblePlans?.has(item.id)) continue;
      const history = session.selected ? view.history.filter((h) => h.id === projected) : [];
      if (
        session.selected &&
        (view.history.some((h) => h.kind === item.topic && h.action === "stop") ||
          history.some((h) => h.action === "dismiss"))
      )
        continue;
      const postponed = history.findLast((h) => h.action === "later");
      const until = Math.max(later, postponed ? postponed.at + 7_200_000 : 0);
      const sent = history.findLast(
        (h) => h.action === "sent" && h.kind === item.topic && h.at <= now.getTime(),
      );
      const delivered = Math.max(alertAt ?? 0, sent?.at ?? 0);
      view.offers.push({
        id,
        sourceBotId: session.scope.botId,
        ...(delivered ? { alertAt: delivered } : {}),
        kind: item.topic,
        title: item.title,
        due: item.due,
        draft: item.title,
        sources: [{ id: item.source, quote: item.quote ?? source.text.slice(0, 240), at: item.at }],
        notBefore: null,
        laterUntil: until > now.getTime() ? until : null,
        useful: !!feedback?.useful || history.some((h) => h.action === "useful"),
        planChange: change,
      });
    }
  }
}
