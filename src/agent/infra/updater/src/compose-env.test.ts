import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ENV_PREFIX, legacyEnvName } from "@mycellios/core/legacy-env";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * The api and worker containers get an explicit environment allowlist instead of the whole
 * `.env`, so a process (and every command it spawns) only sees the settings it reads. These
 * tests derive what each process reads from its source and fail when a compose file forgets a
 * key it needs, or passes one it does not.
 */

interface ComposeService {
  env_file?: unknown;
  /** `KEY:` with no value parses as null: Compose passes it through only when it is set. */
  environment?: Record<string, unknown>;
}

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const composeDir = path.join(repoRoot, "infra/compose");

/** Server packages the api and worker both load. UI and test-only packages are not scanned. */
const SHARED_SOURCES = [
  "packages/adapter-kit/src",
  "packages/adapters/src",
  "packages/auth/src",
  "packages/contracts/src",
  "packages/core/src",
  "packages/db/src",
  "packages/logging/src",
  "packages/memory/src",
];

const SOURCES = {
  api: ["apps/api/src", ...SHARED_SOURCES],
  worker: ["apps/worker/src", ...SHARED_SOURCES],
} as const;

/** Read by code but never passed to the api or worker containers, with the reason. */
const NOT_PASSED = [
  "APPDATA", // host-native agent discovery; never pass a Windows host profile into containers
  "USERPROFILE", // host-native agent discovery; containers keep their own image home
  "HOME", // inherited from the container image, not the operator profile
  "PATH", // inherited from the container image, not the operator executable search path
  "RAKAZO_LOCAL_SERVER_CONFIG", // Desktop's private local-server entry, not the container API entry
  "RAKAZO_PROJECT_LOCAL", // private project-preview isolation; Compose runs the deployed server
  "VITEST", // set by the test runner
  "OWNER_EMAIL", // bootstrap-owner CLI input, passed on its own command line
  "OWNER_PASSWORD", // bootstrap-owner CLI input, passed on its own command line
  "PM2_HOME", // restart-supervisor detection for PM2 hosts; Compose restarts containers
  "INVOCATION_ID", // restart-supervisor detection for systemd hosts; Compose restarts containers
  "CREDENTIALS_DIRECTORY", // only the separate systemd Centinela PRE process reads its credentials
  "RAKAZO_ALLOW_DEV_SECRETS", // development-only escape hatch for placeholder secrets
  "EMAIL_EMULATOR", // ignored when NODE_ENV=production
  "GIT_SHA", // baked into the image at build time; a pass-through entry would unset it
  "SHELL", // host shell for the desktop computer, which only the Electron app runs
  "CLOUDFLARE_ACCOUNT_ID", // written into Pi's environment from stored gateway settings
  "CLOUDFLARE_GATEWAY_ID", // written into Pi's environment from stored gateway settings
  "COMPOSE_PROJECT_NAME", // read by the updater sidecar, which has its own environment
  "RAKAZO_COMPOSE_PROJECT_NAME", // read by the updater sidecar, which has its own environment
  "RAKAZO_IMAGE_TAG", // read by deployment tooling and the updater sidecar, not app processes
  "RAKAZO_IMAGE_TAG_PREVIOUS", // read by the updater sidecar, which has its own environment
  // Container runtime supplies its own hostname.
  "HOSTNAME",
  // Host-native app discovery and shell paths stay on Desktop.
  "AGENT_DESKTOP_HOME",
  "LOCALAPPDATA",
  "MYCELLIOS_GIT_BASH_PATH",
  legacyEnvName("GIT_BASH_PATH"),
  // Desktop password manager sessions and CLI selection stay on the host.
  "BW_SESSION",
  "MIGRATION_OP_BINARY",
  // Desktop local server owns its encryption key and diagnostics.
  "MYCELLIOS_LOCAL_DATA_KEY",
  legacyEnvName("LOCAL_DATA_KEY"),
  "MYCELLIOS_LOCAL_SERVER_CONFIG",
  "MYCELLIOS_LOCAL_SERVER_DIAGNOSTICS",
  // Private project preview isolation is separate from deployed Compose.
  "MYCELLIOS_PROJECT_LOCAL",
  // Light server CLI owns its files, network and owner bootstrap.
  "MYCELLIOS_LIGHT_BUILD",
  "MYCELLIOS_LIGHT_DATA_DIR",
  "MYCELLIOS_LIGHT_DATA_KEY",
  "MYCELLIOS_LIGHT_HOST",
  "MYCELLIOS_LIGHT_MCP_PRIVATE_ENDPOINTS",
  "MYCELLIOS_LIGHT_OWNER_EMAIL",
  "MYCELLIOS_LIGHT_OWNER_PASSWORD",
  "MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE",
  "MYCELLIOS_LIGHT_PORT",
  "MYCELLIOS_LIGHT_PUBLIC_ORIGIN",
  "MYCELLIOS_LIGHT_SCHEMA_DIR",
  "MYCELLIOS_LIGHT_WEB_ROOT",
  // Native media tools use paths local to the executing computer.
  "MYCELLIOS_ANIMATION_ENGINE_DIR",
  "MYCELLIOS_FFMPEG_PATH",
  "MYCELLIOS_VIDEO_TOOLS_DIR",
  "MYCELLIOS_YTDLP_NODE",
  "MYCELLIOS_YTDLP_PATH",
  "RRHH_CAPTURE_DIR",
  // Direction proof belongs to the configured local server.
  "MYCELLIOS_DIRECTION_CONFIG_FILE",
  "MYCELLIOS_DIRECTION_SERVER_ID",
  // Updater owns image selection and rollback.
  "MYCELLIOS_IMAGE_MOVE",
  "MYCELLIOS_IMAGE_PREVIOUS",
  // Runtime image defaults must survive absent operator overrides.
  "MYCELLIOS_RELEASE_VERSION",
  "MYCELLIOS_HOSTED_API_OTLP_ENDPOINT",
  "MYCELLIOS_PROACTIVE_COMPACTION",
  "MYCELLIOS_DEV_PAIRING_ENABLED",
  // Release QA identity stays outside normal installations.
  "MYCELLIOS_QA_ACCOUNT_EMAIL",
  "MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH",
  // Only the official service confirms the Centinela owner for PRE.
  "MYCELLIOS_CENTINELA_OWNER_KEY",
  // Keep the API's rate limiting default.
  "AUTH_RATE_LIMIT_ENABLED",
  // Hosted asset storage has a separate credential and bucket boundary.
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_ACCESS_KEY_ID",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_BUCKET",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_ENDPOINT",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_PATH_STYLE",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_PREFIX",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_REGION",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_SECRET_ACCESS_KEY",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN",
  "HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN_FILE",
  // Do not forward temporary storage sessions or host token paths.
  "OBJECT_STORAGE_SESSION_TOKEN",
  "OBJECT_STORAGE_SESSION_TOKEN_FILE",
  // Hosted web capabilities and quotas belong to the hosting service.
  "MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED",
  "MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED",
  "MYCELLIOS_HOSTED_WEB_FILES_ENABLED",
  "MYCELLIOS_HOSTED_WEB_FILES_QUOTA_MB",
  "MYCELLIOS_HOSTED_WEB_FILE_MAX_MB",
  "MYCELLIOS_HOSTED_WEB_MODEL_ENABLED",
  "MYCELLIOS_HOSTED_WEB_ROOM_ENABLED",
  "MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED",
  // Managed account, membership and app rollout controls stay with the provider.
  "MYCELLIOS_LOCAL_ACCOUNT_ENABLED",
  "MYCELLIOS_MANAGED_APPS_ENABLED",
  "MYCELLIOS_SPACE_MEMBERS_ENABLED",
  "MYCELLIOS_SPACE_MEMBER_LIMIT",
  "MYCELLIOS_SHARED_COMPOSIO_ENABLED",
  "MYCELLIOS_MICO_ROUTINE_API_ENABLED",
  "MYCELLIOS_MICO_SCRIPTS_ENABLED",
  // Channel installation gates use application defaults.
  "DISCORD_INSTALLS_ENABLED",
  "WHATSAPP_AGENT_INSTALLS_ENABLED",
  "MYCELLIOS_WHATSAPP_DEVICE_ENABLED",
  // Hosted direct signaling and TURN credentials stay with the relay operator.
  "MYCELLIOS_DIRECT_CHANNEL",
  "MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY",
  "MYCELLIOS_DIRECT_CHANNEL_STUN_URLS",
  "MYCELLIOS_DIRECT_CHANNEL_TURN_SECRET",
  "MYCELLIOS_DIRECT_CHANNEL_TURN_URLS",
  // Desktop and browser feature switches use application defaults.
  "MYCELLIOS_APP_LAUNCH_CARDS",
  "MYCELLIOS_BROWSER_TABS_ENABLED",
  "MYCELLIOS_BROWSER_X_ENABLED",
  "MYCELLIOS_DESKTOP_RESUME_GRACE_MS",
  "MYCELLIOS_PRIVATE_REQUIRED_APPROVAL",
  // Apple companion and Live Activity delivery have separate provisioning.
  "APNS_ENVIRONMENT",
  "MYCELLIOS_APPLE_COMPANIONS",
  "MYCELLIOS_LIVE_ACTIVITY_PUSH",
  // Managed media gateways own their service identities and feature flags.
  "MYCELLIOS_DEMO_VIDEO_ENABLED",
  "MYCELLIOS_DIVE_API_KEY",
  "MYCELLIOS_DIVE_USER_ID",
  "MYCELLIOS_LENS_ENABLED",
  "MYCELLIOS_LENS_SERVICE_KEY",
  "MYCELLIOS_LENS_VIDEO_DETAIL",
  // Managed speech, calls and credit settlement stay with the provider.
  "MYCELLIOS_ANTSEED_GATEWAY_URL",
  "MYCELLIOS_ANTSEED_SPEECH_USER_ID",
  "MYCELLIOS_LIVE_TRANSCRIPTION",
  "MYCELLIOS_LIVE_TRANSCRIPTION_MODEL",
  "MYCELLIOS_NETWORK_SPEECH_IDENTITIES",
  "MYCELLIOS_NETWORK_TRANSCRIPTION_IDENTITIES",
  "MYCELLIOS_NETWORK_TRANSCRIPTION_MODEL",
  "MYCELLIOS_OMNI_VOICE_API_KEY",
  "MYCELLIOS_QWEN_VOICE_API_KEY",
  "MYCELLIOS_REALTIME_CALLS",
  "MYCELLIOS_REALTIME_CREDITS_API_KEY",
  "MYCELLIOS_REALTIME_CREDITS_PRICES",
  "MYCELLIOS_VOICE_WALLET_SECRET",
  "MYCELLIOS_ZONOS_SPEECH_USER_ID",
  // Assistant rollout and proactive scheduling use application defaults.
  "MYCELLIOS_CHIEF_OF_STAFF",
  "MYCELLIOS_FOLLOW_UPS",
  "MYCELLIOS_MORNING_BRIEF",
  "MYCELLIOS_OPEN_LOOPS",
  "MYCELLIOS_PENDING_REVIEW",
  "MYCELLIOS_PROACTIVE_LOOKS",
  "MYCELLIOS_PROACTIVE_LOOKS_PER_DAY",
  // Use built-in tool discovery and model ranking settings.
  "MCP_TOOL_LIST_TTL_MS",
  "PI_MAX_EAGER_TOOL_SCHEMAS",
  "MYCELLIOS_MODEL_RANKINGS_PATH",
  "MYCELLIOS_MODEL_RANKING_ALIASES",
  // Use runtime defaults for admission, compaction and cache tuning.
  "MYCELLIOS_ACCOUNT_RUN_SHARE",
  "MYCELLIOS_NATIVE_MIN_FREE_MB",
  "MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB",
  "MYCELLIOS_PROACTIVE_COMPACTION_IDLE_MINUTES",
  "MYCELLIOS_PROACTIVE_COMPACTION_MIN_TOKENS",
  "MYCELLIOS_RECALL_DEADLINE_MS",
  "MYCELLIOS_WARM_CONTEXT_PREWARM_MINUTES",
  "MYCELLIOS_WARM_TURN_CONTEXT",
  "MYCELLIOS_WARM_TURN_CONTEXT_IDLE_MS",
  "MYCELLIOS_WARM_TURN_CONTEXT_MAX_BYTES",
  "MYCELLIOS_WARM_TURN_CONTEXT_MAX_THREADS",
];

