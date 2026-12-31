import { randomUUID } from "node:crypto";
import { routineCalendar } from "../routine-calendar.js";
import { routinePrivateSourceRoutes } from "../routine-private-source.js";
import { ORPCError } from "@orpc/server";
import { routineJobKey, routineWakeupJob, runContinueJob } from "@mycellios/adapter-kit";
import {
  cancelPcWaitingRoutineRuns,
  insertOwnerRoutineWithinLimit,
  lockMorningBriefPerson,
  parseRoutineWatch,
  routineRunModelPin,
  stableStringify,
  validateRoutineWatch,
} from "@mycellios/adapters";
import { canonicalPiProviderId, routineEventsPath } from "@mycellios/contracts";
import {
  expandSkillReferencesInPrompt,
  hasMixedOneShotSchedule,
  isOneShotRoutineCrons,
  PROACTIVE_LOOK_SOURCE,
  MORNING_BRIEF_SOURCE,
  OPEN_LOOPS_SOURCE,
  openLoopsEnabled,
  MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
  managedRoutineSource,
  morningBriefEnabled,
  pendingReviewEnabled,
  proactiveLooksEnabled,
  routineTestRunNonce,
} from "@mycellios/core";
import {
  archiveRoutineThreadInTransaction,
  ensureRoutineThread,
  findRoutineOwnThread,
  followRoutineRenameInTransaction,
  IsolationError,
  listRoutineIgnoredEvents,
  Prisma,
  routineRunIn,
  routineRunInInclude,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { assertRoutineModel } from "../model-pins.js";
import {
  revealRoutineWebhookSecret,
  revokeRoutineWebhookSecrets,
  RoutineTestEventError,
  rotateRoutineWebhookSecret,
  routineWebhookSecretsSelect,
  routineWebhookState,
  sendRoutineTestEvent,
} from "../routine-events.js";
import { listRoutineRuns } from "../routine-runs.js";
import { queueMorningBriefRun, queueOpenLoopsRun, queueRoutineRun } from "../routine-rerun.js";
import { OPEN_LOOPS_REFUSALS } from "./open-loops.js";
import { managedRoutineEditRefusal } from "../managed-routine-edit.js";
import { updateBriefRoutine } from "../managed-routine-brief.js";
import { updateOpenLoopsRoutine } from "../managed-routine-open-loops.js";

/** Why the morning brief's Run now did not start a turn (nothing reached the model). */
const MORNING_BRIEF_RUN_REFUSALS = {
  off: ["BAD_REQUEST", "The morning brief is turned off on this server."],
  no_timezone: ["BAD_REQUEST", "Save your time zone in your profile first."],
  not_owner: ["FORBIDDEN", "Only the Space's owner gets a morning brief."],
  paused: ["BAD_REQUEST", "Turn the morning brief on first."],
  nothing: ["BAD_REQUEST", "Nothing needs you right now, so there is no brief to send."],
  same_day: ["CONFLICT", "Today's morning brief was already sent."],
  unreadable: ["CONFLICT", "This Mico's saved preferences could not be read."],
  engine: ["BAD_REQUEST", "This Mico answers with a CLI engine. The morning brief needs a Mico that answers with a model on the server."],
} as const;
import {
  assertRoutineSchedule,
  firstWatchCheck,
  listRoutinesDto,
  mapRoutine,
  nextRoutineDate,
  routineDtoInclude,
  routineNextRunAt,
  routineRowData,
} from "../routines.js";
import type { RouterContext } from "./context.js";
import { isRecordNotFound } from "./shared.js";

/** A routine moved to the main chat runs in this thread. */
function mainChatId(bot: { thread: { id: string } | null }): string {
  if (!bot.thread) throw new ORPCError("BAD_REQUEST", { message: "This Mico has no main chat." });
  return bot.thread.id;
}

export function routinesRoutes(ctx: RouterContext) {
  const { deps, repos, announceRoutine, codexCatalog, agentSkills, authed } = ctx;
  /** The person's own routine with its webhook secrets, or NOT_FOUND. */
  const ownedWebhookRoutine = async (actor: { spaceId: string; userId: string }, routineId: string) => {
    const routine = await deps.prisma.routine.findFirst({
      where: { id: routineId, spaceId: actor.spaceId, userId: actor.userId, bot: { archivedAt: null } },
      select: {
        id: true,
        botId: true,
        name: true,
        spaceId: true,
        userId: true,
        webhookEnabled: true,
        webhookEventType: true,
        webhookFilters: true,
        webhookSecrets: { select: { id: true, ciphertext: true, createdAt: true, expiresAt: true, revealUntil: true } },
      },
    });
    if (!routine) throw new ORPCError("NOT_FOUND");
    return routine;
  };
  const webhookStateOf = async (routineId: string) => {
    const routine = await deps.prisma.routine.findUniqueOrThrow({
      where: { id: routineId },
      select: { webhookEventType: true, webhookFilters: true, webhookSecrets: routineWebhookSecretsSelect },
    });
    return routineWebhookState(routine, routine.webhookSecrets);
  };
  return {
    routines: {
      ...routinePrivateSourceRoutes(ctx),
      calendar: authed.routines.calendar.handler(({ context, input }) => routineCalendar(deps.prisma, context.actor, input)),
      mentions: authed.routines.mentions.handler(({ context: { actor } }) =>
        deps.prisma.routine.findMany({
          where: {
            userId: actor.userId,
            spaceId: actor.spaceId,
            bot: { userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
          },
          select: { id: true, botId: true, name: true, crons: true },
          orderBy: { id: "asc" },
        }),
      ),
      history: authed.routines.history.handler(async ({ context, input }) => {
        const page = await listRoutineRuns(deps.prisma, context.actor, input.routineId, input.before);
        if (input.before) return page;
        // Signed events that started nothing show beside the runs, with their reason.
        const events = await listRoutineIgnoredEvents(deps.prisma, {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          routineId: input.routineId,
        });
        return events.length ? { ...page, events } : page;
      }),
      list: authed.routines.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return listRoutinesDto(deps, context.actor, input.botId);
      }),
      create: authed.routines.create.handler(async ({ context, input }) => {
        assertRoutineSchedule(input);
        const bot = await repos.getBot(context.actor, input.botId);
        if (input.watch) {
          try {
            await validateRoutineWatch(
              {},
              input.watch,
              { ...context.actor, botId: bot.id },
              bot.computer,
            );
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Invalid change trigger.",
            });
          }
        }
        await assertRoutineModel(deps, context.actor, input, codexCatalog);
        // Without a place the first run creates the routine's own conversation.
        const threadId = input.runIn === "chat" ? mainChatId(bot) : null;
        // Under the shared routine-writer locks and limit: never the 51st active routine, even when
        // a managed setup (the evening check) takes the last slot at the same moment.
        const inserted = await insertOwnerRoutineWithinLimit(
          deps.prisma,
          { spaceId: context.actor.spaceId, botId: bot.id, threadId, active: input.active === true },
          (tx) => tx.routine.create({
            data: { ...routineRowData(context.actor, input, routineNextRunAt(input)), threadId, isolatedBrowser: input.isolatedBrowser },
            include: routineDtoInclude,
          }),
        );
        if ("error" in inserted) throw new ORPCError("BAD_REQUEST", { message: inserted.error });
        const row = inserted.row;
        await announceRoutine(context.actor, bot, row);
        return mapRoutine(row);
      }),
      update: authed.routines.update.handler(async ({ context, input }) => {
        // Archived bots keep their routines paused, so resolve an active parent before any write.
        const existing = await deps.prisma.routine.findFirst({
          where: {
            id: input.routineId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            bot: { archivedAt: null },
          },
          include: routineRunInInclude,
        });
        if (!existing) throw new ORPCError("NOT_FOUND");
        const bot = await repos.getBot(context.actor, existing.botId);
        // Moving to the main chat keeps the routine's own conversation and its history; moving
        // back reuses it, or the next run creates one. A group routine keeps its group.
        let threadId: string | null | undefined;
        const runIn = routineRunIn(existing);
        if (input.runIn !== undefined && input.runIn !== runIn) {
          if (runIn === "group") {
            throw new ORPCError("BAD_REQUEST", { message: "A group routine runs in its group." });
          }
          threadId =
            input.runIn === "chat"
              ? mainChatId(bot)
              : await findRoutineOwnThread(deps.prisma, existing);
        }
        // A managed routine (look, pending review, morning brief) runs only on its own schedule: no
        // outside trigger, no other schedule or change trigger, no other place (managed-routine-edit).
        const managed = managedRoutineSource(existing);
        if (managed) {
          const refusal = managedRoutineEditRefusal(managed, existing, runIn, input);
          if (refusal) throw new ORPCError("BAD_REQUEST", { message: refusal });
          // The brief's on/off is the brief's own change, under the person's lock (never a second switch).
          if (managed === MORNING_BRIEF_SOURCE) return mapRoutine(await updateBriefRoutine(ctx, context.actor, existing, bot, input));
          // So is the evening check's: its own setting, switch and saved zone, never the generic schedule.
          if (managed === OPEN_LOOPS_SOURCE) return mapRoutine(await updateOpenLoopsRoutine(ctx, context.actor, existing, bot, input));
        }
        const active = input.active ?? existing.active;
        const crons = input.crons ?? existing.crons;
        const timezone = input.timezone ?? existing.timezone;
        // A managed routine keeps no outside trigger: an older row loses it on this save (its outside
        // entries refuse it anyway).
        const webhookEnabled = managed ? false : input.webhookEnabled ?? existing.webhookEnabled;
        const githubEnabled = managed ? false : input.githubEnabled ?? existing.githubEnabled;
        const messageProvider = managed
          ? null
          : input.messageProvider === undefined ? existing.messageProvider : input.messageProvider;
        const modelProvider =
          input.modelProvider === undefined ? existing.modelProvider : input.modelProvider;
        const modelId = input.modelId === undefined ? existing.modelId : input.modelId;
        const hasModel = Boolean(modelProvider && modelId);
        const modelChanged =
          canonicalPiProviderId(modelProvider ?? "") !==
            canonicalPiProviderId(existing.modelProvider ?? "") || modelId !== existing.modelId;
        const touchesModel =
          input.modelProvider !== undefined ||
          input.modelId !== undefined ||
          input.thinkingLevel !== undefined;
        if (Boolean(modelProvider) !== Boolean(modelId)) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Model provider and model id must both be set or both cleared",
          });
        }
        if (input.thinkingLevel && !hasModel) {
          throw new ORPCError("BAD_REQUEST", { message: "Pick a model for this routine first" });
        }
        // A thinking level belongs to a model, so changing the model resets it.
        const thinkingLevel = !hasModel
          ? null
          : input.thinkingLevel === undefined
            ? modelChanged
              ? null
              : existing.thinkingLevel
            : input.thinkingLevel;
        if (modelChanged) {
          await assertRoutineModel(deps, context.actor, { modelProvider, modelId }, codexCatalog);
        }
        const watch = input.watch === undefined ? parseRoutineWatch(existing.watch) : input.watch;
        if (input.watch) {
          try {
            await validateRoutineWatch(
              {},
              input.watch,
              { ...context.actor, botId: bot.id },
              bot.computer,
            );
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Invalid change trigger.",
            });
          }
        }
        const watchChanged =
          input.watch !== undefined &&
          stableStringify(input.watch) !== stableStringify(parseRoutineWatch(existing.watch));
        // Editing the pending review's interval leaves its saved state alone (the write does not
        // touch it), so the edit can neither reset nor overwrite when it last reviewed.
        const keepsReviewState =
          parseRoutineWatch(existing.watch)?.kind === "pending" &&
          (input.watch as { kind?: string } | null | undefined)?.kind === "pending";
        if (crons.length === 0 && !webhookEnabled && !githubEnabled && !messageProvider && !watch) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Add a schedule, webhook, GitHub, message, or change trigger",
          });
        }
        if (watch && crons.length > 0) {
          throw new ORPCError("BAD_REQUEST", {
            message: "A change trigger checks on its own interval; remove the schedule",
          });
        }
        if (hasMixedOneShotSchedule(crons)) {
          throw new ORPCError("BAD_REQUEST", {
            message: "A one-time schedule can't be combined with other schedules.",
          });
        }
        if (active && isOneShotRoutineCrons(crons)) {
          if (!isOneShotRoutineCrons(existing.crons)) {
            throw new ORPCError("BAD_REQUEST", {
              message: "One-shot schedules must be created from chat.",
            });
          }
          if (!existing.nextRunAt && existing.lastRunAt) {
            throw new ORPCError("BAD_REQUEST", {
              message: "This one-shot already ran.",
            });
          }
        }
        const scheduleChanged =
          (!existing.active && active) ||
          (input.crons !== undefined &&
            JSON.stringify(input.crons) !== JSON.stringify(existing.crons)) ||
          (input.timezone !== undefined && input.timezone !== existing.timezone);
        const recalculatedNextRunAt =
          crons.length > 0 &&
          !isOneShotRoutineCrons(crons) &&
          (scheduleChanged || (active && !existing.nextRunAt))
            ? nextRoutineDate(crons, timezone)
            : null;
        let armedOneShotAt: Date | null = null;
        if (active && isOneShotRoutineCrons(crons) && !existing.nextRunAt && !existing.lastRunAt) {
          if (!input.runAt) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Add a run time for this one-shot.",
            });
          }
          const parsed = new Date(input.runAt);
          if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Run time must be in the future.",
            });
          }
          armedOneShotAt = parsed;
        } else if (input.runAt !== undefined) {
          throw new ORPCError("BAD_REQUEST", {
            message: "A run time is only for one-shots that have not run yet.",
          });
        }
        const nextRunAt = !active
          ? null
          : watch
            ? // Turning a watch on, or changing it, checks right away; otherwise keep its rhythm.
              !existing.active || watchChanged || !existing.nextRunAt
              ? firstWatchCheck()
              : existing.nextRunAt
            : crons.length === 0
              ? null
              : isOneShotRoutineCrons(crons)
                ? (armedOneShotAt ?? existing.nextRunAt)
                : (recalculatedNextRunAt ?? existing.nextRunAt);
        // Re-check the parent in the write itself so an archive that lands after the read wins.
        // Model patches must also match the snapshot used to resolve omitted model fields.
        const row = await deps.prisma.routine
          .update({
            where: {
              id: existing.id,
              bot: { archivedAt: null },
              ...(touchesModel
                ? {
                    modelProvider: existing.modelProvider,
                    modelId: existing.modelId,
                    thinkingLevel: existing.thinkingLevel,
                  }
                : {}),
            },
            data: {
              name: input.name,
              prompt: input.prompt,
              crons: input.crons,
              timezone: input.timezone,
              active: input.active,
              notify: input.notify,
              isolatedBrowser: input.isolatedBrowser,
              whenPcAway: input.whenPcAway,
              whenLimitReached: input.whenLimitReached,
              webhookEnabled: input.webhookEnabled,
              githubEnabled: input.githubEnabled,
              messageProvider: input.messageProvider,
              ...(managed ? MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS : {}),
              // A routine a routine API token created leaves that token's reach once the owner edits it.
              ...(existing.createdByTokenId ? { ownerEditedAt: new Date() } : {}),
              // The person chose the state now; a run's own pause no longer explains it.
              ...(input.active !== undefined ? { pausedByRunId: null, pausedByRunAt: null } : {}),
              ...(touchesModel ? { modelProvider, modelId, thinkingLevel } : {}),
              // A changed watch starts from a fresh baseline.
              ...(input.watch === undefined
                ? {}
                : {
                    watch: (input.watch as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
                    ...(watchChanged && !keepsReviewState ? { watchState: Prisma.DbNull } : {}),
                  }),
              ...(threadId === undefined ? {} : { threadId }),
              ...(input.webhookEventType === undefined
                ? {}
                : { webhookEventType: input.webhookEventType }),
              ...(input.webhookFilters === undefined
                ? {}
                : {
                    webhookFilters: input.webhookFilters.length
                      ? (input.webhookFilters as Prisma.InputJsonValue)
                      : Prisma.DbNull,
                  }),
              nextRunAt,
            },
            include: routineDtoInclude,
          })
          .catch(async (error: unknown) => {
            if (isRecordNotFound(error)) {
              if (
                touchesModel &&
                (await deps.prisma.routine.findFirst({
                  where: {
                    id: existing.id,
                    spaceId: context.actor.spaceId,
                    userId: context.actor.userId,
                    bot: { archivedAt: null },
                  },
                  select: { id: true },
                }))
              ) {
                throw new ORPCError("CONFLICT", { message: "Routine model changed; retry." });
              }
              throw new ORPCError("NOT_FOUND");
            }
            throw error;
          });
        // The routine's own conversation follows the new name unless the person renamed it, also
        // when the routine comes back to it from the main chat.
        if ((input.name !== undefined && row.name !== existing.name) || (threadId && runIn === "chat")) {
          await followRoutineRenameInTransaction(deps.prisma, row).catch((error: unknown) => {
            getLogger().error("routine conversation rename", error);
          });
        }
        if (bot.thread) {
          await deps.events.append({
            spaceId: context.actor.spaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            type: "routine.updated",
            payload: { routineId: row.id, active: row.active },
          });
        }
        // Pausing also cancels the runs that wait for the Mico's PC (specs/pc-away-work).
        if (input.active === false && existing.active) {
          const cancelled = await deps.prisma.$transaction((tx) =>
            cancelPcWaitingRoutineRuns(tx, row, "routine_paused"),
          );
          for (const event of cancelled)
            await deps.events.notify(event.threadId, event.seq).catch(() => undefined);
        }
        const scheduleNeedsSync =
          existing.active !== row.active ||
          scheduleChanged ||
          watchChanged ||
          existing.nextRunAt?.getTime() !== row.nextRunAt?.getTime() ||
          (!existing.nextRunAt && !!row.nextRunAt);
        if (scheduleNeedsSync) {
          if (row.active && row.nextRunAt) {
            await deps.jobs.enqueue(routineWakeupJob(row.id, row.nextRunAt));
          } else {
            await deps.jobs.cancel(routineJobKey(row.id));
          }
        }
        // Turning the webhook off ends its secrets, so turning it on again needs a new one.
        if (!row.webhookEnabled && row.webhookSecrets.length > 0) {
          await revokeRoutineWebhookSecrets(deps.prisma, row);
          return mapRoutine({ ...row, webhookSecrets: [] });
        }
        return mapRoutine(row);
      }),
      remove: authed.routines.remove.handler(async ({ context, input }) => {
        const existing = await deps.prisma.routine.findFirst({
          where: { id: input.routineId, spaceId: context.actor.spaceId },
        });
        if (!existing) throw new IsolationError();
        const brief = managedRoutineSource(existing) === MORNING_BRIEF_SOURCE;
        // Its own conversation stays readable under Archived; delete and archive commit together,
        // with the runs that still wait for the Mico's PC (specs/pc-away-work).
        const cancelled = await deps.prisma.$transaction(async (tx) => {
          if (brief) {
            // The brief's every writer takes the person's lock first: a move or change in flight
            // finishes before this delete, which then finds the routine it meant or nothing.
            await lockMorningBriefPerson(tx, existing.userId);
            if (!(await tx.routine.findFirst({ where: { id: existing.id }, select: { id: true } }))) throw new ORPCError("NOT_FOUND");
          }
          const events = await cancelPcWaitingRoutineRuns(tx, existing, "routine_removed");
          await archiveRoutineThreadInTransaction(tx, existing);
          await tx.routine.delete({ where: { id: existing.id } });
          return events;
        });
        for (const event of cancelled)
          await deps.events.notify(event.threadId, event.seq).catch(() => undefined);
        await deps.jobs.cancel(routineJobKey(existing.id));
        return { ok: true as const };
      }),
      testRun: authed.routines.testRun.handler(async ({ context, input }) => {
        const pressedAt = new Date();
        const routine = await deps.prisma.routine.findFirst({
          where: {
            id: input.routineId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!routine) throw new IsolationError();
        // A test run of the pending review is still a review: not while the operator has it off.
        if (parseRoutineWatch(routine.watch)?.kind === "pending" && !pendingReviewEnabled()) {
          throw new ORPCError("BAD_REQUEST", { message: "The pending review is turned off on this server." });
        }
        // Likewise a test run of a proactive look: not while the operator has looks off.
        if (managedRoutineSource(routine) === PROACTIVE_LOOK_SOURCE && !proactiveLooksEnabled()) {
          throw new ORPCError("BAD_REQUEST", { message: "Proactive looks are turned off on this server." });
        }
        const brief = managedRoutineSource(routine) === MORNING_BRIEF_SOURCE;
        // And of the morning brief: not while either of its switches is off.
        if (brief && !morningBriefEnabled()) {
          throw new ORPCError("BAD_REQUEST", { message: "The morning brief is turned off on this server." });
        }
        const openLoops = managedRoutineSource(routine) === OPEN_LOOPS_SOURCE;
        // And of the evening check of open loops: not while its switch is off.
        if (openLoops && !openLoopsEnabled()) {
          throw new ORPCError("BAD_REQUEST", { message: OPEN_LOOPS_REFUSALS.off[1] });
        }
        const bot = await repos.getBot(context.actor, routine.botId);
        if (!bot.thread) throw new IsolationError();
        const runReply = (row: { id: string; threadId: string; thread: { taskBotId: string | null; groupId: string | null } }) => ({
          runId: row.id,
          ...(row.thread.groupId ? { groupId: row.thread.groupId } : row.thread.taskBotId === bot.id ? { taskThreadId: row.threadId } : {}),
        });
        // The brief's Run now obeys its own daily admission (one model turn a day per person, a time
        // zone, something in the list); nothing that fails it reaches the model.
        // The check's Run now obeys its own admission and never spends the day's scheduled check;
        // with nothing open it starts no turn.
        if (openLoops) {
          const check = await queueOpenLoopsRun(ctx, context.actor, {
            id: routine.id,
            botId: bot.id,
            pressedAt,
            clientNonce: input.clientNonce,
          });
          if ("code" in check) {
            const [code, message] = OPEN_LOOPS_REFUSALS[check.code];
            throw new ORPCError(code, { message });
          }
          if ("nothing" in check) throw new ORPCError("BAD_REQUEST", { message: "Nothing is open right now, so the check did not run." });
          if (check.created) {
            await deps.jobs.enqueue(runContinueJob(check.run.id)).catch((error) => {
              getLogger().error("routine testRun enqueue", error);
            });
          }
          return runReply(check.run);
        }
        const queued = brief
          ? await queueMorningBriefRun(ctx, context.actor, { id: routine.id, botId: bot.id, prompt: routine.prompt, active: routine.active })
          : await queueRoutineRun(ctx, context.actor, { id: routine.id, botId: bot.id, prompt: routine.prompt }, input.clientNonce);
        if ("code" in queued) {
          const [code, message] = MORNING_BRIEF_RUN_REFUSALS[queued.code];
          throw new ORPCError(code, { message });
        }
        // Only a client nonce makes a retry replay the same run (see queueRoutineRun).
        const { run, created } = queued;
        // Keep enqueue outside the nonce-collision catch. The queued run is durable;
        // log enqueue failures and still return success — the reconciler repairs a missed wake.
        if (created) {
          await deps.jobs.enqueue(runContinueJob(run.id)).catch((error) => {
            getLogger().error("routine testRun enqueue", error);
          });
        }
        return runReply(run);
      }),
      rotateWebhookSecret: authed.routines.rotateWebhookSecret.handler(async ({ context, input }) => {
        const routine = await ownedWebhookRoutine(context.actor, input.routineId);
        if (!routine.webhookEnabled) {
          throw new ORPCError("BAD_REQUEST", { message: "Add a webhook trigger to this routine first." });
        }
        // Shown in this answer only; stored encrypted like the Mico's other credentials.
        const secret = await rotateRoutineWebhookSecret(deps, routine, {
          operationId: "routines.rotateWebhookSecret",
          traceId: "routines.rotateWebhookSecret",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: context.signal ?? new AbortController().signal,
        });
        return {
          secret,
          path: routineEventsPath(routine.id),
          webhook: await webhookStateOf(routine.id),
        };
      }),
      revokeWebhookSecret: authed.routines.revokeWebhookSecret.handler(async ({ context, input }) => {
        const routine = await ownedWebhookRoutine(context.actor, input.routineId);
        await revokeRoutineWebhookSecrets(deps.prisma, routine);
        return { webhook: await webhookStateOf(routine.id) };
      }),
      webhookCard: authed.routines.webhookCard.handler(async ({ context, input }) => {
        const routine = await ownedWebhookRoutine(context.actor, input.routineId);
        return {
          routineId: routine.id,
          botId: routine.botId,
          name: routine.name,
          webhookEnabled: routine.webhookEnabled,
          webhook: routineWebhookState(routine, routine.webhookSecrets),
        };
      }),
      revealWebhookSecret: authed.routines.revealWebhookSecret.handler(async ({ context, input }) => {
        const routine = await ownedWebhookRoutine(context.actor, input.routineId);
        const secret = await revealRoutineWebhookSecret(deps, routine);
        if (!secret) throw new ORPCError("NOT_FOUND");
        return { secret };
      }),
      sendTestEvent: authed.routines.sendTestEvent.handler(async ({ context, input }) => {
        const routine = await ownedWebhookRoutine(context.actor, input.routineId);
        const current = routine.webhookSecrets.find((secret) => secret.expiresAt === null);
        let runId: string;
        try {
          runId = await sendRoutineTestEvent(
            deps,
            {
              id: routine.id,
              webhookEnabled: routine.webhookEnabled,
              webhookEventType: routine.webhookEventType,
              secret: current ? { id: current.id, ciphertext: current.ciphertext } : null,
            },
            input.clientNonce,
          );
        } catch (error) {
          if (error instanceof RoutineTestEventError) {
            throw new ORPCError(error.code === "RATE_LIMITED" ? "TOO_MANY_REQUESTS" : "BAD_REQUEST", {
              message: error.message,
            });
          }
          throw error;
        }
        const run = await deps.prisma.run.findFirst({
          where: { id: runId, spaceId: context.actor.spaceId, userId: context.actor.userId },
          select: { threadId: true, thread: { select: { taskBotId: true, groupId: true } } },
        });
        return {
          runId,
          ...(run?.thread.groupId
            ? { groupId: run.thread.groupId }
            : run?.thread.taskBotId === routine.botId
              ? { taskThreadId: run.threadId }
              : {}),
        };
      }),
    },
  };
}
