import { isDeviceModelProvider, ThinkingLevelSchema, routeCostClass } from "@mycellios/contracts";
import type { AgentRunRequest, SecretStore } from "@mycellios/adapter-kit";
import type {
  ModelRole,
  ModelRoleChoice,
  ModelRoleSettings,
  SettingsScope,
} from "@mycellios/contracts";
import { backupChoiceKey, usableModelId } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { appliedModelRole, getModelRole, modelRoleTarget } from "@mycellios/db";
import { resolveAutoReviewChecker } from "./auto-review.js";
import type { ModelChoice, ModelCredential } from "./model-selection.js";
import { defaultCatalogModelId, findConnectedModelCredential, loadStoredModelSecret } from "./model-selection.js";
import { modelCredentialAuthKindFromPlaintext } from "./pi-catalog-availability.js";

/** The deployment's configuration that stands in for a member who chose nothing. */
export type DeploymentModelDefaults = {
  /** The owner's saved default, ahead of the environment's. */
  settings?: { defaultModelProvider: string | null; defaultModelId: string | null } | null;
  /** The environment's model, when the deployment can run it. */
  deployment?: { provider: string; model: string } | null;
  env?: NodeJS.ProcessEnv;
};

/** What runs for a purpose without a member's choice, in the same shape as one. */
export function deploymentModelRole(
  role: ModelRole,
  defaults: DeploymentModelDefaults,
): ModelRoleSettings {
  if (role === "approval") {
    const checker = resolveAutoReviewChecker(defaults.env);
    return {
      primary: checker ? { provider: checker.provider, modelId: checker.model } : null,
      backups: [],
    };
  }
  const provider = defaults.settings?.defaultModelProvider ?? defaults.deployment?.provider;
  const modelId =
    usableModelId(defaults.settings?.defaultModelId) ?? usableModelId(defaults.deployment?.model);
  return { primary: provider && modelId ? { provider, modelId } : null, backups: [] };
}

export type EffectiveModelRole = ModelRoleSettings & {
  /** Explicit member/deployment choice, inherited main model, or no model. */
  primarySource: "member" | "deployment" | "main" | null;
};

/** The member's ordered models for a purpose, with the deployment's filling what they left empty. */
export async function effectiveModelRole(
  prisma: Pick<
    PrismaClient,
    "spaceModelRoleChoice" | "userModelRoleChoice" | "spaceSettingOverride"
  >,
  scope: { userId: string; spaceId: string },
  role: ModelRole,
  defaults: DeploymentModelDefaults,
  requested?: SettingsScope,
  resolvedMain?: MemberMainModel | null | (() => Promise<MemberMainModel | null>),
): Promise<EffectiveModelRole> {
  if (role === "main") {
    const active = typeof resolvedMain === "function" ? await resolvedMain() : resolvedMain;
    if (active?.automatic) {
      const { provider, modelId, credentialId, thinkingLevel } = active;
      return { primary: { provider, modelId, credentialId, thinkingLevel }, backups: [], primarySource: "member" };
    }
  }
  const own = await appliedModelRole(prisma, scope, role, requested);
  if (own.primary) return { ...own, primarySource: "member" };
  // An unset approval choice follows the effective main model, including its
  // connection and scope. Resolve afresh rather than copying a model ID on save.
  if (role === "approval") {
    const main = await effectiveModelRole(prisma, scope, "main", defaults, requested, resolvedMain);
    if (main.primary) {
      return { ...main, primarySource: "main", backups: own.backups.length ? own.backups : main.backups };
    }
  }
  const deployment = deploymentModelRole(role, defaults);
  return {
    primary: deployment.primary,
    backups: own.backups.length ? own.backups : deployment.backups,
    primarySource: deployment.primary ? "deployment" : null,
  };
}

export type MemberMainModel = ModelRoleChoice & {
  /** The connection that serves it; null when only the deployment can. */
  credential: ModelCredential;
  /** A suspended custom list must not supply backups on this turn. */
  automatic?: boolean;
};

/** Use the catalog recommendation on the most recently updated included connection.
 * Never promote an API key or a Credit-funded connection to primary automatically.
 */
