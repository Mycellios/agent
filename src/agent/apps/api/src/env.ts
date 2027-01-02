import type { KeyObject } from "node:crypto";
import { ownerOriginKey } from "./centinela-owner-proof.js";
import { DEFAULT_REALTIME_MINI_PRICES, sharedComposioEnabled, type TelegramBotCredentials } from "@mycellios/adapters";
import type { RealtimeCreditsConfig } from "./voice-realtime-credits.js";
import { readEnv } from "@mycellios/core/legacy-env";
import { networkSpeechIdentityIds } from "./network-speech-placement.js";
import {
  boatApiKeyFromEnv,
  boatApiUrlFromEnv,
  mcpStdioOptionsFromEnv,
  resolveCloudAgentProvider,
  resolveDeploymentModel,
  resolveSandboxProvider,
  secretStoreOptionsFromEnv,
  telegramBotsFromEnv,
} from "@mycellios/adapters";
import type { OidcConfig, QaAccountConfig } from "@mycellios/auth";
import { qaAccountFromEnv } from "@mycellios/auth";
import type { MinimumClientBuilds } from "@mycellios/contracts";
import {
  DEFAULT_MODEL_CONTEXT_WINDOW,
  DEFAULT_MODEL_MAX_TOKENS,
  DEFAULT_SPACE_MEMBER_LIMIT,
  DESKTOP_VERSION_PATTERN,
  MAX_MODEL_CONTEXT_WINDOW,
  MAX_MODEL_MAX_TOKENS,
  MAX_SPACE_MEMBER_LIMIT,
  parseMinimumClientBuilds,
} from "@mycellios/contracts";
import {
  phoneCallSettings,
  resolveAuthSecret,
  resolveContentEncryption,
  resolveEncryptionKey,
  resolveScreenProxySecret,
  resolveSupervisorToken,
  uploadSizeFromEnv,
} from "@mycellios/core";
import { monitoringPseudonymSecret } from "@mycellios/logging";

export { resolveCloudAgentProvider, resolveSandboxProvider } from "@mycellios/adapters";

