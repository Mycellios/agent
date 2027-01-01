import { ORPCError } from "@orpc/server";
import {
  followUpNotice, assistanceView, updateAssistance, AssistanceConflict,
  deploymentAutoReviewDefault,
  effectiveModelRole,
  hasHostedModelCredits,
  isAutoReviewCheckerConfigured,
  isLiveTranscriptionProviderId,
  LIVE_TRANSCRIPTION_PROVIDER_IDS,
  LiveActivityForbiddenError,
  LiveActivitySessionEndedError,
  LiveActivityUnavailableError,
  PushSessionEndedError,
  realignMorningBriefTimezone,
  realignOpenLoopsTimezone,
  resolveMemberMainModel,
} from "@mycellios/adapters";
import { getLogger } from "@mycellios/logging";
import { MicoDefaults, DEFAULT_FOLLOW_UP_SETTINGS, normalizedWebPushEndpoint, type ActionApprovalRule, type Actor, type Me, type SettingsScope } from "@mycellios/contracts";
import { approvalModeFromPreference, approvalPreferenceFromMode } from "@mycellios/core";
import {
  ApprovalRuleConflict,
  findAutoReviewPreference,
  findDefaultVoiceCredential,
  findModelCredential,
  findModelCredentialById,
  listApprovalRules,
  listVoicePreferences,
  lockSpaceSettings,
  newestVoiceCredentialOrder,
  Prisma,
  removeApprovalRule,
  saveApprovalRule,
  saveAutoReviewPreference,
  selectVoicePreference,
  voicePreferenceTarget,
} from "@mycellios/db";
import { aiConsentStatus, allowAiConsent } from "../ai-consent.js";
import type { BillingService } from "../billing.js";
import type { RouterDeps } from "../router.js";
import { withSerializableRetry } from "../serializable-retry.js";
import {
  disconnectVoiceCredential,
  listVoiceCatalog,
  loadDefaultVoiceCredential,
  loadVoiceCredential,
  persistVoiceCredential,
  prepareVoice,
  toVoiceCredential,
  toVoiceStatus,
  updateVoiceSpeechModel,
  voiceContext,
  voiceCredentialServer,
  voiceProviderFor,
} from "../voice.js";
import { persistLiveTranscriptionCredential } from "../voice-live-transcription.js";
import type { RouterContext } from "./context.js";
import { meDto } from "./shared.js";
import { micoSettingsState, updateMicoSettings, applyMicoBusyMode } from "../mico-settings.js";

