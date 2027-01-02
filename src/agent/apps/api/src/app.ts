import { createHostedWebAssetStore } from "./hosted-webs/asset-store.js";
import { hostedWebAssetObjects } from "./hosted-webs/asset-objects.js";
import { eventDemoAgentKey } from "../../../../core/event-demo-agent-ticket.js";
import { EventDemoAgent, DEMO_AGENT_HEADER } from "./event-demo-agent.js";
import { hostedWebHttp } from "./hosted-webs/http.js";
import { hostedWebPersonKey } from "./hosted-webs/view-token.js";
import { artifactShareHttp } from "./artifact-shares.js";
import { modelsDevCatalog, pcAwayNoticeAt, tailnetServiceFromEnv } from "@mycellios/adapters";
import { WebPushService, webPushConfig, notificationChannels, liveActivityServiceFromEnv } from "@mycellios/adapters";
import { ORPCError, onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import type {
  AgentContextStrategy,
  AgentRuntime,
  BillingProvider,
  ConnectorProvider,
  JobPublisher,
  ManagedConnectorProvider,
  MessagingInboundEvent,
  MessagingSurface,
  NotificationProvider,
  RealtimeFanout,
  SandboxProvider,
  TransactionalEmailProvider,
} from "@mycellios/adapter-kit";
import {
  SandboxRateLimitError,
  SandboxUnavailableError,
  VoiceAccountError,
} from "@mycellios/adapter-kit";
import type {
  ComposioProvider,
  ConnectorRegistry,
  RemoteConnectorDependencies,
} from "@mycellios/adapters";
import {
  applyMessagingOutboundStatus,
  ChatSdkMessagingSurface,
  CodexCatalogCache,
  ComposioConnector,
  createAgentHomeStore,
  createArtifactStore,
  createBackgroundJobHandlers,
  createCloudAgentConnection,
  createConnectorStack,
  createJobReconciler,
  reconcileThreadDeletions,
  createMessagingContextLoader,
  createMessagingTeamChatHistory,
  createMessagingTeamChatSender,
  createModelCreditReconciler,
  createProductAnalytics,
  createRunExecutor,
  createRunSandbox,
  createRunSecretWriter,
  createSecretStore,
  createTicketChangeNotifier,
  createWebProvider,
  deploymentModelUsageLookup,
  EmailEmulator,
  ExpoPushProvider,
  AndroidFcm,
  androidFcmConfig,
  GraphileJobPublisher,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  InstalledConnectorProvider,
  IntegrationProviderSettings,
  installedMessaging,
  messagingInstallationRemoval,
  isComposioEnabled,
  isMessagingSurfaceEnabled,
  isPipedreamEnabled,
  McpConnector,
  McpOAuthBroker,
  messagingPlatformsFromEnv,
  NativeAgentRuntime,
  PiAgentRuntime,
  PiOAuthLogins,
  PipedreamConnector,
  PostgresRealtimeFanout,
  PrismaPushTokenStore,
  pipedreamConfigFromEnv,
  piSessionsRoot,
  RunJobPublisher,
  ANY_PC,
  PC_RETURN_SETTLE_MS,
  releasePcWaitingRuns,
  createPcWaitReconciler,
  reconcileCloudAgents,
  reconcileComputerUpdates,
  removePiUserSessions,
  resolveDeploymentModel,
  ScriptedAgentRuntime,
  SpaceMemoryProviderResolver,
  createPersonalMemoryResolver,
  StripeBillingProvider,
  sandboxProviderOptionsFromEnv,
  stripeBillingConfigFromEnv,
  toTeamChatInbound,
  verifyModelServesAgents,
  withSecretPersistence,
} from "@mycellios/adapters";
import {
  createAuth,
  isBlockedAuthPath,
  LEGACY_NATIVE_AUTH_ORIGIN,
  loopbackTwinOrigins,
} from "@mycellios/auth";
import type { Actor, AuthCapabilities } from "@mycellios/contracts";
import { productAppUrl, SERVER_BUILD_HEADER } from "@mycellios/contracts";
import { signupPolicyFromEnv, upcomingRoutinesWithin } from "@mycellios/core";
import { DESKTOP_UPCOMING_HORIZON_MS, DESKTOP_UPCOMING_RUN_LIMIT } from "../../../../contracts/desktop-executor.js";
import { HEADER_PREFIX, readHeader } from "@mycellios/core/legacy-env";
import type { Pool, PrismaClient } from "@mycellios/db";
import {
  assertDatabaseSchemaCurrent,
  createBoardEvents,
  createWebPresence,
  createDb,
  createPool,
  createRoutineEventPruner,
  createMicoScriptDeliveryPruner,
  createSecurityEventPruner,
  createThreadEvents,
  describeRowSecurity,
  IsolationError,
  installSecurityEventStore,
  ProviderTransactionBusyError,
  parsePositiveInteger,
  provisionMessagingIdentity,
  recordDesktopPresence,
  pushSessionExpiresAt,
  requireMembershipWithRole,
  rowSecurityWarning,
  runAsSystem,
  runAsTenant,
  securityEventRetentionDays,
  ThreadLifecycleError,
  verifyContentKeys,
} from "@mycellios/db";
import type { Logger } from "@mycellios/logging";
import {
  createServiceLogger,
  enrichLogContext,
  getLogger,
  installLogger,
  SERVICE_NAMES,
} from "@mycellios/logging";
import { type StartRequestSpan, requestLogging } from "@mycellios/logging/hono";
import { MarkdownMemoryStore } from "@mycellios/memory";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { desktopRelayKey } from "../../../packages/adapters/src/desktop-relay.js";
import { deleteAccountContent } from "./account-deletion.js";
import { mountAppAssociation, nativePasskeys } from "./app-association.js";
import { storeInboundAttachment } from "./artifacts.js";
import { createBillingService } from "./billing.js";
import { mountBillingRoutes } from "./billing-webhook.js";
import { clientBuildMiddleware, readDeployedWebBuild } from "./client-build.js";
import {
  clientIpMiddleware,
  createClientIpResolver,
  defaultTrustedProxies,
  requestClientIp,
  withClientIp,
} from "./client-ip.js";
import { cspReportRoutes } from "./csp-report.js";
import { mountDesktopRelay } from "./desktop-relay.js";
import {
  createDesktopServerEnrollmentService,
  createPrismaServerEnrollmentStore,
  extractDeviceBearer,
  mountDesktopServerEnrollment,
} from "./desktop-server-enrollment.js";
import { createPrivateModelService } from "./desktop-private-model.js";
import { hostedModelCreditObserver } from "@mycellios/adapters";
import { createBrowserXAgent } from "./browser-x-agent.js";
import { mountBrowserXRelay } from "./browser-x-relay.js";
import { mountBrowserTabsRelay } from "./browser-tabs-relay.js";
import { centinelaOwnerOrigin } from "./centinela-owner-origin.js";
import { CloudAppSessions, mountCloudAppWorker } from "./cloud-apps.js";
import { mountDirectChannel } from "./direct-channel.js";
import { directChannelEnv } from "./direct-channel-signaling.js";
import { browserTabsClient, browserTabsKey } from "../../../packages/adapters/src/browser-tabs-relay.js";
import { mountDesktopWhatsApp } from "./desktop-whatsapp.js";
import { mountDiagramScript } from "./diagram-script.js";
import { configuredEmailProvider, configuredPrivacyEmail } from "./email.js";
import type { AppEnv } from "./env.js";
import { loadEnv } from "./env.js";
import { healthRoutes } from "./health.js";
import { mountLocalComputerHost } from "./local-settings.js";
import {
  createMessagingInboundHandler,
  teamChatSenderCanWakeMessageRoutines,
  wakeMessageRoutines,
} from "./messaging-inbound.js";
import { createMessagingThreadControl } from "./messaging-thread-control.js";
import { createMessagingReceipts } from "./messaging-receipts.js";
import { mountMessagingWebhookRoutes } from "./messaging-webhook.js";
import { monitoringRoutes } from "./monitoring.js";
import { publicAuthRequest } from "./public-auth-request.js";
import { mountApiRequestBodyLimits } from "./request-body-limit.js";
import { createRouter, type RouterDeps } from "./router.js";
import { mountScreenTarget } from "./screen-proxy.js";
import { createAuthResponseAudit } from "./security-audit.js";
import { isDeferredReservationLost, TeamChatBridge } from "./team-chat-bridge.js";
import { ModelTeamChatEngagementJudge } from "./team-chat-judge.js";
import {
  PendingTeamChatInbound,
  prefersTeamChatSurface,
  settleWithTimeout,
  TEAM_CHAT_STARTUP_SHUTDOWN_MS,
  TeamChatStartupRetries,
} from "./team-chat-startup.js";
import { mountVoiceHttpRoutes, voiceAccountErrorStatus } from "./voice.js";
import { mountRealtimeCallRoutes } from "./voice-realtime.js";
import { mountQwenCalls } from "./voice-qwen.js";
import { mountDive } from "./dive.js";
import { mountLiveTranscriptionRoutes } from "./voice-live-transcription.js";
import { mountWebhookHttpRoutes } from "./webhook.js";
import { mountMicoRoutinesHttp } from "./mico-routines-http.js";
import { mountMicoScriptsHttp } from "./mico-scripts-http.js";
import { mountWorkflowWebhooks } from "./workflow-webhooks.js";
import { receiveSlackWorkflowMention } from "./workflow-slack.js";

/**
 * Default API PostgreSQL pool size when DB_POOL_MAX is unset. Every Desktop relay
 * poll and result authenticates against the database, so 8 connections queued
 * those requests for tens of seconds on a busy host and cut running Desktop work.
 */
const API_DB_POOL_MAX_DEFAULT = 16;

/**
 * Origins for the Expo web dev server. Native clients send the app scheme.
 * Keep arbitrary Expo hosts out of the origin allowlist.
 */
export const MOBILE_AUTH_ORIGINS = [
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:19006",
  "http://127.0.0.1:19006",
];

export interface AppHandles {
  app: Hono;
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  composio?: ComposioProvider;
  connectors: ConnectorRegistry;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications: NotificationProvider;
  executor: ReturnType<typeof createRunExecutor>;
  runtime: AgentRuntime;
  awaitIdle?: () => Promise<void>;
  backgroundFailures?: () => Array<{ name: string; count: number }>;
  /**
   * Ends the PC and browser relays: each open stream gets its "relay restarted" frame.
   * Call it before closing the HTTP server, whose sockets are destroyed after a short
   * grace period. stop() calls it again, which is harmless.
   */
  closeRelays: () => void;
  stop: () => Promise<void>;
}

// Startup and everything it schedules (pollers, team chat, the in-memory job
// queue, retries) runs across tenants. Requests start without a context and get
// one per route: tenant for signed-in procedures, system for auth and webhooks.
export function createApp(overrides: CreateAppOverrides = {}): Promise<AppHandles> {
  return runAsSystem("api startup and background work", () => buildApp(overrides));
}

// Desktop runs scheduled jobs in the API process. A wake-up and the later
// verification of the same change must use the same owner-bound MCP connector.
export function createApiJobRuntime(
  mcp: McpConnector,
  runs: Omit<Parameters<typeof createRunExecutor>[0], "mcp">,
  handlers: Omit<Parameters<typeof createBackgroundJobHandlers>[0], "executor" | "mcp">,
) {
  const executor = createRunExecutor({ ...runs, mcp });
  const jobHandlers = createBackgroundJobHandlers({ ...handlers, executor, mcp });
  return { executor, jobHandlers };
}

type CreateAppOverrides = Partial<AppEnv> & {
  developmentDive?: Partial<Record<"MYCELLIOS_DIVE_USER_ID" | "MYCELLIOS_DIVE_API_KEY", string>>;
  prisma?: PrismaClient;
  realtime?: RealtimeFanout;
  sandbox?: SandboxProvider;
  composio?: ComposioProvider;
  /** Test-only connector providers registered beside the configured ones. */
  connectors?: ConnectorProvider[];
  pipedream?: ManagedConnectorProvider;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications?: NotificationProvider;
  billing?: BillingProvider;
  remoteConnectors?: RemoteConnectorDependencies;
  modelConnectionFetch?: typeof fetch;
  logger?: Logger;
  startRequestSpan?: StartRequestSpan | undefined;
  runtime?: AgentRuntime;
  contextStrategy?: AgentContextStrategy;
};

async function buildApp(overrides: CreateAppOverrides): Promise<AppHandles> {
  const {
    prisma: prismaOverride,
    realtime: realtimeOverride,
    sandbox: sandboxOverride,
    composio: composioOverride,
    connectors: connectorOverrides = [],
    pipedream: pipedreamOverride,
    messaging: messagingOverride,
    email: emailOverride,
    notifications: notificationsOverride,
    billing: billingOverride,
    remoteConnectors,
    modelConnectionFetch,
    logger: loggerOverride,
    runtime: runtimeOverride,
    contextStrategy,
    developmentDive,
    ...envOverrides
  } = overrides;
  const env = { ...loadEnv(process.env), ...envOverrides };
  const logger = loggerOverride ?? createServiceLogger({ service: SERVICE_NAMES.api });
  installLogger(logger);
  const created = prismaOverride
    ? { prisma: prismaOverride, pool: undefined }
    : createDb(env.databaseUrl, {
        poolMax: parsePositiveInteger(process.env.DB_POOL_MAX, API_DB_POOL_MAX_DEFAULT),
        applicationName: "rakazo-api",
        encryptContent: env.contentEncryption,
      });
  let { prisma } = created;
  // Built before anything listens, so a bad TRUSTED_PROXIES entry stops startup.
  const clientIp = createClientIpResolver({
    // Unset trusts the proxies a stack is built with: on loopback or on the API's own networks.
    // Trusting none would make the web proxy every client, one sign-in rate-limit bucket for all.
    trustedProxies: env.trustedProxies.length > 0 ? env.trustedProxies : defaultTrustedProxies(),
    header: env.clientIpHeader,
  });
  // Before anything listens: a release whose migrations were not applied must
  // fail its health check and roll back instead of answering with 500s.
  if (created.pool) await assertDatabaseSchemaCurrent(prisma);
  const rowSecurity = rowSecurityWarning(await describeRowSecurity(prisma));
  if (rowSecurity) logger.warn(rowSecurity);
  const realtime =
    realtimeOverride ??
    (created.pool
      ? new PostgresRealtimeFanout({
          connectionString: env.realtimeDatabaseUrl,
          publisher: created.pool,
        })
      : new InMemoryRealtimeFanout());
  const secrets = createSecretStore(env.encryptionKey, process.env, realtime);
  const demoAgentKey = eventDemoAgentKey();
  const demoAgent = demoAgentKey ? new EventDemoAgent(prisma, secrets, demoAgentKey,
    new URL(env.webOrigin).origin, new URL(env.authUrl).pathname.replace(/\/api\/auth\/?$/, "")) : undefined;
  await secrets.start();
  if (secrets.describe().capabilities.degraded)
    logger.warn("Secret storage degraded; encrypted credentials remain available");
  prisma = withSecretPersistence(prisma, secrets);
  installSecurityEventStore(prisma);
  const unreadableMasterKeys = await verifyContentKeys(prisma);
  if (unreadableMasterKeys.length)
    logger.error("Stored space keys need master keys that are not configured", undefined, {
      masterKeyIds: unreadableMasterKeys,
    });
  const analytics = createProductAnalytics();
  const events = createThreadEvents(prisma, realtime, {
    analytics,
    runSecretWriter: createRunSecretWriter(secrets),
  });
  const ticketBoardEnabled = env.ticketBoardEnabled;
  const boardEvents = createBoardEvents(realtime);
  const webPresence = createWebPresence(realtime);
  const environmentSignupPolicy = signupPolicyFromEnv(env);
  // Mirror the env policy for the previous release during a rolling deploy.
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      signupsEnabled: environmentSignupPolicy.enabled,
      signupAllowlist: environmentSignupPolicy.allowlist.join(","),
      signupPolicyInitialized: true,
    },
    update: {
      signupsEnabled: environmentSignupPolicy.enabled,
      signupAllowlist: environmentSignupPolicy.allowlist.join(","),
      signupPolicyInitialized: true,
    },
  });

  const jobKind = env.wakeupDriver;
  const inMemoryJobs = jobKind === "memory" ? new InMemoryJobQueue() : undefined;
  // prismaOverride skips createDb, so there is no shared pool. The previous
  // GraphileJobPublisher(databaseUrl) path opened its own connections; keep a
  // bounded pool for that override path instead of passing undefined.
  let ownedJobPool: Pool | undefined;
  if (!inMemoryJobs && !created.pool) {
    ownedJobPool = createPool(env.databaseUrl, {
      poolMax: parsePositiveInteger(process.env.DB_POOL_MAX, API_DB_POOL_MAX_DEFAULT),
      applicationName: "rakazo-api-jobs",
    });
  }
  const jobPool = created.pool ?? ownedJobPool;
  const jobs = inMemoryJobs
    ? inMemoryJobs
    : new RunJobPublisher(
        prisma,
        realtime,
        new GraphileJobPublisher(
          jobPool ??
            (() => {
              throw new Error("Graphile job publisher requires a PostgreSQL pool");
            })(),
          prisma,
        ),
      );
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    ticketBoardEnabled,
  });
  const sandbox: SandboxProvider =
    sandboxOverride ??
    createRunSandbox(env.sandboxProvider, {
      ...sandboxProviderOptionsFromEnv(),
      supervisorUrl: env.sandboxSupervisorUrl,
      supervisorToken: env.sandboxSupervisorToken,
      e2bApiKey: env.e2bApiKey,
      daytonaApiKey: env.daytonaApiKey,
      daytonaApiUrl: env.daytonaApiUrl,
      daytonaTarget: env.daytonaTarget,
      boatApiKey: env.boatApiKey,
      boatApiUrl: env.boatApiUrl,
      dataDir: env.dataDir,
      prisma,
      desktopRelay:
        process.env.MYCELLIOS_DESKTOP_RELAY_ENABLED === "true"
          ? {
              url: `${(process.env.DESKTOP_RELAY_API_URL ?? env.apiUrl).replace(/\/$/, "")}/api/desktop-relay/internal`,
              key: desktopRelayKey(env.screenProxySecret),
            }
          : undefined,
    });
  const tailnets = tailnetServiceFromEnv(prisma);
  const mcpOAuth = new McpOAuthBroker(
    prisma,
    secrets,
    remoteConnectors,
    env.mcpAllowPrivateEndpoint,
    tailnets,
  );
  const memoryProviders = new SpaceMemoryProviderResolver(prisma, secrets);
  const oauthLogins = new PiOAuthLogins(undefined, { prisma, secrets });
  const home = createAgentHomeStore(env.dataDir, prisma);
  const artifacts = createArtifactStore(env.dataDir, prisma);
  const hostedWebAssetStore = createHostedWebAssetStore(env.dataDir, prisma, process.env);
  const memory = new MarkdownMemoryStore(prisma);
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      stdioEnabled: env.mcpStdioEnabled,
      allowedCommands: env.mcpStdioAllowedCommands,
      ...env.mcpStdio,
      network: remoteConnectors,
      tailnets,
      events,
      allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    },
    mcpOAuth,
  );
  const pipedreamConfig = pipedreamConfigFromEnv(env);
  const pipedream =
    pipedreamOverride ??
    (isPipedreamEnabled(pipedreamConfig) ? new PipedreamConnector(pipedreamConfig) : undefined);
  // This process registers the inbound sink (messaging.onInbound below),
  // so it's the one that must hold Telegram's live getUpdates connection —
  // see messagingPlatformsFromEnv's docstring for why a second poller
  // elsewhere (e.g. the worker) would actively break this.
  const messagingPlatforms = messagingPlatformsFromEnv(env, { pollInboundMessages: true }).filter(
    (platform) => platform.provider !== "slack" || !env.slackClientId,
  );
  const legacyMessaging =
    messagingOverride ??
    (isMessagingSurfaceEnabled(messagingPlatforms, {
      deploymentModelConfigured: env.deploymentModelConfigured,
      openSignup: env.messagingOpenSignup,
    })
      ? new ChatSdkMessagingSurface(messagingPlatforms)
      : undefined);
  const {
    messaging,
    installations: messagingInstallations,
    discordInstallations,
    whatsappAgentInstallations,
    whatsappAgentPollers,
  } = messagingOverride
    ? {
        messaging: messagingOverride,
        installations: undefined,
        discordInstallations: undefined,
        whatsappAgentInstallations: undefined,
        whatsappAgentPollers: undefined,
      }
    : // This process holds the inbound sink, so it holds owners' Discord gateways and
      // WhatsApp agent polling too.
      installedMessaging(prisma, secrets, env, legacyMessaging, jobs, {
        discordGateway: true,
        whatsappAgentPolling: true,
      });
  const installationRemoval = messagingInstallationRemoval(
    messagingInstallations,
    discordInstallations,
    whatsappAgentInstallations,
  );
  const privacyEmail = configuredPrivacyEmail(env);
  const configuredEmail = emailOverride ?? configuredEmailProvider(env);
  const localEmailEmulator =
    !configuredEmail && env.emailEmulator
      ? new EmailEmulator((message) => {
          getLogger().info("email emulator captured message", {
            "email.subject": message.subject,
          });
        })
      : undefined;
  if (localEmailEmulator && !isLoopbackHost(env.apiHost)) {
    throw new Error("EMAIL_EMULATOR requires API_HOST to be a loopback host");
  }
  const email: TransactionalEmailProvider | undefined = configuredEmail ?? localEmailEmulator;
  const stripeBilling = stripeBillingConfigFromEnv(env);
  const billingProvider: BillingProvider | undefined =
    billingOverride ?? (stripeBilling ? new StripeBillingProvider(stripeBilling) : undefined);
  const billing = billingProvider
    ? createBillingService({
        prisma,
        provider: billingProvider,
        webOrigin: env.webOrigin,
        managedModelsAvailable: resolveDeploymentModel().configured,
      })
    : undefined;
  const modelCreditsEnabled = billing?.modelCreditsEnabled ?? false;
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      modelCreditsEnabled,
    },
    update: { modelCreditsEnabled },
  });
  const installed = new InstalledConnectorProvider(
    prisma,
    secrets,
    remoteConnectors,
    env.mcpAllowPrivateEndpoint,
  );
  const integrationSettings = new IntegrationProviderSettings(
    prisma,
    secrets,
    env.encryptionKey,
    {
      composio:
        composioOverride ??
        (isComposioEnabled(env.composioApiKey)
          ? new ComposioConnector({ apiKey: env.composioApiKey })
          : undefined),
      pipedream,
    },
    undefined,
    // Off by default: the deployment's own Composio account no longer serves people (see shared-composio.ts).
    { sharedComposioEnabled: env.sharedComposioEnabled },
  );
  const stack = createConnectorStack(composioOverride, [
    installed,
    ...integrationSettings
      .providers()
      .filter((provider) => !composioOverride || provider.describe().id !== "composio"),
    mcp,
    ...connectorOverrides,
  ]);
  integrationSettings.warmDirectories();
  const runtime =
    runtimeOverride ??
    (env.agentRuntime === "scripted"
      ? new ScriptedAgentRuntime()
      : new NativeAgentRuntime({
          dataDir: env.dataDir,
          fallback: new PiAgentRuntime({
            sessionRoot: env.piSessionRecording ? piSessionsRoot(env.dataDir) : undefined,
          }),
        }));
  const pushTokens = new PrismaPushTokenStore(prisma, env.encryptionKey);
  const androidCredentials = androidFcmConfig(process.env);
  const androidPush = androidCredentials ? new AndroidFcm(androidCredentials) : undefined;
  const nativeNotifications =
    notificationsOverride ??
    new ExpoPushProvider(pushTokens, {
      androidPush,
      sessionExpiresAt: (sessionId) => pushSessionExpiresAt(prisma, sessionId),
      jobs,
      accessToken: env.expoAccessToken,
    });
  const webPush = new WebPushService(prisma, env.encryptionKey, jobs, webPushConfig(process.env));
  const notifications = notificationsOverride ?? notificationChannels(nativeNotifications, webPush);
  // iOS Live Activities; undefined unless MYCELLIOS_APPLE_COMPANIONS=1 (specs/apple-live-activities).
  const liveActivities = liveActivityServiceFromEnv(prisma, env.encryptionKey, process.env);
  if (env.qaAccountIssue)
    getLogger().warn("Release QA sign-in stays closed", { reason: env.qaAccountIssue });
  const auth = createAuth(prisma, {
    sessionDurationSeconds: env.authSessionDurationSeconds,
    qaAccount: env.qaAccount,
    onQaSignInRejected: (reason) => getLogger().warn("Release QA sign-in rejected", { reason }),
    analytics,
    passwordAuth: env.passwordAuth,
    breachedPasswordCheck: env.breachedPasswordCheck,
    rateLimit: env.authRateLimit,
    oidc: env.oidc,
    devPairing: env.devPairing,
    secret: env.authSecret,
    baseURL: env.authUrl,
    webOrigin: env.webOrigin,
    signupsEnabled: env.signupsEnabled,
    signupAllowlist: env.signupAllowlist,
    email,
    privacyContact: env.privacyContact,
    privacyEmail,
    logger: {
      level: "error",
      log: (_level, _message, ...args) =>
        getLogger().error(
          "auth.request.failed",
          args.find((arg) => arg instanceof Error),
        ),
    },
    onEmailError: (error) => getLogger().error("transactional email delivery failed", error),
    extraOrigins: MOBILE_AUTH_ORIGINS,
    androidAppCertFingerprints: env.passkeyAndroidCertFingerprints,
    beforeDeleteUser: async (userId) => {
      // First, so a provider failure aborts deletion before anything is destroyed.
      await billing?.cancelForDeletedUser(userId);
      await deleteAccountContent(
        {
          prisma,
          sandbox,
          home,
          jobs,
          artifacts,
          dataDir: env.dataDir,
          messagingInstallations: installationRemoval,
        },
        userId,
      );
      await removePiUserSessions(env.dataDir, userId);
      await pushTokens
        .remove(userId)
        .catch((error) => getLogger().error("push token removal failed", error));
    },
    // The session change already happened, so a registration cleanup failure must not fail sign-out.
    afterDeleteSession: async (session) => {
      if (webPush.config) await webPush.endSession(session.userId, session.id).catch(() => getLogger().warn('Web Push session cleanup pending'));
      await liveActivities?.endSession(session.userId, session.id).catch(() => getLogger().warn("Live Activity session cleanup pending"));
      await pushTokens
        .endSession(session.userId, session.id)
        .catch((error) => getLogger().error("push token removal failed", error));
    },
    afterReplaceSession: async (previous, session) => {
      if (webPush.config) await webPush.endSession(session.userId, previous.id, session.id).catch(() => getLogger().warn("Web Push session cleanup pending"));
      await liveActivities?.endSession(session.userId, previous.id, session.id).catch(() => getLogger().warn("Live Activity session cleanup pending"));
      await pushTokens
        .endSession(session.userId, previous.id, session.id)
        .catch((error) => getLogger().error("push token session update failed", error));
    },
  });
  const oauthTokenUpgrade = auth
    .encryptStoredOAuthTokens()
    .catch((error) => getLogger().error("oauth token encryption upgrade failed", error));
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection({
    CLOUD_AGENT_PROVIDER: env.cloudAgentProvider,
    CURSOR_API_KEY: env.cursorApiKey,
    CLOUD_AGENT_SPACE_ID: env.cloudAgentSpaceId,
  });
  const shutdown = new AbortController();
  // One cache serves models.list, selection validation, and run-time model
  // resolution alike, so a list call warms the run path in this process.
  const codexCatalog = new CodexCatalogCache();
  // models.dev describes models newer than the bundled Pi list; warm it in the background.
  void modelsDevCatalog.read(0);
  const desktopRelayEnabled = process.env.MYCELLIOS_DESKTOP_RELAY_ENABLED === "true";
  const cloudApps = desktopRelayEnabled ? new CloudAppSessions({ prisma, events, sandbox, jobs }) : undefined;
  const { executor, jobHandlers } = createApiJobRuntime(mcp, {
    cloudApps: cloudApps?.request,
    // In-process runs (self-host) reach this API's own tab-sharing route.
    chromeTabs: process.env.MYCELLIOS_BROWSER_TABS_ENABLED !== "false"
      ? browserTabsClient(
          `${(process.env.DESKTOP_RELAY_API_URL ?? env.apiUrl).replace(/\/$/, "")}/api/browser-tabs/internal`,
          browserTabsKey(env.screenProxySecret),
        )
      : undefined,
    webPresence,
    billingEnabled: modelCreditsEnabled,
    maxUploadSizeBytes: env.maxUploadSizeBytes,
    contextStrategy,
    prisma,
    runtime,
    codexCatalog,
    sandbox,
    memory,
    memoryProviders,
    personalMemory: createPersonalMemoryResolver(prisma, mcp),
    home,
    artifacts,
    connector: stack.connector,
    connectors: stack.connector,
    listConnectedPluginSlugs: async (userId) => {
      const provider = await integrationSettings.resolve("composio");
      if (!provider) return [];
      return provider.listConnectedExternalIds({
        userId,
        spaceId: "",
        operationId: "connections.sync",
        traceId: "connections.sync",
        signal: AbortSignal.timeout(15_000),
      });
    },
    secrets: [
      env.deploymentModelKey ?? "",
      env.composioApiKey ?? "",
      env.cursorApiKey ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    secretStore: secrets,
    secretHttp: remoteConnectors,
    mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    dataDir: env.dataDir,
    notifications,
    liveActivities,
    jobs,
    events,
    onTicketChange: ticketChanges,
    ticketBoardEnabled,
    phoneCallsEnabled: env.phoneCallsEnabled,
    phoneCallRingSeconds: env.phoneCallRingSeconds,
    phoneCallCooldownMinutes: env.phoneCallCooldownMinutes,
    messaging: messaging ? createMessagingContextLoader(prisma) : undefined,
    web: createWebProvider(),
    cloudAgent,
    shutdownSignal: shutdown.signal,
  }, {
    prisma,
    sandbox,
    home,
    artifacts,
    jobs,
    events,
    workerId: "api",
    runtime,
    followUpNotifications: notifications,
    notifications: nativeNotifications instanceof ExpoPushProvider ? nativeNotifications : undefined,
    webPush,
    secretStore: secrets,
    memoryProviders,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    messaging,
    cloudAgent,
    dataDir: env.dataDir,
  });
  if (inMemoryJobs) {
    webPush.start();
    liveActivities?.start();
    await inMemoryJobs.start(jobHandlers);
  }
  const reconciler = inMemoryJobs
    ? createJobReconciler({
        prisma,
        jobs,
        workflowVideo: { artifacts, secretStore: secrets, maxUploadSizeBytes: env.maxUploadSizeBytes },
        events,
        notifications,
        reconcileModelCredits: createModelCreditReconciler({
          prisma,
          lookup: deploymentModelUsageLookup(),
        }),
        reconcileCloudAgents: () => reconcileCloudAgents({ prisma, jobs, cloudAgent }),
        reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs }),
        reconcileSecurityEventRetention: createSecurityEventPruner(
          prisma,
          securityEventRetentionDays(),
        ),
        reconcileRoutineEventRetention: createRoutineEventPruner(prisma),
        reconcileMicoScriptDeliveryRetention: createMicoScriptDeliveryPruner(prisma),
        reconcileThreadDeletions: () =>
          reconcileThreadDeletions({ prisma, artifacts, dataDir: env.dataDir }),
        reconcilePcWaitingRuns: createPcWaitReconciler({ prisma, jobs, sandbox, events }),
      })
    : undefined;
  reconciler?.start();

  // Filled once the desktop relay mounts; the router only needs a live probe.
  let desktopHostProbe: ((scope: { userId: string; spaceId: string }) => boolean) | undefined;
  let pairedAntseedDevices: ReturnType<typeof mountDesktopRelay>["pairedAntseedDevices"] | undefined;
  let pairedAntseedRequest: ReturnType<typeof mountDesktopRelay>["pairedAntseedRequest"] | undefined;
  let desktopHomes: ReturnType<typeof mountDesktopRelay>["homes"] | undefined;
  const serverEnrollment = createDesktopServerEnrollmentService({
    enabled: desktopRelayEnabled,
    webOrigin: env.webOrigin,
    store: createPrismaServerEnrollmentStore(prisma),
  });

  const routerDeps: RouterDeps = {
    sideQuestions: {
      runtime,
      resolveModel: executor.resolveModel,
      resolveCompletedPromptModel: executor.resolveCompletedPromptModel,
    },
    hostedWebModel: { runtime, apiKey: env.deploymentModelKey },
    analytics,
    cloudAgent,
    codexCatalog,
    prisma,
    pushTokens,
    androidPushConfigured: Boolean(androidPush),
    androidPushProjectId: androidCredentials?.projectId,
    webPush,
    liveActivities,
    cloudApps,
    desktopAgentAvailable: (scope) => desktopHostProbe?.(scope) ?? false,
    pairedAntseedDevices: (scope) => pairedAntseedDevices?.(scope) ?? [],
    pairedAntseedRequest: (...args) => {
      if (!pairedAntseedRequest) throw new Error("Desktop relay is unavailable.");
      return pairedAntseedRequest(...args);
    },
    desktopHomes: {
      list: (...args) => desktopHomes ? desktopHomes.list(...args) : Promise.resolve({ home: null, bound: null, devices: [] }),
      move: (...args) => {
        if (!desktopHomes) throw new Error("Desktop relay is unavailable.");
        return desktopHomes.move(...args);
      },
      alerts: (...args) => desktopHomes ? desktopHomes.alerts(...args) : Promise.resolve({ blocked: [], online: [] }),
      devices: (...args) => desktopHomes ? desktopHomes.devices(...args) : Promise.resolve({ devices: [] }),
      revokeDevice: (...args) => desktopHomes ? desktopHomes.revokeDevice(...args) : Promise.resolve({ ok: true as const, revoked: false }),
    },
    desktopServerEnrollment: serverEnrollment,
    events,
    ticketChanges,
    boardEvents,
    webPresence,
    auth,
    jobs,
    sandbox,
    memory,
    memoryProviders,
    home,
    secrets,
    oauthLogins,
    integrationSettings,
    sharedComposioEnabled: env.sharedComposioEnabled,
    mcpOAuth,
    tailnets,
    mcp,
    composio: stack.composio,
    connectors: stack.connector,
    remoteConnectors,
    modelConnectionFetch,
    // The scripted runtime never calls a provider, so neither does its connect.
    modelConnectionCheck: env.agentRuntime === "pi" ? verifyModelServesAgents : undefined,
    hostedWebAssetStore,
    artifacts,
    dataDir: env.dataDir,
    billing,
    email,
    messagingInstallations,
    discordInstallations,
    whatsappAgentInstallations,
    whatsappAgentPollers,
    messaging: {
      enabled: Boolean(messaging),
      // People's own bots have no deployment line to link to; their section links them instead.
      providers:
        messaging
          ?.platforms()
          .filter((platform) => !platform.installedOnly)
          .map((platform) => platform.provider) ?? [],
      addresses: Object.fromEntries(
        (messaging?.platforms() ?? []).flatMap((platform) =>
          platform.address ? [[platform.provider, platform.address]] : [],
        ),
      ),
      openSignup: env.messagingOpenSignup,
    },
    env: {
      apiUrl: env.apiUrl,
      mycelliosSso: env.mycelliosSso,
      mycelliosIdentityIssuer: env.mycelliosSso ? env.oidc?.issuer : undefined,
      defaultModelMaxTokens: env.defaultModelMaxTokens,
      defaultModelContextWindow: env.defaultModelContextWindow,
      phoneCallsEnabled: env.phoneCallsEnabled,
      phoneCallRingSeconds: env.phoneCallRingSeconds,
      ticketBoardEnabled,
      spaceMembers: env.spaceMembers,
      micoScriptsEnabled: env.micoScriptsEnabled,
      micoRoutineApiEnabled: env.micoRoutineApiEnabled,
      agentRuntime: env.agentRuntime,
      defaultProvider: env.defaultProvider,
      defaultModel: env.defaultModel,
      teamChatJudgeProvider: env.teamChatJudgeProvider,
      teamChatJudgeModel: env.teamChatJudgeModel,
      deploymentModelConfigured: env.deploymentModelConfigured,
      deploymentModelHostCredentials: env.deploymentModelHostCredentials,
      webOrigin: env.webOrigin,
      privacyPolicyUrl: env.privacyPolicyUrl,
      screenProxySecret: env.screenProxySecret,
      hostedWebPersonSecret: hostedWebPersonKey(env.encryptionKey),
      sandboxProvider: env.sandboxProvider,
      gitSha: env.gitSha,
      integrationsCatalogUrl: env.integrationsCatalogUrl,
      mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
      desktopHostChoiceEnabled:
        Boolean(env.desktopStackToken) &&
        (env.sandboxProvider === "docker" ||
          Boolean(process.env.SANDBOX_HOST_URL && process.env.SANDBOX_HOST_TOKEN)),
      mcpStdioEnabled: env.mcpStdioEnabled,
      mcpStdioAllowedCommands: env.mcpStdioAllowedCommands,
      liveTranscription: env.liveTranscription,
    },
  };
  const router = createRouter(routerDeps);
  const rpc = new RPCHandler(router, {
    clientInterceptors: [onError((error, { path }) => handleRpcError(error, path))],
  });
  const app = new Hono();
  app.use("*", requestLogging(logger, overrides.startRequestSpan));
  app.use("*", clientIpMiddleware(clientIp, env.clientIpHeader));
  app.route("/", hostedWebHttp(
    prisma,
    env.screenProxySecret,
    requestClientIp,
    hostedWebAssetObjects(hostedWebAssetStore ?? artifacts, { fileBytes: env.maxUploadSizeBytes }, process.env),
  ));
  // Owner-shared artifacts: sessionless, sandboxed, before CORS and auth like published webs.
  app.route("/", artifactShareHttp(prisma, artifacts));
  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return new URL(env.webOrigin).origin;
        return isTrustedOrigin(origin, env) ? origin : "";
      },
      credentials: true,
      exposeHeaders: [SERVER_BUILD_HEADER, `${HEADER_PREFIX}build`],
    }),
  );
  // Session and account replies must never be stored by a client or an HTTP cache.
  for (const path of ["/api/auth/*", "/rpc/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.header("cache-control", "no-store");
    });
  }
  app.get("/api/auth/capabilities", (c) => {
    return c.json({
      mycelliosAccount: Boolean(env.mycelliosSso && env.oidc),
      sso: env.oidc
        ? { name: env.oidc.name, availability: auth.ssoAvailability() ?? "checking" }
        : null,
      passwordAuth: env.passwordAuth !== false,
      passwordReset: env.passwordAuth !== false && Boolean(email),
      resetUrl:
        env.passwordAuth !== false && email
          ? productAppUrl(env.webOrigin, "/reset-password")
          : null,
      emailCode: auth.emailCodeSignIn,
      billing: Boolean(billing),
      passkeyRpId: auth.passkeyRpId,
      nativePasskeys: nativePasskeys(env, auth.passkeyRpId),
      desktopMinimumVersion: env.desktopMinimumVersion ?? null,
    } satisfies AuthCapabilities);
  });
  mountAppAssociation(app, env);
  if (localEmailEmulator && env.nodeEnv === "development") {
    app.get(
      "/api/dev/emails",
      () =>
        new Response(JSON.stringify(localEmailEmulator.sent), {
          headers: { "cache-control": "no-store", "content-type": "application/json" },
        }),
    );
  }
  app.route(
    "/",
    monitoringRoutes(
      env.browserMonitoring,
      fetch,
      async (request) => (await auth.api.getSession({ headers: request.headers }))?.user.id,
    ),
  );
  app.route("/", cspReportRoutes(requestClientIp));
  if (env.centinelaOwnerKey) app.route("/", centinelaOwnerOrigin({
    prisma, auth: auth.api, webOrigin: env.webOrigin, key: env.centinelaOwnerKey,
  }));
  mountApiRequestBodyLimits(app, env.maxUploadSizeBytes);
  mountScreenTarget(app, prisma, env.screenProxySecret);
  mountDiagramScript(app);
  const auditAuthResponse = createAuthResponseAudit();
  // Account and session tables, signup bootstrap and account deletion span tenants;
  // webhooks authenticate a bot or provider, then resolve the tenant from it.
  for (const [path, reason] of [
    ["/api/auth/*", "authentication"],
    ["/api/v1/bots/*", "bot webhook"],
    ["/api/v1/routines/*", "signed routine event"],
    ["/api/v1/messaging/*", "messaging webhook"],
    ["/api/v1/phone/*", "messaging webhook"],
  ] as const) {
    app.use(path, (_c, next) => runAsSystem(reason, next));
  }
  app.post("/api/demo/enter", async c => {
    if (!demoAgent) return c.json({ error: { code: "demo_agent_unavailable" } }, 503);
    try {
      const { cookie, ...result } = await demoAgent.enter(c.req.raw);
      return c.json(result, 200, { "set-cookie": cookie, "cache-control": "private, no-store" });
    } catch { return c.json({ error: { code: "demo_agent_access_required" } }, 403); }
  });
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname.replace("/api/auth", "");
    if (c.req.raw.headers.has(DEMO_AGENT_HEADER)) return demoAgent ? demoAgent.auth(c.req.raw, path) : c.json(null, 401);
    if (isBlockedAuthPath(path)) {
      return c.json({ error: "Not available in version 1" }, 404);
    }
    const ip = requestClientIp(c);
    const response = await auth.handler(
      withClientIp(emptyAuthBodyAsJson(publicAuthRequest(c.req.raw, env.authUrl)), ip),
    );
    await auditAuthResponse(path, ip, response);
    return response;
  });
  mountLocalComputerHost(app, {
    token: env.desktopStackToken,
    sandboxProvider: env.sandboxProvider,
    hostComputerAvailable: Boolean(process.env.SANDBOX_HOST_URL && process.env.SANDBOX_HOST_TOKEN),
    prisma,
  });
  /**
   * The signed-in actor in the requested Space, and its role there. A Space someone else owns
   * admits its people only while the deployment enables Space members, and then only to the
   * procedures `assertSpaceRoleAllows` lets through (specs/space-members).
   */
  const rpcSession = async (request: Request) => {
    // The bearer plugin turns a signed `Authorization: Bearer` into the session cookie.
    const session = request.headers.has(DEMO_AGENT_HEADER)
      ? await demoAgent?.session(request) : await auth.api.getSession({ headers: request.headers });
    if (!session?.user) return null;
    const membership = await actorFromMembership(
      requireMembershipWithRole(prisma, session.user.id, readHeader((name) => request.headers.get(name), "space-id") ?? null),
    );
    if (!membership || (membership.spaceRole !== "owner" && !env.spaceMembers)) return null;
    return { actor: membership.actor, spaceRole: membership.spaceRole, sessionId: session.session.id };
  };
  /** Every route outside RPC acts in a Space the actor owns: they have no shared-Space mode. */
  const requestSession = async (request: Request) => {
    const session = await rpcSession(request);
    return session?.spaceRole === "owner" ? { actor: session.actor, sessionId: session.sessionId } : null;
  };
  const sessionActor = async (request: Request) => (await requestSession(request))?.actor ?? null;
  const ownsActiveBot = (actor: { userId: string; spaceId: string }, botId: string) =>
    runAsTenant(actor, async () =>
      Boolean(
        await prisma.bot.findFirst({
          where: { id: botId, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
          select: { id: true },
        }),
      ),
    );
  mountDesktopServerEnrollment(app, {
    enabled: desktopRelayEnabled,
    service: serverEnrollment,
    clientIp: requestClientIp,
  });
  const relayAuthenticate = async (request: Request) => {
    // A device credential is never mixed with cookie auth: an invalid, revoked or wrong-Space
    // credential fails closed instead of falling back to a browser session on the same request.
    if (extractDeviceBearer(request)) {
      const device = await serverEnrollment.authenticateDeviceRequest(request);
      if (!device) return null;
      const membership = await actorFromMembership(
        requireMembershipWithRole(
          prisma,
          device.userId,
          readHeader((name) => request.headers.get(name), "space-id") ?? null,
        ),
      );
      if (!membership || membership.spaceRole !== "owner") return null;
      return {
        actor: membership.actor,
        sessionId: `device-cred:${device.credentialId}`,
        deviceKey: device.deviceKey,
        credentialId: device.credentialId,
      };
    }
    return requestSession(request);
  };
  const stopDesktopRelay = mountDesktopRelay(app, {    desktopExecution: (actor, enabled) => runAsTenant(actor, async () => {
      const where = { spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId } };
      if (enabled !== undefined) {
        return (await prisma.desktopExecutionPreference.upsert({ where, create: { ...where.spaceId_userId, enabled }, update: { enabled } })).enabled;
      }
      return (await prisma.desktopExecutionPreference.findUnique({ where }))?.enabled ?? false;
    }),
    chosenDevice: {
      get: (scope, botId) => runAsTenant(scope, async () => (await prisma.desktopBotDevice.findUnique({
        where: { spaceId_userId_botId: { spaceId: scope.spaceId, userId: scope.userId, botId } },
        select: { deviceKey: true },
      }))?.deviceKey),
      remember: (scope, botId, deviceKey) => runAsTenant(scope, async () => {
        const id = { spaceId: scope.spaceId, userId: scope.userId, botId };
        await prisma.desktopBotDevice.upsert({ where: { spaceId_userId_botId: id }, create: { ...id, deviceKey }, update: { deviceKey } });
      }),
      // A Team or This PC Mico without a saved PC goes to the one online PC whose saved
      // Micos share its mode, and only when every online PC already has saved Micos.
      matchMode: (scope, botId, deviceKeys) => runAsTenant(scope, async () => {
        const owner = { spaceId: scope.spaceId, userId: scope.userId };
        const bot = await prisma.bot.findFirst({
          where: { ...owner, id: botId, archivedAt: null },
          select: { computer: { select: { kind: true, scope: true } } },
        });
        const mode = bot?.computer?.kind === "desktop" ? bot.computer.scope : undefined;
        if (mode !== "dedicated" && mode !== "team") return undefined;
        const assignments = await prisma.desktopBotDevice.findMany({
          where: {
            ...owner, deviceKey: { in: [...deviceKeys] },
            bot: { ...owner, archivedAt: null, computer: { is: { kind: "desktop", scope: { in: ["team", "dedicated"] } } } },
          },
          select: { deviceKey: true, bot: { select: { computer: { select: { scope: true } } } } },
        });
        const known = new Set(assignments.map(assignment => assignment.deviceKey));
        if (!deviceKeys.every(deviceKey => known.has(deviceKey))) return undefined;
        const matching = new Set(assignments
          .filter(assignment => assignment.bot.computer?.scope === mode)
          .map(assignment => assignment.deviceKey));
        return matching.size === 1 ? [...matching][0] : undefined;
      }),
      list: (scope) => runAsTenant(scope, () => prisma.desktopBotDevice.findMany({
        where: {
          spaceId: scope.spaceId, userId: scope.userId,
          bot: { spaceId: scope.spaceId, userId: scope.userId, archivedAt: null, computer: { is: { kind: "desktop" } } },
        },
        orderBy: { botId: "asc" },
        take: 500,
        select: { botId: true, deviceKey: true },
      })),
    },
    devices: {
      seen: (scope, device) => runAsTenant(scope, async () => {
        const id = { spaceId: scope.spaceId, userId: scope.userId, deviceKey: device.deviceKey };
        const named = { ...(device.name ? { name: device.name } : {}), ...(device.platform ? { platform: device.platform } : {}),
          ...(device.nextWakeAt !== undefined ? { nextWakeAt: device.nextWakeAt } : {}) };
        await prisma.desktopDevice.upsert({
          where: { spaceId_userId_deviceKey: id },
          create: { ...id, ...named },
          update: { ...named, lastSeenAt: new Date() },
        });
      }),
      // specs/pc-away-work/spec.md §5: the PC's state and a bounded history of its transitions.
      presence: (scope, deviceKey, transition) => runAsTenant(scope, async () => {
        await recordDesktopPresence(prisma, { spaceId: scope.spaceId, userId: scope.userId, deviceKey, ...transition });
      }),
      list: (scope) => runAsTenant(scope, () => prisma.desktopDevice.findMany({
        where: { spaceId: scope.spaceId, userId: scope.userId },
        orderBy: { lastSeenAt: "desc" },
        take: 32,
        select: {
          deviceKey: true, name: true, platform: true, lastSeenAt: true,
          state: true, stateReason: true, stateAt: true, nextWakeAt: true,
        },
      })),
      // specs/pc-away-work phase 3: "Needs you" waits as long as the pc_away push for each PC.
      alertAt: (scope, devices) => runAsTenant(scope, async () => {
        const rows = await prisma.desktopDevicePresence.findMany({
          where: { spaceId: scope.spaceId, userId: scope.userId, deviceKey: { in: devices.map(device => device.deviceKey) } },
          orderBy: { at: "asc" },
          take: devices.length * 64,
          select: { deviceKey: true, state: true, reason: true, at: true },
        });
        const history = new Map<string, typeof rows>();
        for (const row of rows) {
          const list = history.get(row.deviceKey);
          if (list) list.push(row);
          else history.set(row.deviceKey, [row]);
        }
        return new Map(devices.map(device => [device.deviceKey, pcAwayNoticeAt(device, history.get(device.deviceKey) ?? [])]));
      }),
    },
    // specs/pc-away-work: work that waited for a PC starts once it is back (after it settles),
    // or asks again for the new home after a move.
    waitingWork: {
      pcReturned: async (scope, deviceKey) => {
        await runAsTenant(scope, () => releasePcWaitingRuns({ prisma, jobs }, {
          ...scope, devices: [deviceKey, ANY_PC], availableAt: new Date(Date.now() + PC_RETURN_SETTLE_MS),
        }));
      },
      homeMoved: async (scope, botId) => {
        await runAsTenant(scope, () => releasePcWaitingRuns({ prisma, jobs }, { ...scope, botId }));
      },
      waiting: (scope) => runAsTenant(scope, async () => (await prisma.run.groupBy({
        by: ["botId", "waitingForDevice"],
        where: { spaceId: scope.spaceId, userId: scope.userId, status: "queued", waitingForDevice: { not: null } },
        _count: { _all: true },
      })).flatMap(group => group.waitingForDevice
        ? [{ botId: group.botId, deviceKey: group.waitingForDevice, count: group._count._all }]
        : [])),
    },
    // specs/pc-away-work/spec.md §7: the active scheduled routines of the Desktop Micos homed on
    // this PC, except separate-browser ones, which run on the server workspace.
    upcomingRoutines: (scope, deviceKey, now) => runAsTenant(scope, async () => {
      const owner = { spaceId: scope.spaceId, userId: scope.userId };
      const homed = await prisma.desktopBotDevice.findMany({
        where: { ...owner, deviceKey, bot: { ...owner, archivedAt: null, computer: { is: { kind: "desktop" } } } },
        take: 500,
        select: { botId: true },
      });
      if (!homed.length) return [];
      const until = new Date(now.getTime() + DESKTOP_UPCOMING_HORIZON_MS);
      const routines = await prisma.routine.findMany({
        where: { ...owner, botId: { in: homed.map(home => home.botId) }, active: true, isolatedBrowser: false, nextRunAt: { not: null, lte: until } },
        orderBy: { nextRunAt: "asc" },
        take: DESKTOP_UPCOMING_RUN_LIMIT,
        select: { crons: true, timezone: true, nextRunAt: true },
      });
      return upcomingRoutinesWithin(routines, now, until, DESKTOP_UPCOMING_RUN_LIMIT);
    }),
    // Only Spaces the account owns: a PC never runs anything in a Space someone else shared.
    spaces: actor => runAsSystem("native account computer memberships",async()=>
      (await prisma.spaceMember.findMany({where:{userId:actor.userId,NOT:{role:{in:["admin","member"]}}},select:{spaceId:true},take:128})).map(m=>m.spaceId)),
    enabled: desktopRelayEnabled,
    secret: env.screenProxySecret,
    revision: env.gitSha,
    // specs/desktop-relay-resume/spec.md: 0 turns resume off; unset keeps the 120 s default.
    ...(process.env.MYCELLIOS_DESKTOP_RESUME_GRACE_MS ? { resumeGraceMs: Number(process.env.MYCELLIOS_DESKTOP_RESUME_GRACE_MS) } : {}),
    authenticate: relayAuthenticate,
    deviceCredentials: {
      activeKeys: (userId) => serverEnrollment.activeDeviceKeys(userId),
      revokeDevice: (userId, deviceKey) => serverEnrollment.revokeDevice(userId, deviceKey),
      revokeCredential: (credentialId) => serverEnrollment.revokeCredential(credentialId),
    },
    // Private Micos' Credit calls (specs/private-mico/spec.md): the hosted Credits path of a
    // cloud turn, with no conversation, thread or run row on this server.
    privateModel: createPrivateModelService({
      deployment: () => modelCreditsEnabled && env.deploymentModelConfigured
        ? { provider: env.defaultProvider, ...(env.deploymentModelKey ? { key: env.deploymentModelKey } : {}) }
        : null,
      observer: async (actor) => {
        const observer = await runAsTenant(actor, () => hostedModelCreditObserver(prisma, actor));
        // Holds and receipts run later, inside the stream: keep them in the account's scope.
        return {
          beforeCall: (call) => runAsTenant(actor, () => observer.beforeCall(call)),
          afterCall: (id, usage) => runAsTenant(actor, () => observer.afterCall(id, usage)),
          ...(observer.onRequestId ? { onRequestId: (id: string, request: string) => runAsTenant(actor, () => observer.onRequestId!(id, request)) } : {}),
        };
      },
      // One row by its account-scoped id, so a resent call is refused instead of run twice.
      callSeen: (callId) => runAsSystem("private model call idempotency", async () =>
        Boolean(await prisma.modelCreditEntry.findUnique({ where: { callId }, select: { id: true } }))),
    }),
    ownsBot: ownsActiveBot,
    ownedBots: (actor, botIds) =>
      runAsTenant(actor, async () =>
        new Set((await prisma.bot.findMany({
          where: { id: { in: [...botIds] }, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
          select: { id: true },
        })).map((bot) => bot.id)),
      ),
  });
  desktopHostProbe = stopDesktopRelay.hasAgentDevice;
  pairedAntseedDevices = stopDesktopRelay.pairedAntseedDevices;
  pairedAntseedRequest = stopDesktopRelay.pairedAntseedRequest;
  desktopHomes = stopDesktopRelay.homes;
  if (cloudApps) {
    cloudApps.connect(stopDesktopRelay);
    mountCloudAppWorker(app, cloudApps, env.screenProxySecret);
  }
  // Direct device channel (specs/direct-device-channel): off unless MYCELLIOS_DIRECT_CHANNEL=true
  // and a ticket key are configured; tickets and signaling only, never session content.
  const stopDirectChannel = mountDirectChannel(app, {
    ...directChannelEnv(process.env),
    authenticate: requestSession,
    sameSite: (request) => isSameSiteRpcRequest(request, env),
  });
  // Chrome tab sharing (specs/agent-chrome-tabs): off only when the operator says so; each
  // browser still shares only after the person turns it on in the side panel.
  const stopBrowserTabsRelay = mountBrowserTabsRelay(app, {
    enabled: process.env.MYCELLIOS_BROWSER_TABS_ENABLED !== "false",
    secret: env.screenProxySecret,
    authenticate: async (request) => {
      const session = await requestSession(request);
      return session ? { userId: session.actor.userId, sessionId: session.sessionId } : null;
    },
  });
  // X replies through the extension (specs/composio-x-extension-parity): the person's own X Mico gets
  // what the extension read on a page they have open. Off only when the operator says so.
  mountBrowserXRelay(app, {
    enabled: env.browserXEnabled,
    authenticate: requestSession,
    ...createBrowserXAgent(routerDeps),
  });
  mountDesktopWhatsApp(app, {
    enabled: env.whatsappDeviceEnabled === true,
    prisma,
    events,
    jobs,
    authenticate: requestSession,
    ownsBot: ownsActiveBot,
    storeAttachment: (owner, input) =>
      storeInboundAttachment(
        { prisma, artifacts, maxUploadSizeBytes: env.maxUploadSizeBytes },
        owner,
        input,
      ),
  });
  if (messagingInstallations) {
    app.get("/api/v1/messaging/install/slack/callback", async (c) => {
      try {
        await messagingInstallations.complete(
          c.req.query("state") ?? "",
          c.req.query("code") ?? "",
        );
        return c.redirect(productAppUrl(env.webOrigin, "/app?messaging"));
      } catch {
        return c.text("Slack connection failed. Return to Mycellios and try again.", 400);
      }
    });
  }
  app.use(
    "/rpc/*",
    clientBuildMiddleware({
      webBuild: readDeployedWebBuild(),
      minimums: env.minimumClientBuilds ?? {},
    }),
  );
  app.use("/rpc/*", async (c, next) => {
    if (!isSameSiteRpcRequest(c.req.raw, env)) {
      return c.json({ error: "cross_site_request_rejected" }, 403);
    }
    const session = await rpcSession(c.req.raw);
    const actor = session?.actor ?? null;
    if (actor) {
      enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    }
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: {
        actor,
        spaceRole: session?.spaceRole,
        sessionId: session?.sessionId,
        requestHeaders: c.req.raw.headers,
        signal: c.req.raw.signal,
        // Same user in the same space, so leaving the space also ends a stream.
        // A database failure rejects this check; only a missing membership is unauthorized.
        stillAuthorized: async () => {
          const current = (await rpcSession(c.req.raw))?.actor;
          return Boolean(
            actor && current?.userId === actor.userId && current.spaceId === actor.spaceId,
          );
        },
      },
    });
    if (matched) {
      if (c.req.path === "/rpc/computer/nativeScreen") {
        response.headers.set("cache-control", "private, no-store");
      }
      if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
        response.headers.set("cache-control", "no-cache, no-transform");
        response.headers.set("x-accel-buffering", "no");
      }
      return c.newResponse(response.body, response);
    }
    await next();
  });
  mountVoiceHttpRoutes(app, { prisma, secrets, env }, async (c) => {
    const actor = await sessionActor(c.req.raw);
    if (actor) enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    return actor;
  });
  mountRealtimeCallRoutes(app, { prisma, secrets, env }, async (c) => {
    const actor = await sessionActor(c.req.raw);
    if (actor) enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    return actor;
  });
  const dive = mountDive(app, { prisma, trustedOrigin: origin => isTrustedOrigin(origin, env) }, sessionActor,
    developmentDive ?? {}, developmentDive ? env.dataDir : undefined,
    !developmentDive && env.lens ? { ...env.lens, accountToken: (headers,userId) => auth.oidcAccessToken(headers,userId) } : undefined);
  const qwenCalls = mountQwenCalls(app, {
    jobs, events,
    accountToken: (headers, userId) => auth.oidcAccessToken(headers, userId),
    prisma, secrets, env, trustedOrigin: (origin) => isTrustedOrigin(origin, env),
  }, sessionActor);
  const liveTranscription = mountLiveTranscriptionRoutes(
    app,
    { prisma, secrets, env, trustedOrigin: (origin) => isTrustedOrigin(origin, env) },
    sessionActor,
  );
  mountWebhookHttpRoutes(app, { prisma, secrets, events, jobs });
  if (env.micoScriptsEnabled) mountMicoScriptsHttp(app, {
    prisma, events, jobs, notifications,
    artifacts,
  });
  if (env.micoRoutineApiEnabled) mountMicoRoutinesHttp(app, { prisma, events, jobs });
  mountWorkflowWebhooks(app, { prisma, secrets });
  if (billing && billingProvider) {
    mountBillingRoutes(app, {
      billing,
      provider: billingProvider,
      webOrigin: env.webOrigin,
      authenticate: sessionActor,
    });
  }
  // Shared with stop so a shutdown during retry delays does not restart polling.
  let messagingStopped = false;
  let stopInstalledBridges: (() => Promise<void>) | undefined;
  let clearMessagingRetryDelay: (() => void) | undefined;
  let messagingInitTask: Promise<void> | undefined;
  let clearTeamChatRetryDelay: (() => void) | undefined;
  let teamChatInitTask: Promise<void> | undefined;
  // Messaging webhooks only exist when the surface is enabled.
  let teamChatBridge: TeamChatBridge | undefined;
  /** Constructed even before start() succeeds so stop() can cancel in-flight startup. */
  let teamChatBridgeInstance: TeamChatBridge | undefined;
  const pendingTeamChatInbound = new PendingTeamChatInbound();
  const receipts = messaging ? createMessagingReceipts(messaging) : undefined;
  if (messaging) {
    const inboundDeps = {
      prisma,
      events,
      jobs,
      provision: (request, policyEnv) => provisionMessagingIdentity(prisma, request, policyEnv),
      openSignup: env.messagingOpenSignup,
      signupPolicy: {
        signupsEnabled: env.signupsEnabled,
        signupAllowlist: env.signupAllowlist,
      },
      acknowledge: receipts?.acknowledge,
      storeAttachment: ({ spaceId, userId, ...input }) =>
        storeInboundAttachment(
          { prisma, artifacts, maxUploadSizeBytes: env.maxUploadSizeBytes },
          { spaceId, userId },
          input,
        ),
      // Discord /new and /stop for the caller's linked Mico.
      controlThread: createMessagingThreadControl({ prisma, sandbox, events, jobs }),
    } satisfies Parameters<typeof createMessagingInboundHandler>[0];
    const inbound = createMessagingInboundHandler(inboundDeps);
    const handleTeamChatInbound = async (
      bridge: TeamChatBridge,
      event: Parameters<typeof wakeMessageRoutines>[2],
    ) => {
      const mapped = toTeamChatInbound(event);
      if (!mapped) {
        await inbound(event);
        return;
      }
      const canWake = await teamChatSenderCanWakeMessageRoutines(inboundDeps, event);
      if (!canWake) {
        await bridge.receive(mapped);
        return;
      }

      // Persist a non-reconcilable row until routine routing owns or releases
      // the message, so the timer cannot start a second TeamChat run.
      const target = await bridge.receive(mapped, { queueAgent: false });
      if (!target.deferred) return;
      const leaseHeartbeat = await bridge.startDeferredReservationHeartbeat(
        target.externalMessageId,
      );
      let woken = false;
      bridge.markRoutineWakeInFlight(target.externalMessageId);
      try {
        const wakePromise = wakeMessageRoutines(inboundDeps, target, event, {
          // Must match TeamChatBridge ExternalConversation / recovery provider.
          deliveryProvider: bridge.providerId,
          externalMessageId: target.externalMessageId,
        });
        try {
          woken = await Promise.race([wakePromise, leaseHeartbeat.lost]);
        } catch (error) {
          if (isDeferredReservationLost(error)) {
            // Lease loss must not start a fallback agent beside an in-flight
            // wake: re-hold exclusive ownership while awaiting that wake, then
            // resolve from its settled result.
            let hold: { stop: () => void } | undefined;
            try {
              hold = await bridge.startDeferredReservationHeartbeat(target.externalMessageId);
            } catch {
              // Row already left deferred; wake CAS / resolve decide the winner.
            }
            try {
              try {
                woken = await wakePromise;
              } catch (wakeError) {
                const released = await bridge.resolveDeferredMessage(
                  target.externalMessageId,
                  "agent",
                  mapped.kind,
                );
                if (!released) {
                  throw new Error("Team chat deferred message ownership conflict", {
                    cause: wakeError,
                  });
                }
                await bridge.reconcileOnce();
                getLogger().error(
                  "team chat routine wake failed after deferred lease loss",
                  wakeError,
                );
                return;
              }
            } finally {
              hold?.stop();
            }
          } else {
            await bridge.resolveDeferredMessage(target.externalMessageId, "agent", mapped.kind);
            await bridge.reconcileOnce();
            throw error;
          }
        }
        const resolved = await bridge.resolveDeferredMessage(
          target.externalMessageId,
          woken ? "routine" : "agent",
          mapped.kind,
        );
        if (!resolved) {
          throw new Error("Team chat deferred message ownership conflict");
        }
        if (!woken) await bridge.reconcileOnce();
      } finally {
        bridge.clearRoutineWakeInFlight(target.externalMessageId);
        leaseHeartbeat.stop();
      }
    };
    const flushPendingTeamChatInbound = (bridge: TeamChatBridge) => {
      pendingTeamChatInbound.flush((event) => handleTeamChatInbound(bridge, event));
    };
    const makeTeamChatBridge = (
      botId: string,
      installation?: { id: string; workspaceId: string },
    ) => {
      const judge =
        env.teamChatJudgeProvider && env.teamChatJudgeModel
          ? new ModelTeamChatEngagementJudge({
              prisma,
              runtime,
              secrets,
              deploymentProvider: env.defaultProvider,
              deploymentModel: env.defaultModel,
              deploymentModelKey: env.deploymentModelKey,
              allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
              providerOverride: env.teamChatJudgeProvider,
              modelOverride: env.teamChatJudgeModel,
            })
          : new ModelTeamChatEngagementJudge({
              prisma,
              runtime,
              secrets,
              deploymentProvider: env.defaultProvider,
              deploymentModel: env.defaultModel,
              deploymentModelKey: env.deploymentModelKey,
              allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
            });
      const bridge = new TeamChatBridge({
        prisma,
        events,
        jobs,
        send: createMessagingTeamChatSender(messaging),
        fetchThreadHistory: createMessagingTeamChatHistory(messaging),
        storeAttachment: ({ spaceId, userId, ...input }) =>
          storeInboundAttachment(
            { prisma, artifacts, maxUploadSizeBytes: env.maxUploadSizeBytes },
            { spaceId, userId },
            input,
          ),
        providerId: "slack",
        botId,
        workspaceId: installation?.workspaceId,
        conversationPrefix: installation ? `slack~${installation.id}:` : undefined,
        onUnavailable: installation
          ? () => {
              installedBridges.delete(installation.id);
            }
          : undefined,
        isAvailable: installation
          ? async () => Boolean(await messagingInstallations?.isActive(installation.id))
          : undefined,
        judge,
        acknowledge: receipts?.acknowledge,
      });
      return bridge;
    };
    const installedBridges = new Map<
      string,
      { bridge: TeamChatBridge; pending: Promise<TeamChatBridge> }
    >();
    const installedRetries = new TeamChatStartupRetries((error) =>
      getLogger().error("installed team chat restore failed; retrying", error),
    );
    const retryInstalledBridge = (installation: {
      id: string;
      botId: string;
      workspaceId: string;
    }) => {
      installedRetries.schedule(installation.id, () =>
        runAsSystem("retry installed team chat", async () => {
          if (messagingStopped) return;
          const active = await messagingInstallations?.isActive(installation.id);
          if (!active || messagingStopped) return;
          await installedBridge(installation);
        }),
      );
    };
    const installedBridge = (installation: { id: string; botId: string; workspaceId: string }) => {
      const existing = installedBridges.get(installation.id);
      if (existing) return existing.pending;
      const bridge = makeTeamChatBridge(installation.botId, installation);
      const pending = bridge
        .start()
        .then(() => {
          installedRetries.succeeded(installation.id);
          return bridge;
        })
        .catch(async (error) => {
          installedBridges.delete(installation.id);
          await bridge.stop();
          retryInstalledBridge(installation);
          throw error;
        });
      installedBridges.set(installation.id, { bridge, pending });
      return pending;
    };
    if (messagingInstallations) {
      await Promise.all(
        (await messagingInstallations.targets()).map((installation) =>
          runAsSystem("resume installed team chat", () => installedBridge(installation)).catch(
            (error) => {
              getLogger().error("installed team chat could not resume", error);
            },
          ),
        ),
      );
    }
    stopInstalledBridges = async () => {
      installedRetries.stop();
      // Stop first so an in-flight start() is cancelled, then bound the wait
      // as the static bridge does.
      await Promise.all(
        [...installedBridges.values()].map(({ bridge, pending }) =>
          settleWithTimeout(
            bridge
              .stop()
              .catch(() => undefined)
              .then(() => pending.catch(() => undefined)),
            TEAM_CHAT_STARTUP_SHUTDOWN_MS,
          ),
        ),
      );
    };
    if (env.teamChatBotId) {
      const bridge = makeTeamChatBridge(env.teamChatBotId);
      teamChatBridgeInstance = bridge;
      try {
        await bridge.start();
        teamChatBridge = bridge;
      } catch (error) {
        getLogger().error("team chat bridge failed to start; retrying", error);
        teamChatInitTask = (async () => {
          let delayMs = 2_000;
          while (!messagingStopped) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delayMs);
              clearTeamChatRetryDelay = () => {
                clearTimeout(timer);
                clearTeamChatRetryDelay = undefined;
                resolve();
              };
            });
            clearTeamChatRetryDelay = undefined;
            if (messagingStopped) return;
            try {
              await bridge.start();
              if (messagingStopped) {
                await bridge.stop();
                return;
              }
              teamChatBridge = bridge;
              flushPendingTeamChatInbound(bridge);
              return;
            } catch (retryError) {
              if (
                retryError instanceof Error &&
                retryError.message === "Team chat bridge start cancelled"
              ) {
                return;
              }
              getLogger().error("team chat bridge failed to start; retrying", retryError);
              delayMs = Math.min(delayMs * 5, 30_000);
            }
          }
        })();
      }
    }
    const handleInbound = async (event: MessagingInboundEvent) => {
      if (event.type !== "message") {
        await applyMessagingOutboundStatus(prisma, event);
        return;
      }
      // An owner's own bot (Discord, installationBotOnly) uses the personal channel approval
      // flow in server channels; only workspace installs (Slack) are TeamChat rooms.
      if (event.installationBotId && !event.isDirect && !event.installationBotOnly) {
        if (!event.installationId || !event.workspaceId) return;
        const installation = {
          id: event.installationId,
          botId: event.installationBotId,
          workspaceId: event.workspaceId,
        };
        if (await receiveSlackWorkflowMention(prisma, event)) return;
        await handleTeamChatInbound(await installedBridge(installation), event);
        return;
      }
      if (!event.installationBotId && prefersTeamChatSurface(event, env.teamChatBotId)) {
        const bridge = teamChatBridge;
        if (bridge) {
          await handleTeamChatInbound(bridge, event);
          return;
        }
        // Bridge is still starting (or retrying). Do not fall through to the
        // personal-line inbound path — that bypasses externalMessage ownership
        // and can wake routines for unlinked TeamChat senders.
        if (teamChatInitTask) {
          const pending = pendingTeamChatInbound.enqueue(event);
          if (!pending) {
            throw new Error("Team chat inbound buffer is full");
          }
          await pending;
          return;
        }
        throw new Error("Team chat bridge is unavailable");
      }
      await inbound(event);
    };
    messaging.onInbound((event) => runAsSystem("messaging inbound", () => handleInbound(event)));
    mountMessagingWebhookRoutes(app, { messaging });
    // Start polling-mode adapters (e.g. Telegram with no public webhook URL
    // registered) immediately rather than waiting for the first webhook
    // POST or outbound send to lazily trigger it. This is the process that
    // owns the inbound sink registered just above, so it must be the one
    // holding the live connection — a second poller elsewhere (e.g. the
    // worker) would only fight this one for Telegram's single getUpdates
    // slot without ever seeing the messages itself.
    // Bounded retries cover transient Telegram startup failures; polling-only
    // bots otherwise stay dark until an unrelated outbound send re-inits.
    messagingInitTask = (async () => {
      const delayMs = [0, 2_000, 10_000];
      for (let attempt = 0; attempt < delayMs.length; attempt += 1) {
        if (messagingStopped) return;
        if (delayMs[attempt]! > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delayMs[attempt]);
            clearMessagingRetryDelay = () => {
              clearTimeout(timer);
              clearMessagingRetryDelay = undefined;
              resolve();
            };
          });
          clearMessagingRetryDelay = undefined;
        }
        if (messagingStopped) return;
        try {
          await messaging.initialize?.();
          return;
        } catch (error) {
          getLogger().error(
            attempt === delayMs.length - 1
              ? "messaging surface initialize failed"
              : "messaging surface initialize failed; retrying",
            error,
          );
        }
      }
    })();
  }

  app.route(
    "/",
    healthRoutes(
      () => ({
        runtime: env.agentRuntime,
        sandbox: env.sandboxProvider,
        composio: Boolean(stack.composio),
        pipedream: Boolean(pipedream),
        messaging: Boolean(messaging),
        email: email?.describe().id ?? null,
        billing: billingProvider?.describe().id ?? null,
        jobs: jobKind,
        realtime: realtime.describe().id,
        secrets: secrets.describe(),
        degraded: secrets.describe().capabilities.degraded ?? false,
        revision: env.gitSha ?? null,
        version: env.productReleaseVersion,
      }),
      // The statement timeout ends a stuck probe on the server too, freeing its connection.
      () =>
        prisma.$transaction([
          prisma.$executeRaw`SET LOCAL statement_timeout = 1500`,
          prisma.$queryRaw`SELECT 1`,
        ]),
    ),
  );

  return {
    app,
    prisma,
    jobs,
    sandbox,
    composio: stack.composio,
    connectors: stack.connector,
    messaging,
    email,
    notifications,
    executor,
    runtime,
    awaitIdle: inMemoryJobs ? () => inMemoryJobs.awaitIdle() : undefined,
    backgroundFailures: inMemoryJobs ? () => inMemoryJobs.failureCounts() : undefined,
    closeRelays: () => {
      void cloudApps?.close();
      stopDesktopRelay();
      stopBrowserTabsRelay();
      stopDirectChannel();
      qwenCalls.closeAll();
      dive.closeAll();
      liveTranscription.closeAll(1012);
    },
    stop: async () => {
      await cloudApps?.close();
      stopDesktopRelay();
      stopBrowserTabsRelay();
      stopDirectChannel();
      qwenCalls.closeAll();
      dive.closeAll();
      liveTranscription.closeAll(1012);
      // Abort in-flight continueRun boot waits before draining jobs so stop() cannot sit
      // on waitForComputerReady for the full boot-wait window during shared Postgres journeys.
      auth.disposeOidcDiscovery();
      shutdown.abort();
      webPush.stop();
      liveActivities?.stop();
      oauthLogins.abortAll();
      messagingStopped = true;
      clearMessagingRetryDelay?.();
      clearTeamChatRetryDelay?.();
      receipts?.stop();
      pendingTeamChatInbound.reject(new Error("Team chat bridge stopped before startup"));
      // Cancel in-flight start() before awaiting the retry task so stop() cannot
      // sit on DB/reconcile work that bridge.start() is still running.
      await settleWithTimeout(
        teamChatBridgeInstance ? teamChatBridgeInstance.stop().catch(() => undefined) : undefined,
        TEAM_CHAT_STARTUP_SHUTDOWN_MS,
      );
      await messagingInitTask?.catch(() => undefined);
      await settleWithTimeout(teamChatInitTask, TEAM_CHAT_STARTUP_SHUTDOWN_MS);
      await messaging?.shutdown?.();
      await teamChatBridge?.stop();
      await stopInstalledBridges?.();
      await Promise.all([email?.drain?.(), privacyEmail?.drain?.()]);
      await reconciler?.stop();
      await oauthTokenUpgrade;
      await qwenCalls.drainHistory();
      await jobs.close();
      await secrets.close();
      await realtime.close();
      await tailnets.close();
      await mcp.close();
      await prisma.$disconnect().catch(() => undefined);
      await created.pool?.end().catch(() => undefined);
      await ownedJobPool?.end().catch(() => undefined);
      await analytics?.flush();
      await logger.flush({ timeoutMs: 2_000 });
    },
  };
}

