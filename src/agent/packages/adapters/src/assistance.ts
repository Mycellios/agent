import { pinKey, planHistory } from "./plan-history.js";
import { meetingFeedback } from "./proactive-meetings.js";
import { currentConflict } from "./assistance-conflict.js";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { z } from "zod";
import { followUpJob, type JobPublisher, type NotificationProvider } from "@mycellios/adapter-kit";
import {
  followUpList,
  DEFAULT_FOLLOW_UP_SETTINGS,
  DEFAULT_MEMORY_REVIEW_POLICY,
  followUpProfileChange,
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
  runAsTenant,
  withTransactionRetry,
  appendEventInTransaction,
  createThreadMessageInTransaction,
  type PrismaClient,
} from "@mycellios/db";
import { access, inputs, latest, followUpsOn, manualPlanKey, planStatus } from "./follow-ups.js";
import {
  DAY,
  IDLE,
  closedTask,
  explicitPlans,
  mergeFollowUps,
  alertTime,
  type State,
  type Source,
} from "./follow-up-policy.js";
import {
  assistanceZone,
  existingReviews,
  privateMain,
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
import { evidenceKey } from "./assistance-drafts.js";
import {
  accounts,
  activeAccountId,
  versionOf,
  reader,
  type ReaderDeps,
  type Connected,
} from "./assistance-sources.js";
import { watches, checkPull } from "./assistance-pulls.js";
import { checkWaits, owedReplies, type Wait } from "./assistance-mail.js";
import { detectPlans, delayMinutes } from "./assistance-policy.js";
import type { LocalMemoryReviewDeps } from "./local-memory-review.js";

export class AssistanceConflict extends Error {}
function requireCurrent(value: unknown): asserts value {
  if (!value) throw new AssistanceConflict();
}
type Session = NonNullable<Awaited<ReturnType<typeof access>>>;
const privateTasks = (scope: Owner & { botId: string }) => ({
  ...privateMain,
  userId: scope.userId,
  spaceId: scope.spaceId,
  botId: null,
  taskBotId: scope.botId,
  branchedFromThreadId: null,
  startedBy: { in: ["user"] },
});
async function evidence(db: Db, session: Session, now: Date, mode: "live" | "list" = "live") {
  const { scope, zone, settings } = session;
  const retained = session.selected?.data.deadlines.filter((d) => d.until > now.getTime()) ?? [];
  const previous = session.selected?.data.watches ?? [];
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
      id: {
        in: [
          ...active.map((a) => a.threadId),
          ...retained.map((d) => d.threadId),
          ...previous.map((w) => w.threadId),
        ],
      },
    },
    select: { id: true, contextStartSeq: true, nextMessageSeq: true },
  });
  const collected: Source[] = [];
  const threads = new Map<string, string>();
  const pending = new Map<string, State>();
  const reviewed = new Set<string>();
  const { state, row } = await latest(db, session, now, mode);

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
    for (const w of previous) if (w.threadId === chat.id) ids.add(w.source);
    if (primary) for (const item of state.items) ids.add(item.source);
    for (const id of recent.sequences.keys()) ids.delete(id);
    // inputs returns at most 60 rows. A long list of inactive watches must
    // not displace other pinned decisions or deadline evidence.
    const missing = [...ids];
    for (let offset = 0; offset < missing.length; offset += 60) {
      const older = await inputs(db, local, -1, now, "", true, missing.slice(offset, offset + 60));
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
      : fingerprint(
          ids
            .slice()
            .sort()
            .map((id) => byId.get(id)),
        );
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
        p.items
          .filter((item) => {
            const quote = quotes.get(item.source);
            return (
              quote && (!item.restoredAt || item.restoredAt < m.at) &&
              (item.at < m.at || (item.at === m.at && threads.get(item.source) === chat)) &&
              matches(quote)
            );
          })
          .map((item) => ({ p, item })),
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
    pending.set(
      chat,
      mergeFollowUps(local, [m], explicitPlans([m], local, zone, quotes), settings, zone, ""),
    );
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
    add(
      base,
      "conflict",
      c.title,
      c.draft,
      c.due,
      c.sources.map((s) => s.id),
    );
  }
  const eligiblePlans = new Set<string>();
  const projections = new Map<string, { key: string; reviewed: boolean }>();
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
    const threadId = threads.get(item.source)!;
    if (threadId === scope.threadId) {
      if (planStatus(session, item).hidden) continue;
      eligiblePlans.add(item.id);
    }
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
    const index = base.length;
    add(base, item.topic, item.title, draft, item.due, [item.source]);
    const offer = base[index];
    if (offer) projections.set(offer.id, {
      key: manualPlanKey({ spaceId: scope.spaceId, threadId }, item),
      reviewed: reviewed.has(item.source),
    });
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
    eligiblePlans,
    projections,
    scope,
    feedback: session.planFeedback,
    watches: watches(messages, threads, previous, now.getTime()),
    drafts: state.drafts,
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
    if (proof) {
      addApproval(w, proof);
      continue;
    }
    e.add(
      all,
      "waiting",
      w.due && Date.parse(w.due) <= now && mail && !data.failedWaits?.includes(w.source)
        ? w.spanish
          ? `Sin confirmación de ${w.person} para ${w.reference} antes del plazo.`
          : `No confirmation from ${w.person} about ${w.reference} by the deadline.`
        : text,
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
        wait.reply
          ? spanish
            ? `${person} respondió sobre ${reference}.`
            : `${person} replied about ${reference}.`
          : spanish
            ? `${person} aprobó ${reference}.`
            : `${person} approved ${reference}.`,
        wait.reply
          ? spanish
            ? `Gracias por responder, ${person}.`
            : `Thanks for replying, ${person}.`
          : spanish
            ? `Gracias, ${person}. Confirmo que he recibido tu aprobación de ${reference}.`
            : `Thanks, ${person}. I've received your approval for ${reference}.`,
        null,
        [wait.source],
        p,
      );
    }
  }
  if (mail && data.inbox)
    for (const m of data.owed ?? []) {
      const id = fingerprint(["owed", data.mailboxVersion, m.messageId]);
      all.push({
        kind: "waiting",
        id,
        title: m.spanish ? "Tienes una respuesta pendiente en Gmail." : "A Gmail message needs your reply.",
        draft: m.spanish
          ? "Gracias por tu mensaje. ¿Podemos revisarlo juntos?"
          : "Thanks for your message. Could we review this together?",
        sources: [{ id: "mail:" + id, at: m.at, quote: m.quote }],
        due: null,
        notBefore: null,
        laterUntil: null,
        useful: false,
      });
    }
  for (const pull of data.watches ?? []) {
    if (!pull.failure || pull.error || pull.stopped || pull.closed || pull.until <= now || pull.next <= now)
      continue;
    const m = e.messages.find((s) => s.id === pull.source && fingerprint(s) === pull.hash);
    if (!m) continue;
    const es = /\b(?:mira|esta|revisa|por|para|el|la)\b/i.test(m.text);
    all.push({
      kind: "waiting",
      id: fingerprint(["checks", pull.id, pull.failure]),
      title: pull.id + (es ? " · Fallaron las comprobaciones" : " · Checks failed"),
      draft: es ? "¿Podemos revisar las comprobaciones fallidas?" : "Could we review the failing checks?",
      sources: [{ id: m.id, quote: m.text, at: m.at }],
      due: null,
      notBefore: null,
      laterUntil: null,
      useful: false,
    });
  }
  if (data.drafts && data.controls.limit !== 0)
    for (const offer of all) {
      if (
        (offer.sources.some((s) => s.id.startsWith("mail:")) && offer.kind !== "unblocked") ||
        data.watches?.some((w) => w.failure && offer.id === fingerprint(["checks", w.id, w.failure]))
      )
        continue;
      const ids = offer.sources
        .filter((s) => !s.id.startsWith("mail:"))
        .map((s) => evidenceKey({ id: s.id, text: s.quote, at: s.at }))
        .sort();
      const match = e.drafts?.findLast(
        (d) =>
          d.permission === data.drafts &&
          d.kind === offer.kind &&
          JSON.stringify(d.evidence) === JSON.stringify(ids),
      );
      if (match) {
        offer.draft = match.text;
        offer.generated = true;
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
  return prioritize(filterManualFeedback(offers, e.scope, e.feedback, now, e.projections), history, now);
}

function filterManualFeedback(
  offers: AssistanceOffer[],
  owner: Owner,
  feedback: Session["planFeedback"],
  now: number,
  projections?: ReadonlyMap<string, { key: string }>,
) {
  if (!feedback?.length) return offers;
  return offers.filter(offer => {
    const key = projections?.get(offer.id)?.key ?? pinKey(owner, offer.id);
    const record = feedback.find(entry => entry.key === key);
    if (record?.later && record.later > now) offer.laterUntil = Math.max(offer.laterUntil ?? 0, record.later);
    return !record?.dismissed && !record?.done;
  });
}

function prioritize(offers: AssistanceOffer[], history: Journal["history"], now: number) {
  const rank = (o: AssistanceOffer) =>
    o.kind === "conflict" && Date.parse(o.due!) < now + DAY
      ? 0
      : o.due
        ? 1
        : history.findLast((r) => r.kind === o.kind && ["useful", "dismiss", "declined"].includes(r.action))
              ?.action === "useful"
          ? 2
          : 3;
  return offers
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) || rank(a) - rank(b) ||
        (a.due ?? "").localeCompare(b.due ?? "") ||
        b.sources[0]!.at.localeCompare(a.sources[0]!.at),
    );
}

