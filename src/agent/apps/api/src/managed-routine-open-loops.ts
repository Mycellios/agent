import { updateOpenLoops } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS, OPEN_LOOPS_SOURCE } from "@mycellios/core";
import { followRoutineRenameInTransaction } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./routes/context.js";
import { OPEN_LOOPS_REFUSALS } from "./routes/open-loops.js";
import { routineDtoInclude } from "./routines.js";

/**
 * The generic routine edit of a Mico's evening check of open loops (phase 5), once
 * managedRoutineEditRefusal allowed it: only its name, notifications and on/off. Name and
 * notifications are written alone, never touching its schedule. On/off is the check's own change
 * (updateOpenLoops, under the Mico's lock), so the server switch, the person's saved time zone and
 * the engine decide it exactly as in Settings, and its schedule is computed in one place from the
 * saved zone (no zone, no next time). The routine list's toggle is never a second switch.
 */
export async function updateOpenLoopsRoutine(
  ctx: Pick<RouterContext, "deps">,
  actor: Actor,
  existing: { id: string; botId: string; name: string; notify: boolean; active: boolean },
  bot: { id: string; thread?: { id: string } | null },
  input: { name?: string; notify?: boolean; active?: boolean },
) {
  const { deps } = ctx;
  const enabled = input.active !== undefined && input.active !== existing.active ? input.active : undefined;
  const name = input.name !== undefined && input.name !== existing.name ? input.name : undefined;
  const notify = input.notify !== undefined && input.notify !== existing.notify ? input.notify : undefined;
  if (enabled !== undefined) {
    const result = await updateOpenLoops(deps, { spaceId: actor.spaceId, userId: actor.userId, botId: existing.botId }, { enabled });
    if (!result.ok) {
      const [code, message] = OPEN_LOOPS_REFUSALS[result.code];
      throw new ORPCError(code, { message: result.code === "failed" && result.message ? result.message : message });
    }
  }
  if (name !== undefined || notify !== undefined) {
    const written = await deps.prisma.routine.updateMany({
      where: {
        id: existing.id, spaceId: actor.spaceId, userId: actor.userId, botId: existing.botId,
        createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null, bot: { archivedAt: null },
      },
      data: { ...(name !== undefined ? { name } : {}), ...(notify !== undefined ? { notify } : {}), ...MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS },
    });
    if (written.count !== 1) throw new ORPCError("NOT_FOUND");
  }
  const row = await deps.prisma.routine.findFirst({
    where: { id: existing.id, spaceId: actor.spaceId, userId: actor.userId },
    include: routineDtoInclude,
  });
  if (!row) throw new ORPCError("NOT_FOUND");
  if (name !== undefined) {
    await followRoutineRenameInTransaction(deps.prisma, row).catch((error: unknown) => {
      getLogger().error("routine conversation rename", error);
    });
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
