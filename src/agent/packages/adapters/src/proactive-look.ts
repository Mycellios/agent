import { routineJobKey, routineWakeupJob } from "@mycellios/adapter-kit";
import {
  MicoOverrides,
  PROACTIVE_EVENT_SOURCE_LIMIT,
  PROACTIVE_EVENT_ACCOUNT_LIMIT,
  ProactiveEventSource,
  type ProactiveLookState,
  type ProactiveLookUpdate,
  type ProactiveSetting,
} from "@mycellios/contracts";
import {
  nextCronDate,
  PROACTIVE_LOOK_CLAIM_TTL_MS,
  PROACTIVE_LOOK_DEFAULT_EVERY,
  PROACTIVE_LOOK_ROUTINE_NAME,
  PROACTIVE_LOOK_SOURCE,
  PROACTIVE_LOOK_WINDOW_MS,
  PROACTIVE_LOOKS_PER_DAY_MAX,
  proactiveLookCron,
  proactiveLookGate,
  proactiveLookPrompt,
  proactiveLooksEnabled,
  proactiveLooksPerDay,
  ROUTINE_TEST_NONCE_PREFIX,
  type ProactiveLookGate,
  PENDING_REVIEW_SOURCE,
  MORNING_BRIEF_SOURCE,
  isMorningBriefRun,
  isOpenLoopsRun,
  OPEN_LOOPS_SOURCE,
  MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
  managedRoutineSource,
} from "@mycellios/core";
import { Prisma, withTransactionRetry, type PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { automaticReviewsEnabled, existingReviews, privateMain } from "./assistance-store.js";
import { proactiveEventAccount, proactiveAccountOptions, eventTargets, lookTargets, targetKey } from "./proactive-event-check.js";
import type { ReaderDeps } from "./assistance-sources.js";
import { parseProactiveEventState, resetProactiveBaselines, PROACTIVE_EVENT_INTERVAL_MS } from "./proactive-event-state.js";
import { discoverJarvis, jarvisAccess, matchesPin, type JarvisDirectory } from "./proactive-jarvis.js";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

type Scope = { spaceId: string; botId: string; userId: string };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Env = Record<string, string | undefined>;

// Routine watch state can be reset by source changes. Keep operator limits outside owner settings.
function dailyLookLimit(env: Env, botId: string): number {
  const raw = env.MYCELLIOS_PROACTIVE_LOOKS_PER_DAY_BY_BOT;
  if (raw) {
    try {
      const limits: unknown = JSON.parse(raw);
      if (limits && typeof limits === "object" && !Array.isArray(limits) && Object.hasOwn(limits, botId)) {
        const limit = (limits as Record<string, unknown>)[botId];
        if (typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= PROACTIVE_LOOKS_PER_DAY_MAX)
          return limit;
      }
    } catch {
      // Malformed operator configuration leaves the global policy in effect.
    }
  }
  return proactiveLooksPerDay(env);
}

/**
 * Reads and writes the Mico's proactive record under a lock on its row, so concurrent callers take
 * turns. `decide` sees the current record and returns the new one (undefined keeps it, null clears
 * it) plus the answer. Preferences this server cannot read are never rewritten: the caller gets
 * "unreadable" and nothing changes.
 */
async function withProactiveRecord<T>(
  prisma: PrismaClient,
  scope: Scope,
  decide: (
    current: ProactiveSetting | null,
    tx: Tx,
    preferences: MicoOverrides,
  ) => Promise<{ next?: ProactiveSetting | null; result: T }>,
): Promise<{ result: T } | "missing" | "unreadable"> {
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bots WHERE id = ${scope.botId} FOR UPDATE`;
    const bot = await tx.bot.findFirst({
      where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
      select: { micoPreferences: true },
    });
    if (!bot) return "missing" as const;
    const parsed = bot.micoPreferences == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(bot.micoPreferences);
    if (!parsed.success) return "unreadable" as const;
    const { proactive: _old, ...rest } = parsed.data;
    const { next, result } = await decide(parsed.data.proactive ?? null, tx, parsed.data);
    if (next !== undefined) {
      await tx.bot.update({
        where: { id: scope.botId },
        data: { micoPreferences: next ? { ...rest, proactive: next } : rest },
      });
    }
    return { result };
  }));
}

const hasSources = (setting: ProactiveSetting) => Boolean(setting.eventSources?.length || setting.eventAccounts?.length || setting.jarvisSources?.length);
function failedCreation(setting: ProactiveSetting): ProactiveSetting {
  const next = { ...setting, enabled: false };
  if (next.eventsOnly) {
    next.eventSources = [];
    if (next.eventAccounts) next.eventAccounts = [];
    if (next.jarvisSources) next.jarvisSources = [];
    delete next.jarvisGrant;
  }
  return next;
}

const tidyFocus = (value: string | undefined) => value?.replace(/\s+/g, " ").trim().slice(0, 200) ?? "";

export type ProactiveUpdateResult =
  | { ok: true }
  | { ok: false; code: "off" | "not_found" | "unreadable" | "busy" | "failed"; message?: string };

/**
 * The person's own change to a Mico's proactive look: turn it on or off, pick the frequency or the
 * focus. This is the only way a look is made or turned back on after a pause; no routine, tool or
 * model reaches it. One managed routine per Mico, recognised by PROACTIVE_LOOK_SOURCE, runs in the
 * Mico's main chat; it exists only after the person turns the look on, and a routine they delete
 * stays deleted until they turn it on again. The record is written under the Mico's row lock, so
 * two simultaneous turn-ons make one routine. Refused when MYCELLIOS_PROACTIVE_LOOKS is 0, false or off.
 */
export async function updateProactiveLook(
  deps: ScheduleToolDeps & { mcp?: JarvisDirectory },
  scope: Scope,
  patch: Omit<ProactiveLookUpdate, "botId">,
  env: Env = process.env,
  now: Date = new Date(),
  readers?: ReaderDeps,
): Promise<ProactiveUpdateResult> {
  const prisma = deps.prisma;
  // Without the operator switch the only change allowed is turning a look off.
  if (!proactiveLooksEnabled(env) && patch.enabled !== false && patch.watch?.enabled !== false)
    return { ok: false, code: "off" };
  let optedAccount: Awaited<ReturnType<typeof proactiveAccountOptions>>[number] | undefined;
  if (patch.watch?.enabled && patch.watch.accountId) {
    const { botId, userId, spaceId } = scope;
    const bot = await prisma.bot.findFirst({
      where: { id: botId, userId, spaceId, archivedAt: null, thread: { is: { ...privateMain, userId, spaceId } } },
      select: { id: true },
    });
    if (!bot) return { ok: false, code: "not_found" };
    if (!await automaticReviewsEnabled(prisma, userId)) return { ok: false, code: "busy" };
    const options = await proactiveAccountOptions({ prisma, ...readers }, scope, patch.watch.source, patch.watch.accountId);
    optedAccount = options.find(row => row.accountId === patch.watch!.accountId);
    if (!optedAccount) return { ok: false, code: "busy" };
  }
  const directory = patch.jarvisSources?.length
    ? await discoverJarvis(prisma, scope, deps.mcp).catch(() => null)
    : null;
  const decided = await withProactiveRecord<
    | { action: "create"; setting: ProactiveSetting }
    | { action: "update"; routineId: string; nextRunAt: Date | null }
    | { action: "none" }
    | { action: "busy" }
    | { action: "unavailable" }
  >(prisma, scope, async (current, tx, preferences) => {
    const base: ProactiveSetting = current ?? { enabled: false, every: PROACTIVE_LOOK_DEFAULT_EVERY };
    const setting: ProactiveSetting = { ...base };
    const routine = await tx.routine.findFirst({
      where: {
        spaceId: scope.spaceId,
        userId: scope.userId,
        botId: scope.botId,
        createdByTokenName: PROACTIVE_LOOK_SOURCE,
        createdByTokenId: null,
      },
      select: { id: true, active: true, timezone: true, nextRunAt: true, watchState: true },
    });
    let enabled = patch.enabled;
    // A first source may start event checks, never a general timer or a paused schedule.
    const first = (!current && !routine) || (base.eventsOnly && !hasSources(base) && !base.enabled && !base.pausedReason);
    async function canReadPrivateChat() {
      const { botId, userId, spaceId } = scope;
      if (!(await automaticReviewsEnabled(tx, userId))) return false;
      const bot = await tx.bot.findFirst({
        where: { id: botId, userId, spaceId, archivedAt: null, thread: { is: { ...privateMain, userId, spaceId } } },
        select: { id: true },
      });
      return Boolean(bot);
    }
    async function canAddSources(sources: ProactiveEventSource[], accountId?: string) {
      return (await canReadPrivateChat()) && (await Promise.all(sources.map(source => proactiveEventAccount(tx, scope, source, accountId)))).every(Boolean);
    }
    if (patch.watch) {
      const { source, accountId } = patch.watch;
      const accounts = base.eventAccounts ?? [];
      const sources = new Set(base.eventSources);
      const selected = accountId ? accounts.some(row => row.source === source && row.accountId === accountId) : sources.has(source) || (!patch.watch.legacyOnly && accounts.some(row => row.source === source));
      if (selected === patch.watch.enabled)
        return { result: { action: "none" as const } };
      if (patch.watch.enabled) {
        // Never resume an older, paused or deleted schedule when adding one source.
        if ((!first && (!base.enabled || !routine?.active || base.pausedReason)) ||
            (accountId ? accounts.length >= PROACTIVE_EVENT_ACCOUNT_LIMIT : sources.size >= PROACTIVE_EVENT_SOURCE_LIMIT) || !(await canAddSources([source], accountId))) return { result: { action: "busy" as const } };
        if (first) {
          setting.eventsOnly = true;
          enabled = true;
        }
        if (accountId && optedAccount) {
          setting.eventAccounts = [...accounts, { source, accountId }];
          if (sources.has(source)) {
            const state = parseProactiveEventState(routine?.watchState);
            const pin = state.snapshots[source]?.account ?? state.legacyPins?.[source];
            const same = pin ? pin === optedAccount.legacyAccount :
              optedAccount.uniqueOnGrant && (await proactiveEventAccount(tx, scope, source))?.hash === optedAccount.legacyGrant;
            if (same) sources.delete(source);
          }
        } else sources.add(source);
      } else if (accountId) {
        setting.eventAccounts = accounts.filter(row => row.source !== source || row.accountId !== accountId);
      } else {
        if (!patch.watch.legacyOnly && setting.eventAccounts) setting.eventAccounts = accounts.filter(row => row.source !== source);
        sources.delete(source);
      }
      setting.eventSources = [...sources].sort();
    }
    if (patch.every) setting.every = patch.every;
    if (patch.focus !== undefined) {
      const focus = tidyFocus(patch.focus);
      if (focus) setting.focus = focus;
      else delete setting.focus;
    }
    if (patch.eventSources !== undefined) {
      const previous = new Set(eventTargets(base).map(row => row.source));
      const added = patch.eventSources.filter(source => !previous.has(source));
      if (added.length && !(await canAddSources(added))) return { result: { action: "busy" as const } };
      setting.eventSources = [...new Set(patch.eventSources.filter(source => base.eventSources?.includes(source) || added.includes(source)))].sort();
      if (setting.eventAccounts) setting.eventAccounts = setting.eventAccounts.filter(row => patch.eventSources!.includes(row.source));
    }
    if (patch.jarvisSources !== undefined) {
      setting.jarvisSources = [...new Set(patch.jarvisSources)].sort();
      if (!setting.jarvisSources.length) delete setting.jarvisGrant;
      else if (setting.jarvisSources.some(source => !current?.jarvisSources?.includes(source))) {
        const access = await jarvisAccess(tx, scope);
        if (!(await canReadPrivateChat()) || !access || (current?.jarvisSources?.length && !matchesPin(access, current.jarvisGrant)) ||
          !directory || !matchesPin(access, directory.pin) ||
          !setting.jarvisSources.every(source => access.available.includes(source) && directory.available.includes(source))) {
          return { result: { action: "unavailable" as const } };
        }
        if (enabled === undefined) {
          if (first) {
            setting.eventsOnly = true;
            enabled = true;
          } else if (!base.enabled || !routine?.active || base.pausedReason) {
            return { result: { action: "busy" as const } };
          }
        }
        setting.jarvisGrant = access.pin;
      }
    }
    if (patch.eventFilter !== undefined) {
      const filter = tidyFocus(patch.eventFilter);
      if (filter) setting.eventFilter = filter;
      else delete setting.eventFilter;
    }
    // Older clients can clear sources too. Never fall back to a general timer.
    if (setting.eventsOnly && !hasSources(setting)) enabled = false;
    if (enabled === true) {
      // Turning it on is the person's explicit action: a pause ends and earlier looks stop counting.
      setting.enabled = true;
      delete setting.pausedReason;
      setting.since = now.toISOString();
    } else if (enabled === false) {
      setting.enabled = false;
      delete setting.pausedReason;
    }
    // A group action uses an earlier list. Never reset a Mico that was
    // paused, configured or removed while that list was on screen.
    if (patch.onlyIfNew) {
      const { userId, spaceId, botId } = scope;
      if (current || routine || preferences.openLoops?.enabled === false || !await tx.bot.findFirst({
        where: {
          id: botId, userId, spaceId, archivedAt: null,
          thread: { is: { ...privateMain, userId, spaceId } },
          routines: { none: existingReviews(scope) },
        },
        select: { id: true },
      })) return { result: { action: "busy" as const } };
    }
    if (enabled === true && !routine) {
      const claimedAt = current?.creatingAt ? Date.parse(current.creatingAt) : Number.NaN;
      if (Number.isFinite(claimedAt) && now.getTime() - claimedAt < PROACTIVE_LOOK_CLAIM_TTL_MS) {
        return { result: { action: "busy" as const } };
      }
      setting.creatingAt = now.toISOString();
      return { next: setting, result: { action: "create" as const, setting } };
    }
    if (!routine) return { next: setting, result: { action: "none" as const } };

    const active = enabled ?? routine.active;
    const cron = proactiveLookCron(setting.every);
    const resetEvents =
      enabled !== undefined ||
      current?.eventFilter !== setting.eventFilter ||
      JSON.stringify(current?.jarvisSources ?? []) !== JSON.stringify(setting.jarvisSources ?? []) ||
      JSON.stringify(current?.eventSources ?? []) !== JSON.stringify(setting.eventSources ?? []) ||
      JSON.stringify(base.eventAccounts ?? []) !== JSON.stringify(setting.eventAccounts ?? []);
    const keepState = resetEvents && enabled === undefined && current?.eventFilter === setting.eventFilter;
    const state = parseProactiveEventState(routine.watchState);
    if (optedAccount && !setting.eventSources?.includes(optedAccount.source)) {
      const legacy = state.snapshots[optedAccount.source];
      if (legacy?.account === optedAccount.legacyAccount && legacy.grant === optedAccount.legacyGrant) {
        state.snapshots[targetKey(optedAccount)] = { ...legacy, grant: optedAccount.accountId, account: optedAccount.accountId.slice(64) };
      }
    }
    if (keepState) {
      const allowed = new Set(lookTargets(setting).map(targetKey));
      for (const source of Object.keys(state.legacyPins ?? {})) if (!allowed.has(source)) delete state.legacyPins![source];
      for (const key of Object.keys(state.snapshots)) if (!allowed.has(key)) delete state.snapshots[key];
      const reviewed = state.review?.targets ?? state.review?.sources.map(source => ({ source })) ?? [];
      if (reviewed.some(target => !allowed.has(targetKey(target)))) delete state.review;
    }
    const reset = resetProactiveBaselines(state, setting.eventSources ?? []);
    let nextRunAt: Date | null = null;
    if (active) {
      const cronAt = nextCronDate(cron, now, routine.timezone);
      nextRunAt = hasSources(setting)
        ? new Date(Math.min(cronAt.getTime(), now.getTime() + PROACTIVE_EVENT_INTERVAL_MS))
        : cronAt;
      // Capture the silent baseline on activation so the next five minutes of replies count.
      if (resetEvents && setting.jarvisSources?.length) nextRunAt = now;
      // Keep an already scheduled wake-up when a focus edit leaves the timing intact.
      if (!resetEvents && patch.every === undefined && routine.nextRunAt) nextRunAt = routine.nextRunAt;
    }
    await tx.routine.update({
      where: { id: routine.id },
      data: {
        crons: [cron],
        prompt: proactiveLookPrompt(setting.focus),
        active,
        nextRunAt,
        ...MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
        ...(resetEvents ? { watchState: keepState ? state as Prisma.InputJsonValue : reset.legacyPins ? { ...reset, recentEvents: [] } : Prisma.DbNull } : {}),
        ...(enabled === undefined ? {} : { pausedByRunId: null, pausedByRunAt: null }),
      },
    });
    return { next: setting, result: { action: "update" as const, routineId: routine.id, nextRunAt } };
  });
  if (decided === "missing") return { ok: false, code: "not_found" };
  if (decided === "unreadable") return { ok: false, code: "unreadable" };
  const outcome = decided.result;
  if (outcome.action === "unavailable") return { ok: false, code: "failed" };
  if (outcome.action === "busy") return { ok: false, code: "busy" };
  if (outcome.action === "none") return { ok: true };

  if (outcome.action === "create") {
    const thread = await prisma.thread.findFirst({
      where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId },
      select: { id: true },
    });
    const created = thread
      ? await Promise.resolve()
          .then(() =>
            createScheduleFromTool(deps, {
              ...scope,
              threadId: thread.id,
              runIn: "chat",
              name: PROACTIVE_LOOK_ROUTINE_NAME,
              prompt: proactiveLookPrompt(outcome.setting.focus),
              schedule: { cron: proactiveLookCron(outcome.setting.every) },
              provenance: { createdByTokenName: PROACTIVE_LOOK_SOURCE },
            }),
          )
          .catch((error: unknown) => ({ error: error instanceof Error ? error.name : "failed" }))
      : { error: "This Mico has no main chat." };
    if ("error" in created) {
      // Nothing usable was made: the look stays off and the claim is released so the person can retry.
      await prisma.routine
        .deleteMany({
          where: {
            spaceId: scope.spaceId,
            botId: scope.botId,
            userId: scope.userId,
            createdByTokenName: PROACTIVE_LOOK_SOURCE,
            createdByTokenId: null,
            active: false,
            createdAt: { gte: new Date(now.getTime() - 60_000) },
          },
        })
        .catch(() => undefined);
      await withProactiveRecord(prisma, scope, async (current) => {
        if (!current || current.creatingAt !== outcome.setting.creatingAt) return { result: null };
        const { creatingAt: _claim, ...rest } = current;
        return { next: failedCreation(rest), result: null };
      });
      getLogger().warn("proactive_look.not_created", { reason: String(created.error).slice(0, 200) });
      return { ok: false, code: "failed", message: String(created.error).slice(0, 200) };
    }
    const armed = await withProactiveRecord(prisma, scope, async (current, tx) => {
      if (!current || current.creatingAt !== outcome.setting.creatingAt) return { result: null };
      const { creatingAt: _claim, ...rest } = current;
      const row = await tx.routine.findFirst({
        where: { ...scope, createdByTokenName: PROACTIVE_LOOK_SOURCE, createdByTokenId: null },
      });
      if (!row)
        return {
          next: failedCreation(rest),
          result: null,
        };
      const cron = proactiveLookCron(rest.every);
      const cronAt = nextCronDate(cron, now, row.timezone);
      const nextRunAt = !rest.enabled ? null : rest.jarvisSources?.length ? now : hasSources(rest)
        ? new Date(Math.min(cronAt.getTime(), now.getTime() + PROACTIVE_EVENT_INTERVAL_MS))
        : cronAt;
      await tx.routine.update({
        where: { id: row.id },
        data: { active: rest.enabled, nextRunAt, crons: [cron], prompt: proactiveLookPrompt(rest.focus) },
      });
      return { next: rest, result: { routineId: row.id, nextRunAt } };
    });
    if (typeof armed !== "string" && armed.result) {
      const { routineId, nextRunAt } = armed.result;
      if (nextRunAt) await deps.jobs.enqueue(routineWakeupJob(routineId, nextRunAt));
      else await deps.jobs.cancel(routineJobKey(routineId));
    }
    return { ok: true };
  }

  if (outcome.nextRunAt) await deps.jobs.enqueue(routineWakeupJob(outcome.routineId, outcome.nextRunAt));
  else await deps.jobs.cancel(routineJobKey(outcome.routineId));
  return { ok: true };
}

/** Scheduled looks of this routine in the last 24 hours; a run the person asked for never counts. */
/**
 * Turns the person themselves started (see isOwnerStartedRun): their own message or call end, or a
 * follow-up whose source is a user message. Never a Space member's turn (requestedByUserId is
 * someone else) and never an outside messaging chat.
 */
export function ownerStartedTurns(userId: string) {
  return {
    AND: [
      { OR: [{ trigger: { in: ["user", "call_end"] } }, { trigger: "follow_up", sourceMessage: { is: { role: "user" } } }] },
      { OR: [{ requestedByUserId: null }, { requestedByUserId: userId }] },
      { thread: { externalConversationId: null } },
    ],
  };
}

export async function countScheduledLooks(prisma: Pick<PrismaClient, "run">, routineId: string, now: Date): Promise<number> {
  const rows = await prisma.run.findMany({
    where: {
      routineId,
      createdAt: { gte: new Date(now.getTime() - PROACTIVE_LOOK_WINDOW_MS) },
      OR: [{ clientNonce: null }, { clientNonce: { not: { startsWith: ROUTINE_TEST_NONCE_PREFIX } } }],
    },
    select: { clientNonce: true },
    take: 500,
  });
  return rows.filter((row) => !(row.clientNonce ?? "").startsWith(ROUTINE_TEST_NONCE_PREFIX)).length;
}

// Only local grant metadata. Never ask a provider for data to render Settings.
async function eventSourceOptions(
  prisma: PrismaClient,
  scope: Scope,
): Promise<ProactiveEventSource[]> {
  const [gmail, calendar, outlook] = await Promise.all(
    (["gmail", "calendar", "outlook_mail"] as const).map((source) =>
      proactiveEventAccount(prisma, scope, source).catch(() => null),
    ),
  );
  const options: ProactiveEventSource[] = [];
  if (gmail) options.push("gmail");
  if (calendar) options.push("calendar");
  if (outlook) options.push("outlook_mail", "outlook_calendar");
  return options;
}

/** What the settings screen shows for one Mico. Reads only; unreadable preferences are reported, never rewritten. */
export async function proactiveLookStatus(
  prisma: PrismaClient,
  scope: Scope,
  env: Env = process.env,
  now: Date = new Date(),
  readers?: ReaderDeps,
  mcp?: JarvisDirectory,
): Promise<ProactiveLookState | null> {
  const bot = await prisma.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { micoPreferences: true },
  });
  if (!bot) return null;
  const parsed = bot.micoPreferences == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(bot.micoPreferences);
  const setting = parsed.success ? parsed.data.proactive : undefined;
  const routine = await prisma.routine.findFirst({
    where: { spaceId: scope.spaceId, userId: scope.userId, botId: scope.botId, createdByTokenName: PROACTIVE_LOOK_SOURCE, createdByTokenId: null },
    select: { id: true, active: true, nextRunAt: true, timezone: true, watchState: true },
  });
  const access = proactiveLooksEnabled(env) && parsed.success
    ? await discoverJarvis(prisma, scope, mcp, setting?.jarvisGrant).catch(() => null)
    : null;
  const looksToday = routine ? await countScheduledLooks(prisma, routine.id, now) : 0;
  const selected = setting?.eventAccounts ?? [];
  const choices = readers && parsed.success && proactiveLooksEnabled(env)
    ? (await Promise.all(ProactiveEventSource.options.map(source =>
        proactiveAccountOptions({ prisma, ...readers }, scope, source).catch(() => [])))).flat()
    : [];
  const labels = new Map<string, number>();
  for (const row of choices) {
    const key = row.source + ":" + row.label;
    labels.set(key, (labels.get(key) ?? 0) + 1);
  }
  const accountOptions = choices.map(row => ({ source: row.source, accountId: row.accountId,
    label: labels.get(row.source + ":" + row.label)! > 1 ? row.label + " · " + row.accountId.slice(-8) : row.label, available: true,
    checked: selected.some(item => targetKey(item) === targetKey(row)) }));
  for (const row of selected) {
    if (!choices.some(item => targetKey(item) === targetKey(row))) accountOptions.push({ ...row, checked: true, available: false, label: row.accountId.slice(-8) });
  }
  return {
    available: proactiveLooksEnabled(env),
    // The person's switch is on only while its routine exists and runs: deleting it stays final.
    enabled: Boolean(setting?.enabled && routine?.active && !setting.pausedReason),
    every: setting?.every ?? PROACTIVE_LOOK_DEFAULT_EVERY,
    focus: setting?.focus ?? "",
    eventSources: setting ? [...new Set(eventTargets(setting).map(row => row.source))] : [],
    ...(readers ? { legacySources: setting?.eventSources ?? [] } : {}),
    supportedEventSources: [...ProactiveEventSource.options],
    eventsOnly: !!setting?.eventsOnly,
    ...(readers || selected.length ? { accountOptions } : {}),
    sourceOptions:
      proactiveLooksEnabled(env) && parsed.success ? await eventSourceOptions(prisma, scope) : [],
    jarvisSources: setting?.jarvisSources ?? [],
    jarvisAvailable: access?.available ?? [],
    ...(access ? { jarvisName: access.server.name } : {}),
    ...(setting?.eventFilter !== undefined ? { eventFilter: setting.eventFilter } : {}),
    ...(setting && hasSources(setting) && routine
      ? { recentEvents: parseProactiveEventState(routine.watchState).recentEvents }
      : {}),
    pausedReason: setting?.pausedReason ?? null,
    looksToday,
    dailyLimit: dailyLookLimit(env, scope.botId),
    routineId: routine?.id ?? null,
    ...(routine?.timezone ? { timezone: routine.timezone } : {}),
    nextRunAt: routine?.active && setting?.enabled && !setting.eventsOnly && routine.nextRunAt
      ? (hasSources(setting)
          ? nextCronDate(proactiveLookCron(setting.every), new Date(Math.max(now.getTime(), routine.nextRunAt.getTime() - 1)), routine.timezone)
          : routine.nextRunAt).toISOString()
      : null,
    unreadable: !parsed.success,
  };
}

/**
 * Whether a scheduled look may start. Reads only (no model turn). A Mico whose preferences cannot
 * be read, or whose switch or limit says no, gets no look. The safety stop for a long absence comes
 * back as `pause`, which the caller applies with `pauseProactiveLook`.
 */
export async function evaluateScheduledLook(
  prisma: Pick<PrismaClient, "run" | "event">,
  routine: { id: string; spaceId: string; userId: string; botId: string; threadId: string | null },
  micoPreferences: unknown,
  env: Env = process.env,
  now: Date = new Date(),
  trigger: "timer" | "event" = "timer",
): Promise<ProactiveLookGate> {
  const switchOn = proactiveLooksEnabled(env);
  const parsed = micoPreferences == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(micoPreferences);
  const setting = parsed.success ? parsed.data.proactive : undefined;
  if (!switchOn) return { run: false, reason: "off" };
  if (!setting?.enabled || setting.pausedReason || (setting.eventsOnly && trigger !== "event"))
    return { run: false, reason: "paused" };
  const since = setting.since ? new Date(setting.since) : null;
  const sinceValid = since !== null && Number.isFinite(since.getTime()) ? since : null;
  const [looksInWindow, lastMessage] = await Promise.all([
    countScheduledLooks(prisma, routine.id, now),
    // Only a run the person started counts as activity: a webhook or messaging payload is also
    // stored as a user message, but never starts a run with these triggers.
    prisma.run.findFirst({
      where: { spaceId: routine.spaceId, userId: routine.userId, ...ownerStartedTurns(routine.userId) },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);
  return proactiveLookGate({
    switchOn,
    enabled: setting.enabled,
    pausedReason: setting.pausedReason,
    looksInWindow,
    dailyLimit: dailyLookLimit(env, routine.botId),
    lastActivityAt: lastMessage?.createdAt ?? null,
    since: sinceValid,
    now,
  });
}

/**
 * Stops the look by itself (inactive person): the record keeps the reason, the
 * routine is paused. Only the person's explicit update turns it back on.
 */
export async function pauseProactiveLook(
  deps: ScheduleToolDeps,
  routine: { id: string; spaceId: string; userId: string; botId: string },
  reason: "inactive",
): Promise<void> {
  await withProactiveRecord(deps.prisma, routine, async (current) => {
    if (!current) return { result: null };
    return { next: { ...current, enabled: false, pausedReason: reason }, result: null };
  });
  await deps.prisma.routine.updateMany({ where: { id: routine.id, active: true }, data: { active: false, nextRunAt: null } });
  await deps.jobs.cancel(routineJobKey(routine.id));
}

/**
 * Classifies a run against the managed routines in ONE read, so a deletion between two reads can
 * never leave a run unrestricted. "review" = the pending review (also the answer for a run whose
 * routine is gone or never linked while it was a routine run: fail closed, narrowest tools);
 * "look" = the read-only proactive look; "brief" = the morning brief (no connector, no tool with an
 * effect, the merged list as data); "loops" = the evening check of open loops (reading tools and its
 * own scratchpad add/update only, its chats as data); null = an ordinary run. Any trigger counts: a webhook wired to
 * the managed routine runs with the routine's restrictions too.
 */
export async function classifyManagedRoutineRun(
  prisma: PrismaClient,
  run: { routineId: string | null; trigger: string; spaceId: string; userId: string; botId: string; clientNonce?: string | null },
): Promise<"review" | "look" | "brief" | "loops" | null> {
  // A brief run keeps its provenance on itself (its nonce, set only by the server): read-only even
  // after its routine was deleted (routineId set null) or replaced, never widened to a review.
  if (isMorningBriefRun(run)) return "brief";
  // So does the evening check of open loops (phase 5).
  if (isOpenLoopsRun(run)) return "loops";
  if (!run.routineId) return run.trigger === "routine" ? "review" : null;
  const routine = await prisma.routine.findUnique({
    where: { id: run.routineId },
    select: { spaceId: true, userId: true, botId: true, createdByTokenName: true, createdByTokenId: true },
  });
  if (!routine) return "review";
  if (routine.spaceId !== run.spaceId || routine.userId !== run.userId || routine.botId !== run.botId) {
    return null;
  }
  // Managed by provenance AND no credential behind it: a token's routine is always ordinary.
  const source = managedRoutineSource(routine);
  if (source === PENDING_REVIEW_SOURCE) return "review";
  if (source === PROACTIVE_LOOK_SOURCE) return "look";
  if (source === MORNING_BRIEF_SOURCE) return "brief";
  if (source === OPEN_LOOPS_SOURCE) return "loops";
  return null;
}

/** True for the managed look of its Mico (by provenance, never by name). */
export async function isProactiveLookRun(
  prisma: PrismaClient,
  run: { routineId: string | null; spaceId: string; userId: string; botId: string },
): Promise<boolean> {
  return (await classifyManagedRoutineRun(prisma, { ...run, trigger: "" })) === "look";
}