export function isTrustedOrigin(
  origin: string,
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl">,
) {
  if (!origin) return true;
  if (origin.startsWith(LEGACY_NATIVE_AUTH_ORIGIN)) return true;
  const allowed = new Set(
    [env.webOrigin, env.apiUrl, env.authUrl, ...MOBILE_AUTH_ORIGINS].flatMap(originVariants),
  );
  return allowed.has(origin);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated RPC writes, beyond SameSite=Lax: a sibling
 * subdomain counts as same-site, so it would still send the session cookie. A state-changing
 * request is refused only when the browser itself marks it as coming from another site
 * (Sec-Fetch-Site, or an Origin naming another host) and that origin is not trusted for CORS.
 * Native apps and other non-browser clients send neither header and are unaffected.
 */
export function isSameSiteRpcRequest(
  request: Request,
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl">,
): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return true;
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  const origin = request.headers.get("origin");
  if (origin && origin !== "null" && isTrustedOrigin(origin, env)) return true;
  if (site === "same-site" || site === "cross-site") return false;
  if (!origin) return true;
  if (origin === "null") return false;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function originVariants(origin: string): string[] {
  if (!origin) return [];
  const variants = [origin, ...loopbackTwinOrigins(origin)];
  try {
    const url = new URL(origin);
    if (url.protocol === "http:" || url.protocol === "https:") {
      variants.push(url.origin);
    }
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      const v6 = new URL(origin);
      v6.hostname = "[::1]";
      variants.push(v6.origin);
    }
  } catch {
    return variants;
  }
  return variants;
}

