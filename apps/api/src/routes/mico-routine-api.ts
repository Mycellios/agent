import { ORPCError } from "@orpc/server";
import { routineJobKey } from "@mycellios/adapter-kit";
import type { Actor } from "@mycellios/contracts";
import {
  issueMicoRoutineToken,
  micoRoutineTokenMetadata,
  pauseAllMicoRoutineApiRoutines,
  readMicoRoutineApiState,
  revokeMicoRoutineToken,
} from "@mycellios/db";
import type { RouterContext } from "./context.js";

/** Owner controls for specs/mico-routine-api: issue, revoke and pause routine manager tokens. */
export function micoRoutineApiRoutes({ authed, deps }: RouterContext) {
  function scope(actor: Actor, botId: string) {
    if (!deps.env.micoRoutineApiEnabled) throw new ORPCError("NOT_FOUND");
    return { botId, spaceId: actor.spaceId, userId: actor.userId };
  }
  const cancelWakeups = (ids: string[]) =>
    Promise.all(ids.map((id) => deps.jobs.cancel(routineJobKey(id)).catch(() => undefined)));

  return {
    micoRoutineApi: {
      get: authed.micoRoutineApi.get.handler(async ({ context, input }) => {
        const state = await readMicoRoutineApiState(deps.prisma, scope(context.actor, input.botId));
        if (!state) throw new ORPCError("NOT_FOUND");
        return state;
      }),
      issue: authed.micoRoutineApi.issue.handler(async ({ context, input }) => {
        const result = await issueMicoRoutineToken(deps.prisma, scope(context.actor, input.botId), input.limits);
        if (result.status === "unavailable") throw new ORPCError("NOT_FOUND");
        if (result.status === "limit") {
          throw new ORPCError("CONFLICT", { message: "Revoke a token before creating another one." });
        }
        return { token: result.token, metadata: micoRoutineTokenMetadata(result.record, 0) };
      }),
      revoke: authed.micoRoutineApi.revoke.handler(async ({ context, input }) => {
        const result = await revokeMicoRoutineToken(deps.prisma, scope(context.actor, input.botId), input.tokenId);
        if (!result) throw new ORPCError("NOT_FOUND");
        await cancelWakeups(result.routineIds);
        return { ok: true as const, paused: result.routineIds.length };
      }),
      pauseAll: authed.micoRoutineApi.pauseAll.handler(async ({ context, input }) => {
        const result = await pauseAllMicoRoutineApiRoutines(deps.prisma, scope(context.actor, input.botId));
        if (!result) throw new ORPCError("NOT_FOUND");
        await cancelWakeups(result.routineIds);
        return { ok: true as const, paused: result.routineIds.length };
      }),
    },
  };
}