// Development runs without push delivery. All other stacks must wire these reads.
const DEV_ONLY_OMISSIONS = [
  "ANDROID_FCM_SERVICE_ACCOUNT_JSON",
  "WEB_PUSH_SUBJECT",
  "WEB_PUSH_VAPID_PRIVATE_KEY",
  "WEB_PUSH_VAPID_PUBLIC_KEY",
];

/**
 * Shared-package reads the worker must not receive. Only the API signs sessions and talks to
 * the identity provider, so the worker resolves no auth secret. Only the API's start command
 * migrates, so the worker never holds the owner database login.
 */
const WORKER_DENIED = new Set(["BETTER_AUTH_SECRET", "DATABASE_MIGRATION_URL"]);

/** Reads a source scan cannot see: names held in constants or read by third-party SDKs. */
const INDIRECT = [
  // core/secrets-guard.ts resolves these by name.
  "SANDBOX_SUPERVISOR_TOKEN",
  "SCREEN_PROXY_SECRET", // Both processes resolve desktop relay keys through the guard.
  // adapters/auto-review.ts and pi-local-provider.ts read these through small helpers.
  "RAKAZO_AUTO_REVIEW",
  "RAKAZO_LOCAL_CONTEXT_WINDOW",
  "RAKAZO_LOCAL_MAX_TOKENS",
  // The OTLP exporter reads its standard settings itself.
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  // PI_DEFAULT_CREDENTIALS=host: the cloud SDKs also read these (Pi's own reads are below).
  "AWS_SESSION_TOKEN",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_ROLE_ARN",
  // Outbound proxy, read by the HTTP stack.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

const ENV_NAME = "[A-Z][A-Z0-9_]+";
const READ_PATTERNS = [
  // process.env.NAME, env.NAME, source?.NAME, environment.NAME
  new RegExp(`(?:process\\.env|\\benv|\\bsource|\\benvironment)\\??\\.(${ENV_NAME})\\b`, "g"),
  // process.env["NAME"]
  new RegExp(`(?:process\\.env|\\benv|\\bsource)\\[\\s*["'\`](${ENV_NAME})["'\`]\\s*\\]`, "g"),
  // required("NAME") / required(source, "NAME")
  new RegExp(`\\brequired\\(\\s*(?:\\w+,\\s*)?["'\`](${ENV_NAME})["'\`]`, "g"),
  // const SOMETHING_ENV = "NAME"
  new RegExp(`\\b[A-Z][A-Z0-9_]*_ENV\\s*=\\s*["'\`](${ENV_NAME})["'\`]`, "g"),
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (entry === "node_modules" || entry === "dist") return [];
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) return sourceFiles(file);
    if (!/\.(?:ts|tsx|mts)$/.test(entry) || /\.d\.ts$/.test(entry)) return [];
    if (/\.(?:test|spec)\.|test-support/.test(entry)) return [];
    return [file];
  });
}