async function snapshot(db: Db, { userId, spaceId }: Owner, now: Date, mode: "live" | "list" = "live") {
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
      routines: { where: existingReviews(owner), select: { id: true }, take: 1 },
    },
    orderBy: { name: "asc" },
  });
  const version = await modelVersions(db, owner);
  const bots = rows.map((bot) => {
    const preferences = MicoOverrides.safeParse(bot.micoPreferences ?? {});
    return {
      id: bot.id,
      name: bot.name,
      ...version(bot),
      canStartDaily:
        proactiveLooksEnabled() &&
        !bot.routines.length &&
        preferences.success &&
        !preferences.data.proactive &&
        preferences.data.openLoops?.enabled !== false,
    };
  });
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
  const available = look && primary ? await accounts(db, owner, primary.id) : [];
  const valid = available.filter((a) => a.provider.toLowerCase() === "gmail");
  const githubAccounts = available.filter((a) => a.provider.toLowerCase() === "github");
  const data = saved?.data;
  const controls = data?.controls ?? initial;
  const pinned = (rows: Connected[], id?: string | null, version?: string | null, account?: string) => {
    // Existing direct mailbox grants predate the connection timestamp.
    // They still have to match the exact connected-account id.
    const a = rows.find(
      (r) =>
        r.id === id &&
        (versionOf(r) === version ||
          (r.providerRef &&
            r.provider.toLowerCase() === "gmail" &&
            fingerprint([r.id, r.providerRef]) === version)),
    );
    if (
      !a ||
      !session ||
      !settings.waiting ||
      session.selected?.data.history.some((h) => h.kind === "waiting" && h.action === "stop")
    )
      return null;
    return a.providerRef ? a : account ? { ...a, providerRef: account } : null;
  };
  const mail = pinned(valid, controls.mailboxId, data?.mailboxVersion, data?.personalMail);
  const github = pinned(githubAccounts, data?.github?.id, data?.github?.version, data?.github?.account);
  const e = session ? await evidence(db, session, now, mode) : null;
  const checkedAt = data?.checkedAt ?? null;
  const verification =
    mail && e
      ? fingerprint([
          versionOf(mail),
          look,
          !!data?.inbox,
          e.waits.map((w) => [w, e.messages.find((m) => m.id === w.source)]),
        ])
      : null;
  const canCheck =
    (!!mail && !!(data?.inbox || e?.waits.length)) ||
    (!!github && !!e?.watches.some((w) => !w.stopped && w.until > now.getTime() && !w.closed));
  const option = (a: Connected) => ({
    id: a.id,
    name: a.displayName,
    version: versionOf(a),
    ...(!a.providerRef ? { personal: true } : {}),
  });
  const pulls = github ? (e?.watches ?? []) : [];
  const verified =
    !!verification &&
    verification === data?.verification &&
    !!checkedAt &&
    (!data?.mailError || !!data.failedWaits) &&
    now.getTime() - checkedAt < 60 * IDLE;
  const view: AssistanceView = {
    profileVersion: 2,
    profileUserId: userId,
    ...(session && data?.notice ? { noticeId: data.notice.id } : {}),
    revision: user.micoSettingsVersion,
    primaryId: saved?.botId ?? null,
    includeOtherMicos: data?.includeOtherMicos ?? false,
    canConnectChat: !saved && settings.enabled && ready,
    linkedChat: !!data?.linkedChat,
    controls,
    settings,
    zone: defaults.followUpZone ?? assistanceZone(data, user.timezone, now),
    profileAt: defaults.followUpProfileAt ?? 0,
    profileAlerts: defaults.followUpAlerts !== false,
    canPin: true,
    available: ready && (!saved || !!session || !settings.enabled),
    confirm,
    notify: !!session?.notify,
    alertsEnabled: defaults.followUpAlerts !== false && (!saved || controls.contact),
    bots,
    mailboxes: valid.map(option),
    githubAccounts: githubAccounts.map(option),
    githubId: data?.github?.id ?? null,
    githubAvailable: !!github,
    watches: pulls.map(({ id, until, stopped, next, error, closed }) => ({
      id,
      until,
      stopped,
      next,
      error,
      closed,
    })),
    inbox: !!data?.inbox,
    signalEnabled: !!data?.signal,
    drafts: !!data?.drafts,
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
    offers: e && data ? presentation(e, { ...data, watches: pulls }, now.getTime(), verified) : [],
  };
  return {
    view,
    rows,
    saved,
    session,
    mail,
    github,
    look,
    verification,
    e,
    raw: user.micoDefaults,
    accounts: available,
  };
}
async function privateList(
  tx: Db,
  owner: Owner,
  view: AssistanceView,
  raw: unknown,
  now: Date,
  eligiblePlans?: ReadonlySet<string>,
) {
  const defaults = MicoDefaults.parse(raw ?? {});
  const ms = now.getTime();
  await meetingFeedback(tx, owner, view, ms);
  view.offers = filterManualFeedback(view.offers, owner, defaults.planFeedback, ms);
  await planHistory(tx, owner, view, now, undefined, eligiblePlans);
  for (const event of view.history) {
    if (event.action !== "sent" || event.at > ms || event.at <= (view.lastAlertAt ?? 0)) continue;
    view.lastAlertAt = event.at;
    const item = view.offers.find(o => o.id === event.id && o.kind === event.kind);
    if (item) item.alertAt = event.at;
  }
  for (const offer of view.offers) {
    if (defaults.followUpPins?.includes(pinKey(owner, offer.id))) offer.pinned = true;
    if (offer.alertAt !== view.lastAlertAt || (offer.alertAt ?? 0) <= ms - 60 * IDLE) delete offer.alertAt;
  }
  // Cap only after the verified batch, calendar entries and pins have been merged.
  const { first, more, later } = followUpList(prioritize(view.offers, view.history, ms), ms, view.lastAlertAt);
  view.offers = [...first, ...more, ...later].slice(0, 20);
}

