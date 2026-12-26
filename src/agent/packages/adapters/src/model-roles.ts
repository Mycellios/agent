import { canonicalPiProviderId, isDeviceModelProvider, ThinkingLevelSchema, automaticSubscriptionRoute } from "@mycellios/contracts";
import type { AgentRunRequest, SecretStore } from "@mycellios/adapter-kit";
import type {
  ModelRole,
  ModelRoleChoice,
  ModelRoleSettings,
  SettingsScope,
} from "@mycellios/contracts";
import { backupChoiceKey, usableModelId } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { listRouteHolds, appliedModelRole, getModelRole, modelRoleTarget } from "@mycellios/db";
import { resolveAutoReviewChecker } from "./auto-review.js";
import type { ModelChoice, ModelCredential } from "./model-selection.js";
import { findConnectedModelCredential, loadStoredModelSecret, UnavailableModelForAuthError } from "./model-selection.js";
import { orderSubscriptions, readRankings, type Candidate, type Specialty } from "./automatic-ranking.js";
import { applyCodexLiveCatalog, codexAccountHandle, type CodexLiveCatalog } from "./pi-codex-catalog.js";
import { parseModelSecret } from "./pi-oauth.js";
import { modelsDevCatalog } from "./models-dev.js";
import { applyModelsDevCatalog } from "./pi-live-catalog.js";
import { offeredCatalog } from "./pi-models.js";
import { catalogModelAvailableForAuth, listAvailablePiCatalog, modelCredentialAuthKindFromPlaintext } from "./pi-catalog-availability.js";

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
  /** Ordered suggestions only. The executor still enforces backup permissions. */
  rankedConnections?: ModelRoleChoice[];
  /** The saved main model when Automatic runs a subscription instead. */
  configured?: ModelRoleChoice;
};

/** Rank only eligible subscription models. Without evidence keep the catalog recommendation.
 * Never promote a pay-per-use key or a Credit-funded connection to primary automatically.
 * On a tie, sign-ins go before a plan billed through a key (OpenCode Go).
 */
async function automaticSubscription(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "load">; codexCatalog?: CodexLiveCatalog },
  userId: string,
  request: { specialty?: Specialty; images?: boolean },
): Promise<MemberMainModel | null> {
  const ranking = request.specialty ? (await readRankings())?.[request.specialty] ?? [] : [];
  let unavailableSubscription = false;
  const candidates: (Candidate & { choice: MemberMainModel; keyed: boolean })[] = [];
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
    if (!automaticSubscriptionRoute({ provider, authKind })) continue;
    const preference = userPreferences[0];
    const credential = { ...row, defaultModel: preference?.modelId ?? null, thinkingLevel: preference?.thinkingLevel ?? null };
    const canonical = canonicalPiProviderId(provider);
    let entries = offeredCatalog(listAvailablePiCatalog({ [canonical]: authKind })
      .filter(entry => entry.provider === canonical && !entry.placeholder && usableModelId(entry.id)));
    if (ranking.length && canonical === "anthropic" && authKind === "oauth") {
      // Use the worker’s warmed picker catalog without fetching during selection.
      entries = offeredCatalog(applyModelsDevCatalog(entries, {
        byProvider: { [canonical]: authKind }, byModel: {},
      }, modelsDevCatalog.current()).filter(entry =>
        !entry.placeholder && usableModelId(entry.id) && catalogModelAvailableForAuth(canonical, entry.id, authKind)));
    }
    if (ranking.length && canonical === "openai-codex" && deps.codexCatalog) {
      const parsed = parseModelSecret(secret.plaintext);
      const account = parsed.kind === "oauth" && codexAccountHandle(parsed.credential);
      const live = account ? await deps.codexCatalog.read(userId, account, { waitMs: 250 }).catch(() => undefined) : undefined;
      // On a cold or unavailable catalog retain the existing default, never guess an upgrade.
      if (live !== undefined) {
        // An empty base keeps an unverified catalog from falling back to bundled models.
        entries = offeredCatalog(applyCodexLiveCatalog([], {
          byProvider: { [canonical]: authKind },
          byModel: {},
          secretIdByProvider: { [canonical]: secretId },
        }, new Map([[secretId, live]])).filter(entry =>
          !entry.placeholder && usableModelId(entry.id) && catalogModelAvailableForAuth(canonical, entry.id, authKind)));
        if (!entries.length) unavailableSubscription = true;
      } else {
        const fallback = entries.find(entry => entry.recommended) ?? entries[0];
        entries = fallback ? [fallback] : [];
      }
    }
    const recommended = (entries.find(entry => entry.recommended) ?? entries[0])?.id;
    if (!recommended) continue;
    for (const entry of entries) {
      const modelId = entry.id;
      if (modelId !== recommended && !ranking.length) continue;
      const effort = ThinkingLevelSchema.safeParse(preference?.modelId === modelId ? preference.thinkingLevel : null);
      const choice = { provider, modelId, credentialId: id, automatic: true, credential,
        ...(effort.success ? { thinkingLevel: effort.data } : {}) };
      candidates.push({ provider, modelId, credentialId: id, credentialUpdatedAt: row.updatedAt,
        recommended: modelId === recommended, images: entry.images, choice, keyed: authKind !== "oauth" });
    }
  }
  const holds = candidates.length > 1 ? await listRouteHolds(deps.prisma, userId) : [];
  // The sort below is stable, so this order only decides ties.
  candidates.sort((a, b) => Number(a.keyed) - Number(b.keyed));
  const ranked = orderSubscriptions(candidates, ranking, holds, Date.now(), request.images);
  const first = ranked[0];
  // A transient catalog mismatch must never reactivate a suspended pay-per-use primary.
  if (!first && unavailableSubscription) throw new UnavailableModelForAuthError();
  if (!first) return null;
  const seen = new Set([first.credentialId]);
  const rankedConnections: ModelRoleChoice[] = [];
  for (const { choice, credentialId } of ranked) {
    if (seen.has(credentialId)) continue;
    seen.add(credentialId);
    rankedConnections.push({ provider: choice.provider, modelId: choice.modelId, credentialId, thinkingLevel: choice.thinkingLevel });
  }
  return { ...first.choice, rankedConnections };
}

/** Automatic model mode, also for an account that leaves no main model to resolve. */
export async function isAutomaticModelAccount(
  prisma: PrismaClient, scope: { userId: string; spaceId: string },
): Promise<boolean> {
  const target = await modelRoleTarget(prisma, scope);
  if (target.scope !== "account") return false;
  const owner = await prisma.user?.findUnique?.({ where: { id: scope.userId }, select: { automaticModel: true } });
  if (!owner) return false;
  if (owner.automaticModel != null) return owner.automaticModel;
  const { primary, backups } = await getModelRole(prisma, target, "main");
  return !primary && !backups.length;
}

/** The member's main model and the connection that serves it, resolved as validation does. */
export async function resolveMemberMainModel(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "load">; codexCatalog?: CodexLiveCatalog },
  scope: { userId: string; spaceId: string },
  requested?: SettingsScope,
  request: { specialty?: Specialty; images?: boolean } = {},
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
      const included = await automaticSubscription(deps, scope.userId, request);
      if (included) {
        // Effort belongs to a model. Never carry it to a different automatic pick.
        if (primary?.thinkingLevel && backupChoiceKey(primary) === backupChoiceKey(included)) {
          return { ...included, thinkingLevel: primary.thinkingLevel, configured: primary };
        }
        return primary ? { ...included, configured: primary } : included;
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
