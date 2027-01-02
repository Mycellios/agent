import { cloudAppClient } from "../../../packages/adapters/src/cloud-app-chat.js";
import { withModelCapture } from "../../../scripts/rrhh/worker.mjs";
import { reconcileLocalMemoryReviews } from "@mycellios/adapters";
import { modelsDevCatalog, tailnetServiceFromEnv } from "@mycellios/adapters";
import { refreshDashboards, createPcWaitReconciler, reconcileTaskReminders, reconcileThreadDeletions, sweepPcAwayNotices, WebPushService, webPushConfig, notificationChannels, liveActivityServiceFromEnv } from "@mycellios/adapters";
import { setTimeout as sleep } from "node:timers/promises";
import type { JobPublisher, JobWorkerHost } from "@mycellios/adapter-kit";
import {
  ComposioConnector,
  DEFAULT_COMPOSIO_TOOLS_REUSE_MS,
  IntegrationProviderSettings,
} from "@mycellios/adapters";
import { phoneCallSettings } from "@mycellios/core";
import { loadRootEnv } from "@mycellios/core/node/load-root-env";
import { desktopRelayKey, desktopAgentSelection, desktopRelayResume, desktopRelayTransport } from "../../../packages/adapters/src/desktop-relay.js";
import { browserTabsClient, browserTabsKey } from "../../../packages/adapters/src/browser-tabs-relay.js";
import { DesktopAgentRuntime } from "../../../packages/adapters/src/desktop-agent-runtime.js";
import { sweepRequestReminders } from "../../../packages/adapters/src/request-reminders.js";
import { startWorkerHealth } from "./health.js";
import { warmToolSessions } from "./warm-tools.js";
import { createWorkerSecretStore } from "./secret-store.js";

loadRootEnv();

import {
  ChatSdkMessagingSurface,
  CodexCatalogCache,
  createAgentHomeStore,
  createArtifactStore,
  createBackgroundJobHandlers,
  createCloudAgentConnection,
  createConnectorStack,
  sharedComposioEnabled,
  createJobReconciler,
  createMessagingContextLoader,
  createModelCreditReconciler,
  createPostgresReconciliationLeadership,
  createProductAnalytics,
  createReservedGraphileJobWorkerHost,
  createRoutineRetryNoticeReconciler,
  createRunExecutor,
  WarmTurnContext,
  warmTurnContextOptionsFromEnv,
  createRunSandbox,
  createRunSecretWriter,
  createTicketChangeNotifier,
  createWebProvider,
  databaseCapacityBackoffMs,
  deploymentModelUsageLookup,
  ExpoPushProvider,
  AndroidFcm,
  androidFcmConfig,
  GraphileJobPublisher,
  homeStorageSweeper,
  InMemoryJobQueue,
  InstalledConnectorProvider,
  installedMessaging,
  isComposioEnabled,
  isMessagingSurfaceEnabled,
  isPipedreamEnabled,
  McpConnector,
  McpOAuthBroker,
  mcpStdioOptionsFromEnv,
  messagingEnvFromProcess,
  messagingPlatformsFromEnv,
  NativeAgentRuntime,
  PiAgentRuntime,
  PipedreamConnector,
  PostgresRealtimeFanout,
  PrismaPushTokenStore,
  pipedreamConfigFromEnv,
  RunJobPublisher,
  RunWorkerHost,
  reconcileCloudAgents,
  reconcileComputerUpdates,
  resolveDeploymentModel,
  resolvePiSessionRoot,
  resolveSandboxProvider,
  ScriptedAgentRuntime,
  SpaceMemoryProviderResolver,
  createPersonalMemoryResolver,
  sandboxProviderOptionsFromEnv,
  shutdownPiTelemetry,
  withRunWorker,
  withSecretPersistence,
} from "@mycellios/adapters";
import {
  resolveEncryptionKey,
  resolveScreenProxySecret,
  resolveSupervisorToken,
  uploadSizeFromEnv,
} from "@mycellios/core";
import {
  assertDatabaseSchemaCurrent,
  createBoardEvents,
  createWebPresence,
  createDb,
  createRoutineEventPruner,
  createMicoScriptDeliveryPruner,
  createSecurityEventPruner,
  createThreadEvents,
  describeRowSecurity,
  installSecurityEventStore,
  isTooManyDatabaseConnections,
  parsePositiveInteger,
  pushSessionExpiresAt,
  rowSecurityWarning,
  runAsSystem,
  securityEventRetentionDays,
  verifyContentKeys,
} from "@mycellios/db";
import { SERVICE_NAMES } from "@mycellios/logging";
import { createRootLogger } from "@mycellios/logging/axiom";
import { startEventLoopDelayReport } from "@mycellios/logging/event-loop";
import { MarkdownMemoryStore } from "@mycellios/memory";

