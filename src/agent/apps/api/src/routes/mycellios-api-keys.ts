import { routineJobKey } from "@mycellios/adapter-kit";
import { accountMicoGrants, issueAccountMicoGrants, issueGlobalMicoGrant, stopAccountMicoGrants } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import type { MycelliosApiKey } from "@mycellios/contracts";
import { productBrand } from "@mycellios/contracts";
import * as z from "zod";
import { ownedMycelliosConnection } from "../mycellios-owned-connection.js";
import type { RouterContext } from "./context.js";
import { mycelliosSessionUpstream } from "./mycellios-session-upstream.js";

const LIST_RESPONSE_BYTES = 512 * 1024;
const KEY_RESPONSE_BYTES = 16 * 1024;

const UpstreamKey = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  prefix: z.string().max(64),
  created_at: z.string().max(64),
  last_used_at: z.string().max(64).nullable(),
  revoked_at: z.string().max(64).nullable(),
});
const UpstreamKeyList = z.object({ data: z.array(UpstreamKey).max(1000) });
const UpstreamCreatedKey = UpstreamKey.extend({ secret: z.string().min(16).max(4096) });

/** The key belongs to Agent's own connection when its public prefix starts the saved secret. */
export function isAgentKey(prefix: string, agentSecret: string | undefined): boolean {
  return Boolean(agentSecret && prefix.length >= 8 && agentSecret.startsWith(`${prefix}_`));
}

function toKey(key: z.infer<typeof UpstreamKey>, agentSecret: string | undefined): MycelliosApiKey {
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    createdAt: key.created_at,
    lastUsedAt: key.last_used_at,
    revokedAt: key.revoked_at,
    usedByAgent: isAgentKey(key.prefix, agentSecret),
  };
}

/**
 * The signed-in user's Mycellios API keys, read and changed with that user's own
 * Mycellios session. Session tokens and stored connection secrets stay on the server;
 * a newly created secret is returned once, to this caller only, and never logged.
 */