async function automaticSubscription(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "load"> },
  userId: string,
): Promise<MemberMainModel | null> {
  const connections = await deps.prisma.userModelCredential.findMany({
    where: { userId },
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    include: { userPreferences: { where: { userId } } },
  });
  for (const { userPreferences, ...row } of connections) {
    const { provider, id, secretId } = row;
    if (isDeviceModelProvider(provider)) continue;
    const secret = await loadStoredModelSecret(deps.prisma, deps.secretStore, userId, secretId);
    if (secret.status !== "loaded") continue;
    let authKind;
    try {
      authKind = modelCredentialAuthKindFromPlaintext(secret.plaintext);
    } catch {
      continue;
    }
    if (routeCostClass({ provider, authKind }) !== "included") continue;
    const modelId = defaultCatalogModelId(provider, secret.plaintext);
    if (!modelId) continue;
    const preference = userPreferences[0];
    const effort = ThinkingLevelSchema.safeParse(preference?.modelId === modelId ? preference.thinkingLevel : null);
    return {
      provider, modelId, credentialId: id, automatic: true,
      ...(effort.success ? { thinkingLevel: effort.data } : {}),
      credential: { ...row, defaultModel: preference?.modelId ?? null, thinkingLevel: preference?.thinkingLevel ?? null },
    };
  }
  return null;
}

/** The member's main model and the connection that serves it, resolved as validation does. */
export async function resolveMemberMainModel(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "load"> },
  scope: { userId: string; spaceId: string },
  requested?: SettingsScope,
): Promise<MemberMainModel | null> {
  const target = await modelRoleTarget(deps.prisma, scope, requested);
  const { primary, backups } = await getModelRole(deps.prisma, target, "main");
  let automatic = false;
  if (target.scope === "account") {
    const owner = await deps.prisma.user?.findUnique?.({
      where: { id: scope.userId }, select: { automaticModel: true },
    });
    automatic = owner?.automaticModel ?? (!primary && !backups.length);
    if (owner && automatic) {
      const included = await automaticSubscription(deps, scope.userId);
      if (included) {
        // Effort belongs to a model. Never carry it to a different automatic pick.
        if (primary?.thinkingLevel && backupChoiceKey(primary) === backupChoiceKey(included)) {
          return { ...included, thinkingLevel: primary.thinkingLevel };
        }
        return included;
      }
    }
  }
  // Without a subscription retain the configured primary and its existing funding checks.
  for (const choice of primary ? [primary] : backups) {
    const credential = await findConnectedModelCredential(
      deps.prisma,
      deps.secretStore,
      scope,
      choice.provider,
      choice.modelId,
      { credentialId: choice.credentialId },
    );
    // An explicitly saved primary may also be served by a funded deployment.
    if (primary || credential) return { ...choice, credential, ...(automatic ? { automatic: true } : {}) };
  }
  return null;
}

/** Select configuration without loading secrets or applying a runtime-specific fallback. */
export function selectConfiguredModel(input: {
  /** The bot's or the run's own model; null follows the main model. */
  override: ModelChoice | null;
  hostedProvider?: string;
  overrideCredential: ModelCredential;
  main: MemberMainModel | null;
  defaults: DeploymentModelDefaults;
}) {
  const { override: bot, overrideCredential, main } = input;
  const hasOverride = Boolean(bot?.modelProvider && usableModelId(bot.modelId));
  // A model runs on its own connection, or on the deployment's for its funded provider.
  // A model on the Mico's own PC needs neither (Desktop serves it).
  const runnable = (provider: string | null | undefined, credential: ModelCredential) =>
    Boolean(credential || (provider && provider === input.hostedProvider) || isDeviceModelProvider(provider));
  // The override provider, model and credential must win together.
  const useOverride = hasOverride && runnable(bot?.modelProvider, overrideCredential);
  const useMain = !useOverride && main !== null && runnable(main.provider, main.credential);
  const fallback = deploymentModelRole("main", input.defaults).primary;
  const selected = useOverride
    ? {
        provider: bot!.modelProvider!,
        id: usableModelId(bot!.modelId),
        credential: overrideCredential,
      }
    : useMain
      ? { provider: main.provider, id: main.modelId, credential: main.credential }
      : { provider: fallback?.provider, id: fallback?.modelId ?? null, credential: null };
  // The main model's effort belongs to that model, so an override of the same model keeps it.
  const mainThinking =
    main &&
    selected.id &&
    backupChoiceKey(main) ===
      backupChoiceKey({ provider: selected.provider ?? "", modelId: selected.id })
      ? (main.thinkingLevel ?? null)
      : null;
  return {
    ...selected,
    // Preserve bot thinking for the main model; drop it for an unavailable override.
    thinkingLevel:
      hasOverride && !useOverride
        ? null
        : (((bot?.thinkingLevel ?? mainThinking) as AgentRunRequest["model"]["thinkingLevel"]) ??
          null),
  };
}
