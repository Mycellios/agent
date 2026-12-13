import { routineJobKey } from "@mycellios/adapter-kit";
import type { MicoApiKeyPermission } from "@mycellios/contracts";
import {
  issueMicoApiKey,
  listMicoApiKeys,
  pauseMicoApiKeyRoutines,
  revokeMicoApiKey,
} from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./context.js";

/** specs/scoped-api-keys: the owner's one list of keys that reach a Mico over HTTPS. */
export function micoApiKeyRoutes({ authed, deps }: RouterContext) {
  const available = (): MicoApiKeyPermission[] => [
    ...(deps.env.micoScriptsEnabled ? (["micos.message"] as const) : []),
    ...(deps.env.micoRoutineApiEnabled ? (["micos.routines"] as const) : []),
  ];
  const cancelWakeups = (ids: string[]) =>
    Promise.all(ids.map((id) => deps.jobs.cancel(routineJobKey(id)).catch(() => undefined)));

  return {
    micoApiKeys: {
      list: authed.micoApiKeys.list.handler(async ({ context }) => ({
        available: available(),
        keys: await listMicoApiKeys(deps.prisma, {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        }),
      })),
      create: authed.micoApiKeys.create.handler(async ({ context, input }) => {
        const offered = available();
        if (!input.permissions.every((permission) => offered.includes(permission)))
          throw new ORPCError("NOT_FOUND");
        const result = await issueMicoApiKey(
          deps.prisma,
          { spaceId: context.actor.spaceId, userId: context.actor.userId },
          input,
        );
        if (result.status === "unavailable") throw new ORPCError("NOT_FOUND");
        if (result.status === "limit") {
          throw new ORPCError("CONFLICT", {
            message: "Revoke a key of this Mico before creating another one.",
          });
        }
        return { secret: result.token, key: result.key };
      }),
      revoke: authed.micoApiKeys.revoke.handler(async ({ context, input }) => {
        const result = await revokeMicoApiKey(
          deps.prisma,
          { spaceId: context.actor.spaceId, userId: context.actor.userId },
          { kind: input.kind, botId: input.botId, keyId: input.keyId },
        );
        if (!result) throw new ORPCError("NOT_FOUND");
        await cancelWakeups(result.routineIds);
        return { ok: true as const, paused: result.routineIds.length };
      }),
      pauseRoutines: authed.micoApiKeys.pauseRoutines.handler(async ({ context, input }) => {
        const result = await pauseMicoApiKeyRoutines(
          deps.prisma,
          { spaceId: context.actor.spaceId, userId: context.actor.userId },
          { kind: input.kind, botId: input.botId, keyId: input.keyId },
        );
        if (!result) throw new ORPCError("NOT_FOUND");
        await cancelWakeups(result.routineIds);
        return { ok: true as const, paused: result.routineIds.length };
      }),
    },
  };
}