function scanEnvReads(dirs: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const dir of dirs) {
    for (const file of sourceFiles(path.join(repoRoot, dir))) {
      const text = readFileSync(file, "utf8");
      // readEnv accepts an unprefixed suffix and supports both spellings.
      for (const match of text.matchAll(/\breadEnv\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]/g)) {
        names.add(ENV_PREFIX + match[1]);
        names.add(legacyEnvName(match[1]!));
      }
      for (const pattern of READ_PATTERNS) {
        for (const match of text.matchAll(pattern)) names.add(match[1] ?? "");
      }
    }
  }
  return names;
}

/**
 * Provider keys Pi reads from the environment itself when a model has no stored credential.
 * Read from the installed package, so a Pi upgrade that adds a provider fails here.
 */
function piEnvKeys(): string[] {
  const file = path.join(
    path.join(
      createRequire(path.join(repoRoot, "packages/adapters/package.json"))
        .resolve.paths("@earendil-works/pi-ai")!
        .find((dir) => existsSync(path.join(dir, "@earendil-works/pi-ai/package.json")))!,
      "@earendil-works/pi-ai/dist",
    ),
    "env-api-keys.js",
  );
  const names = [...readFileSync(file, "utf8").matchAll(new RegExp(`"(${ENV_NAME})"`, "g"))];
  return names.map((match) => match[1] ?? "");
}

