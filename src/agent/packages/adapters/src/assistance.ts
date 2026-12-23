import { currentConflict } from "./assistance-conflict.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  followUpJob,
  type JobPublisher,
  type ConnectorProvider,
  type NotificationProvider,
} from "@mycellios/adapter-kit";
import {
  DEFAULT_FOLLOW_UP_SETTINGS,
  DEFAULT_MEMORY_REVIEW_POLICY,
  MicoDefaults,
  MicoOverrides,
  type AssistanceView,
  type AssistanceUpdate,
  type AssistanceOffer,
} from "@mycellios/contracts";
import {
  localClock,
  OPEN_LOOPS_NOTIFICATION_BODY,
  PROACTIVE_LOOK_SOURCE,
  proactiveLooksEnabled,
  zonedDateTime,
  ACTIVE_RUN_STATUSES,
} from "@mycellios/core";
import {
  Prisma,
  withTransactionRetry,
  appendEventInTransaction,
  createThreadMessageInTransaction,
  type PrismaClient,
} from "@mycellios/db";
import { access, inputs, latest, privateMain, followUpsOn } from "./follow-ups.js";
import { DAY, IDLE, closedTask, explicitPlans, mergeFollowUps, alertTime, type State, type Source } from "./follow-up-policy.js";
import {
  initial,
  fingerprint,
  journal,
  recordId,
  modelVersions,
  allowance,
  type Db,
  type Owner,
  type Journal,
} from "./assistance-store.js";
import { checkMailbox, type Wait } from "./assistance-mail.js";
import { detectPlans, delayMinutes } from "./assistance-policy.js";
import type { LocalMemoryReviewDeps } from "./local-memory-review.js";

