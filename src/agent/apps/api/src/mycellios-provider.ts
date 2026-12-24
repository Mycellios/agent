import { ORPCError } from "@orpc/server";
import type { CodexLiveCatalog } from "@mycellios/adapters";
import { serializeModelSecret } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { persistModelCredential } from "./model-credentials.js";
import { ownedMycelliosConnection } from "./mycellios-owned-connection.js";
import { MycelliosConnectionUnavailable, provisionMycelliosConnection } from "./mycellios-sso-connection.js";
import type { RouterDeps } from "./router.js";

/** Account setup creates no inference, reservation or credit award. */
export function createMycelliosProvider(deps: RouterDeps, codexCatalog: CodexLiveCatalog) {
  const pending = new Map<string, { freeOnly: boolean; setup: ReturnType<typeof persistModelCredential> }>();
  async function connect(actor: Actor, headers?: Headers, signal?: AbortSignal, freeOnly = false) {
    const active = pending.get(actor.userId);
    // Never let an explicit Credits connection satisfy a concurrent free-only request.
    if (active) {
      if (active.freeOnly !== freeOnly) throw new ORPCError("CONFLICT");
      return active.setup;
    }
    const setup = (async () => {
      const existing = await ownedMycelliosConnection(deps, actor.userId);
      let token = existing?.saved.apiKey;
      if (!token) {
        if (!deps.env.mycelliosSso || !headers)
          throw new ORPCError("FORBIDDEN", { message: "Sign in with Mycellios to connect this account." });
        token = await deps.auth.oidcAccessToken(headers, actor.userId) ?? undefined;
        if (!token) throw new ORPCError("UNAUTHORIZED");
      }
      const provisioned = await provisionMycelliosConnection(token, {
        freeOnly,
        modelId: existing?.credential.userPreferences?.[0]?.modelId ?? deps.env.defaultModel,
        existing: existing?.saved, fetch: deps.modelConnectionFetch, signal,
      }).catch((error: unknown) => {
        if (error instanceof MycelliosConnectionUnavailable)
          throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message });
        throw error;
      });
      try {
        return await persistModelCredential(deps, actor, {
          provider: OPENAI_COMPATIBLE_PROVIDER_ID,
          credentialId: existing?.credential.id ?? null,
          plaintext: serializeModelSecret({
            ...provisioned.connection,
            maxTokens: existing?.saved.maxTokens ?? deps.env.defaultModelMaxTokens,
            contextWindow: existing?.saved.contextWindow ?? deps.env.defaultModelContextWindow,
            enabledModelIds: [...new Set([...(existing?.saved.enabledModelIds ?? []), provisioned.modelId])],
          }),
          label: "Mycellios", modelId: provisioned.modelId,
          keepExistingDefault: true, scope: "account", signal,
        }, codexCatalog);
      } catch (error) {
        await provisioned.revoke();
        throw error;
      }
    })();
    pending.set(actor.userId, { freeOnly, setup });
    try { return await setup; }
    finally { if (pending.get(actor.userId)?.setup === setup) pending.delete(actor.userId); }
  }
  return { connect };
}
