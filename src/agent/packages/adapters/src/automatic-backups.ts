import { canonicalPiProviderId, MAX_MODEL_BACKUPS, type ModelRoleChoice, ThinkingLevelSchema } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { defaultCatalogModelId } from "./model-selection.js";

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