export interface AppEnv {
  /** Optional composition-root policy; ordinary deployments keep the auth default. */
  authSessionDurationSeconds?: number;
  passwordAuth?: boolean;
  /** Opt-in Have I Been Pwned check for new passwords. Default off: it calls an outside service. */
  breachedPasswordCheck?: boolean;
  /** AUTH_RATE_LIMIT_ENABLED; unset keeps sign-in limits tied to NODE_ENV=production. */
  authRateLimit?: boolean;
  oidc?: OidcConfig;
  devPairing?: boolean;
  mycelliosSso?: boolean;
  /** The dedicated release QA account (MYCELLIOS_QA_ACCOUNT_EMAIL and _PASSWORD_HASH); unset keeps it closed. */
  qaAccount?: QaAccountConfig;
  /** Dedicated key to confirm the Centinela owner for PRE; unset or malformed keeps it closed. */
  centinelaOwnerKey?: KeyObject;
  /** Why a QA account configuration that is present was ignored. */
  qaAccountIssue?: string;
  /** Desktop releases below this version are asked to update before continuing. */
  desktopMinimumVersion?: string;
  /** Operator-approved speech replicas with current physical contribution evidence. */
  mycelliosNetworkSpeechIdentityIds?: string[];
  mycelliosAntseedSpeechUserId?: string;
  mycelliosZonosSpeechUserId?: string;
  mycelliosNetworkTranscriptionIdentityIds?: string[];
  /** Realtime Mico calls on the person's own OpenAI voice key, or on Credits (specs/realtime-mico-calls); off by default. */
  realtimeCalls?: RealtimeCallsConfig;
  lens?: { key:string; walletSecret:string };
  /** Live transcription of voice turns on the person's own Gemini key; off unless MYCELLIOS_LIVE_TRANSCRIPTION=gemini. */
  liveTranscription?: LiveTranscriptionConfig;
  defaultModelMaxTokens?: number;
  defaultModelContextWindow?: number;
  nodeEnv: string;
  desktopStackToken?: string;
  /** WhatsApp linked-device connector routes (specs/whatsapp-linked-device); off by default. */
  whatsappDeviceEnabled?: boolean;
  /**
   * People invited to Spaces (specs/space-members): MYCELLIOS_SPACE_MEMBERS_ENABLED, at most
   * MYCELLIOS_SPACE_MEMBER_LIMIT people per Space. Off by default.
   */
  spaceMembers?: { limit: number };
  micoScriptsEnabled?: boolean;
  micoRoutineApiEnabled?: boolean;
  databaseUrl: string;
  realtimeDatabaseUrl: string;
  authSecret: string;
  authUrl: string;
  webOrigin: string;
  /** `<TEAM_ID>.<bundle id>` of iOS apps that may use this domain's passkeys. */
  passkeyAppleAppIds: string[];
  /** SHA-256 signing certificate fingerprints of Android apps that may use this domain's passkeys. */
  passkeyAndroidCertFingerprints: string[];
  privacyPolicyUrl?: string;
  apiUrl: string;
  apiHost: string;
  /** Proxies whose forwarded client address is believed; empty means local networks. */
  trustedProxies: string[];
  /** The header those proxies set. */
  clientIpHeader: string;
  signupsEnabled: string | undefined;
  signupAllowlist: string | undefined;
  encryptionKey: string;
  /** CONTENT_ENCRYPTION: whether new content is encrypted at rest. */
  contentEncryption: boolean;
  dataDir: string;
  /** Opt-in Pi JSONL session recording under DATA_DIR/pi-sessions. Default off. */
  piSessionRecording: boolean;
  ticketBoardEnabled: boolean;
  phoneCallsEnabled: boolean;
  phoneCallRingSeconds: number;
  phoneCallCooldownMinutes: number;
  maxUploadSizeBytes: number;
  sandboxSupervisorUrl: string;
  sandboxSupervisorToken: string | undefined;
  screenProxySecret: string;
  sandboxProvider: string;
  cloudAgentProvider: string;
  cloudAgentSpaceId: string | undefined;
  cursorApiKey: string | undefined;
  agentRuntime: string;
  deploymentModelKey: string | undefined;
  /** The deployment default model can run; see resolveDeploymentModel. */
  deploymentModelConfigured: boolean;
  /** The deployment default model runs on the host's credentials rather than a key. */
  deploymentModelHostCredentials: boolean;
  e2bApiKey: string | undefined;
  daytonaApiKey: string | undefined;
  daytonaApiUrl: string | undefined;
  daytonaTarget: string | undefined;
  boatApiKey: string | undefined;
  boatApiUrl: string | undefined;
  composioApiKey: string | undefined;
  /** The deployment's own Composio account serves people only when this is on (default off). */
  sharedComposioEnabled: boolean;
  /** X replies from the browser extension; on unless the operator turns them off. */
  browserXEnabled: boolean;
  /** Optional integrations.sh-compatible catalog base URL. */
  integrationsCatalogUrl: string | undefined;
  pipedreamClientId: string | undefined;
  pipedreamClientSecret: string | undefined;
  pipedreamProjectId: string | undefined;
  pipedreamEnvironment: "development" | "production";
  sendblueApiKeyId: string | undefined;
  sendblueApiSecret: string | undefined;
  sendblueSigningSecret: string | undefined;
  sendbluePhoneNumber: string | undefined;
  expoAccessToken: string | undefined;
  smtpUrl: string | undefined;
  emailProvider?: string;
  emailApiKey?: string;
  emailFrom: string | undefined;
  /** Mailbox for manual central-account deletion requests. */
  privacyContact?: string;
  privacySmtpUrl?: string;
  privacyEmailFrom?: string;
  /** Billing turns on only when all three are set; self-hosted installs leave them unset. */
  stripeSecretKey: string | undefined;
  stripeWebhookSecret: string | undefined;
  stripePriceId: string | undefined;
  emailEmulator: boolean;
  slackClientId?: string;
  slackClientSecret?: string;
  /** People connect their own Discord bots (specs/agent-discord-channel/spec.md). */
  discordInstallsEnabled?: boolean;
  /** People connect their own WhatsApp agents (specs/whatsapp-agent-platform/spec.md). */
  whatsappAgentInstallsEnabled?: boolean;
  slackBotToken: string | undefined;
  slackSigningSecret: string | undefined;
  whatsappAccessToken: string | undefined;
  whatsappPhoneNumberId: string | undefined;
  whatsappAppSecret: string | undefined;
  whatsappVerifyToken: string | undefined;
  telegramBotToken: string | undefined;
  telegramWebhookSecret: string | undefined;
  /** Extra named Telegram bots (TELEGRAM_BOT_TOKEN_<NAME>), e.g. one per space. */
  telegramBots?: TelegramBotCredentials[];
  larkAppId: string | undefined;
  larkAppSecret: string | undefined;
  larkVerificationToken: string | undefined;
  larkEncryptKey: string | undefined;
  larkDomain: string | undefined;
  /** Discord bot token; the API holds its gateway connection. */
  discordBotToken: string | undefined;
  /** Unknown chat senders auto-provision their own accounts when true. */
  messagingOpenSignup: boolean;
  /** Bot that owns team/external chat rooms on the messaging surface. */
  teamChatBotId: string | undefined;
  /** Optional model override for ambient engagement judging. */
  teamChatJudgeProvider: string | undefined;
  teamChatJudgeModel: string | undefined;
  defaultProvider: string;
  defaultModel: string;
  wakeupDriver: string;
  mcpStdioEnabled: boolean;
  mcpStdioAllowedCommands: string[];
  /** Package dir, install/startup timeouts and idle reaping for stdio MCP servers. */
  mcpStdio: ReturnType<typeof mcpStdioOptionsFromEnv>;
  /** Deployment-owner escape for remote MCP on RFC1918 / Docker-network hosts. */
  mcpAllowPrivateEndpoint: boolean;
  port: number;
  gitSha: string | undefined;
  productReleaseVersion?: string | undefined;
  /** Oldest client build per kind the API still serves (MYCELLIOS_MIN_CLIENT_BUILD). */
  minimumClientBuilds?: MinimumClientBuilds;
  /** Browser error reporting, served to the web app at runtime. The DSN is public by design. */
  browserMonitoring:
    | { dsn: string; environment?: string; release?: string; pseudonymSecret?: string }
    | undefined;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  secretStoreOptionsFromEnv(source);
  const issuer = optional(source.OIDC_ISSUER);
  const clientId = optional(source.OIDC_CLIENT_ID);
  const clientSecret = optional(source.OIDC_CLIENT_SECRET);
  const credentials = [issuer, clientId, clientSecret];
  if (credentials.some(Boolean) && !credentials.every(Boolean)) {
    throw new Error(
      "OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be configured together",
    );
  }
  if (issuer) {
    try {
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
        throw new Error();
    } catch {
      throw new Error("OIDC_ISSUER must be an HTTPS issuer URL");
    }
  }
  for (const key of [
    "AUTH_PASSWORD_ENABLED",
    "AUTH_BREACHED_PASSWORD_CHECK_ENABLED",
    "AUTH_RATE_LIMIT_ENABLED",
    "OIDC_ALLOW_SIGNUP_BYPASS",
    "MYCELLIOS_SSO_ENABLED",
  ]) {
    const value = source[key];
    if (value && !["true", "false"].includes(value))
      throw new Error(`${key} must be true or false`);
  }
  const passwordAuth = source.AUTH_PASSWORD_ENABLED !== "false";
  const defaultModelMaxTokens = Number(source.DEFAULT_MODEL_MAX_TOKENS ?? DEFAULT_MODEL_MAX_TOKENS);
  const defaultModelContextWindow = Number(
    source.DEFAULT_MODEL_CONTEXT_WINDOW ?? DEFAULT_MODEL_CONTEXT_WINDOW,
  );
  if (
    !Number.isSafeInteger(defaultModelMaxTokens) ||
    defaultModelMaxTokens < 1 ||
    defaultModelMaxTokens > MAX_MODEL_MAX_TOKENS ||
    !Number.isSafeInteger(defaultModelContextWindow) ||
    defaultModelContextWindow > MAX_MODEL_CONTEXT_WINDOW ||
    defaultModelContextWindow <= defaultModelMaxTokens
  )
    throw new Error("Invalid default model limits");
  if (!passwordAuth && !issuer)
    throw new Error("AUTH_PASSWORD_ENABLED=false requires OIDC configuration");
  const oidc =
    issuer && clientId && clientSecret
      ? {
          issuer,
          clientId,
          clientSecret,
          name: optional(source.OIDC_NAME) ?? "SSO",
          scopes: (optional(source.OIDC_SCOPES) ?? "openid email profile")
            .split(/[\s,]+/)
            .filter(Boolean),
          allowSignupBypass: source.OIDC_ALLOW_SIGNUP_BYPASS === "true",
        }
      : undefined;
  const authSecret = resolveAuthSecret(source);
  const sessionDuration = optional(source.AUTH_SESSION_DURATION_SECONDS);
  const authSessionDurationSeconds =
    sessionDuration === undefined ? undefined : Number(sessionDuration);
  if (
    authSessionDurationSeconds !== undefined &&
    (!Number.isSafeInteger(authSessionDurationSeconds) ||
      authSessionDurationSeconds < 86400 ||
      authSessionDurationSeconds > 90 * 86400)
  )
    throw new Error("AUTH_SESSION_DURATION_SECONDS must be between one and ninety days");
  if (source.MYCELLIOS_SSO_ENABLED === "true" && !oidc)
    throw new Error("Mycellios account connection requires OIDC");
  const desktopMinimumVersion = optional(source.MYCELLIOS_DESKTOP_MINIMUM_VERSION);
  if (desktopMinimumVersion !== undefined && !DESKTOP_VERSION_PATTERN.test(desktopMinimumVersion))
    throw new Error("MYCELLIOS_DESKTOP_MINIMUM_VERSION must be a major.minor.patch version");
  const qa = qaAccountFromEnv(source);
  const sandboxProvider = resolveSandboxProvider(source);
  const cloudAgentProvider = resolveCloudAgentProvider(source);
  const deploymentModel = resolveDeploymentModel(source);
  return {
    authSessionDurationSeconds,
    passwordAuth,
    breachedPasswordCheck: source.AUTH_BREACHED_PASSWORD_CHECK_ENABLED === "true",
    authRateLimit: source.AUTH_RATE_LIMIT_ENABLED
      ? source.AUTH_RATE_LIMIT_ENABLED === "true"
      : undefined,
    oidc,
    devPairing:
      source.NODE_ENV === "production" && source.MYCELLIOS_DEV_PAIRING_ENABLED === "true",
    mycelliosSso: source.MYCELLIOS_SSO_ENABLED === "true" && Boolean(oidc),
    qaAccount: qa.account,
    qaAccountIssue: qa.issue,
    centinelaOwnerKey: ownerOriginKey(optional(source.MYCELLIOS_CENTINELA_OWNER_KEY)),
    desktopMinimumVersion,
    defaultModelMaxTokens,
    defaultModelContextWindow,
    nodeEnv: source.NODE_ENV ?? "",
    databaseUrl: required(source, "DATABASE_URL"),
    realtimeDatabaseUrl: source.REALTIME_DATABASE_URL ?? required(source, "DATABASE_URL"),
    desktopStackToken: optional(readEnv("DESKTOP_STACK_TOKEN", source)),
    whatsappDeviceEnabled: source.MYCELLIOS_WHATSAPP_DEVICE_ENABLED === "true",
    spaceMembers: spaceMembersFromEnv(source),
    micoScriptsEnabled: source.MYCELLIOS_MICO_SCRIPTS_ENABLED === "true",
    micoRoutineApiEnabled: source.MYCELLIOS_MICO_ROUTINE_API_ENABLED === "true",
    authSecret,
    authUrl: source.BETTER_AUTH_URL ?? source.WEB_ORIGIN ?? "http://127.0.0.1:5173",
    webOrigin: source.WEB_ORIGIN ?? "http://127.0.0.1:5173",
    passkeyAppleAppIds: list(source.PASSKEY_APPLE_APP_IDS),
    passkeyAndroidCertFingerprints: androidCertFingerprints(source.PASSKEY_ANDROID_CERT_SHA256),
    privacyPolicyUrl: optional(source.PRIVACY_POLICY_URL),
    apiUrl: source.API_URL ?? "http://127.0.0.1:3100",
    apiHost: source.API_HOST ?? "127.0.0.1",
    trustedProxies: (source.TRUSTED_PROXIES ?? "")
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter(Boolean),
    clientIpHeader: optional(source.CLIENT_IP_HEADER)?.toLowerCase() ?? "x-forwarded-for",
    signupsEnabled: source.SIGNUPS_ENABLED,
    signupAllowlist: source.SIGNUP_ALLOWLIST,
    encryptionKey: resolveEncryptionKey(source),
    contentEncryption: resolveContentEncryption(source),
    dataDir: source.DATA_DIR ?? "./data",
    piSessionRecording: source.PI_SESSION_RECORDING === "true",
    ticketBoardEnabled: source.TICKET_BOARD_ENABLED === "true",
    ...phoneCallSettings(source),
    maxUploadSizeBytes: uploadSizeFromEnv(source),
    sandboxSupervisorUrl: source.SANDBOX_SUPERVISOR_URL ?? "http://127.0.0.1:7091",
    sandboxSupervisorToken:
      sandboxProvider === "docker" ? resolveSupervisorToken(source) : undefined,
    screenProxySecret: resolveScreenProxySecret(source),
    sandboxProvider,
    cloudAgentProvider,
    cloudAgentSpaceId: optional(source.CLOUD_AGENT_SPACE_ID),
    cursorApiKey: optional(source.CURSOR_API_KEY),
    agentRuntime: source.AGENT_RUNTIME ?? "pi",
    // Provider, model and key resolve together: see resolveDeploymentModel.
    deploymentModelKey: deploymentModel.key,
    deploymentModelConfigured: deploymentModel.configured,
    deploymentModelHostCredentials: deploymentModel.hostCredentials,
    e2bApiKey: source.E2B_API_KEY,
    daytonaApiKey: source.DAYTONA_API_KEY,
    daytonaApiUrl: source.DAYTONA_API_URL,
    daytonaTarget: source.DAYTONA_TARGET,
    boatApiKey: boatApiKeyFromEnv(source),
    boatApiUrl: boatApiUrlFromEnv(source),
    composioApiKey: source.COMPOSIO_API_KEY,
    sharedComposioEnabled: sharedComposioEnabled(source),
    browserXEnabled: source.MYCELLIOS_BROWSER_X_ENABLED !== "false",
    integrationsCatalogUrl: optional(source.INTEGRATIONS_CATALOG_URL),
    pipedreamClientId: optional(source.PIPEDREAM_CLIENT_ID),
    pipedreamClientSecret: optional(source.PIPEDREAM_CLIENT_SECRET),
    pipedreamProjectId: optional(source.PIPEDREAM_PROJECT_ID),
    pipedreamEnvironment:
      source.PIPEDREAM_ENVIRONMENT === "production" ? "production" : "development",
    sendblueApiKeyId: optional(source.SENDBLUE_API_KEY_ID),
    sendblueApiSecret: optional(source.SENDBLUE_API_SECRET),
    sendblueSigningSecret: optional(source.SENDBLUE_SIGNING_SECRET),
    sendbluePhoneNumber: optional(source.SENDBLUE_PHONE_NUMBER),
    expoAccessToken: optional(source.EXPO_ACCESS_TOKEN),
    smtpUrl: optional(source.SMTP_URL),
    emailProvider: optional(source.EMAIL_PROVIDER),
    emailApiKey: optional(source.EMAIL_API_KEY),
    emailFrom: optional(source.EMAIL_FROM),
    privacyContact: optional(source.MYCELLIOS_PRIVACY_CONTACT),
    privacySmtpUrl: optional(source.MYCELLIOS_PRIVACY_SMTP_URL),
    privacyEmailFrom: optional(source.MYCELLIOS_PRIVACY_EMAIL_FROM),
    stripeSecretKey: optional(source.STRIPE_SECRET_KEY),
    stripeWebhookSecret: optional(source.STRIPE_WEBHOOK_SECRET),
    stripePriceId: optional(source.STRIPE_PRICE_ID),
    emailEmulator: source.EMAIL_EMULATOR === "true" && source.NODE_ENV !== "production",
    slackClientId: optional(source.SLACK_CLIENT_ID),
    slackClientSecret: optional(source.SLACK_CLIENT_SECRET),
    discordInstallsEnabled: source.DISCORD_INSTALLS_ENABLED?.trim() === "true",
    whatsappAgentInstallsEnabled: source.WHATSAPP_AGENT_INSTALLS_ENABLED?.trim() === "true",
    slackBotToken: optional(source.SLACK_BOT_TOKEN),
    slackSigningSecret: optional(source.SLACK_SIGNING_SECRET),
    whatsappAccessToken: optional(source.WHATSAPP_ACCESS_TOKEN),
    whatsappPhoneNumberId: optional(source.WHATSAPP_PHONE_NUMBER_ID),
    whatsappAppSecret: optional(source.WHATSAPP_APP_SECRET),
    whatsappVerifyToken: optional(source.WHATSAPP_VERIFY_TOKEN),
    telegramBotToken: optional(source.TELEGRAM_BOT_TOKEN),
    telegramWebhookSecret: optional(source.TELEGRAM_WEBHOOK_SECRET_TOKEN),
    telegramBots: telegramBotsFromEnv(source),
    larkAppId: optional(source.LARK_APP_ID),
    larkAppSecret: optional(source.LARK_APP_SECRET),
    larkVerificationToken: optional(source.LARK_VERIFICATION_TOKEN),
    larkEncryptKey: optional(source.LARK_ENCRYPT_KEY),
    larkDomain: optional(source.LARK_DOMAIN),
    discordBotToken: optional(source.DISCORD_BOT_TOKEN),
    messagingOpenSignup: source.MESSAGING_OPEN_SIGNUP === "true",
    teamChatBotId: optional(source.TEAM_CHAT_BOT_ID) ?? optional(source.SLACK_RAKAZO_BOT_ID),
    teamChatJudgeProvider: optional(source.TEAM_CHAT_JUDGE_PROVIDER),
    teamChatJudgeModel: optional(source.TEAM_CHAT_JUDGE_MODEL),
    defaultProvider: deploymentModel.provider,
    defaultModel: deploymentModel.model,
    wakeupDriver: source.WAKEUP_DRIVER ?? "graphile",
    mcpStdioEnabled: source.MCP_STDIO_ENABLED === "true",
    mcpStdioAllowedCommands: (source.MCP_STDIO_ALLOWED_COMMANDS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    mcpStdio: mcpStdioOptionsFromEnv(source),
    mcpAllowPrivateEndpoint: source.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
    mycelliosNetworkSpeechIdentityIds: networkSpeechIdentityIds(source.MYCELLIOS_NETWORK_SPEECH_IDENTITIES),
    ...(source.MYCELLIOS_ZONOS_SPEECH_USER_ID?.trim() && {
      mycelliosZonosSpeechUserId: source.MYCELLIOS_ZONOS_SPEECH_USER_ID.trim(),
    }),
    ...(source.MYCELLIOS_ANTSEED_SPEECH_USER_ID?.trim() ? {
      mycelliosAntseedSpeechUserId: source.MYCELLIOS_ANTSEED_SPEECH_USER_ID.trim(),
    } : {}),
    mycelliosNetworkTranscriptionIdentityIds: networkSpeechIdentityIds(source.MYCELLIOS_NETWORK_TRANSCRIPTION_IDENTITIES),
    realtimeCalls: realtimeCallsFromEnv(source),
    lens: source.MYCELLIOS_LENS_ENABLED==="true" && source.MYCELLIOS_LENS_SERVICE_KEY?.trim() &&
      (source.MYCELLIOS_VOICE_WALLET_SECRET?.length ?? 0)>=32
      ? { key:source.MYCELLIOS_LENS_SERVICE_KEY.trim(), walletSecret:source.MYCELLIOS_VOICE_WALLET_SECRET! } : undefined,
    liveTranscription: liveTranscriptionFromEnv(source),
    port: Number(source.API_PORT ?? 3100),
    gitSha: optional(source.GIT_SHA) ?? optional(readEnv("GIT_SHA", source)),
    productReleaseVersion: optional(source.MYCELLIOS_RELEASE_VERSION),
    minimumClientBuilds: parseMinimumClientBuilds(readEnv("MIN_CLIENT_BUILD", source)),
    browserMonitoring: browserMonitoringFromEnv(source),
  };
}

function required(source: NodeJS.ProcessEnv, key: string): string {
  const value = source[key];
  if (!value) throw new Error(`Missing ${key}`);
  return value;
}

function browserMonitoringFromEnv(source: NodeJS.ProcessEnv): AppEnv["browserMonitoring"] {
  const dsn = optional(source.SENTRY_BROWSER_DSN);
  if (!dsn) return undefined;
  const sha = optional(source.GIT_SHA);
  return {
    dsn,
    environment: optional(source.SENTRY_ENVIRONMENT),
    release: optional(source.SENTRY_RELEASE) ?? (sha === "unknown" ? undefined : sha),
    pseudonymSecret: monitoringPseudonymSecret(source),
  };
}

function spaceMembersFromEnv(source: NodeJS.ProcessEnv): AppEnv["spaceMembers"] {
  if (source.MYCELLIOS_SPACE_MEMBERS_ENABLED !== "true") return undefined;
  const raw = optional(source.MYCELLIOS_SPACE_MEMBER_LIMIT);
  const limit = raw === undefined ? DEFAULT_SPACE_MEMBER_LIMIT : Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > MAX_SPACE_MEMBER_LIMIT)
    throw new Error(
      `MYCELLIOS_SPACE_MEMBER_LIMIT must be a whole number from 2 to ${MAX_SPACE_MEMBER_LIMIT}`,
    );
  return { limit };
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(/[\s,]+/).filter(Boolean);
}