// Only called from the selected Mico's verified owner turn. Use the full set
// for ambiguity checks, including rows outside the first page of Settings.
// Provider content, drafts, receipts and source identifiers never enter chat.
export async function privateChatOffers(tx: Db, owner: Owner, now: Date, revision: number) {
  const { view, e, session } = await snapshot(tx, owner, now, "list");
  requireCurrent(e && session?.selected && !view.confirm && view.revision === revision);
  const watches = session.selected.data.watches;
  await meetingFeedback(tx, owner, view, +now);
  const offers = filterManualFeedback(view.offers, owner, e.feedback, +now, e.projections);
  const items = offers.flatMap(offer => {
    const projected = e.projections.get(offer.id);
    if (projected?.reviewed) return []; // Supplied once by the reviewed plans.
    const calendar = offer.id.startsWith("meeting:");
    const email = offer.sources.some(source => source.id.startsWith("mail:"));
    const checks = watches?.some(w =>
      w.failure && offer.id === fingerprint(["checks", w.id, w.failure]));
    const title = calendar ? (offer.kind === "conflict" ? "Cruce de reuniones" : "Reunión próxima")
      : email ? (offer.kind === "unblocked" ? "Respuesta recibida" : "Responder correo")
      : checks ? "Revisar comprobaciones de GitHub" : offer.title;
    const key = projected?.key ?? pinKey(owner, offer.id);
    const ref = "offer:" + fingerprint([session.scope, session.primaryVersion, revision, key, offer.id, offer.laterUntil]);
    return [{ key, summary: { ref, title, due: calendar ? null : offer.due, laterUntil: offer.laterUntil } }];
  });
  return { items, eligiblePlans: e.eligiblePlans };
}