/**
 * No membership is no actor, which the RPC layer answers as 401. A database
 * failure, including the deployment-settings lookup, must stay a server error
 * so a blip does not look like a rejected session.
 */
export async function actorFromMembership<T = Actor>(membership: Promise<T>): Promise<T | null> {
  try {
    return await membership;
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}

/**
 * Some clients POST auth actions with an empty body (older phone sign-out, the web deletion code);
 * Better Auth rejects that before the endpoint runs.
 */
function emptyAuthBodyAsJson(request: Request) {
  if (
    request.method !== "POST" ||
    request.headers.get("content-length") !== "0" ||
    request.headers.has("transfer-encoding")
  ) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request, { headers, body: "{}" });
}

/**
 * An ORPCError is a decision the router made (BAD_REQUEST, UNAUTHORIZED, ...) and reaches the
 * caller intact. Everything else is flattened into an opaque "Internal server error", so
 * unless it is logged here the only record of what actually broke is gone.
 *
 * The cause chain matters as much as the message: undici and most SDKs report a bare
 * "fetch failed" and keep the host and errno one level down.
 */
/** Log the failure, then give known failures their own status instead of a generic 500. */
export function handleRpcError(error: unknown, path: readonly string[]): void {
  // A missing or foreign resource is the caller's mistake (a stale client, a deleted bot),
  // not a server failure, so it is a warning rather than an error report.
  if (error instanceof IsolationError) {
    getLogger().warn(`rpc ${path.join("/")} not found`, { "error.stack": error.stack });
    throw new ORPCError("NOT_FOUND", { message: error.message, cause: error });
  }
  // A refused archive, restore, delete or send keeps its own explanation for the person.
  if (error instanceof ThreadLifecycleError) {
    throw new ORPCError(threadLifecycleErrorCode(error), { message: error.message, cause: error });
  }
  // The user's own voice account is out of credit or rejected the key: theirs to fix.
  if (error instanceof VoiceAccountError) {
    getLogger().warn(`rpc ${path.join("/")} voice provider account rejected the request`, {
      reason: error.code,
    });
    throw new ORPCError(error.code, {
      status: voiceAccountErrorStatus(error.code),
      message: error.message,
      cause: error,
    });
  }
  // The computer provider did not start the computer in time: an outage on its side the user
  // can retry, not a server failure.
  if (error instanceof SandboxUnavailableError) {
    getLogger().warn(`rpc ${path.join("/")} computer unavailable`, {
      reason: error.cause instanceof Error ? error.cause.message : undefined,
    });
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message, cause: error });
  }
  // A provider kept another transaction busy past the wait; nothing failed, so the caller retries.
  if (error instanceof ProviderTransactionBusyError) {
    getLogger().warn(`rpc ${path.join("/")} provider transaction busy`);
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message, cause: error });
  }
  if (error instanceof SandboxRateLimitError) {
    getLogger().warn(`rpc ${path.join("/")} computer rate limited`, {
      reason: error.cause instanceof Error ? error.cause.message : undefined,
    });
    throw new ORPCError("TOO_MANY_REQUESTS", { message: error.message, cause: error });
  }
  logUnexpectedRpcError(error, path);
}