const reads = { api: scanEnvReads(SOURCES.api), worker: scanEnvReads(SOURCES.worker) };

function expectedKeys(service: "api" | "worker", files: string[] = []): string[] {
  const keys = new Set([...reads[service], ...piEnvKeys(), ...INDIRECT]);
  for (const key of NOT_PASSED) keys.delete(key);
  if (files[0] === "docker-compose.yml") for (const key of DEV_ONLY_OMISSIONS) keys.delete(key);
  if (service === "worker") for (const key of WORKER_DENIED) keys.delete(key);
  return [...keys].sort();
}

function keyDiff(expected: string[], actual: string[]) {
  return {
    missing: expected.filter((key) => !actual.includes(key)),
    extra: actual.filter((key) => !expected.includes(key)),
  };
}

function loadServices(file: string): Record<string, ComposeService> {
  return (
    parse(readFileSync(path.join(composeDir, file), "utf8"), { merge: true }) as {
      services: Record<string, ComposeService>;
    }
  ).services;
}

/** Each deployable stack: a base file plus any overlay layered on it. */
const STACKS = [
  ["docker-compose.images.yml"],
  ["docker-compose.prod.yml"],
  ["docker-compose.prod.yml", "docker-compose.prod.docker.yml"],
  ["docker-compose.yml"],
];