export class AssistanceConflict extends Error {}
function requireCurrent(value: unknown): asserts value {
  if (!value) throw new AssistanceConflict();
}
const versionOf = (box: { id: string; providerRef: string | null }) => fingerprint([box.id, box.providerRef]);
type Session = NonNullable<Awaited<ReturnType<typeof access>>>;
const clockZone = (zone: string | null, now: Date) =>
  zone && localClock(now, zone) ? zone : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const privateTasks = (scope: Owner & { botId: string }) => ({
  ...privateMain,
  userId: scope.userId,
  spaceId: scope.spaceId,
  botId: null,
  taskBotId: scope.botId,
  branchedFromThreadId: null,
  startedBy: { in: ["user"] },
});
async function evidence(db: Db, session: Session, now: Date) {
  const { scope, zone, settings } = session;
  const retained = session.selected?.data.deadlines.filter((d) => d.until > now.getTime()) ?? [];
  const active = await db.message.groupBy({
    by: ["threadId"],
    where: {
      thread: privateTasks(scope),
      role: "user",
      authorUserId: null,
      botId: null,
      createdAt: { gte: new Date(now.getTime() - 7 * DAY) },
    },
    orderBy: [{ _max: { createdAt: "desc" } }, { threadId: "asc" }],
    take: 20,
  });
  const tasks = await db.thread.findMany({
    where: {
      ...privateTasks(scope),
      id: { in: [...active.map((a) => a.threadId), ...retained.map((d) => d.threadId)] },
    },
    select: { id: true, contextStartSeq: true, nextMessageSeq: true },
  });
  const collected: Source[] = [];
  const threads = new Map<string, string>();
  const pending = new Map<string, State>();
  const reviewed = new Set<string>();
  const { state, row } = await latest(db, session, now);

  for (const chat of [
    {
      id: scope.threadId,
      contextStartSeq: session.start,
      nextMessageSeq: session.next,
    },
    ...tasks,
  ]) {
    const local = {
      ...session,
      scope: { ...scope, threadId: chat.id },
      start: chat.contextStartSeq,
      next: chat.nextMessageSeq,
    };
    const primary = chat.id === scope.threadId;
    const recent = await inputs(db, local, -1, now, "", true);
    const pins = retained.filter((d) => d.threadId === chat.id);
    // The paid review cursor owns reviewed main-chat items. Only replay
    // unreviewed plans, and re-fetch evidence for both through the same ACL.
    const ids = new Set(pins.map((d) => d.id));
    if (primary) for (const item of state.items) if (item.due) ids.add(item.source);
    for (const id of recent.sequences.keys()) ids.delete(id);
    if (ids.size) {
      const older = await inputs(db, local, -1, now, "", true, [...ids]);
      for (const m of older.messages) {
        recent.messages.push(m);
        recent.sequences.set(m.id, older.sequences.get(m.id)!);
      }
    }
    const seq = (m: Source) => recent.sequences.get(m.id)!;
    const sources = recent.messages.sort((a, b) => seq(a) - seq(b));
    for (const m of sources) threads.set(m.id, chat.id);
    collected.push(...sources);
    pending.set(chat.id, primary ? state : { items: [], contextStart: local.start, lastAlert: null });
    if (primary && row) for (const m of sources) if (seq(m) <= row.lastSeq) reviewed.add(m.id);
  }

  // A shared digest binds a corrected event to its whole chain. A missing,
  // edited or inaccessible member must never resurrect the original time.
  const byId = new Map(collected.map((m) => [m.id, m]));
  const digest = (ids: string[]) =>
    ids.length === 1
      ? fingerprint(byId.get(ids[0]!))
      : fingerprint(ids.slice().sort().map((id) => byId.get(id)));
  const invalid: Journal["deadlines"] = [];
  for (const hash of new Set(retained.map((d) => d.hash))) {
    const group = retained.filter((d) => d.hash === hash);
    if (group.every((d) => threads.get(d.id) === d.threadId) && digest(group.map((d) => d.id)) === hash)
      continue;
    // Keep the failed chain bound while a surviving fragment could be replayed.
    if (group.length > 1 && group.some((d) => byId.has(d.id))) invalid.push(...group);
    for (const d of group) byId.delete(d.id);
  }
  const messages = [...byId.values()].sort((a, b) => a.at.localeCompare(b.at));
  const main = messages.filter((m) => threads.get(m.id) === scope.threadId);
  const quotes = new Map(messages.map((m) => [m.id, m.text]));
  const closures: { ids: string[]; until: number }[] = [];
  for (const m of messages) {
    const chat = threads.get(m.id)!;
    const matches = closedTask(m.text);
    if (matches) {
      // Only explicit, unique completions can cross a conversation boundary.
      const candidates = [...pending.values()].flatMap((p) =>
        p.items.filter((item) => {
          const quote = quotes.get(item.source);
          return quote && (item.at < m.at || (item.at === m.at && threads.get(item.source) === chat)) &&
            matches(quote);
        }).map((item) => ({ p, item })),
      );
      if (candidates.length === 1) {
        const { p, item } = candidates[0]!;
        p.items.splice(p.items.indexOf(item), 1);
        if (item.due) closures.push({ ids: [item.source, m.id], until: Date.parse(item.due) });
      }
      continue;
    }
    if (reviewed.has(m.id)) continue;
    const local = pending.get(chat)!;
    pending.set(chat, mergeFollowUps(local, [m], explicitPlans([m], local, zone, quotes), settings, zone, ""));
  }
  const items = [...pending.values()].flatMap((p) => p.items);
  const plans = detectPlans(messages, zone, now.getTime());
  const waits = settings.waiting
    ? plans.waits.filter((w) => {
        const source = messages.find((m) => m.id === w.source);
        if (!source) return false;
        const id = fingerprint([
          "waiting",
          [{ id: source.id, at: source.at, quote: source.text }],
          null,
          w.due,
        ]);
        return !session.selected?.data.history.some(
          (r) =>
            (r.kind === "waiting" && r.action === "stop") ||
            (r.id === id && r.action === "dismiss" && r.at > now.getTime() - 14 * DAY),
        );
      })
    : [];
  const base: AssistanceOffer[] = [];
  const add = (
    offers: AssistanceOffer[],
    kind: AssistanceOffer["kind"],
    title: string,
    draft: string,
    due: string | null,
    ids: string[],
    mail?: Journal["proofs"][number],
    notBefore?: string | null,
  ) => {
    const sources = ids
      .map((id) => messages.find((m) => m.id === id))
      .flatMap((m) => (m ? [{ id: m.id, at: m.at, quote: m.text }] : []));
    if (sources.length !== ids.length || !sources.length) return;
    if (mail)
      sources.push({
        id: "mail:" + fingerprint(mail.messageId),
        at: mail.at,
        quote: mail.quote,
      });
    if (
      notBefore
        ? Date.parse(notBefore) + DAY <= now.getTime()
        : due
          ? Date.parse(due) <= now.getTime()
          : Date.parse(sources.at(-1)!.at) < now.getTime() - 2 * DAY
    )
      return;
    const id = fingerprint([kind, sources, due, notBefore]);
    if (!offers.some((o) => o.id === id))
      offers.push({
        kind,
        title,
        draft,
        due,
        id,
        sources,
        notBefore: notBefore ?? null,
        laterUntil: null,
        useful: false,
      });
  };
  if (settings.commitment)
    for (const c of plans.conflicts) add(base, "conflict", c.title, c.draft, c.due, c.sources);
  if (settings.commitment && state.conflict && currentConflict(state.conflict, main, zone)) {
    const c = state.conflict;
    add(base, "conflict", c.title, c.draft, c.due, c.sources.map(s => s.id));
  }
  for (const item of items) {
    const source = byId.get(item.source);
    if (
      !source ||
      !item.evidenceHash ||
      createHash("sha256").update(source.text).digest("hex") !== item.evidenceHash ||
      [...plans.cancelled].some((r) => source.text.includes(r)) ||
      waits.some((w) => w.source === source.id)
    )
      continue;
    const spanish = /^(?:tengo|voy|me |debo|necesito|una |mi |se me)/i.test(source.text);
    const task = source.text.replace(
      /^(?:tengo que|debo|necesito|me toca|voy a|i (?:must|need to|have to|will)|mi idea:|una idea:|my idea:)\s+/i,
      "",
    );
    const draft =
      item.topic === "waiting"
        ? spanish
          ? "Hola, gracias por tu mensaje. Quería retomar nuestra conversación."
          : "Hi, thanks for your message. I wanted to follow up on our conversation."
        : item.topic === "idea"
          ? (spanish ? "Idea para explorar: " : "Idea to explore: ") + task
          : (spanish ? "Próximo paso: " : "Next step: ") + task;
    add(base, item.topic, item.title, draft, item.due, [item.source]);
  }
  // Keep overlapping chains together, including when the 24-reference cap
  // cuts through a deadline. Store only identifiers and hashes, never quotes.
  const groups: { ids: string[]; until: number }[] = [];
  const retain = (ids: string[], until: number) => {
    if (!(until > now.getTime())) return;
    const merged = new Set(ids);
    for (const group of [...groups]) {
      if (!group.ids.some((id) => merged.has(id))) continue;
      for (const id of group.ids) merged.add(id);
      until = Math.max(until, group.until);
      groups.splice(groups.indexOf(group), 1);
    }
    groups.push({ ids: [...merged], until });
  };
  for (const offer of base)
    if (offer.due && offer.kind !== "conflict") retain([offer.sources[0]!.id], Date.parse(offer.due));
  for (const w of waits) if (w.due) retain([w.source], Date.parse(w.due) + DAY);
  for (const c of closures) retain(c.ids, c.until);
  if (settings.commitment)
    for (const event of plans.events)
      retain(event.sources, zonedDateTime(event.day + "T" + event.time, zone)?.getTime() ?? 0);
  const deadlines: Journal["deadlines"] = [...invalid];
  for (const { ids, until } of groups.sort((a, b) => a.until - b.until)) {
    if (deadlines.length + ids.length > 24) continue;
    const hash = digest(ids);
    for (const id of ids) deadlines.push({ threadId: threads.get(id)!, id, hash, until });
  }
  return {
    waits,
    base,
    add,
    messages,
    main,
    deadlines,
  };
}
// Stop is an active preference until reset. Keep just one per kind so
// compaction of the two-week feedback window cannot undo it.
function activeHistory(data: Journal, now: number) {
  const stopped = new Set<AssistanceOffer["kind"]>();
  return data.history.filter((r) => {
    if (r.action !== "stop") return r.at > now - 14 * DAY;
    if (stopped.has(r.kind)) return false;
    stopped.add(r.kind);
    return true;
  });
}
function presentation(e: Awaited<ReturnType<typeof evidence>>, data: Journal, now: number, mail: boolean) {
  const all = [...e.base];
  for (const w of e.waits) {
    const proof =
      mail &&
      e.waits.filter((other) => other.reference === w.reference).length === 1 &&
      data.proofs.find((p) => p.source === w.source);
    if (w.due && Date.parse(w.due) + DAY <= now) continue;
    const text = e.messages.find((m) => m.id === w.source)!.text;
    if (proof) addApproval(w, proof);
    e.add(
      all,
      "waiting",
      text,
      w.spanish
        ? `Hola, ${w.person}. ¿Has podido revisar ${w.reference}?`
        : `Hi ${w.person}, have you had a chance to review ${w.reference}?`,
      null,
      [w.source],
      undefined,
      w.due,
    );
    function addApproval(wait: Wait, p: Journal["proofs"][number]) {
      const { person, reference, spanish } = wait;
      e.add(
        all,
        "unblocked",
        spanish ? `${person} aprobó ${reference}.` : `${person} approved ${reference}.`,
        spanish
          ? `Gracias, ${person}. Confirmo que he recibido tu aprobación de ${reference}.`
          : `Thanks, ${person}. I've received your approval for ${reference}.`,
        null,
        [wait.source],
        p,
      );
    }
  }
  const history = activeHistory(data, now);
  const offers = all.filter((o) => {
    const own = history.filter((r) => r.id === o.id);
    o.useful = own.some((r) => r.action === "useful");
    const later = own.findLast((r) => r.action === "later");
    if (later && later.at + 120 * IDLE > now) o.laterUntil = later.at + 120 * IDLE;
    return (
      !own.some((r) => r.action === "dismiss") &&
      !history.some((r) => r.kind === o.kind && r.action === "stop")
    );
  });
  const rank = (o: AssistanceOffer) =>
    o.kind === "conflict" && Date.parse(o.due!) < now + DAY
      ? 0
      : o.due
        ? 1
        : history.findLast((r) => r.kind === o.kind && ["useful", "dismiss", "declined"].includes(r.action))?.action ===
            "useful"
          ? 2
          : 3;
  return offers
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.due ?? "").localeCompare(b.due ?? "") ||
        b.sources[0]!.at.localeCompare(a.sources[0]!.at),
    )
    .slice(0, 20);
}