export function threadLifecycleErrorCode(error: ThreadLifecycleError) {
  if (error.code === "not_found") return "NOT_FOUND";
  if (error.code === "main_chat" || error.code === "not_deletable") return "BAD_REQUEST";
  return "CONFLICT";
}

export function logUnexpectedRpcError(error: unknown, path: readonly string[]): void {
  if (error instanceof ORPCError) {
    // A procedure that answers 5xx on purpose (an upstream it needs is down) is still a server
    // failure. The access log only shows "/rpc/*", so name the procedure and what it reported.
    if (error.status >= 500) {
      getLogger().warn(`rpc ${path.join("/")} returned ${error.code}`, {
        "error.code": error.code,
        "http.status": error.status,
        reason: rpcFailureReason(error),
      });
    }
    return;
  }
  const where = `rpc ${path.join("/")} failed`;
  getLogger().error(where, error);
}

const RPC_FAILURE_REASON_MAX = 300;

/** The deepest cause's message (undici keeps the host and errno there), else the error's own. */
function rpcFailureReason(error: ORPCError<string, unknown>): string | undefined {
  let reason: string | undefined = error.message || undefined;
  let cause: unknown = error.cause;
  for (let depth = 0; cause instanceof Error && depth < 5; depth += 1) {
    if (cause.message) reason = cause.message;
    cause = cause.cause;
  }
  return reason?.slice(0, RPC_FAILURE_REASON_MAX);
}
