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
  const pending = new Map<string, { makeDefault: boolean; setup: ReturnType<typeof persistModelCredential> }>();
  async function connect(actor: Actor, headers?: Headers, signal?: AbortSignal, makeDefault = true) {
    // Only identical choices can share the write. A different choice must
    // re-read the saved connection after the first write, never mint a second key.
    for (;;) {
      if (signal?.aborted) throw new ORPCError("SERVICE_UNAVAILABLE");
      const active = pending.get(actor.userId);
      if (!active) break;
      if (active.makeDefault === makeDefault) return active.setup;
      await active.setup;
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
          makeDefault, keepExistingDefault: true, scope: "account", signal,
        }, codexCatalog);
      } catch (error) {
        await provisioned.revoke();
        throw error;
      }
    })();
    pending.set(actor.userId, { makeDefault, setup });
    try { return await setup; }
    finally { if (pending.get(actor.userId)?.setup === setup) pending.delete(actor.userId); }
  }
  return {
    connect,
    async ensure(actor: Actor, headers?: Headers, signal?: AbortSignal) {
      if (!deps.env.mycelliosSso || !headers) return;
      const existing = await ownedMycelliosConnection(deps, actor.userId);
      if (existing?.saved.apiKey && existing.saved.headers?.["x-mycellios-funding"] === "contribution-credits") {
        if (!devFreeKey(existing.saved.apiKey)) {
          if (process.env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED !== "1") return;
        } else {
          // Only a rejected credential merits reissuing. An outage must not mint keys.
          try {
            await readMycelliosChatModels(existing.saved.apiKey, { fetch: deps.modelConnectionFetch, signal });
            return;
          } catch (error) {
            if (!(error instanceof DevKeyExpired)) return;
          }
        }
      }
      // An unavailable account service must not prevent access to the user's
      // other providers. The permanent provider entry offers an explicit retry.
      const setupSignal = AbortSignal.any([AbortSignal.timeout(8_000), ...(signal ? [signal] : [])]);
      try { await connect(actor, headers, setupSignal, false); }
      catch (error) {
        if (!(error instanceof ORPCError)) throw error;
      }
    },
  };
}