/** SHA-256 signing certificate fingerprints, normalized to the `AA:BB:…` form Digital Asset Links uses. */
function androidCertFingerprints(value: string | undefined): string[] {
  return list(value).map((fingerprint) => {
    const hex = fingerprint.replace(/:/g, "");
    if (!/^[0-9a-f]{64}$/i.test(hex)) {
      throw new Error("PASSKEY_ANDROID_CERT_SHA256 must list SHA-256 fingerprints");
    }
    return hex.toUpperCase().match(/../g)!.join(":");
  });
}

const REALTIME_IDENTIFIER = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export type LiveTranscriptionConfig = { provider: "gemini"; model: string };

/**
 * MYCELLIOS_LIVE_TRANSCRIPTION=gemini streams a voice turn's audio through the API to Gemini
 * on the person's own key. Empty is off; anything else fails
 * startup so a typo never silently disables it.
 */
export function liveTranscriptionFromEnv(
  source: Record<string, string | undefined>,
): LiveTranscriptionConfig | undefined {
  const provider = source.MYCELLIOS_LIVE_TRANSCRIPTION?.trim();
  if (!provider) return undefined;
  if (provider !== "gemini") throw new Error("MYCELLIOS_LIVE_TRANSCRIPTION must be gemini or empty");
  const model = source.MYCELLIOS_LIVE_TRANSCRIPTION_MODEL?.trim() || "gemini-transcribe-live-1";
  if (!REALTIME_IDENTIFIER.test(model)) throw new Error("MYCELLIOS_LIVE_TRANSCRIPTION_MODEL must be a model id");
  return { provider, model };
}

