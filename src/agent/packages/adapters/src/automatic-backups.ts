import { canonicalPiProviderId, isMycelliosBaseUrl, isOpenAiCompatibleProvider, MANAGED_FREE_MODEL_ID, MAX_MODEL_BACKUPS, type ModelRoleChoice, ThinkingLevelSchema } from "@mycellios/contracts";
import type { SecretStore } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { defaultCatalogModelId, loadStoredModelSecret } from "./model-selection.js";
import { managedAutomaticIds } from "./mycellios-model-limits.js";
import { parseModelSecret } from "./pi-oauth.js";

/** Providers that never serve as an automatic backup: no account of the person's to fall back on. */
const NOT_A_BACKUP_PROVIDER = new Set(["device"]);

type CredentialRow = { id: string; provider: string };
type PreferenceRow = { credentialId: string; modelId: string | null; thinkingLevel: string | null };

/**
 * Most people do not know models. When automatic backups are on, a Mico whose provider is out
 * of use keeps going on the person's other connections: first the backups they saved, then one
 * model of every other connection (another provider, or another account of the same one) that
 * is not already in the list. The running account is left out: a usage limit or outage there
 * would refuse its other models too. Each entry is still resolved and checked (credential,
 * catalog, images, context) before it is used, so an unusable one is skipped, never guessed.
 */
export function automaticBackupChain(input: {
  saved: readonly ModelRoleChoice[];
  /** The effective main when the Mico runs on an override. */
  main?: ModelRoleChoice;
  ranked?: readonly ModelRoleChoice[];
  primary: { provider: string; modelId: string; credentialId?: string | null };
  credentials: readonly CredentialRow[];
  preferences: readonly PreferenceRow[];
  /** The connection's default model when none was chosen for it. */
  defaultModel?: (provider: string) => string | null;
}): ModelRoleChoice[] {
  const defaultModel = input.defaultModel ?? ((provider: string) => defaultCatalogModelId(provider));
  const chain = [...input.saved];
  const primaryProvider = canonicalPiProviderId(input.primary.provider);
  const isPrimaryAccount = (credential: CredentialRow) =>
    credential.id === input.primary.credentialId ||
    (!input.primary.credentialId && canonicalPiProviderId(credential.provider) === primaryProvider);
  // A saved entry without a connection runs on that provider's chosen connection.
  const covered = (credential: CredentialRow) => chain.some((choice) =>
    choice.credentialId === credential.id ||
    (!choice.credentialId && canonicalPiProviderId(choice.provider) === canonicalPiProviderId(credential.provider)));
  // A suggestion cannot introduce a connection or count as an explicitly saved backup.
  const ranked = input.ranked ?? [];
  for (const choice of input.main ? [input.main, ...ranked] : ranked) {
    if (chain.length >= MAX_MODEL_BACKUPS) break;
    const connection = input.credentials.find(c => c.id === choice.credentialId && c.provider === choice.provider);
    if (!connection || NOT_A_BACKUP_PROVIDER.has(connection.provider) || isPrimaryAccount(connection) || covered(connection)) continue;
    chain.push(choice);
  }
  const preferenceOf = new Map(input.preferences.map((preference) => [preference.credentialId, preference]));
  for (const credential of input.credentials) {
    if (chain.length >= MAX_MODEL_BACKUPS) break;
    if (NOT_A_BACKUP_PROVIDER.has(credential.provider) || isPrimaryAccount(credential) || covered(credential)) continue;
    const preference = preferenceOf.get(credential.id);
    const modelId = preference?.modelId?.trim() || defaultModel(credential.provider);
    if (!modelId) continue;
    const thinkingLevel = ThinkingLevelSchema.safeParse(preference?.thinkingLevel);
    chain.push({
      provider: credential.provider,
      modelId,
      credentialId: credential.id,
      ...(thinkingLevel.success ? { thinkingLevel: thinkingLevel.data } : {}),
    });
  }
  return chain;
}

