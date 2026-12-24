import { routineJobKey } from "@mycellios/adapter-kit";
import { accountMicoKeyIds, issueAccountMicoGrants, revokeAccountMicoGrants } from "@mycellios/db";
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

  async function removeGrants(owner: { userId: string; spaceId: string }, id: string) {
    const routineIds = await revokeAccountMicoGrants(deps.prisma, owner, id);
    await Promise.all(routineIds.map((routineId) => deps.jobs.cancel(routineJobKey(routineId)).catch(() => undefined)));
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
        const owner = { userId: context.actor.userId, spaceId: context.actor.spaceId };
        // Other clients can revoke network keys. Only a positive revocation
        // receipt from the signed-in account authorizes pausing local routines.
        const revoked = keys.filter((key) => key.revoked_at).map((key) => key.id);
        if (revoked.length) {
          const cleanup = await accountMicoKeyIds(deps.prisma, owner, revoked, true);
          for (const id of cleanup) await removeGrants(owner, id);
        }
        const grants = await accountMicoKeyIds(deps.prisma, owner, keys.map((key) => key.id));
        return {
          apiBaseUrl: productBrand.apiBaseUrl,
          keys: keys.map((key) => ({ ...toKey(key, secret), allMicos: !key.revoked_at && grants.has(key.id) })),
        };
      }),
      create: authed.mycelliosApiKeys.create.handler(async ({ context, input }) => {
        ownedBy(input.expectedUserId, context.actor.userId);
        const token = await sessionToken(context.requestHeaders, context.actor.userId);
        if (input.allMicos && (!deps.env.micoScriptsEnabled || !deps.env.micoRoutineApiEnabled)) {
          throw new ORPCError("PRECONDITION_FAILED");
        }
        const created = await json(
          token,
          "/api-keys",
          { method: "POST", body: JSON.stringify({ name: input.name }) },
          UpstreamCreatedKey,
          KEY_RESPONSE_BYTES,
          context.signal,
        );
        const { secret, ...key } = created;
        if (input.allMicos) {
          try {
            const status = await issueAccountMicoGrants(deps.prisma, {
              userId: context.actor.userId, spaceId: context.actor.spaceId,
            }, created);
            if (status === "limit") throw new ORPCError("CONFLICT");
            if (status === "unavailable") throw new ORPCError("PRECONDITION_FAILED");
          } catch (error) {
            // The caller has never seen this secret. Compensate even on disconnect.
            await removeKey(token, created.id);
            if (error instanceof ORPCError) throw error;
            throw new ORPCError("SERVICE_UNAVAILABLE");
          }
        }
        return { key: { ...toKey(key, undefined), allMicos: Boolean(input.allMicos) }, secret };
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
        await removeGrants({
          userId: context.actor.userId, spaceId: context.actor.spaceId,
        }, target.id);
        if (!target.revoked_at) await removeKey(token, target.id, context.signal);
        return { revoked: true as const };
      }),
    },
  };
}