export async function assistanceView(db: PrismaClient, owner: Owner, canUseActiveAccount = false) {
  const view = await db.$transaction(async (tx) => {
    const now = new Date();
    const { view, raw, e } = await snapshot(tx, owner, now, "list");
    // Calendar evidence belongs only in the owner's private list. It must
    // never enter dispatchAssistance, its message history or AI draft input.
    await privateList(tx,owner,view,raw,now,e?.eligiblePlans);
    return view;
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  });
  return { ...view, canUseActiveAccount };
}
async function persist(db: Db, owner: Owner, data: Journal) {
  await db.localMemoryReview.update({
    where: { id: recordId(owner) },
    data: { result: data },
  });
}
function clearWaitingState(data: Journal) {
  data.watches = (data.watches ?? []).map(({ failure, error, ...w }) => ({ ...w, next: 0 }));
  data.owed = [];
  data.proofs = [];
  data.checkedAt = null;
}
export async function updateAssistance(
  db: PrismaClient,
  jobs: JobPublisher,
  { userId, spaceId }: Owner,
  { revision, change: request }: AssistanceUpdate,
  mcp?: ReaderDeps["mcp"],
) {
  const owner = { userId, spaceId },
    id = recordId(owner);
  let resolved: Exclude<AssistanceUpdate["change"], { kind: "activeAccount" }>;
  if (request.kind === "activeAccount") {
    // Never call a provider inside a transaction that may be retried. The
    // same revision and assignment version must still match at commit.
    const before = await snapshot(db, owner, new Date());
    const account = before.accounts.find(
      (a) => a.id === request.id && versionOf(a) === request.version,
    );
    requireCurrent(
      mcp &&
        before.session?.selected &&
        before.view.revision === revision &&
        before.view.settings.waiting &&
        account &&
        !account.providerRef,
    );
    const ref = await activeAccountId(mcp, account, {
      ...owner,
      botId: before.session.scope.botId,
    }).catch(() => {
      throw new AssistanceConflict();
    });
    resolved = {
      kind: account.provider === "gmail" ? "personalMail" : "github",
      id: request.id,
      version: request.version,
      account: ref,
    };
  } else resolved = request;
  const change = resolved;
  let signalKey: string | undefined;
  let restoredThread: string | undefined;
  const thread = await withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        const locked = await tx.user.updateMany({
          where: { id: userId, micoSettingsVersion: revision },
          data: { micoSettingsVersion: { increment: 1 } },
        });
        requireCurrent(locked.count === 1);
        const { view, rows, saved, raw, mail, e, github, session } = await snapshot(
          tx,
          owner,
          new Date(),
          change.kind === "rate" || change.kind === "pin" ? "list" : "live",
        );
        if (request.kind === "activeAccount")
          requireCurrent(session?.selected && view.settings.waiting);
        if (change.kind === "restore") {
          const target = await planHistory(tx,owner,view,new Date(),change);
          requireCurrent(target);
          restoredThread = target;
          return saved?.threadId;
        }
        if (change.kind === "syncProfile" || change.kind === "pin" ||
          (change.kind === "rate" && change.id.startsWith("plan:"))) {
          const old = MicoDefaults.parse(raw??{});
          const next = z.record(z.string(),z.unknown()).parse(raw??{});
          if (change.kind === "syncProfile") {
            const { kind: _, ...source } = change;
            const target = {
              userId, revision, at: old.followUpProfileAt ?? 0, zone: view.zone,
              alerts: old.followUpAlerts !== false, settings: view.settings,
              startHour: view.settings.startHour, endHour: view.settings.endHour,
            };
            requireCurrent(change.userId === userId && followUpProfileChange({ ...source, revision }, target, Date.now()));
            next.followUpProfileAt=change.at;
            next.followUpZone=change.zone;
            next.followUps=change.settings ?? { ...view.settings, startHour: change.startHour, endHour: change.endHour };
            if (saved && change.settings && (!change.settings.enabled || !change.settings.waiting)) {
              clearWaitingState(saved.data);
              await persist(tx, owner, saved.data);
            }
            // Contact and permissions always stay local to each Space.
            if (change.alerts) delete next.followUpAlerts;
            else next.followUpAlerts=false;
          } else {
            await privateList(tx,owner,view,raw,new Date(),e?.eligiblePlans);
            const offer=view.offers.find(item=>item.id===change.id);
            requireCurrent(offer);
            const key=pinKey(owner,offer.id);
            if(change.kind==="pin"){
              const pins=(old.followUpPins??[]).filter(pin=>pin!==key);
              next.followUpPins=change.enabled?[...pins,key].slice(-100):pins;
            } else {
              const feedback=old.planFeedback??[];
              const entry=feedback.find(item=>item.key===key)??{key};
              if(change.action==="stop") next.planStops=[...new Set([...(old.planStops??[]),pinKey(owner,offer.kind)])].slice(-100);
              if(change.action==="later") entry.later=Date.now()+120*IDLE;
              if(change.action==="dismiss") entry.dismissed=true;
              if(change.action==="useful") entry.useful=true;
              next.planFeedback=[...feedback.filter(row=>row.key!==key),entry].slice(-100);
            }
          }
          await tx.user.update({where:{id:userId},data:{micoDefaults:next as Prisma.InputJsonObject}});
          return change.kind === "syncProfile" && change.settings?.enabled ? saved?.threadId : null;
        }
        if (change.kind === "rate" && change.id.startsWith("meeting:")) {
          requireCurrent(await meetingFeedback(tx, owner, view, Date.now(), change));
          return null;
        }
        if (change.kind === "reset") {
          const reset = await meetingFeedback(tx, owner, view, Date.now(), change);
          const defaults = MicoDefaults.parse(raw??{});
          const local = new Set(["waiting","commitment","goal","idea"].map(topic=>pinKey(owner,topic)));
          const remaining = defaults.planStops?.filter(stop=>!local.has(stop));
          const cleared=remaining && remaining.length!==defaults.planStops?.length;
          if(cleared) await tx.user.update({where:{id:userId},data:{micoDefaults:{...z.record(z.string(),z.unknown()).parse(raw??{}),planStops:remaining} as Prisma.InputJsonObject}});
          if (!saved && (reset||cleared)) return null;
        }
        if (change.kind === "alerts") {
          const defaults = z.record(z.string(), z.unknown()).parse(raw ?? {});
          defaults.followUpProfileAt = Math.max(Date.now(),(view.profileAt??0)+1);
          defaults.followUpZone = view.zone;
          if (change.enabled) {
            delete defaults.followUpAlerts;
            // Only this Space's explicitly confirmed Mico may start contacting the owner.
            if (saved && !saved.data.controls.contact) {
              requireCurrent(!view.confirm);
              saved.data.controls.contact = true;
              await persist(tx, owner, saved.data);
            }
          } else defaults.followUpAlerts = false;
          await tx.user.update({
            where: { id: userId },
            data: { micoDefaults: defaults as Prisma.InputJsonObject },
          });
        } else if (change.kind === "topics") {
          if (change.zone !== undefined) {
            requireCurrent(!view.confirm);
            if (saved) saved.data.zone = change.zone;
          }
          await tx.user.update({
            where: { id: userId },
            data: {
              micoDefaults: {
                ...z.record(z.string(), z.unknown()).parse(raw ?? {}),
                followUps: change.settings,
                followUpProfileAt: Math.max(Date.now(), (view.profileAt ?? 0) + 1),
                followUpZone: change.zone ?? view.zone,
              } as Prisma.InputJsonObject,
            },
          });
          const clearWaiting = !change.settings.waiting || !change.settings.enabled;
          if (saved && clearWaiting) clearWaitingState(saved.data);
          if (saved && (change.zone !== undefined || clearWaiting))
            await persist(tx, owner, saved.data);
        } else if (change.kind === "select" || change.kind === "connectChat") {
          const connecting = change.kind === "connectChat";
          if (connecting) requireCurrent(!saved && view.canConnectChat);
          const bot = rows.find((b) => b.id === change.botId);
          if (change.botId !== null)
            requireCurrent(
              bot?.thread &&
                change.version &&
                view.bots.find((b) => b.id === bot.id)?.version === change.version,
            );
          if (saved) await tx.localMemoryReview.delete({ where: { id } });
          if (!bot?.thread || !change.version) return null;
          // Reconfirming the same chat after a model change must not silently
          // disable peers or make the link impossible to revoke. External
          // permissions and AI drafts still need fresh consent.
          const renewed =
            view.confirm && saved?.data.linkedChat && saved.botId === bot.id ? saved.data : null;
          const result: Journal = {
            ...(saved?.data.zone ? { zone: saved.data.zone } : {}),
            version: change.version,
            // First consent to private suggestions preserves the owner's current
            // alerts and independent chats. No mailbox, AI drafts or schedule.
            ...(connecting || renewed
              ? { includeOtherMicos: connecting || !!renewed?.includeOtherMicos, linkedChat: true }
              : {}),
            controls: renewed
              ? { ...renewed.controls, mailboxId: null }
              : connecting
                ? { ...initial, contact: view.alertsEnabled === true }
                : initial,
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
          if (connecting) requireCurrent(selected?.selected);
          if (selected) {
            result.deadlines = (await evidence(tx, selected, now)).deadlines;
            if (result.deadlines.length) await persist(tx, owner, result);
          }
          return bot.thread.id;
        } else {
          requireCurrent(saved && !view.confirm);
          const data = saved.data;
          data.history = view.history;
          if (change.kind === "otherMicos") {
            data.includeOtherMicos = change.enabled;
          } else if (change.kind === "github") {
            const a = view.githubAccounts?.find((a) => a.id === change.id && a.version === change.version);
            if (change.id) {
              requireCurrent(a && !!a.personal === !!change.account && view.settings.waiting);
              data.github = {
                id: a.id,
                version: a.version,
                ...(change.account ? { account: change.account } : {}),
              };
            } else delete data.github;
            data.watches = [];
          } else if (change.kind === "watch") {
            requireCurrent(github && e);
            const w = e.watches.find((w) => w.id === change.id);
            requireCurrent(w && !w.closed && w.until > Date.now() && w.stopped === change.enabled);
            if (change.enabled) requireCurrent(e.watches.filter((x) => !x.closed && !x.stopped).length < 5);
            w.stopped = !change.enabled;
            delete w.failure;
            delete w.error;
            w.until = Date.now() + 7 * DAY;
            w.next = 0;
            data.watches = e.watches;
          } else if (change.kind === "signal") {
            if (change.enabled) {
              requireCurrent(mail);
              signalKey = saved.threadId + "." + randomBytes(32).toString("hex");
              data.signal = { digest: fingerprint(signalKey), events: [], last: 0 };
            } else delete data.signal;
          } else if (change.kind === "inbox") {
            requireCurrent(!change.enabled || mail);
            data.inbox = change.enabled;
            data.owed = [];
            data.checkedAt = null;
          } else if (change.kind === "drafts") {
            if (change.enabled) {
              requireCurrent(data.controls.limit !== 0);
              data.drafts = randomBytes(16).toString("hex");
            } else delete data.drafts;
          } else if (change.kind === "personalMail") {
            requireCurrent(
              view.mailboxes.some((a) => a.personal && a.id === change.id && a.version === change.version),
            );
            data.personalMail = change.account;
            data.controls.mailboxId = change.id;
            data.mailboxVersion = change.version;
            delete data.signal;
            data.proofs = [];
            data.owed = [];
            data.inbox = false;
            data.checkedAt = null;
            data.mailError = false;
          } else if (change.kind === "check") {
            requireCurrent(view.canCheck);
            if (Date.now() - (data.checkRequestedAt ?? data.lastManualCheck ?? 0) < IDLE) return null;
            data.checkRequestedAt = Date.now();
          } else if (change.kind === "controls") {
            const next = change.controls;
            let mailboxVersion = change.mailboxVersion;
            if (next.mailboxId && next.mailboxId === data.controls.mailboxId) {
              // A replaced provider account needs a new explicit source selection.
              mailboxVersion = data.mailboxVersion;
            } else if (next.mailboxId)
              requireCurrent(
                view.mailboxes.some(
                  (m) => !m.personal && m.id === next.mailboxId && m.version === change.mailboxVersion,
                ),
              );
            if (next.mailboxId !== data.controls.mailboxId || data.mailboxVersion !== mailboxVersion) {
              delete data.personalMail;
              delete data.signal;
              data.owed = [];
              data.inbox = false;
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
  if (restoredThread) await jobs.enqueue(followUpJob(restoredThread,"review",new Date()));
  if (thread) await jobs.enqueue(followUpJob(thread, "assist", new Date()));
  return { ...(await assistanceView(db, owner, !!mcp)), ...(signalKey ? { signalKey } : {}) };
}

type Dispatch = Pick<LocalMemoryReviewDeps, "prisma" | "events" | "jobs"> &
  ReaderDeps & {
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
          const day = new Date(
            Date.parse(deadline.date) - (deadline.minutes <= settings.startHour * 60 ? DAY : 0),
          )
            .toISOString()
            .slice(0, 10);
          const close = zonedDateTime(
            day + "T" + String(settings.endHour - 1).padStart(2, "0") + ":59",
            zone,
          );
          if (close) next = Math.min(next, close.getTime());
        }
      }
      next = Math.max(next, floor);
      const target = localClock(new Date(next), zone)!;
      if (target.minutes < settings.startHour * 60 || target.minutes >= settings.endHour * 60) {
        const date = new Date(Date.parse(target.date) + (target.minutes >= settings.endHour * 60 ? DAY : 0))
          .toISOString()
          .slice(0, 10);
        const opening = zonedDateTime(date + "T" + String(settings.startHour).padStart(2, "0") + ":00", zone);
        if (!opening || opening.getTime() < next) return [];
        next = opening.getTime();
      }
      if (next >= due) return [];
      return [{ offer: o, next, timed }];
    })
    .sort(
      (a, b) =>
        a.next - b.next ||
        Number(b.offer.kind === "conflict") - Number(a.offer.kind === "conflict") ||
        Number(b.timed) - Number(a.timed),
    );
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
  const failedWaits: string[] = [];
  let inboxError = false;
  let owed: Journal["owed"] = [];
  const prior = before.saved.data;
  const binding = (v: typeof before) =>
    fingerprint([
      v.saved?.threadId,
      v.view.revision,
      v.saved?.data.version,
      v.look,
      v.verification,
      v.github && versionOf(v.github),
      v.e?.watches,
      v.saved?.data.checkRequestedAt,
      v.saved?.data.signal?.events.at(-1),
    ]);
  const guard = async () => {
    const state = await snapshot(db, owner, new Date());
    requireCurrent(state.session && binding(state) === binding(before));
  };
  const pulls = before.github ? (before.e?.watches ?? []) : [];
  const checked: NonNullable<Journal["watches"]> = [];
  // Start both readers together. Each has its own 90 s deadline, so slow
  // Gmail calls cannot consume GitHub's time or double the job duration.
  const checkMail = async () => {
    if (before.mail && (waits.length || prior.inbox)) {
      const read = reader(deps, before.mail, { ...owner, botId }, guard);
      proofs = await checkWaits(
        read,
        waits,
        Date.now(),
        before.view.controls.contact && before.view.notify,
        (source) => failedWaits.push(source),
      );
      if (prior.inbox) {
        try {
          owed = await owedReplies(read, Date.now(), () => {
            inboxError = true;
          });
        } catch {
          inboxError = true;
        }
      }
    }
  };
  const checkGithub = async () => {
    if (before.github) {
      const due =
        before.view.controls.contact && before.view.notify ? schedule(before.view, new Date(), waits) : null;
      const read = reader(deps, before.github, { ...owner, botId }, guard);
      for (const w of pulls) {
        const pending =
          w.failure &&
          due &&
          due.next <= Date.now() &&
          due.offer.id === fingerprint(["checks", w.id, w.failure]);
        checked.push(
          !w.stopped &&
            !w.closed &&
            w.until > Date.now() &&
            (pending || w.next <= Date.now() || prior.checkRequestedAt)
            ? await checkPull(read, w, Date.now())
            : w,
        );
      }
    }
  };
  await Promise.all([checkMail(), checkGithub()]);
  const error = inboxError || failedWaits.length > 0;
  const result = await withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
        const now = new Date(),
          ms = now.getTime();
        const current = await snapshot(tx, owner, now);
        const { view, session, saved, mail, verification, e } = current;
        // A newer signal already owns its wake. Discard the stale read without
        // replacing a previously scheduled poll or racing the trailing pass.
        if (
          saved?.data.signal &&
          saved.data.signal.events.at(-1) !== prior.signal?.events.at(-1) &&
          !saved.data.signal.pending
        )
          return;
        if (session && binding(current) !== binding(before)) return { next: ms + 1000, sent: null };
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
          (waits.length || prior.inbox) &&
          before.mail &&
          versionOf(mail) === versionOf(before.mail) &&
          verification &&
          verification === before.verification
        ) {
          if (mail.connectorId === "composio") data.mailboxVersion = versionOf(mail);
          data.verification = verification;
          data.proofs = proofs;
          data.owed = owed;
          data.failedWaits = failedWaits;
          data.inboxError = inboxError;
          data.errors = error ? Math.min(5, (data.errors ?? 0) + 1) : 0;
          data.mailError = error;
          data.checkedAt = ms;
        } else {
          data.proofs = [];
          data.checkedAt = null;
          data.owed = [];
        }

        if (current.github) data.watches = checked;
        if (prior.checkRequestedAt) data.lastManualCheck = prior.checkRequestedAt;
        delete data.checkRequestedAt;
        view.offers = presentation(e, { ...data, watches: checked }, ms, !!mail).slice(0, 20);
        const active = e.waits.some((w) => !w.due || Date.parse(w.due) > ms);
        const interval = error ? Math.min(60, 2 ** (data.errors ?? 1)) : active ? 2 : 60;
        const poll = Math.min(
          mail && (active || data.inbox) ? ms + interval * IDLE : Infinity,
          ...(mail
            ? e.waits.flatMap((w) => (w.due && Date.parse(w.due) > ms ? [Date.parse(w.due)] : []))
            : []),
          ...checked
            .filter((w) => !w.stopped && !w.closed && w.until > ms)
            .map((w) => Math.min(w.next, w.until)),
        );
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
        // Another source may have displaced the candidate while we read it.
        // Never notify from an older cached check. Requeue for a fresh read.
        const stale = checked.find(
          (w, i) => w === pulls[i] && w.failure && offer.id === fingerprint(["checks", w.id, w.failure]),
        );
        if (stale) {
          stale.next = 0;
          return save(ms + 1000);
        }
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