export function accountRoutes(ctx: RouterContext) {
  const { deps, os, authed } = ctx;
  // The saved zone changed or was cleared: the person's morning brief follows it (no zone, no next
  // time). The profile is already saved; a failure here is logged and the brief's wake-up still
  // refuses to run without a zone.
  // The evening checks of open loops (phase 5) follow the same zone, each under its Mico's lock, and
  // only while their switch and each Mico's own setting are on (nothing is written or woken otherwise).
  const realignBrief = (userId: string) => Promise.all([
    realignMorningBriefTimezone(deps, userId).then(() => undefined, (error: unknown) => {
      getLogger().warn("morning_brief.realign_failed", { error: error instanceof Error ? error.name : "failed" });
    }),
    realignOpenLoopsTimezone(deps, userId).then(() => undefined, (error: unknown) => {
      getLogger().warn("open_loops.realign_failed", { error: error instanceof Error ? error.name : "failed" });
    }),
  ]).then(() => undefined);
  return {
    aiConsent: {
      status: authed.aiConsent.status.handler(({ context, input }) =>
        aiConsentStatus(deps, context.actor, input),
      ),
      allow: authed.aiConsent.allow.handler(({ context, input }) =>
        allowAiConsent(deps, context.actor, input),
      ),
      revoke: authed.aiConsent.revoke.handler(async ({ context, input }) => {
        await deps.prisma.aiDataConsent.deleteMany({
          where: {
            userId: context.actor.userId,
            spaceId: context.actor.spaceId,
            recipientKey: input.key ?? undefined,
          },
        });
        return aiConsentStatus(deps, context.actor);
      }),
    },
    analytics: {
      screen: authed.analytics.screen.handler(async ({ context, input }) => {
        const subject = input.linkAccount === true || !input.installationId
          ? context.actor.userId : `installation:${input.installationId}`;
        deps.analytics?.capture(subject, { name: "screen_viewed", screen: input.screen, surface: input.surface });
        return { ok: true as const };
      }),
    },
    health: os.health.handler(async () => ({ ok: true as const, version: "0.1.0" })),
    me: authed.me.handler(async ({ context }): Promise<Me> => meDto(deps, context.actor)),
    billing: {
      selectFunding: authed.billing.selectFunding.handler(async ({ context, input }) =>
        requireBilling(deps).selectFunding(context.actor, input.funding),
      ),
      purchaseCredits: authed.billing.purchaseCredits.handler(async ({ context, input }) =>
        requireBilling(deps).purchaseCredits(context.actor, input),
      ),
      setMonthlyCredits: authed.billing.setMonthlyCredits.handler(async ({ context, input }) =>
        requireBilling(deps).setMonthlyCredits(context.actor, input.amountCents),
      ),
      status: authed.billing.status.handler(async ({ context }) =>
        requireBilling(deps).status(context.actor),
      ),
      checkout: authed.billing.checkout.handler(async ({ context }) =>
        requireBilling(deps).checkout(context.actor),
      ),
      portal: authed.billing.portal.handler(async ({ context }) =>
        requireBilling(deps).portal(context.actor),
      ),
    },
    preferences: {
      followUpNotice: authed.preferences.followUpNotice.handler(async ({ context, input }) => {
        if (!context.sessionId || !deps.webPush) return null;
        return followUpNotice(deps.prisma, context.actor, input, await deps.webPush.settings(context.actor.userId));
      }),
      followUpProfile: authed.preferences.followUpProfile.handler(async ({ context, input }) => {
        const {userId,spaceId}=context.actor;
        const membership=await deps.prisma.spaceMember.findFirst({where:{userId,spaceId,role:"owner"},select:{userId:true}});
        if(!membership) return null;
        const user=await deps.prisma.user.findUniqueOrThrow({where:{id:userId},select:{micoDefaults:true,micoSettingsVersion:true,timezone:true}});
        const prefs=MicoDefaults.parse(user.micoDefaults??{});
        const settings=prefs.followUps??DEFAULT_FOLLOW_UP_SETTINGS;
        const {startHour,endHour}=settings;
        return {userId,revision:user.micoSettingsVersion,at:prefs.followUpProfileAt??0,alerts:prefs.followUpAlerts!==false,
          startHour,endHour,zone:prefs.followUpZone??user.timezone??"UTC",...(input?.v===2?{settings}:{})};
      }),
      assistance: authed.preferences.assistance.handler(({ context }) =>
        assistanceView(deps.prisma, context.actor, !!deps.mcp?.callServerTool).catch(error => {
          if (error instanceof AssistanceConflict) throw new ORPCError("FORBIDDEN");
          throw error;
        }),
      ),
      updateAssistance: authed.preferences.updateAssistance.handler(({ context, input }) => {
        const callServerTool = deps.mcp?.callServerTool?.bind(deps.mcp);
        return updateAssistance(deps.prisma, deps.jobs, context.actor, input, callServerTool ? { callServerTool } : undefined).catch(error => {
          if (error instanceof AssistanceConflict) throw new ORPCError("CONFLICT");
          throw error;
        });
      }),
      micos: authed.preferences.micos.handler(({ context }) => micoSettingsState(deps.prisma, context.actor)),
      updateMicos: authed.preferences.updateMicos.handler(({ context, input }) => updateMicoSettings(deps.prisma, context.actor, input)),
      applyBusyMode: authed.preferences.applyBusyMode.handler(({ context, input }) => applyMicoBusyMode(deps.prisma, context.actor, input.mode, (id, seq) => deps.events.notify(id, seq))),
      update: authed.preferences.update.handler(async ({ context, input }): Promise<Me> => {
        await deps.prisma.user.update({
          where: { id: context.actor.userId },
          // An avatar style from an older app is accepted and ignored: there is only one.
          data: input.timezone === undefined ? {} : { timezone: input.timezone },
        });
        if (input.timezone !== undefined) await realignBrief(context.actor.userId);
        return meDto(deps, context.actor);
      }),
      adoptTimezone: authed.preferences.adoptTimezone.handler(
        async ({ context, input }): Promise<Me> => {
          // Conditional in one statement: a concurrent explicit save always wins.
          const adopted = await deps.prisma.user.updateMany({
            where: { id: context.actor.userId, timezone: null },
            data: { timezone: input.timezone },
          });
          if (adopted.count === 1) await realignBrief(context.actor.userId);
          return meDto(deps, context.actor);
        },
      ),
    },
    // Retain wire compatibility for older clients, but app accounts have no server authority.
    deployment: {
      get: authed.deployment.get.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
      update: authed.deployment.update.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
    },
    security: {
      events: authed.security.events.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
    },
    updater: {
      status: authed.updater.status.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
      check: authed.updater.check.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
      apply: authed.updater.apply.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
    },
    approvalRules: {
      list: authed.approvalRules.list.handler(async ({ context, input }) => {
        const rows = await listApprovalRules(deps.prisma, context.actor, input?.scope);
        return rows.map(approvalRuleDto);
      }),
      set: authed.approvalRules.set.handler(async ({ context, input }) => {
        const { scope, ...rule } = input;
        try {
          return approvalRuleDto(
            await deps.prisma.$transaction((tx) => saveApprovalRule(tx, context.actor, rule, scope)),
          );
        } catch (error) {
          if (!(error instanceof ApprovalRuleConflict)) throw error;
          throw new ORPCError("CONFLICT", { message: "This tool already has a rule." });
        }
      }),
      remove: authed.approvalRules.remove.handler(async ({ context, input }) => {
        await deps.prisma.$transaction((tx) =>
          removeApprovalRule(tx, context.actor, input.id, input.scope),
        );
        return { ok: true as const };
      }),
    },
    autoReview: {
      get: authed.autoReview.get.handler(async ({ context, input }) => {
        return loadAutoReviewSettings(deps, context.actor, input?.scope);
      }),
      set: authed.autoReview.set.handler(async ({ context, input }) => {
        await deps.prisma.$transaction((tx) =>
          saveAutoReviewPreference(
            tx,
            context.actor,
            input.mode
              ? approvalPreferenceFromMode(input.mode)
              : { enabled: input.enabled, skipApprovals: input.skipApprovals },
            { enabled: deploymentAutoReviewDefault(process.env), skipApprovals: false },
            input.scope,
          ),
        );
        return loadAutoReviewSettings(deps, context.actor, input.scope);
      }),
    },
    notifications: {
      androidStatus: authed.notifications.androidStatus.handler(async () => ({ configured: deps.androidPushConfigured === true })),
      registerAndroidPush: authed.notifications.registerAndroidPush.handler(async ({ context, input }) => {
        if (!deps.androidPushConfigured) throw new ORPCError("PRECONDITION_FAILED", { message: "Native Android push is not configured on this server." });
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        if (input.expectedUserId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
        if (input.projectId !== deps.androidPushProjectId) throw new ORPCError("PRECONDITION_FAILED", { message: "This Android build uses a different Firebase project." });
        try { await deps.pushTokens.save(context.actor.userId, input.token, context.sessionId, "fcm"); }
        catch (error) { if (error instanceof PushSessionEndedError) throw new ORPCError("UNAUTHORIZED"); throw error; }
        return { ok: true as const };
      }),
      webStatus: authed.notifications.webStatus.handler(async ({ context, input }) => {
        if (!deps.webPush) throw new ORPCError("SERVICE_UNAVAILABLE");
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        return deps.webPush.status(context.actor.userId, context.sessionId, input.clientId);
      }),
      settings: authed.notifications.settings.handler(async ({ context }) => {
        if (!deps.webPush) throw new ORPCError("SERVICE_UNAVAILABLE");
        return deps.webPush.settings(context.actor.userId);
      }),
      saveSettings: authed.notifications.saveSettings.handler(async ({ context, input }) => {
        if (!deps.webPush) throw new ORPCError("SERVICE_UNAVAILABLE");
        return deps.webPush.saveSettings(context.actor.userId, input);
      }),
      webRegister: authed.notifications.webRegister.handler(async ({ context, input }) => {
        if (input.expectedUserId !== undefined && input.expectedUserId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
        if (!deps.webPush?.config) throw new ORPCError("SERVICE_UNAVAILABLE");
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        if (!normalizedWebPushEndpoint(input.subscription.endpoint)) {
          throw new ORPCError("BAD_REQUEST", { message: "Unsupported browser push endpoint" });
        }
        await deps.webPush.register(context.actor.userId, context.sessionId, input.clientId, input.subscription);
        return { ok: true as const };
      }),
      webUnregister: authed.notifications.webUnregister.handler(async ({ context, input }) => {
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        await deps.webPush?.unregister(context.actor.userId, context.sessionId, input.clientId);
        return { ok: true as const };
      }),
      webPresence: authed.notifications.webPresence.handler(async ({ context, input }) => {
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        await deps.webPush?.presence(context.actor.userId, context.sessionId, input.clientId, input.focused);
        return { ok: true as const };
      }),

      registerPush: authed.notifications.registerPush.handler(async ({ context, input }) => {
        const sessionId = context.sessionId;
        if (!sessionId) throw new ORPCError("UNAUTHORIZED");
        try {
          await deps.pushTokens.save(context.actor.userId, input.token, sessionId);
        } catch (error) {
          if (error instanceof PushSessionEndedError) throw new ORPCError("UNAUTHORIZED");
          throw error;
        }
        return { ok: true as const };
      }),
      unregisterPush: authed.notifications.unregisterPush.handler(async ({ context }) => {
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        await deps.pushTokens.endSession(context.actor.userId, context.sessionId);
        return { ok: true as const };
      }),
      // iOS Live Activities (specs/apple-live-activities/spec.md), session-bound like devices.
      registerLiveActivity: authed.notifications.registerLiveActivity.handler(async ({ context, input }) => {
        if (!deps.liveActivities?.configured) throw new ORPCError("PRECONDITION_FAILED", { message: "Live Activities are not configured on this server." });
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        try {
          await deps.liveActivities.register(context.actor.userId, context.sessionId, input);
        } catch (error) {
          if (error instanceof LiveActivitySessionEndedError) throw new ORPCError("UNAUTHORIZED");
          if (error instanceof LiveActivityForbiddenError) throw new ORPCError("NOT_FOUND");
          if (error instanceof LiveActivityUnavailableError) throw new ORPCError("PRECONDITION_FAILED", { message: "Live Activities are not available on this server yet." });
          throw error;
        }
        return { ok: true as const };
      }),
      unregisterLiveActivity: authed.notifications.unregisterLiveActivity.handler(async ({ context, input }) => {
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        await deps.liveActivities?.unregister(context.actor.userId, context.sessionId, input);
        return { ok: true as const };
      }),
    },
    voice: {
      catalog: authed.voice.catalog.handler(async () =>
        listVoiceCatalog({ allowPrivateEndpoint: deps.env?.mcpAllowPrivateEndpoint }),
      ),
      status: authed.voice.status.handler(async ({ context, input }) => {
        const cred = await findDefaultVoiceCredential(deps.prisma, context.actor, input?.scope);
        return toVoiceStatus(cred);
      }),
      credentials: authed.voice.credentials.handler(async ({ context, input }) => {
        const target = await voicePreferenceTarget(deps.prisma, context.actor, input?.scope);
        const [rows, preferences] = await Promise.all([
          deps.prisma.userVoiceCredential.findMany({
            // The live transcription key is not a voice: Settings lists it separately.
            where: { userId: context.actor.userId, provider: { notIn: [...LIVE_TRANSCRIPTION_PROVIDER_IDS] } },
            orderBy: newestVoiceCredentialOrder,
          }),
          listVoicePreferences(deps.prisma, target),
        ]);
        return Promise.all(
          rows.map(async (row) => {
            const preference = preferences.find((saved) => saved.credentialId === row.id);
            return toVoiceCredential({
              ...row,
              isDefault: preference?.isDefault ?? false,
              voiceId: preference?.voiceId ?? "",
              speechModel: preference?.speechModel ?? "",
              server: await voiceCredentialServer(deps, context.actor, row),
            });
          }),
        );
      }),
      connect: authed.voice.connect.handler(async ({ context, input }) =>
        isLiveTranscriptionProviderId(input.provider)
          ? persistLiveTranscriptionCredential(deps, context.actor, {
              provider: input.provider,
              plaintext: input.apiKey,
              signal: context.signal,
            })
          : persistVoiceCredential(deps, context.actor, {
            provider: input.provider,
            plaintext: input.apiKey,
            voiceId: input.voiceId,
            speechModel: input.speechModel,
            baseUrl: input.baseUrl,
            ttsModel: input.ttsModel,
            sttModel: input.sttModel,
            scope: input.scope,
            signal: context.signal,
          }),
      ),
      disconnect: authed.voice.disconnect.handler(async ({ context, input }) =>
        disconnectVoiceCredential(deps, context.actor, { provider: input.provider }),
      ),
      setVoice: authed.voice.setVoice.handler(async ({ context, input }) => {
        if (input.provider && isLiveTranscriptionProviderId(input.provider)) {
          throw new ORPCError("BAD_REQUEST", { message: "That connection has no voices." });
        }
        const cred = await withSerializableRetry(() =>
          deps.prisma.$transaction(
            async (tx) => {
              await lockSpaceSettings(tx, context.actor);
              const target = await voicePreferenceTarget(tx, context.actor, input.scope);
              const found = input.provider
                ? await tx.userVoiceCredential.findFirst({
                    where: { userId: context.actor.userId, provider: input.provider },
                    orderBy: newestVoiceCredentialOrder,
                  })
                : await findDefaultVoiceCredential(tx, context.actor, target.scope);
              if (!found) {
                throw new ORPCError("BAD_REQUEST", { message: "Connect a voice provider first." });
              }
              // Picking a voice also makes its provider the one speak/transcribe use.
              await selectVoicePreference(tx, target, found.id, input.voiceId);
              return { ...found, voiceId: input.voiceId, isDefault: true };
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          ),
        );
        return toVoiceStatus(cred);
      }),
      setSpeechModel: authed.voice.setSpeechModel.handler(async ({ context, input }) =>
        updateVoiceSpeechModel(deps, context.actor, input),
      ),
      voices: authed.voice.voices.handler(async ({ context, input }) => {
        if (input.provider && isLiveTranscriptionProviderId(input.provider)) {
          throw new ORPCError("BAD_REQUEST", { message: "That connection has no voices." });
        }
        // A named provider lists its voices even before the copy has a default voice.
        const row = input.provider
          ? await loadVoiceCredential(deps, context.actor, input.provider, input.scope)
          : await loadDefaultVoiceCredential(deps, context.actor, input.scope);
        if (!row) return [];
        return (await voiceProviderFor(deps, context.actor, row.cred.provider)).listVoices(
          row.apiKey,
          voiceContext(context.actor, context.signal),
        );
      }),
      prepare: authed.voice.prepare.handler(async ({ context, input }) =>
        prepareVoice(deps, context.actor, input),
      ),
    },
  };
}

function approvalRuleDto(row: {
  id: string;
  effect: string;
  matchKind: string;
  matchValue: string;
  createdAt: Date;
}): ActionApprovalRule {
  return {
    id: row.id,
    effect: row.effect as ActionApprovalRule["effect"],
    matchKind: row.matchKind as ActionApprovalRule["matchKind"],
    matchValue: row.matchValue,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadAutoReviewSettings(deps: RouterDeps, actor: Actor, scope?: SettingsScope) {
  const defaults = {
    env: process.env,
    settings: await deps.prisma.deploymentSettings.findUnique({ where: { id: "default" } }),
    deployment: deps.env.deploymentModelConfigured
      ? { provider: deps.env.defaultProvider, model: deps.env.defaultModel }
      : null,
  };
  // The account page judges the account's approval model; a Space, the one that applies there.
  // Resolve the main only for inherited reviews. Explicit checkers need no other connection.
  const requested = scope === "account" ? "account" : undefined;
  const resolveMain = () => resolveMemberMainModel(
    { prisma: deps.prisma, secretStore: deps.secrets },
    actor,
    requested,
  );
  const [role, preference] = await Promise.all([
    effectiveModelRole(deps.prisma, actor, "approval", defaults, requested, resolveMain),
    findAutoReviewPreference(deps.prisma, actor, scope),
  ]);
  const stored = {
    enabled: preference?.enabled ?? deploymentAutoReviewDefault(process.env),
    skipApprovals: preference?.skipApprovals ?? false,
  };
  const settings = { ...stored, mode: approvalModeFromPreference(stored) };
  const deploymentChecker = role.primarySource === "deployment" ? role.primary : null;
  const memberChoices = [
    ...(deploymentChecker || !role.primary ? [] : [role.primary]),
    ...role.backups,
  ];
  const environmentAvailable = isAutoReviewCheckerConfigured({ env: process.env });
  if (memberChoices.length === 0) {
    // The deployment's checker runs on its own configuration or on the member's key for it.
    const requiredUserProvider =
      environmentAvailable || deploymentChecker?.provider === "scripted"
        ? null
        : deploymentChecker?.provider;
    const credential = requiredUserProvider
      ? await deps.prisma.userModelCredential.findFirst({
          where: { userId: actor.userId, provider: requiredUserProvider },
          select: { id: true },
        })
      : null;
    return { ...settings, checkerAvailable: environmentAvailable || Boolean(credential) };
  }
  const connections = await Promise.all(
    memberChoices.map((choice) =>
      choice.credentialId
        ? findModelCredentialById(deps.prisma, actor, choice.credentialId)
        : findModelCredential(deps.prisma, actor, choice.provider, choice.modelId),
    ),
  );
  const checkerAvailable =
    connections.some(Boolean) ||
    (deploymentChecker !== null && environmentAvailable) ||
    (
      await Promise.all(
        [...new Set(memberChoices.map((choice) => choice.provider))].map((provider) =>
          hasHostedModelCredits(deps.prisma, actor, provider),
        ),
      )
    ).some(Boolean);
  return { ...settings, checkerAvailable };
}

function requireBilling(deps: RouterDeps): BillingService {
  if (!deps.billing) throw new ORPCError("NOT_FOUND", { message: "Billing is not enabled" });
  return deps.billing;
}