async function snapshot(db: Db, { userId, spaceId }: Owner, now: Date) {
  const owner = { userId, spaceId };
  requireCurrent(
    await db.spaceMember.findFirst({
      where: { ...owner, role: "owner" },
      select: { userId: true },
    }),
  );
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { micoSettingsVersion: true, micoDefaults: true, timezone: true },
  });
  const defaults = MicoDefaults.parse(user.micoDefaults ?? {});
  const settings = defaults.followUps ?? DEFAULT_FOLLOW_UP_SETTINGS;
  const memory = defaults.memoryReview ?? DEFAULT_MEMORY_REVIEW_POLICY;
  const saved = await journal(db, owner);
  const rows = await db.bot.findMany({
    where: {
      ...owner,
      archivedAt: null,
      thread: { is: { ...privateMain, ...owner } },
    },
    select: {
      id: true,
      name: true,
      agentEngine: true,
      modelId: true,
      modelProvider: true,
      micoPreferences: true,
      thread: { select: { id: true } },
    },
    orderBy: { name: "asc" },
  });
  const version = await modelVersions(db, owner);
  const bots = rows.map((b) => ({ id: b.id, name: b.name, ...version(b) }));
  const primary = rows.find((b) => b.id === saved?.botId);
  const confirm = !!saved && (!primary || version(primary).version !== saved.data.version);
  const session = primary && saved && !confirm ? await access(db, saved.threadId, now) : null;
  const ready = followUpsOn() && memory.enabled && memory.dailyLimitMicrounits > 0;
  const look =
    primary &&
    proactiveLooksEnabled() &&
    MicoOverrides.safeParse(primary.micoPreferences).data?.proactive?.enabled &&
    (await db.routine.findFirst({
      where: {
        ...owner,
        botId: primary.id,
        createdByTokenName: PROACTIVE_LOOK_SOURCE,
        createdByTokenId: null,
        active: true,
      },
      select: { id: true, updatedAt: true },
    }));
  const boxes = look
    ? await db.connection.findMany({
        where: {
          ...owner,
          status: "connected",
          connectorId: "composio",
          provider: { equals: "gmail", mode: "insensitive" },
          providerRef: { not: null },
        },
        select: {
          id: true,
          displayName: true,
          provider: true,
          updatedAt: true,
          providerRef: true,
          connectorId: true,
        },
      })
    : [];
  const valid = boxes.filter((b) => b.providerRef?.trim() && b.providerRef.toLowerCase() !== "gmail");
  const controls = saved?.data.controls ?? initial;
  const box = valid.find((b) => b.id === controls.mailboxId && versionOf(b) === saved?.data.mailboxVersion);
  const mail = session && settings.waiting && box ? box : null;
  const data = saved?.data;
  const e = session ? await evidence(db, session, now) : null;
  const checkedAt = data?.checkedAt ?? null;
  const verification = mail && e ? fingerprint([mail.id, mail.updatedAt, look, e.waits.map(w => [w, e.messages.find(m => m.id === w.source)])]) : null;
  const canCheck = !!mail && !!e?.waits.slice(-3).some(w =>
    (!w.due || Date.parse(w.due) > now.getTime()) && e.waits.filter(other => other.reference === w.reference).length === 1);
  const verified = !!verification && verification === data?.verification && !!checkedAt && !data?.mailError && now.getTime() - checkedAt < 60 * IDLE;
  const view: AssistanceView = {
    ...(session && data?.notice ? { noticeId: data.notice.id } : {}),
    revision: user.micoSettingsVersion,
    primaryId: saved?.botId ?? null,
    controls,
    settings,
    zone: settings.zone ?? clockZone(user.timezone, now),
    available: ready && (!saved || !!session || !settings.enabled),
    confirm,
    notify: !!session?.notify,
    bots,
    mailboxes: valid.map((b) => ({
      id: b.id,
      name: b.displayName,
      version: versionOf(b),
    })),
    canCheck,
    mailStatus: !controls.mailboxId
      ? "off"
      : !mail || data?.mailError
        ? "unavailable"
        : verified
          ? "checked"
          : "pending",
    checkedAt,
    ...(await allowance(db, owner, now)),
    budget: memory.dailyLimitMicrounits,
    history: primary && !confirm && data ? activeHistory(data, now.getTime()) : [],
    offers: e && data ? presentation(e, data, now.getTime(), verified) : [],
  };
  return { view, rows, saved, session, mail, verification, e, raw: user.micoDefaults };
}
export async function assistanceView(db: PrismaClient, owner: Owner) {
  return db.$transaction(async (tx) => (await snapshot(tx, owner, new Date())).view, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  });
}
async function persist(db: Db, owner: Owner, data: Journal) {
  await db.localMemoryReview.update({
    where: { id: recordId(owner) },
    data: { result: data },
  });
}
export async function updateAssistance(
  db: PrismaClient,
  jobs: JobPublisher,
  { userId, spaceId }: Owner,
  { revision, change }: AssistanceUpdate,
) {
  const owner = { userId, spaceId },
    id = recordId(owner);
  const thread = await withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        const locked = await tx.user.updateMany({
          where: { id: userId, micoSettingsVersion: revision },
          data: { micoSettingsVersion: { increment: 1 } },
        });
        requireCurrent(locked.count === 1);
        const { view, rows, saved, raw } = await snapshot(tx, owner, new Date());
        if (change.kind === "topics") {
          await tx.user.update({
            where: { id: userId },
            data: {
              micoDefaults: {
                ...z.record(z.string(), z.unknown()).parse(raw ?? {}),
                followUps: { ...change.settings, zone: change.zone },
              } as Prisma.InputJsonObject,
            },
          });
          if (saved && !change.settings.waiting)
            await persist(tx, owner, {
              ...saved.data,
              proofs: [],
              checkedAt: null,
            });
        } else if (change.kind === "select") {
          const bot = rows.find((b) => b.id === change.botId);
          if (change.botId !== null)
            requireCurrent(
              bot?.thread &&
                change.version &&
                view.bots.find((b) => b.id === bot.id)?.version === change.version,
            );
          if (saved) await tx.localMemoryReview.delete({ where: { id } });
          if (!bot?.thread || !change.version) return null;
          const result: Journal = {
            version: change.version,
            controls: initial,
            mailboxVersion: null,
            history: [],
            deadlines: [],
            proofs: [],
            checkedAt: null,
            mailError: false,
          };
          await tx.localMemoryReview.create({
            data: {
              ...owner,
              id,
              threadId: bot.thread.id,
              botId: bot.id,
              generation: 2147483647,
              lastSeq: -1,
              status: "completed",
              maximumMicrounits: 0,
              chargedMicrounits: 0,
              idempotencyKey: id,
              connectionDigest: "local-assistance",
              result,
            },
          });
          // The initial view can surface deadlines before the first worker runs.
          const now = new Date();
          const selected = await access(tx, bot.thread.id, now);
          if (selected) {
            result.deadlines = (await evidence(tx, selected, now)).deadlines;
            if (result.deadlines.length) await persist(tx, owner, result);
          }
          return bot.thread.id;
        } else {
          requireCurrent(saved && !view.confirm);
          const data = saved.data;
          data.history = view.history;
          if (change.kind === "check") {
            requireCurrent(view.canCheck);
            if (data.checkRequestedAt && Date.now() - data.checkRequestedAt < IDLE) return null;
            data.checkRequestedAt = Date.now();
          } else if (change.kind === "controls") {
            const next = change.controls;
            let mailboxVersion = change.mailboxVersion;
            if (next.mailboxId && next.mailboxId === data.controls.mailboxId) {
              // A replaced provider account needs a new explicit source selection.
              mailboxVersion = data.mailboxVersion;
            } else if (next.mailboxId)
              requireCurrent(
                view.mailboxes.some((m) => m.id === next.mailboxId && m.version === change.mailboxVersion),
              );
            if (next.mailboxId !== data.controls.mailboxId || data.mailboxVersion !== mailboxVersion) {
              data.proofs = [];
              data.checkedAt = null;
              data.mailError = false;
            }
            data.controls = next;
            data.mailboxVersion = next.mailboxId ? mailboxVersion : null;
          } else if (change.kind === "reset")
            data.history = data.history.filter((r) => ["sent", "answered", "later"].includes(r.action));
          else {
            const offer = view.offers.find((o) => o.id === change.id);
            requireCurrent(offer);
            data.history.push({
              id: offer.id,
              kind: offer.kind,
              action: change.action,
              at: Date.now(),
            });
          }
          await persist(tx, owner, data);
        }
        return saved?.threadId;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      },
    ),
  );
  if (thread) await jobs.enqueue(followUpJob(thread, "assist", new Date()));
  return assistanceView(db, owner);
}