// The bearer is returned once. Only a digest and bounded replay cache enter the encrypted row.
export async function inboxSignal(
  db: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue">,
  authorization: string | undefined,
  event: string | undefined,
) {
  const match = /^Bearer (([a-zA-Z0-9_-]{1,150})\.[0-9a-f]{64})$/.exec(authorization ?? "");
  if (!match || !event || !/^[-a-zA-Z0-9_.:]{1,128}$/.test(event)) return false;
  const threadId = match[2]!;
  const owner = await db.thread.findUnique({
    where: { id: threadId },
    select: { userId: true, spaceId: true },
  });
  if (!owner) return false;
  return runAsTenant(owner, async () => {
    const valid = (data: Journal | undefined) =>
      data?.signal &&
      timingSafeEqual(Buffer.from(data.signal.digest, "hex"), Buffer.from(fingerprint(match[1]), "hex"));
    const existing = await journal(db, owner);
    if (existing?.threadId !== threadId || !valid(existing.data)) return false;
    const wake = await withTransactionRetry(() =>
      db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${owner.userId} FOR UPDATE`;
          const { saved, mail } = await snapshot(tx, owner, new Date());
          if (!mail || saved?.threadId !== threadId || !valid(saved.data)) return null;
          const signal = saved.data.signal!;
          const key = fingerprint(event);
          if (!signal.events.includes(key)) {
            const now = Date.now();
            signal.events = [...signal.events.slice(-31), key];
            // A future check covers every arrival before it starts. Once due,
            // the worker may already be reading, so reserve a trailing pass.
            if (signal.last <= now) {
              signal.last = Math.max(now, signal.last + 15_000);
              signal.pending = signal.last;
            }
            await persist(tx, owner, saved.data);
          }
          return signal.pending;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
      ),
    );
    if (wake != null) {
      // A poll or a running dispatch must never replace this wake. Keep the
      // reservation retryable until the publisher confirms the durable job.
      await jobs.enqueue({
        ...followUpJob(threadId, "assist", new Date(wake)),
        replaceKey: "inbox:" + threadId + ":" + wake,
      });
      await withTransactionRetry(() =>
        db.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${owner.userId} FOR UPDATE`;
            const saved = await journal(tx, owner);
            if (saved?.threadId !== threadId || !valid(saved.data) || saved.data.signal?.pending !== wake)
              return;
            delete saved.data.signal.pending;
            await persist(tx, owner, saved.data);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
        ),
      );
    }
    return wake !== null;
  });
}
