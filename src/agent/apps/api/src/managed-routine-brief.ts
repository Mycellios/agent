import { cancelPcWaitingRoutineRuns, updateMorningBrief } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { followRoutineRenameInTransaction } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./routes/context.js";
import { MORNING_BRIEF_REFUSALS } from "./routes/morning-brief.js";
import { routineDtoInclude } from "./routines.js";

/**
 * The generic routine edit of the person's morning brief, once managedRoutineEditRefusal allowed it:
 * only its name, notifications and on/off. On/off is the brief's own change (updateMorningBrief,
 * under the person's lock, with the switches, the time zone and the engine checked), so the routine
 * list's toggle is never a second switch that a move of the brief could lose or undo.
 */
export async function updateBriefRoutine(
  ctx: Pick<RouterContext, "deps">,
  actor: Actor,
  existing: { id: string; name: string; notify: boolean; active: boolean },
  bot: { id: string; thread?: { id: string } | null },
  input: { name?: string; notify?: boolean; active?: boolean },
) {
  const { deps } = ctx;
  const scope = { spaceId: actor.spaceId, userId: actor.userId };
  if (input.active !== undefined && input.active !== existing.active) {
    const result = await updateMorningBrief(deps, scope, { enabled: input.active });
    if (!result.ok) {
      const [code, message] = MORNING_BRIEF_REFUSALS[result.code];
      throw new ORPCError(code, { message });
    }
  }
  const name = input.name !== undefined && input.name !== existing.name ? input.name : undefined;
  const notify =
    input.notify !== undefined && input.notify !== existing.notify ? input.notify : undefined;
  if (name !== undefined || notify !== undefined) {
    // Only these columns: the schedule and the switch stay as the brief's own change left them.
    const renamed = await deps.prisma.routine.updateMany({
      where: {
        id: existing.id,
        spaceId: actor.spaceId,
        userId: actor.userId,
        bot: { archivedAt: null },
      },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(notify !== undefined ? { notify } : {}),
      },
    });
    if (renamed.count !== 1) throw new ORPCError("NOT_FOUND");
  }
  const row = await deps.prisma.routine.findFirst({
    where: { id: existing.id, spaceId: actor.spaceId, userId: actor.userId },
    include: routineDtoInclude,
  });
  // Moved to another Mico meanwhile: the settings screen shows where it went.
  if (!row) throw new ORPCError("NOT_FOUND");
  if (name !== undefined) {
    await followRoutineRenameInTransaction(deps.prisma, row).catch((error: unknown) => {
      getLogger().error("routine conversation rename", error);
    });
  }
  if (input.active === false && existing.active) {
    const cancelled = await deps.prisma.$transaction((tx) =>
      cancelPcWaitingRoutineRuns(tx, row, "routine_paused"),
    );
    for (const event of cancelled)
      await deps.events.notify(event.threadId, event.seq).catch(() => undefined);
  }
  if (bot.thread) {
    await deps.events
      .append({
        spaceId: actor.spaceId,
        threadId: bot.thread.id,
        botId: bot.id,
        type: "routine.updated",
        payload: { routineId: row.id, active: row.active },
      })
      .catch(() => undefined);
  }
  return row;
}