type Dispatch = Pick<LocalMemoryReviewDeps, "prisma" | "events" | "jobs"> & {
  connector?: Pick<ConnectorProvider, "execute">;
  notifications?: NotificationProvider;
};
const offerNonce = (id: string) => "follow-up:offer:" + id;
function schedule(view: AssistanceView, now: Date, waits: Wait[]) {
  const { zone, settings, history, controls } = view;
  const last = history.findLast((r) => r.action === "sent")?.at ?? 0;
  const candidates = view.offers
    .flatMap((o) => {
      if (
        o.kind === "waiting" &&
        waits.some((w) => w.source === o.sources[0]?.id) &&
        (!o.notBefore ||
          view.offers.some(
            (other) => other.kind === "unblocked" && other.sources[0]?.id === o.sources[0]?.id,
          ))
      )
        return [];
      if (o.useful || history.some((r) => r.id === o.id && r.action === "sent")) return [];
      const timed = !!o.due && o.kind !== "conflict";
      const when = timed
        ? alertTime(
            {
              id: o.id,
              source: o.sources[0]!.id,
              title: o.title,
              topic: o.kind === "waiting" ? "waiting" : "commitment",
              at: o.sources[0]!.at,
              due: o.due,
              notified: false,
            },
            settings,
            zone,
            now,
            null,
          )
        : null;
      if (timed && !when) return [];
      const delay = delayMinutes(controls.pace, o.kind, history, now.getTime()) * IDLE;
      let next = when?.getTime() ?? last + delay;
      const floor = Math.max(o.laterUntil ?? 0, o.notBefore ? Date.parse(o.notBefore) : 0, now.getTime());
      const due = o.due ? Date.parse(o.due) : Infinity;
      if (o.kind === "conflict" && o.due) {
        next = Math.min(next, due - 30 * IDLE);
        // If the deadline precedes the next opening, the previous local
        // evening is the last opportunity. Pace may yield, snooze never does.
        const deadline = localClock(new Date(due), zone)!;
        if (deadline.minutes <= settings.startHour * 60 || deadline.minutes >= settings.endHour * 60) {
          const day = new Date(Date.parse(deadline.date) - (deadline.minutes <= settings.startHour * 60 ? DAY : 0))
            .toISOString().slice(0, 10);
          const close = zonedDateTime(day + "T" + String(settings.endHour - 1).padStart(2, "0") + ":59", zone);
          if (close) next = Math.min(next, close.getTime());
        }
      }
      next = Math.max(next, floor);
      const target = localClock(new Date(next), zone)!;
      if (target.minutes < settings.startHour * 60 || target.minutes >= settings.endHour * 60) {
        const date = new Date(Date.parse(target.date) + (target.minutes >= settings.endHour * 60 ? DAY : 0))
          .toISOString().slice(0, 10);
        const opening = zonedDateTime(date + "T" + String(settings.startHour).padStart(2, "0") + ":00", zone);
        if (!opening || opening.getTime() < next) return [];
        next = opening.getTime();
      }
      if (next >= due) return [];
      return [{ offer: o, next, timed }];
    })
    .sort((a, b) => a.next - b.next || Number(b.offer.kind === "conflict") - Number(a.offer.kind === "conflict") ||
      Number(b.timed) - Number(a.timed));
  return candidates[0];
}
export async function dispatchAssistance(deps: Dispatch, trigger: string) {
  const db = deps.prisma;
  const thread = await db.thread.findFirst({
    where: {
      id: trigger,
      archivedAt: null,
      deleteAfter: null,
      groupId: null,
      memberUserId: null,
      externalConversationId: null,
      channelMembers: { none: {} },
    },
    select: { userId: true, spaceId: true, botId: true, taskBotId: true },
  });
  if (!thread || !followUpsOn()) return;
  const { userId, spaceId } = thread,
    owner = { userId, spaceId };
  const selected = await journal(db, owner);
  if (!selected || selected.botId !== (thread.botId ?? thread.taskBotId)) return;
  const { botId, threadId } = selected;
  const before = await snapshot(db, owner, new Date());
  if (!before.session || before.saved?.threadId !== threadId) return;
  // No connector calls inside the retryable transaction. Bind the reply to
  // the exact mailbox, plan and owner revision checked again under the lock.
  const waits = before.e?.waits ?? [];
  let proofs: Journal["proofs"] = [];
  let error = false;
  if (before.mail && waits.length) {
    try {
      if (!deps.connector) throw Error("No connector");
      proofs = await checkMailbox(deps.connector, before.mail, { ...owner, botId }, waits, Date.now());
    } catch {
      error = true;
    }
  }
  const result = await withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
        const now = new Date(),
          ms = now.getTime();
        const { view, session, saved, mail, verification, e } = await snapshot(tx, owner, now);
        if (!session || !saved || !e || saved.threadId !== threadId || view.revision !== before.view.revision)
          return;
        const data = saved.data;
        data.history = view.history;
        data.deadlines = e.deadlines;
        const unanswered = data.history.filter(
          (r) =>
            r.action === "sent" &&
            !data.history.some((a) => a.id === r.id && a.at >= r.at && a.action !== "sent"),
        );
        if (unanswered.length === 1) {
          const sent = unanswered[0]!;
          const answer = e.main.find(
            (m) =>
              Date.parse(m.at) > sent.at &&
              /^(?:no,? thanks|no,? thank you|no,? gracias|gracias|thanks|thank you)[.! ,]*$/i.test(m.text),
          );
          if (answer)
            data.history.push({
              kind: sent.kind,
              id: sent.id,
              at: Date.parse(answer.at),
              action: /^no/i.test(answer.text) ? "declined" : "answered",
            });
        }
        if (
          mail &&
          waits.length &&
          before.mail &&
          versionOf(mail) === versionOf(before.mail) &&
          verification && verification === before.verification
        ) {
          data.verification = verification;
          data.proofs = proofs;
          data.mailError = error;
          data.checkedAt = ms;
        } else {
          data.proofs = [];
          data.checkedAt = null;
        }

        // Rebuild from current evidence, discarding any prior mailbox proof.
        view.offers = presentation(e, data, ms, !!mail && !error);
        const poll =
          mail && e.waits.some((w) => !w.due || Date.parse(w.due) > ms) ? ms + 60 * IDLE : Infinity;
        const save = async (next = Infinity) => {
          await persist(tx, owner, data);
          return { next: Math.min(next, poll), sent: null };
        };
        if (!view.controls.contact || !view.notify || !view.offers.length) return save();
        // Reselecting a primary clears its journal. Skip delivered offers before
        // scheduling so an old suggestion cannot block a different one.
        const delivered = await tx.message.findMany({
          where: {
            threadId,
            role: "bot",
            clientNonce: { in: view.offers.map((o) => offerNonce(o.id)) },
          },
          select: { clientNonce: true },
        });
        const sent = new Set(delivered.map((m) => m.clientNonce));
        view.offers = view.offers.filter((o) => !sent.has(offerNonce(o.id)));
        const candidate = schedule(view, now, e.waits);
        if (!candidate || candidate.next > ms) return save(candidate?.next);
        const { offer } = candidate;
        if (
          await tx.localMemoryReview.findFirst({
            where: {
              threadId,
              generation: { lt: 0 },
              status: { in: ["reserved", "submitted", "pending"] },
            },
            select: { id: true },
          })
        )
          return save(ms + 5 * IDLE);
        const threads = {
          ...owner,
          OR: [{ id: threadId }, privateTasks(session.scope)],
        };
        if (
          (await tx.run.findFirst({
            where: {
              thread: threads,
              status: { in: [...ACTIVE_RUN_STATUSES] },
            },
            select: { id: true },
          })) ||
          (await tx.message.findFirst({
            where: { thread: threads, createdAt: { gt: new Date(ms - IDLE) } },
            select: { id: true },
          }))
        )
          return save(ms + IDLE);
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${userId + ":" + spaceId + ":follow-up"},0))`;
        const clientNonce = offerNonce(offer.id);
        const blocks = [{ kind: "text" as const, text: offer.title }];
        const message = await createThreadMessageInTransaction(tx, {
          threadId,
          botId,
          role: "bot",
          blocks,
          clientNonce,
          markUnread: true,
        });
        const event = await appendEventInTransaction(tx, {
          spaceId,
          threadId,
          botId,
          type: "thread.message.created",
          payload: { messageId: message.id, role: "bot", blocks, suggestion: true },
        });
        data.notice = { id: message.id, at: ms };
        data.history.push({
          action: "sent",
          kind: offer.kind,
          id: offer.id,
          at: ms,
        });
        await persist(tx, owner, data);
        return {
          next: Math.min(poll, ms + IDLE),
          sent: { seq: event.seq, id: message.id, through: message.seq },
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      },
    ),
  );
  if (result?.sent) {
    const { id, seq, through } = result.sent;
    await deps.events?.notify(threadId, seq).catch(() => undefined);
    await deps.notifications
      ?.send(
        {
          kind: "completion",
          title: "Mycellios",
          body: OPEN_LOOPS_NOTIFICATION_BODY,
          botId,
          threadId,
          followUpMessageId: id,
          suggestion: true,
          throughSeq: through,
        },
        {
          ...owner,
          botId,
          traceId: id,
          operationId: "follow-up:" + id,
          signal: AbortSignal.timeout(15000),
        },
      )
      .catch(() => undefined);
  }
  if (result && Number.isFinite(result.next))
    await deps.jobs.enqueue(followUpJob(threadId, "assist", new Date(result.next)));
}