export type RealtimeCallsConfig = {
  qwenKey?: string;
  omniKey?: string;
  walletSecret?: string;
  model: string;
  voice: string;
  transcriptionModel: string;
  /** Calls paid with the person's Credits on the operator's key; absent without that key. */
  credits?: RealtimeCreditsConfig;
};

/**
 * MYCELLIOS_REALTIME_CALLS=true turns realtime calls on; the model ids are operator choices.
 * MYCELLIOS_REALTIME_CREDITS_API_KEY also lets people without their own key pay with Credits,
 * at OpenAI's list price (MYCELLIOS_REALTIME_CREDITS_PRICES overrides figures) and no margin.
 */
export function realtimeCallsFromEnv(source: Record<string, string | undefined>): RealtimeCallsConfig | undefined {
  const omniKey = (source.MYCELLIOS_VOICE_WALLET_SECRET?.length ?? 0) >= 32
    ? source.MYCELLIOS_OMNI_VOICE_API_KEY?.trim() : undefined;
  const qwenKey = source.MYCELLIOS_QWEN_VOICE_API_KEY?.trim();
  if (source.MYCELLIOS_REALTIME_CALLS !== "true" && (!(qwenKey || omniKey) || source.MYCELLIOS_REALTIME_CALLS?.trim())) return undefined;
  const pick = (name: string, fallback: string) => {
    const value = source[name]?.trim();
    if (!value) return fallback;
    if (!REALTIME_IDENTIFIER.test(value)) throw new Error(`${name} must be a model or voice id`);
    return value;
  };
  return {
    ...(qwenKey ? { qwenKey } : {}),
    ...(omniKey ? { omniKey } : {}),
    ...((qwenKey || omniKey) && (source.MYCELLIOS_VOICE_WALLET_SECRET?.length ?? 0) >= 32
      ? { walletSecret: source.MYCELLIOS_VOICE_WALLET_SECRET } : {}),
    model: pick("MYCELLIOS_REALTIME_MODEL", "gpt-realtime-2.1"),
    voice: pick("MYCELLIOS_REALTIME_VOICE", "marin"),
    transcriptionModel: pick("MYCELLIOS_REALTIME_TRANSCRIPTION_MODEL", "gpt-4o-mini-transcribe"),
    credits: realtimeCreditsFromEnv(source, pick),
  };
}

