import { ORPCError } from "@orpc/server";
import type { CodexLiveCatalog } from "@mycellios/adapters";
import { serializeModelSecret } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { devFreeKey, DevKeyExpired, readMycelliosChatModels } from "./mycellios-model-catalog.js";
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
      let saved = existing?.saved;
      // Retain the connection id but never send a legacy full-access key from Dev.
      if (process.env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED === "1" && !devFreeKey(saved?.apiKey))
        saved = undefined;
      if (saved?.apiKey && devFreeKey(saved.apiKey)) {
        try {
          await readMycelliosChatModels(saved.apiKey, { fetch: deps.modelConnectionFetch, signal });
        } catch (error) {
          if (!(error instanceof DevKeyExpired)) throw new ORPCError("SERVICE_UNAVAILABLE");
          saved = undefined;
        }
      }
      let token = saved?.apiKey;
      if (!token) {
        if (!deps.env.mycelliosSso || !headers)
          throw new ORPCError("FORBIDDEN", { message: "Sign in with Mycellios to connect this account." });
        token = await deps.auth.oidcAccessToken(headers, actor.userId) ?? undefined;
        if (!token) throw new ORPCError("UNAUTHORIZED");
      }
      const provisioned = await provisionMycelliosConnection(token, {
        freeOnly,
        modelId: existing?.credential.userPreferences?.[0]?.modelId ?? deps.env.defaultModel,
        existing: saved, fetch: deps.modelConnectionFetch, signal,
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
            enabledModelIds: [...new Set([...(devFreeKey(provisioned.connection.apiKey) ? [] : existing?.saved.enabledModelIds ?? []), provisioned.modelId])],
          }),
          label: "Mycellios", modelId: provisioned.modelId,
          ...(devFreeKey(provisioned.connection.apiKey) ? { makeDefault: false } : {}),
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
  async function renewDev(actor: Actor, headers?: Headers, signal?: AbortSignal) {
    if (process.env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED !== "1" || !deps.env.mycelliosSso || !headers) return;
    const existing = await ownedMycelliosConnection(deps, actor.userId);
    if (!existing) return;
    if (existing.saved.apiKey) {
      try {
        await readMycelliosChatModels(existing.saved.apiKey, { fetch: deps.modelConnectionFetch, signal });
        return;
      } catch (error) {
        if (!(error instanceof DevKeyExpired)) return;
      }
    }
    // Only renew an existing local connection. Never provision on account reads.
    // Local discovery only accepts the restricted Dev key, never the SSO session.
    // Provisioning checks the key prefix and the catalog admits only exact-zero Free.
    await connect(actor, headers, signal);
  }
  return { connect, renewDev };
}