export function mycelliosApiKeyRoutes({ authed, deps }: RouterContext) {
  const { sessionToken, call, json, ownedBy } = mycelliosSessionUpstream(deps);

  async function agentSecret(userId: string): Promise<string | undefined> {
    try {
      return (await ownedMycelliosConnection(deps, userId))?.saved.apiKey ?? undefined;
    } catch {
      return undefined;
    }
  }

  async function removeKey(token: string, id: string, signal?: AbortSignal) {
    const { response } = await call(token, `/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" }, signal);
    await response.body?.cancel().catch(() => undefined);
  }

  async function stopGrants(userId: string, id: string, action: "revoke" | "pause") {
    const routineIds = await stopAccountMicoGrants(deps.prisma, userId, id, action);
    if (!routineIds) return null;
    await Promise.all(routineIds.map((routineId) => deps.jobs.cancel(routineJobKey(routineId)).catch(() => undefined)));
    return routineIds.length;
  }

  async function readKeys(token: string, signal?: AbortSignal) {
    return (await json(token, "/api-keys", { method: "GET" }, UpstreamKeyList, LIST_RESPONSE_BYTES, signal)).data;
  }

  return {
    mycelliosApiKeys: {
      list: authed.mycelliosApiKeys.list.handler(async ({ context, input }) => {
        ownedBy(input.expectedUserId, context.actor.userId);
        const token = await sessionToken(context.requestHeaders, context.actor.userId);
        const [keys, secret] = await Promise.all([
          readKeys(token, context.signal),
          agentSecret(context.actor.userId),
        ]);
        const grants = await accountMicoGrants(deps.prisma, context.actor.userId, keys.map((key) => key.id), true);
        for (const key of keys) {
          if (key.revoked_at && grants.has(key.id)) await stopGrants(context.actor.userId, key.id, "revoke");
        }
        return {
          accountWideAvailable: Boolean(deps.env.micoScriptsEnabled && deps.env.micoRoutineApiEnabled),
          apiBaseUrl: productBrand.apiBaseUrl,
          keys: keys.map((key) => {
            const grant = !key.revoked_at && grants.get(key.id);
            return {
              ...toKey(key, secret),
              allMicos: Boolean(grant && grant.active && !grant.accountWide),
              accountWide: Boolean(grant && grant.active && grant.accountWide),
              ...(grant ? { routines: grant.routines } : {}),
            };
          }),
        };
      }),
      pauseRoutines: authed.mycelliosApiKeys.pauseRoutines.handler(async ({ context, input }) => {
        ownedBy(input.expectedUserId, context.actor.userId);
        const token = await sessionToken(context.requestHeaders, context.actor.userId);
        const target = (await readKeys(token, context.signal)).find((key) => key.id === input.keyId);
        if (!target || target.revoked_at) throw new ORPCError("NOT_FOUND");
        const paused = await stopGrants(context.actor.userId, target.id, "pause");
        if (paused === null) throw new ORPCError("NOT_FOUND");
        return { paused };
      }),
      create: authed.mycelliosApiKeys.create.handler(async ({ context, input }) => {
        ownedBy(input.expectedUserId, context.actor.userId);
        const token = await sessionToken(context.requestHeaders, context.actor.userId);
        if ((input.accountWide || input.allMicos) && (!deps.env.micoScriptsEnabled || !deps.env.micoRoutineApiEnabled)) {
          throw new ORPCError("PRECONDITION_FAILED");
        }
        const account = input.accountWide
          ? await json(token, "/account", { method: "GET" },
              z.object({ object: z.literal("account"), user_id: z.string().min(1).max(256) }),
              KEY_RESPONSE_BYTES, context.signal)
          : null;
        const created = await json(
          token,
          "/api-keys",
          { method: "POST", body: JSON.stringify({ name: input.name }) },
          UpstreamCreatedKey,
          KEY_RESPONSE_BYTES,
          context.signal,
        );
        const { secret, ...key } = created;
        if (account || input.allMicos) {
          try {
            if (account) {
              const micos = await issueGlobalMicoGrant(deps.prisma, context.actor.userId, account.user_id, created);
              return { key: { ...toKey(key, undefined), accountWide: true }, secret, micos };
            }
            const result = await issueAccountMicoGrants(deps.prisma, {
              userId: context.actor.userId, spaceId: context.actor.spaceId,
            }, created);
            if (result.status === "limit") {
              throw new ORPCError("CONFLICT", {
                data: { micoId: result.mico.id, micoName: result.mico.name },
              });
            }
            if (result.status === "unavailable") throw new ORPCError("PRECONDITION_FAILED");
            return { key: { ...toKey(key, undefined), allMicos: true }, secret, micos: result.micos };
          } catch (error) {
            // The caller has never seen this secret. Compensate even on disconnect.
            await removeKey(token, created.id);
            if (error instanceof ORPCError) throw error;
            throw new ORPCError("SERVICE_UNAVAILABLE");
          }
        }
        return { key: { ...toKey(key, undefined), allMicos: false }, secret };
      }),
      revoke: authed.mycelliosApiKeys.revoke.handler(async ({ context, input }) => {
        ownedBy(input.expectedUserId, context.actor.userId);
        const token = await sessionToken(context.requestHeaders, context.actor.userId);
        // Agent's own key funds every Mico on Mycellios Credits; revoking it here would
        // silently break the saved connection, so it is refused before any change.
        const [keys, secret] = await Promise.all([
          readKeys(token, context.signal),
          agentSecret(context.actor.userId),
        ]);
        const target = keys.find((key) => key.id === input.keyId);
        if (!target) throw new ORPCError("NOT_FOUND");
        if (isAgentKey(target.prefix, secret)) throw new ORPCError("FORBIDDEN");
        // Remove the local grants first. A failed network revoke can then be
        // retried without leaving active schedules or replaying a sent request.
        await stopGrants(context.actor.userId, target.id, "revoke");
        if (!target.revoked_at) await removeKey(token, target.id, context.signal);
        return { revoked: true as const };
      }),
    },
  };
}