function realtimeCreditsFromEnv(
  source: Record<string, string | undefined>,
  pick: (name: string, fallback: string) => string,
): RealtimeCreditsConfig | undefined {
  const apiKey = source.MYCELLIOS_REALTIME_CREDITS_API_KEY?.trim();
  if (!apiKey) return undefined;
  const number = (name: string, fallback: number, max: number) => {
    const raw = source[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > max) throw new Error(`${name} must be a positive number up to ${max}`);
    return value;
  };
  const prices = { ...DEFAULT_REALTIME_MINI_PRICES };
  const override = source.MYCELLIOS_REALTIME_CREDITS_PRICES?.trim();
  if (override) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(override);
    } catch {
      throw new Error("MYCELLIOS_REALTIME_CREDITS_PRICES must be JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("MYCELLIOS_REALTIME_CREDITS_PRICES must be an object");
    for (const [key, value] of Object.entries(parsed)) {
      if (!(key in prices) || typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000)
        throw new Error(`MYCELLIOS_REALTIME_CREDITS_PRICES has an invalid ${key}`);
      prices[key as keyof typeof prices] = value;
    }
  }
  return {
    apiKey,
    model: pick("MYCELLIOS_REALTIME_CREDITS_MODEL", "gpt-realtime-2.1-mini"),
    maxMinutes: number("MYCELLIOS_REALTIME_CREDITS_MAX_MINUTES", 15, 60),
    holdUsd: number("MYCELLIOS_REALTIME_CREDITS_HOLD_USD", 1, 20),
    prices,
  };
}