/** The person's connections, most recently used first, for automaticBackupChain. */
export async function loadBackupConnections(
  prisma: Pick<PrismaClient, "userModelCredential" | "userModelPreference">,
  userId: string,
): Promise<{ credentials: CredentialRow[]; preferences: PreferenceRow[] }> {
  const [credentials, preferences] = await Promise.all([
    prisma.userModelCredential.findMany({
      where: { userId },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { id: true, provider: true },
    }),
    prisma.userModelPreference.findMany({
      where: { userId },
      select: { credentialId: true, modelId: true, thinkingLevel: true },
    }),
  ]);
  return { credentials, preferences };
}

/** Paid Mycellios models tried in one turn; a cheaper one may still fit the daily limit. */
const MAX_AUTOMATIC_CREDIT_MODELS = 3;

export type AutomaticMycellios = {
  /** The person's Mycellios connections; their routes in Automatic are only the ones below. */
  connectionIds: Set<string>;
  /** The free route first, then paid models when Credits are allowed. */
  routes: ModelRoleChoice[];
};

/**
 * The Mycellios routes Automatic uses after the subscriptions, on the person's own account
 * connection: the exact-zero free route, then paid models only when the account's daily Credit
 * limit allows backups (each call is quoted and reserved against it).
 */
export async function automaticMycelliosRoutes(
  deps: {
    prisma: Pick<PrismaClient, "userModelCredential" | "userModelPreference" | "secret">;
    secretStore: Pick<SecretStore, "load">;
    catalog?: typeof managedAutomaticIds;
  },
  userId: string,
  credits: boolean,
  /** The saved main model: the first paid model tried when this connection offers it. */
  configuredModelId?: string,
): Promise<AutomaticMycellios> {
  const connectionIds = new Set<string>();
  let routes: ModelRoleChoice[] = [];
  const rows = await deps.prisma.userModelCredential.findMany({
    where: { userId },
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, provider: true, secretId: true },
  });
  for (const row of rows) {
    if (!isOpenAiCompatibleProvider(row.provider)) continue;
    const loaded = await loadStoredModelSecret(deps.prisma, deps.secretStore, userId, row.secretId);
    if (loaded.status !== "loaded") continue;
    let secret;
    try {
      secret = parseModelSecret(loaded.plaintext);
    } catch {
      continue;
    }
    if (secret.kind !== "openai_compatible" || !secret.apiKey || !isMycelliosBaseUrl(secret.baseUrl)) continue;
    connectionIds.add(row.id);
    if (routes.length) continue;
    const listed = await (deps.catalog ?? managedAutomaticIds)(secret.baseUrl, secret.apiKey);
    let paid: string[] = [];
    if (credits) {
      const preference = await deps.prisma.userModelPreference.findMany({
        where: { userId, credentialId: row.id },
        select: { modelId: true },
      });
      // The person's own choices first, then the catalog's order.
      const chosen = [configuredModelId, ...preference.map((item) => item.modelId), ...(secret.enabledModelIds ?? [])];
      paid = [...new Set([...chosen.filter((id): id is string => !!id && listed.paid.includes(id)), ...listed.paid])]
        .filter((id) => id !== MANAGED_FREE_MODEL_ID)
        .slice(0, MAX_AUTOMATIC_CREDIT_MODELS);
    }
    routes = [...(listed.free ? [MANAGED_FREE_MODEL_ID] : []), ...paid]
      .map((modelId) => ({ provider: row.provider, modelId, credentialId: row.id }));
  }
  return { connectionIds, routes };
}

/**
 * Automatic's order: subscriptions, then Mycellios, then whatever still needs the person's word.
 * The sign-ins of the Mico's PC are subscriptions too, and go first among the backups: a turn
 * that started on that PC has one spare start there, which its own CLI must be able to take.
 */
export function automaticModeOrder(
  chain: readonly ModelRoleChoice[],
  subscriptions: ReadonlySet<string>,
  mycellios: AutomaticMycellios,
  pcSessions: readonly ModelRoleChoice[] = [],
): ModelRoleChoice[] {
  const rest = chain.filter((choice) => !choice.credentialId || !mycellios.connectionIds.has(choice.credentialId));
  const included = rest.filter((choice) => !!choice.credentialId && subscriptions.has(choice.credentialId))
    .slice(0, MAX_MODEL_BACKUPS - mycellios.routes.length - pcSessions.length);
  return [...pcSessions, ...included, ...mycellios.routes, ...rest.filter((choice) => !included.includes(choice))]
    .slice(0, MAX_MODEL_BACKUPS);
}