const logger = createRootLogger(SERVICE_NAMES.worker);

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const concurrency = parsePositiveInteger(process.env.GRAPHILE_WORKER_CONCURRENCY, 4);
  // A run holds a connection while it checks context and commits effects, so a
  // pool smaller than the queue concurrency stalls turns for seconds and shows
  // up as db.pool.saturated. Keep headroom above concurrency instead.
  const poolMax = parsePositiveInteger(process.env.DB_POOL_MAX, Math.max(8, concurrency + 4));
  // Three queue listeners and reconciliation leadership hold connections. Leave
  // room for job queries and transactions instead of starting a stalled worker.
  if (process.env.WAKEUP_DRIVER !== "memory" && poolMax < 6)
    throw new Error("DB_POOL_MAX must be at least 6 for the Graphile worker");
  // Prisma, queue publishing, the three queue listeners and reconciliation
  // leadership share one bounded pool rather than opening a pool per component.
  // A larger max competes for Postgres max_connections (53300).
  const created = createDb(databaseUrl, {
    poolMax,
    applicationName: "rakazo-worker",
  });
  const { pool } = created;
  let { prisma } = created;
  // Jobs on a database missing this build's migrations would fail one by one;
  // stop here so the release rolls back instead.
  await assertDatabaseSchemaCurrent(prisma);
  const rowSecurity = rowSecurityWarning(await describeRowSecurity(prisma));
  if (rowSecurity) logger.warn(rowSecurity);
  const realtime = new PostgresRealtimeFanout({
    connectionString: process.env.REALTIME_DATABASE_URL ?? databaseUrl,
    publisher: pool,
  });
  const secrets = await createWorkerSecretStore(process.env, realtime);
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
  const ticketBoardEnabled = process.env.TICKET_BOARD_ENABLED === "true";
  const boardEvents = createBoardEvents(realtime);
  const webPresence = createWebPresence(realtime);
  const dataDir = process.env.DATA_DIR ?? "./data";
  const cloudRuntime =
    process.env.AGENT_RUNTIME === "scripted"
      ? new ScriptedAgentRuntime()
      : new NativeAgentRuntime({
          dataDir,
          fallback: new PiAgentRuntime({ sessionRoot: resolvePiSessionRoot(dataDir) }),
        });
  const desktopUrl = `${(process.env.DESKTOP_RELAY_API_URL ?? process.env.API_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "")}/api/desktop-relay/internal`;
  const desktopKey = desktopRelayKey(resolveScreenProxySecret(process.env));
  const runtime = process.env.MYCELLIOS_DESKTOP_RELAY_ENABLED === "true" && process.env.AGENT_RUNTIME !== "scripted"
    ? new DesktopAgentRuntime({ fallback: cloudRuntime, select: desktopAgentSelection(desktopUrl, desktopKey), transport: desktopRelayTransport(desktopUrl, desktopKey),
      // A lost relay stream or an API restart resumes the run (specs/desktop-relay-resume/spec.md);
      // MYCELLIOS_DESKTOP_RESUME_GRACE_MS=0 keeps the earlier behaviour of failing at once.
      ...(process.env.MYCELLIOS_DESKTOP_RESUME_GRACE_MS === "0" ? {} : { resume: desktopRelayResume(desktopUrl, desktopKey) }),
      ...(Number(process.env.MYCELLIOS_DESKTOP_RESUME_GRACE_MS) > 0 ? { resumeGraceMs: Math.min(Number(process.env.MYCELLIOS_DESKTOP_RESUME_GRACE_MS), 600_000) } : {}) })
    : cloudRuntime;
  // Same resolver the API uses, so both processes agree on provider, model and key.
  const { key: deploymentModelKey, configured: deploymentModelConfigured } =
    resolveDeploymentModel();
  const sandboxProvider = resolveSandboxProvider(process.env);
  const sandbox = createRunSandbox(sandboxProvider, {
    desktopRelay:
      process.env.MYCELLIOS_DESKTOP_RELAY_ENABLED === "true"
        ? {
            url: `${(process.env.DESKTOP_RELAY_API_URL ?? process.env.API_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "")}/api/desktop-relay/internal`,
            key: desktopRelayKey(resolveScreenProxySecret(process.env)),
          }
        : undefined,
    ...sandboxProviderOptionsFromEnv(process.env),
    supervisorUrl: process.env.SANDBOX_SUPERVISOR_URL ?? "http://127.0.0.1:7091",
    supervisorToken: sandboxProvider === "docker" ? resolveSupervisorToken(process.env) : undefined,
    dataDir,
    prisma,
  });
  const allowPrivateEndpoint = process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true";
  const tailnets = tailnetServiceFromEnv(prisma);
  const mcpOAuth = new McpOAuthBroker(prisma, secrets, {}, allowPrivateEndpoint, tailnets);
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      stdioEnabled: process.env.MCP_STDIO_ENABLED === "true",
      allowedCommands: (process.env.MCP_STDIO_ALLOWED_COMMANDS ?? "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
      ...mcpStdioOptionsFromEnv(process.env),
      events,
      allowPrivateEndpoint,
      tailnets,
    },
    mcpOAuth,
  );
  const pipedreamConfig = pipedreamConfigFromEnv({
    pipedreamClientId: process.env.PIPEDREAM_CLIENT_ID,
    pipedreamClientSecret: process.env.PIPEDREAM_CLIENT_SECRET,
    pipedreamProjectId: process.env.PIPEDREAM_PROJECT_ID,
    pipedreamEnvironment: process.env.PIPEDREAM_ENVIRONMENT,
    encryptionKey: resolveEncryptionKey(process.env),
  });
  const pipedream = isPipedreamEnabled(pipedreamConfig)
    ? new PipedreamConnector(pipedreamConfig)
    : undefined;
  // pollInboundMessages stays false (the default) here: this process
  // only ever sends outbound (messaging.deliver jobs). It must never poll
  // Telegram — that would steal the single getUpdates slot away from the
  // API process, which is the one with the inbound sink actually wired up.
  const messagingPlatforms = messagingPlatformsFromEnv(messagingEnvFromProcess(process.env)).filter(
    (platform) => platform.provider !== "slack" || !process.env.SLACK_CLIENT_ID,
  );
  const legacyMessaging = isMessagingSurfaceEnabled(messagingPlatforms, {
    deploymentModelConfigured,
    openSignup: process.env.MESSAGING_OPEN_SIGNUP === "true",
  })
    ? new ChatSdkMessagingSurface(messagingPlatforms)
    : undefined;
  const integrationSettings = new IntegrationProviderSettings(
    prisma,
    secrets,
    resolveEncryptionKey(process.env),
    {
      composio: isComposioEnabled(process.env.COMPOSIO_API_KEY)
        ? new ComposioConnector({
            apiKey: process.env.COMPOSIO_API_KEY,
            toolsReuseMs: DEFAULT_COMPOSIO_TOOLS_REUSE_MS,
          })
        : undefined,
      pipedream,
    },
    undefined,
    // Credentials saved in settings build their own adapter; it reuses tool lists like the env one.
    {
      composioToolsReuseMs: DEFAULT_COMPOSIO_TOOLS_REUSE_MS,
      // Off by default, like the API: the deployment's own Composio account no longer serves people.
      sharedComposioEnabled: sharedComposioEnabled(process.env),
    },
  );
  const stack = createConnectorStack(undefined, [
    new InstalledConnectorProvider(prisma, secrets, {}, allowPrivateEndpoint),
    ...integrationSettings.providers(),
    mcp,
  ]);
  integrationSettings.warmDirectories();
  const memoryProviders = new SpaceMemoryProviderResolver(prisma, secrets);
  const home = createAgentHomeStore(dataDir, prisma);
  const artifacts = createArtifactStore(dataDir, prisma);
  const inMemoryJobs = process.env.WAKEUP_DRIVER === "memory" ? new InMemoryJobQueue() : undefined;
  const jobs: JobPublisher =
    inMemoryJobs ?? new RunJobPublisher(prisma, realtime, new GraphileJobPublisher(pool, prisma));
  const { messaging } = installedMessaging(
    prisma,
    secrets,
    {
      slackClientId: process.env.SLACK_CLIENT_ID,
      slackClientSecret: process.env.SLACK_CLIENT_SECRET,
      slackSigningSecret: process.env.SLACK_SIGNING_SECRET,
      apiUrl: process.env.API_URL,
      discordInstallsEnabled: process.env.DISCORD_INSTALLS_ENABLED?.trim() === "true",
      // Owners' Discord bots only send from here; the API holds their gateways.
      discordBotToken: process.env.DISCORD_BOT_TOKEN?.trim() || undefined,
      // Owners' WhatsApp agents only send from here; the API polls them.
      whatsappAgentInstallsEnabled: process.env.WHATSAPP_AGENT_INSTALLS_ENABLED?.trim() === "true",
    },
    legacyMessaging,
    jobs,
  );
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    ticketBoardEnabled,
  });
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection();
  // Shared with the reconciler so a stuck wait uses the same push path as a finish notice.
  const pushTokens = new PrismaPushTokenStore(prisma, resolveEncryptionKey(process.env));
  const androidCredentials = androidFcmConfig(process.env);
  const androidPush = androidCredentials ? new AndroidFcm(androidCredentials) : undefined;
  const nativeNotifications = new ExpoPushProvider(pushTokens, {
    androidPush,
    sessionExpiresAt: (sessionId) => pushSessionExpiresAt(prisma, sessionId),
    jobs,
    accessToken: process.env.EXPO_ACCESS_TOKEN,
  });
  const webPush = new WebPushService(prisma, resolveEncryptionKey(process.env), jobs, webPushConfig(process.env));
  const notifications = notificationChannels(nativeNotifications, webPush);
  // iOS Live Activities; undefined unless MYCELLIOS_APPLE_COMPANIONS=1 (specs/apple-live-activities).
  const liveActivities = liveActivityServiceFromEnv(prisma, resolveEncryptionKey(process.env), process.env);
  // One warm turn context (specs/warm-turn-context) for history rows and memory notes; both
  // are revalidated against their row versions on every read.
  const warmTurnContext = new WarmTurnContext(warmTurnContextOptionsFromEnv(process.env));
  const localMemory = new MarkdownMemoryStore(prisma, {
    readDocuments: (query) => warmTurnContext.loadMemoryDocuments(prisma, query),
  });
  // models.dev describes models newer than the bundled Pi list; warm it in the background.
  void modelsDevCatalog.read(0);
  const executor = createRunExecutor({
    cloudApps: process.env.MYCELLIOS_DESKTOP_RELAY_ENABLED === "true" && process.env.AGENT_RUNTIME !== "scripted"
      ? cloudAppClient(`${desktopUrl}/cloud-apps`, desktopKey)
      : undefined,
    mcp,
    // Shared Chrome tabs reach the API that holds the side panel's connection.
    chromeTabs: process.env.MYCELLIOS_BROWSER_TABS_ENABLED !== "false" && process.env.AGENT_RUNTIME !== "scripted"
      ? browserTabsClient(
          `${(process.env.DESKTOP_RELAY_API_URL ?? process.env.API_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "")}/api/browser-tabs/internal`,
          browserTabsKey(resolveScreenProxySecret(process.env)),
        )
      : undefined,
    maxUploadSizeBytes: uploadSizeFromEnv(process.env),
    prisma,
    runtime,
    // Live per-account Codex catalog; never refreshes or writes credentials.
    codexCatalog: new CodexCatalogCache(),
    sandbox,
    webPresence,
    memory: localMemory,
    warmTurnContext,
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
      deploymentModelKey ?? "",
      process.env.COMPOSIO_API_KEY ?? "",
      process.env.CURSOR_API_KEY ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    secretStore: secrets,
    mcpAllowPrivateEndpoint: process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
    deploymentModelKey,
    deploymentModelConfigured,
    dataDir,
    notifications,
    liveActivities,
    jobs,
    events: withModelCapture(events, process.env.RRHH_CAPTURE_DIR, (code) => logger.warn(code)),
    onTicketChange: ticketChanges,
    ticketBoardEnabled,
    ...phoneCallSettings(process.env),
    messaging: messaging ? createMessagingContextLoader(prisma) : undefined,
    web: createWebProvider(),
    cloudAgent,
  });

  const jobHost: JobWorkerHost =
    inMemoryJobs ??
    withRunWorker(
      new RunWorkerHost(prisma, realtime),
      createReservedGraphileJobWorkerHost(pool, {
        concurrency,
      }),
    );

  const jobHandlers = createBackgroundJobHandlers({
    mcp,
    memory:localMemory,
    executor,
    prisma,
    sandbox,
    home,
    artifacts,
    jobs,
    events,
    workerId: process.pid.toString(),
    runtime,
    secretStore: secrets,
    memoryProviders,
    deploymentModelKey,
    deploymentModelConfigured,
    messaging,
    cloudAgent,
    followUpNotifications: notifications,
    notifications: nativeNotifications,
    webPush,
    dataDir,
  });
  let reminderSweep: Promise<void> | undefined;
  let nextReminderSweep = 0;
  const reconciler = createJobReconciler({
    prisma,
    jobs,
    workflowVideo: { artifacts, secretStore: secrets, maxUploadSizeBytes: uploadSizeFromEnv(process.env) },
    sandbox,
    events,
    notifications,
    leadership: createPostgresReconciliationLeadership(pool),
    reconcileModelCredits: createModelCreditReconciler({
      prisma,
      lookup: deploymentModelUsageLookup(),
    }),
    reconcileCloudAgents: () => reconcileCloudAgents({ prisma, jobs, cloudAgent }),
    reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs }),
    reconcileRoutineRetryNotices: inMemoryJobs
      ? undefined
      : createRoutineRetryNoticeReconciler(pool, (runId) =>
          executor.notifyRoutineRetryAttemptsExhausted(runId),
        ),
    reconcileSecurityEventRetention: createSecurityEventPruner(
      prisma,
      securityEventRetentionDays(),
    ),
    reconcileRoutineEventRetention: createRoutineEventPruner(prisma),
    reconcileMicoScriptDeliveryRetention: createMicoScriptDeliveryPruner(prisma),
    reconcileHomeStorage: homeStorageSweeper(home),
    // The unanswered-request reminder shares this step, so only the leading worker sends it.
    reconcileTaskReminders: async () => {
      if (!shutdown.signal.aborted && !reminderSweep && Date.now() >= nextReminderSweep) {
        nextReminderSweep = Date.now() + 5 * 60_000;
        reminderSweep = sweepRequestReminders({
          prisma, notifications, signal: shutdown.signal, settings: (userId) => webPush.settings(userId),
        }).then(() => undefined).catch(() => { logger.warn("request_reminder.sweep_failed"); })
          .finally(() => { reminderSweep = undefined; });
      }
      await reconcileTaskReminders({ prisma, notifications });
    },
    reconcileLocalMemoryReviews: () => reconcileLocalMemoryReviews(prisma,jobs),
    reconcileThreadDeletions: () => reconcileThreadDeletions({ prisma, artifacts, dataDir }),
    // Only the worker sends the pc_away push, as it does task reminders; the API's pass skips it.
    reconcilePcWaitingRuns: createPcWaitReconciler({
      prisma, jobs, sandbox, events,
      notices: (now) => sweepPcAwayNotices({ prisma, notifications, now }),
    }),
  });
  let stopHealth: (() => Promise<void>) | undefined;
  const shutdown = new AbortController();
  let refreshing:Promise<void>|undefined;
  const panelTimer=setInterval(()=>{
    if(!refreshing)refreshing=refreshDashboards(prisma,stack.connector).catch(()=>{logger.warn("dashboard.refresh_failed");}).finally(()=>{refreshing=undefined;});
  },30000);
  panelTimer.unref();
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    shutdown.abort();
    clearInterval(panelTimer);
    await refreshing;
    try {
      await stopHealth?.();
      webPush.stop();
      liveActivities?.stop();
      await reconciler.stop();
      await reminderSweep;
      await jobHost.stop();
      await jobs.close();
      await secrets.close();
      await realtime.close();
      await tailnets.close();
      await mcp.close();
      await prisma.$disconnect().catch(() => undefined);
      await pool.end().catch(() => undefined);
    } finally {
      await analytics?.flush();
      await shutdownPiTelemetry();
      await logger.flush({ timeoutMs: 2_000 });
    }
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
  // graphile-worker fires completeJob() without awaiting it. When pool.connect()
  // then hits Postgres 53300, that rejection is unhandled. Exiting here is the
  // crash loop: Docker restarts the process before Postgres has reaped the old
  // backends, so the next boot cannot connect either. Stay up on that rejection
  // only — do not resume after uncaughtException (Node leaves the process in an
  // undefined state).
  process.on("uncaughtException", (error) => {
    logger.error("uncaughtException", error);
    void stop().finally(() => process.exit(1));
  });
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandledRejection", reason);
    if (isTooManyDatabaseConnections(reason)) return;
    void stop().finally(() => process.exit(1));
  });

  // Direct runs may already be active while the scheduler waits for capacity.
  // Keep retrying without exiting; the handlers above drain them on shutdown.
  for (let attempt = 0; !stopping; attempt += 1) {
    try {
      await jobHost.start(jobHandlers);
      break;
    } catch (error) {
      if (stopping) return;
      if (!isTooManyDatabaseConnections(error)) {
        await stop();
        throw error;
      }
      logger.error("worker job host start waiting on database capacity", error);
      await sleep(databaseCapacityBackoffMs(attempt), undefined, { signal: shutdown.signal }).catch(
        () => undefined,
      );
    }
  }
  if (stopping) return;
  webPush.start();
  liveActivities?.start();
  reconciler.start();
  stopHealth = startWorkerHealth(reconciler.lastCompletedAt);
  // Off unless set: rebuild the warm turn context of conversations active in the last N
  // minutes, in the background, one conversation at a time (specs/warm-turn-context).
  const prewarmMinutes = Number(process.env.MYCELLIOS_WARM_CONTEXT_PREWARM_MINUTES ?? "0");
  if (Number.isFinite(prewarmMinutes) && prewarmMinutes > 0) {
    void executor
      .prewarmTurnContext({ minutes: Math.min(prewarmMinutes, 24 * 60), signal: shutdown.signal })
      .then((threads) => logger.info("warm.prewarmed", { "warm.threads": threads }))
      .catch((error: unknown) => logger.warn("warm.prewarm_failed", { error: error instanceof Error ? error.name : "unknown" }));
  }
  // Open the tool sessions of recently active Micos before their first turn arrives.
  void warmToolSessions({ prisma, connector: stack.connector }, { signal: shutdown.signal });

  // The timer is unref'd, so it never keeps a stopping worker alive.
  startEventLoopDelayReport(logger);
  logger.info("worker ready", {
    degraded: secrets.describe().capabilities.degraded ?? false,
    "sandbox.boat.enabled": sandboxProvider === "boat",
  });
}

// The worker only does cross-tenant work: job dispatch, reconcilers, leadership and
// realtime, all keyed by ids rather than a signed-in user. This is its one
// row-level security bypass; jobs re-enter it explicitly (see wakeup.ts).
runAsSystem("worker process", main).catch(async (error) => {
  logger.error("worker startup failed", error);
  await logger.flush({ timeoutMs: 2_000 });
  // jobHost.start retries 53300 without bound above, so a saturated Postgres at
  // that step does not reach here. Other startup failures still exit.
  process.exit(1);
});