function stackEnvironment(files: string[], service: string): Record<string, unknown> {
  return Object.assign({}, ...files.map((file) => loadServices(file)[service]?.environment ?? {}));
}

/** Compose builds the last stage. A FROM inherits its parent, never a sibling's ENV. */
function imageEnvironment(dockerfile: string) {
  const stages = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  for (const line of dockerfile.split(/\r?\n/)) {
    const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) {
      current = new Map(stages.get(from[1]!.toLowerCase()));
      if (from[2]) stages.set(from[2].toLowerCase(), current);
      continue;
    }
    const entry = /^\s*ENV\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/i.exec(line);
    if (entry) current.set(entry[1]!, entry[2]!);
  }
  return { stages, defaultImage: current };
}

describe("api and worker environment allowlists", () => {
  const { stages, defaultImage } = imageEnvironment(
    readFileSync(path.join(composeDir, "Dockerfile"), "utf8"),
  );

  it("inherits the runtime environment and keeps the shared Boat policy hosted-only", () => {
    expect(defaultImage).toBe(stages.get("self-host"));
    expect(stages.get("hosted-boat")?.has("GIT_SHA")).toBe(true);
    expect(stages.get("hosted-boat")?.get("BOAT_BUDGET_POLICY")).toBe("box_20");
    expect(defaultImage.has("BOAT_BUDGET_POLICY")).toBe(false);
  });

  it("finds the reads it is meant to find", () => {
    const api = expectedKeys("api");
    const worker = expectedKeys("worker");
    for (const key of [
      "DATABASE_URL",
      "ENCRYPTION_KEY",
      "OPENROUTER_API_KEY",
      "E2B_API_KEY",
      "SCREEN_PROXY_SECRET",
      "MYCELLIOS_LOCAL_MODELS",
      legacyEnvName("LOCAL_MODELS"),
    ]) {
      expect(api).toContain(key);
      expect(worker).toContain(key);
    }
    for (const key of ["BETTER_AUTH_SECRET", "OIDC_CLIENT_SECRET", "DATABASE_MIGRATION_URL"]) {
      expect(api).toContain(key);
      expect(worker).not.toContain(key);
    }
    expect(api).toContain("OPENAI_API_KEY");
    expect(worker).toContain("AWS_BEARER_TOKEN_BEDROCK");
    expect(worker).toContain("GRAPHILE_WORKER_CONCURRENCY");
    expect(api).not.toContain("GRAPHILE_WORKER_CONCURRENCY");
  });

  it("only excludes settings the code still reads", () => {
    const read = new Set([...reads.api, ...reads.worker]);
    expect(NOT_PASSED.filter((key) => !read.has(key))).toEqual([]);
    expect([...WORKER_DENIED].filter((key) => !reads.worker.has(key))).toEqual([]);
    for (const service of ["api", "worker"] as const) {
      expect(DEV_ONLY_OMISSIONS.filter((key) => !reads[service].has(key))).toEqual([]);
    }
  });

  it("reports missing reads and unexpected grants independently", () => {
    const expected = expectedKeys("worker");
    const withoutScreen = expected.filter((key) => key !== "SCREEN_PROXY_SECRET");
    expect(keyDiff(expected, withoutScreen)).toEqual({
      missing: ["SCREEN_PROXY_SECRET"],
      extra: [],
    });
    expect(keyDiff(expected, [...expected, "OWNER_PASSWORD"])).toEqual({
      missing: [],
      extra: ["OWNER_PASSWORD"],
    });
  });

  it.each(STACKS.map((files) => [files.join(" + "), files] as const))(
    "%s passes each process exactly the settings it reads",
    (_name, files) => {
      for (const service of ["api", "worker"] as const) {
        for (const file of files) expect(loadServices(file)[service]?.env_file).toBeUndefined();
        const keys = Object.keys(stackEnvironment(files, service)).sort();
        expect(keyDiff(expectedKeys(service, files), keys), service).toEqual({
          missing: [],
          extra: [],
        });
      }
    },
  );

  it.each(STACKS.map((files) => [files.join(" + "), files] as const))(
    "%s requires the installation screen key only for API, worker and web",
    (_name, files) => {
      const recipients = ["api", "worker", "web"];
      for (const service of recipients) {
        expect(stackEnvironment(files, service).SCREEN_PROXY_SECRET).toBe(
          `\${SCREEN_PROXY_SECRET:?Set SCREEN_PROXY_SECRET in .env}`,
        );
      }
      for (const file of files) {
        for (const [name, service] of Object.entries(loadServices(file))) {
          if (!recipients.includes(name)) {
            expect(service.environment ?? {}, name).not.toHaveProperty("SCREEN_PROXY_SECRET");
          }
        }
      }
    },
  );

  it.each(STACKS.map((files) => [files.join(" + "), files] as const))(
    "%s keeps auth and database superuser secrets out of the worker",
    (_name, files) => {
      const worker = stackEnvironment(files, "worker");
      for (const key of [
        "BETTER_AUTH_SECRET",
        "OIDC_CLIENT_SECRET",
        "DATABASE_MIGRATION_URL",
        "OWNER_EMAIL",
        "OWNER_PASSWORD",
        "RAKAZO_UPDATER_TOKEN",
        "STRIPE_SECRET_KEY",
        "POSTGRES_PASSWORD",
      ]) {
        expect(worker).not.toHaveProperty(key);
      }
      expect(stackEnvironment(files, "api")).not.toHaveProperty("RAKAZO_UPDATER_TOKEN");
      // The database password reaches both processes only inside DATABASE_URL.
      expect(stackEnvironment(files, "api")).not.toHaveProperty("POSTGRES_PASSWORD");
    },
  );

  it.each(STACKS.map((files) => [files.join(" + "), files] as const))(
    "%s never unsets a value the app image bakes in",
    (_name, files) => {
      // A key with no value is removed from the container when unset, image ENV included.
      expect(defaultImage.has("GIT_SHA")).toBe(true);
      for (const service of ["api", "worker"]) {
        const environment = stackEnvironment(files, service);
        for (const key of defaultImage.keys()) {
          if (key in environment)
            expect({ key, value: environment[key] }).not.toEqual({ key, value: null });
        }
      }
    },
  );
});
