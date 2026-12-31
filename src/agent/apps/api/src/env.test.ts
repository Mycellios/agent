import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { legacyEnvName } from "@mycellios/core/legacy-env";
import { describe, expect, it, vi } from "vitest";
import { loadEnv } from "./env.js";

const base = {
  DATABASE_URL: "postgres://rakazo:rakazo@127.0.0.1:5433/rakazo",
  NODE_ENV: "test",
};

describe("loadEnv", () => {
  it("accepts the Dev pairing opt-in only in production", () => {
    const production = { ...base, NODE_ENV: "production", VITEST: "true" };
    expect(loadEnv(production).devPairing).toBe(false);
    expect(loadEnv({ ...production, MYCELLIOS_DEV_PAIRING_ENABLED: "TRUE" }).devPairing).toBe(false);
    expect(loadEnv({ ...production, MYCELLIOS_DEV_PAIRING_ENABLED: "true" }).devPairing).toBe(true);
    expect(loadEnv({ ...base, MYCELLIOS_DEV_PAIRING_ENABLED: "true" }).devPairing).toBe(false);
  });

  it("keeps the deployment's own Composio account off unless the operator opts in", () => {
    expect(loadEnv(base).sharedComposioEnabled).toBe(false);
    expect(loadEnv({ ...base, MYCELLIOS_SHARED_COMPOSIO_ENABLED: "false" }).sharedComposioEnabled).toBe(false);
    expect(loadEnv({ ...base, MYCELLIOS_SHARED_COMPOSIO_ENABLED: "true" }).sharedComposioEnabled).toBe(true);
    expect(loadEnv(base).browserXEnabled).toBe(true);
    expect(loadEnv({ ...base, MYCELLIOS_BROWSER_X_ENABLED: "false" }).browserXEnabled).toBe(false);
  });
  it("reads live transcription only from an explicit gemini value", () => {
    expect(loadEnv(base).liveTranscription).toBeUndefined();
    expect(loadEnv({ ...base, MYCELLIOS_LIVE_TRANSCRIPTION: " " }).liveTranscription).toBeUndefined();
    expect(loadEnv({ ...base, MYCELLIOS_LIVE_TRANSCRIPTION: "gemini" }).liveTranscription).toEqual({
      provider: "gemini",
      model: "gemini-transcribe-live-1",
    });
    expect(
      loadEnv({ ...base, MYCELLIOS_LIVE_TRANSCRIPTION: "gemini", MYCELLIOS_LIVE_TRANSCRIPTION_MODEL: "gemini-transcribe-live-2" })
        .liveTranscription?.model,
    ).toBe("gemini-transcribe-live-2");
    expect(() => loadEnv({ ...base, MYCELLIOS_LIVE_TRANSCRIPTION: "true" })).toThrow(
      "MYCELLIOS_LIVE_TRANSCRIPTION must be gemini or empty",
    );
    expect(() =>
      loadEnv({ ...base, MYCELLIOS_LIVE_TRANSCRIPTION: "gemini", MYCELLIOS_LIVE_TRANSCRIPTION_MODEL: "bad model/../x" }),
    ).toThrow("MYCELLIOS_LIVE_TRANSCRIPTION_MODEL");
  });
  it("bounds operator speech placement and never accepts an empty or malformed identity entry", () => {
    expect(loadEnv(base).mycelliosNetworkSpeechIdentityIds).toEqual([]);
    expect(loadEnv({ ...base, MYCELLIOS_NETWORK_SPEECH_IDENTITIES: "speech-a, speech-b,speech-a" }).mycelliosNetworkSpeechIdentityIds).toEqual(["speech-a", "speech-b"]);
    for (const value of ["speech-a,", "https://untrusted", "a b", "x".repeat(129), Array.from({length:65},(_,i)=>`node-${i}`).join(",")]) {
      expect(() => loadEnv({ ...base, MYCELLIOS_NETWORK_SPEECH_IDENTITIES: value })).toThrow("worker identity IDs");
    }
  });
  it("keeps people's own WhatsApp agents off unless the operator enables them", () => {
    const enabled = (value: string, extra: Record<string, string> = {}) =>
      loadEnv({ ...base, WHATSAPP_AGENT_INSTALLS_ENABLED: value, ...extra })
        .whatsappAgentInstallsEnabled;
    expect(loadEnv(base).whatsappAgentInstallsEnabled).toBe(false);
    for (const value of ["", "1", "yes", "TRUE", "false"]) expect(enabled(value)).toBe(false);
    expect(enabled(" true ")).toBe(true);
    // Independent of Discord's switch.
    expect(
      loadEnv({ ...base, DISCORD_INSTALLS_ENABLED: "true" }).whatsappAgentInstallsEnabled,
    ).toBe(false);
  });
  it("enables Mycellios connection only with a configured issuer and bounded model defaults", () => {
    expect(loadEnv(base).mycelliosSso).toBe(false);
    expect(() => loadEnv({ ...base, MYCELLIOS_SSO_ENABLED: "true" })).toThrow("requires OIDC");
    for (const value of ["-1", "abc", "0", "1.5"])
      expect(() => loadEnv({ ...base, DEFAULT_MODEL_MAX_TOKENS: value })).toThrow("model limits");
    expect(() =>
      loadEnv({ ...base, DEFAULT_MODEL_MAX_TOKENS: "128", DEFAULT_MODEL_CONTEXT_WINDOW: "128" }),
    ).toThrow("model limits");
    expect(
      loadEnv({ ...base, DEFAULT_MODEL_MAX_TOKENS: "128", DEFAULT_MODEL_CONTEXT_WINDOW: "32768" })
        .defaultModelMaxTokens,
    ).toBe(128);
  });
  it("keeps release QA sign-in closed unless both QA values are present and valid", () => {
    expect(loadEnv(base)).toMatchObject({ qaAccount: undefined, qaAccountIssue: undefined });
    const partial = loadEnv({ ...base, MYCELLIOS_QA_ACCOUNT_EMAIL: "qa@example.test" });
    expect(partial.qaAccount).toBeUndefined();
    expect(partial.qaAccountIssue).toBe("incomplete configuration");
    const plain = loadEnv({
      ...base,
      MYCELLIOS_QA_ACCOUNT_EMAIL: "qa@example.test",
      MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: "a-plain-password-is-not-a-hash",
    });
    expect(plain.qaAccount).toBeUndefined();
    expect(plain.qaAccountIssue).toBe("invalid password hash");
  });
  it("keeps the Centinela owner confirmation closed without a dedicated Ed25519 key", () => {
    const encoded = (key: KeyObject) =>
      key.export({ format: "der", type: "pkcs8" }).toString("base64");
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    for (const value of [undefined, "", "not-a-key", encoded(ec)]) {
      expect(
        loadEnv({ ...base, MYCELLIOS_CENTINELA_OWNER_KEY: value }).centinelaOwnerKey,
      ).toBeUndefined();
    }
    const { privateKey } = generateKeyPairSync("ed25519");
    expect(
      loadEnv({ ...base, MYCELLIOS_CENTINELA_OWNER_KEY: encoded(privateKey) }).centinelaOwnerKey,
    ).toBeDefined();
  });
  it("keeps calls off unless explicitly enabled", () => {
    expect(loadEnv(base).phoneCallsEnabled).toBe(false);
    for (const value of ["false", "1", ""]) {
      expect(loadEnv({ ...base, PHONE_CALLS_ENABLED: value }).phoneCallsEnabled).toBe(false);
    }
    expect(loadEnv({ ...base, PHONE_CALLS_ENABLED: "true" }).phoneCallsEnabled).toBe(true);
  });
  it("parses the call ring window and falls back for invalid values", () => {
    expect(loadEnv(base).phoneCallRingSeconds).toBe(45);
    expect(loadEnv({ ...base, PHONE_CALL_RING_SECONDS: "90" }).phoneCallRingSeconds).toBe(90);
    for (const value of ["", "0", "-1", "invalid", "NaN", "Infinity"]) {
      expect(loadEnv({ ...base, PHONE_CALL_RING_SECONDS: value }).phoneCallRingSeconds).toBe(45);
    }
  });

  it("defaults uploads to 10 MiB and parses a configured limit", () => {
    expect(loadEnv(base).maxUploadSizeBytes).toBe(10 * 1024 * 1024);
    expect(loadEnv({ ...base, MAX_UPLOAD_SIZE_MB: "" }).maxUploadSizeBytes).toBe(10 * 1024 * 1024);
    expect(loadEnv({ ...base, MAX_UPLOAD_SIZE_MB: " 25 " }).maxUploadSizeBytes).toBe(
      25 * 1024 * 1024,
    );
  });

  it.each(["0", "-1", "1.5", "NaN", "Infinity", "1e3", "0x10", "9007199254740991"])(
    "rejects invalid upload limit %s",
    (value) => {
      expect(() => loadEnv({ ...base, MAX_UPLOAD_SIZE_MB: value })).toThrow("MAX_UPLOAD_SIZE_MB");
    },
  );
  it("keeps the ticket board off unless explicitly enabled", () => {
    expect(loadEnv(base).ticketBoardEnabled).toBe(false);
    for (const value of ["false", "1", ""])
      expect(loadEnv({ ...base, TICKET_BOARD_ENABLED: value }).ticketBoardEnabled).toBe(false);
    expect(loadEnv({ ...base, TICKET_BOARD_ENABLED: "true" }).ticketBoardEnabled).toBe(true);
  });
  it("keeps Space members off unless enabled and bounds the people per Space", () => {
    expect(loadEnv(base).spaceMembers).toBeUndefined();
    for (const value of ["false", "1", ""])
      expect(loadEnv({ ...base, MYCELLIOS_SPACE_MEMBERS_ENABLED: value }).spaceMembers).toBeUndefined();
    const enabled = { ...base, MYCELLIOS_SPACE_MEMBERS_ENABLED: "true" };
    expect(loadEnv(enabled).spaceMembers).toEqual({ limit: 20 });
    expect(loadEnv({ ...enabled, MYCELLIOS_SPACE_MEMBER_LIMIT: " 5 " }).spaceMembers).toEqual({ limit: 5 });
    for (const value of ["1", "101", "2.5", "many"])
      expect(() => loadEnv({ ...enabled, MYCELLIOS_SPACE_MEMBER_LIMIT: value })).toThrow(
        "MYCELLIOS_SPACE_MEMBER_LIMIT",
      );
  });
  it("defaults the product path to Pi, Docker, and Graphile Worker", () => {
    const env = loadEnv(base);
    expect(env.agentRuntime).toBe("pi");
    expect(env.sandboxProvider).toBe("docker");
    expect(env.wakeupDriver).toBe("graphile");
    expect(env.apiHost).toBe("127.0.0.1");
    expect(env.nodeEnv).toBe("test");
  });

  it("defaults Pi JSONL session recording to off", () => {
    expect(loadEnv(base).piSessionRecording).toBe(false);
    expect(loadEnv({ ...base, PI_SESSION_RECORDING: "false" }).piSessionRecording).toBe(false);
    expect(loadEnv({ ...base, PI_SESSION_RECORDING: "1" }).piSessionRecording).toBe(false);
    expect(loadEnv({ ...base, PI_SESSION_RECORDING: "true" }).piSessionRecording).toBe(true);
  });

  it("keeps explicit emulator settings for pnpm test", () => {
    const env = loadEnv({
      ...base,
      AGENT_RUNTIME: "scripted",
      SANDBOX_PROVIDER: "fake",
      WAKEUP_DRIVER: "memory",
    });
    expect(env.agentRuntime).toBe("scripted");
    expect(env.sandboxProvider).toBe("fake");
    expect(env.wakeupDriver).toBe("memory");
  });

  it("loads an optional integrations catalog mirror", () => {
    expect(loadEnv(base).integrationsCatalogUrl).toBeUndefined();
    expect(
      loadEnv({ ...base, INTEGRATIONS_CATALOG_URL: " https://catalog.example.test/feed " })
        .integrationsCatalogUrl,
    ).toBe("https://catalog.example.test/feed");
  });

  it("falls back to none when a remote provider key is missing", () => {
    expect(
      loadEnv({
        ...base,
        SANDBOX_PROVIDER: "e2b",
      }).sandboxProvider,
    ).toBe("none");
    expect(
      loadEnv({
        ...base,
        SANDBOX_PROVIDER: "createos",
      }).sandboxProvider,
    ).toBe("none");
    expect(
      loadEnv({
        ...base,
        SANDBOX_PROVIDER: "none",
      }).sandboxProvider,
    ).toBe("none");
    expect(
      loadEnv({
        ...base,
        SANDBOX_PROVIDER: "",
      }).sandboxProvider,
    ).toBe("none");
  });

  it("loads provider-specific Daytona configuration", () => {
    const env = loadEnv({
      ...base,
      SANDBOX_PROVIDER: "daytona",
      DAYTONA_API_KEY: "test-daytona-key",
      DAYTONA_API_URL: "https://daytona.test/api",
      DAYTONA_TARGET: "test-target",
    });
    expect(env).toMatchObject({
      sandboxProvider: "daytona",
      daytonaApiKey: "test-daytona-key",
      daytonaApiUrl: "https://daytona.test/api",
      daytonaTarget: "test-target",
    });
  });

  it("loads provider-specific Boat configuration", () => {
    const env = loadEnv({
      ...base,
      SANDBOX_PROVIDER: "boat",
      BOAT_API_KEY: "test-boat-key",
      BOAT_API_URL: "https://boat.test/api/v1",
    });
    expect(env).toMatchObject({
      sandboxProvider: "boat",
      boatApiKey: "test-boat-key",
      boatApiUrl: "https://boat.test/api/v1",
    });
  });

  it("throws when production omits secrets", () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: base.DATABASE_URL,
        NODE_ENV: "production",
      }),
    ).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("throws when production uses placeholder secrets", () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: base.DATABASE_URL,
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: "dev-secret-change-me-please-32chars",
        ENCRYPTION_KEY: "real-encryption-key-value",
        SANDBOX_SUPERVISOR_TOKEN: "real-supervisor-token-with-enough-length",
        SCREEN_PROXY_SECRET: "real-screen-proxy-secret-with-enough-length",
      }),
    ).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("loads real secrets in production", () => {
    const env = loadEnv({
      DATABASE_URL: base.DATABASE_URL,
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "prod-auth-secret-with-enough-length",
      ENCRYPTION_KEY: "prod-encryption-key-with-enough-length",
      SCREEN_PROXY_SECRET: "prod-screen-proxy-secret-with-enough-length",
      SANDBOX_PROVIDER: "e2b",
      API_HOST: "0.0.0.0",
    });
    expect(env.authSecret).toBe("prod-auth-secret-with-enough-length");
    expect(env.encryptionKey).toBe("prod-encryption-key-with-enough-length");
    expect(env.sandboxSupervisorToken).toBeUndefined();
    expect(env.screenProxySecret).toBe("prod-screen-proxy-secret-with-enough-length");
    expect(env.apiHost).toBe("0.0.0.0");
  });

  it("encrypts content on servers by default and fails startup on an invalid switch", () => {
    const production = {
      DATABASE_URL: base.DATABASE_URL,
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "prod-auth-secret-with-enough-length",
      ENCRYPTION_KEY: "prod-encryption-key-with-enough-length",
      SCREEN_PROXY_SECRET: "prod-screen-proxy-secret-with-enough-length",
      SANDBOX_PROVIDER: "e2b",
    };
    expect(loadEnv(production).contentEncryption).toBe(true);
    expect(loadEnv({ ...production, CONTENT_ENCRYPTION: "off" }).contentEncryption).toBe(false);
    expect(
      loadEnv({ DATABASE_URL: base.DATABASE_URL, NODE_ENV: "development" }).contentEncryption,
    ).toBe(false);
    expect(() => loadEnv({ ...production, CONTENT_ENCRYPTION: "maybe" })).toThrow(
      /CONTENT_ENCRYPTION must be "on" or "off"/,
    );
  });

  it("falls back to none in production when Docker has no supervisor token", () => {
    const env = loadEnv({
      DATABASE_URL: base.DATABASE_URL,
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "prod-auth-secret-with-enough-length",
      ENCRYPTION_KEY: "prod-encryption-key-with-enough-length",
      SCREEN_PROXY_SECRET: "prod-screen-proxy-secret-with-enough-length",
      SANDBOX_PROVIDER: "docker",
    });
    expect(env.sandboxProvider).toBe("none");
    expect(env.sandboxSupervisorToken).toBeUndefined();
  });

  it("requires a dedicated supervisor token when Docker stays selected", () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: base.DATABASE_URL,
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: "prod-auth-secret-with-enough-length",
        ENCRYPTION_KEY: "prod-encryption-key-with-enough-length",
        SCREEN_PROXY_SECRET: "prod-screen-proxy-secret-with-enough-length",
        SANDBOX_PROVIDER: "docker",
        SANDBOX_SUPERVISOR_TOKEN: "too-short",
      }),
    ).toThrow(/SANDBOX_SUPERVISOR_TOKEN/);
  });

  it("exposes a deployed git revision when GIT_SHA is set", () => {
    expect(loadEnv(base).gitSha).toBeUndefined();
    expect(loadEnv({ ...base, GIT_SHA: "  3c6e209  " }).gitSha).toBe("3c6e209");
    expect(loadEnv({ ...base, MYCELLIOS_GIT_SHA: "abc1234" }).gitSha).toBe("abc1234");
  });

  it("still reads variables set under the legacy prefix", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const legacy = { ...base, [legacyEnvName("GIT_SHA")]: "def5678" };
    expect(loadEnv(legacy).gitSha).toBe("def5678");
    expect(loadEnv({ ...legacy, MYCELLIOS_GIT_SHA: "abc1234" }).gitSha).toBe("abc1234");
    warn.mockRestore();
  });

  it("loads per-client minimum builds and refuses a malformed one", () => {
    expect(loadEnv(base).minimumClientBuilds).toEqual({});
    expect(
      loadEnv({ ...base, MYCELLIOS_MIN_CLIENT_BUILD: "web=20261022093015" }).minimumClientBuilds,
    ).toEqual({ web: "20261022093015" });
    expect(() => loadEnv({ ...base, MYCELLIOS_MIN_CLIENT_BUILD: "latest" })).toThrow(
      /MYCELLIOS_MIN_CLIENT_BUILD/,
    );
  });

  it("loads an optional Expo access token", () => {
    expect(loadEnv(base).expoAccessToken).toBeUndefined();
    expect(loadEnv({ ...base, EXPO_ACCESS_TOKEN: " fake-expo-token " }).expoAccessToken).toBe(
      "fake-expo-token",
    );
  });

  it("loads SMTP configuration and keeps the email emulator out of production", () => {
    expect(
      loadEnv({
        ...base,
        SMTP_URL: " smtps://user:secret@smtp.example.test:465 ",
        EMAIL_FROM: " Mycellios <no-reply@example.test> ",
        EMAIL_EMULATOR: "true",
      }),
    ).toMatchObject({
      smtpUrl: "smtps://user:secret@smtp.example.test:465",
      emailFrom: "Mycellios <no-reply@example.test>",
      emailEmulator: true,
    });
    expect(
      loadEnv({
        ...base,
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: "prod-auth-secret-with-enough-length",
        ENCRYPTION_KEY: "prod-encryption-key-with-enough-length",
        SCREEN_PROXY_SECRET: "prod-screen-proxy-secret-with-enough-length",
        SANDBOX_PROVIDER: "none",
        EMAIL_EMULATOR: "true",
      }).emailEmulator,
    ).toBe(false);
    expect(loadEnv({ ...base, NODE_ENV: "development" }).nodeEnv).toBe("development");
  });

  it("loads generic email API connection settings", () => {
    expect(
      loadEnv({ ...base, EMAIL_PROVIDER: " resend ", EMAIL_API_KEY: " fake-key " }),
    ).toMatchObject({
      emailProvider: "resend",
      emailApiKey: "fake-key",
    });
    expect(loadEnv(base).emailProvider).toBeUndefined();
    expect(loadEnv(base).emailApiKey).toBeUndefined();
  });

  it("defaults the remote MCP private-endpoint escape to off", () => {
    expect(loadEnv(base).mcpAllowPrivateEndpoint).toBe(false);
    expect(loadEnv({ ...base, MCP_ALLOW_PRIVATE_ENDPOINT: "true" }).mcpAllowPrivateEndpoint).toBe(
      true,
    );
    expect(loadEnv({ ...base, MCP_ALLOW_PRIVATE_ENDPOINT: "1" }).mcpAllowPrivateEndpoint).toBe(
      false,
    );
  });
});

describe("OIDC environment", () => {
  it("supports a bounded rolling session without changing the default", () => {
    expect(loadEnv(base).authSessionDurationSeconds).toBeUndefined();
    expect(loadEnv({ ...base, AUTH_SESSION_DURATION_SECONDS: "2592000" }).authSessionDurationSeconds).toBe(2592000);
    for (const value of ["0", "86399", "7776001", "NaN", "1.5"])
      expect(() => loadEnv({ ...base, AUTH_SESSION_DURATION_SECONDS: value })).toThrow(/one and ninety days/);
  });
  it("ignores legacy registration invitation settings", () => {
    expect(loadEnv({ ...base, SIGNUP_INVITE_CODE: "legacy", SIGNUP_INVITE_LIMIT: "0" }))
      .toEqual(loadEnv(base));
  });
  it("reads an optional Desktop minimum version and refuses malformed values", () => {
    expect(loadEnv(base).desktopMinimumVersion).toBeUndefined();
    expect(
      loadEnv({ ...base, MYCELLIOS_DESKTOP_MINIMUM_VERSION: "0.3.60" }).desktopMinimumVersion,
    ).toBe("0.3.60");
    for (const value of ["0.3", "v0.3.60", "0.3.60-beta", "01.2.3"])
      expect(() => loadEnv({ ...base, MYCELLIOS_DESKTOP_MINIMUM_VERSION: value })).toThrow(
        /MYCELLIOS_DESKTOP_MINIMUM_VERSION/,
      );
  });
  const oidc = {
    OIDC_ISSUER: "https://identity.example.test",
    OIDC_CLIENT_ID: "fake-client",
    OIDC_CLIENT_SECRET: "fake-secret",
  };
  it("requires all credentials and an HTTPS issuer", () => {
    for (const [key, value] of Object.entries(oidc))
      expect(() => loadEnv({ ...base, [key]: value })).toThrow(/configured together/);
    expect(() =>
      loadEnv({ ...base, ...oidc, OIDC_ISSUER: "http://identity.example.test" }),
    ).toThrow(/HTTPS/);
  });
  it.each(["identity.example.test", "/issuer", "https://"])(
    "reports invalid issuer %s as a configuration error",
    (issuer) => {
      expect(() => loadEnv({ ...base, ...oidc, OIDC_ISSUER: issuer })).toThrow(
        "OIDC_ISSUER must be an HTTPS issuer URL",
      );
    },
  );
  it("guards password-only lockout without contacting discovery", () => {
    expect(() => loadEnv({ ...base, AUTH_PASSWORD_ENABLED: "false" })).toThrow(/requires OIDC/);
    expect(loadEnv({ ...base, ...oidc, AUTH_PASSWORD_ENABLED: "false" }).passwordAuth).toBe(false);
  });
  it("leaves the breached password check off unless explicitly enabled", () => {
    expect(loadEnv(base).breachedPasswordCheck).toBe(false);
    expect(
      loadEnv({ ...base, AUTH_BREACHED_PASSWORD_CHECK_ENABLED: "true" }).breachedPasswordCheck,
    ).toBe(true);
    expect(() => loadEnv({ ...base, AUTH_BREACHED_PASSWORD_CHECK_ENABLED: "yes" })).toThrow(
      "AUTH_BREACHED_PASSWORD_CHECK_ENABLED must be true or false",
    );
  });
  it("leaves sign-in limits to NODE_ENV unless AUTH_RATE_LIMIT_ENABLED is set", () => {
    expect(loadEnv(base).authRateLimit).toBeUndefined();
    expect(loadEnv({ ...base, AUTH_RATE_LIMIT_ENABLED: "" }).authRateLimit).toBeUndefined();
    expect(loadEnv({ ...base, AUTH_RATE_LIMIT_ENABLED: "true" }).authRateLimit).toBe(true);
    expect(loadEnv({ ...base, AUTH_RATE_LIMIT_ENABLED: "false" }).authRateLimit).toBe(false);
    expect(() => loadEnv({ ...base, AUTH_RATE_LIMIT_ENABLED: "on" })).toThrow(
      "AUTH_RATE_LIMIT_ENABLED must be true or false",
    );
  });
  it("defaults to SSO with no policy bypass", () => {
    expect(loadEnv({ ...base, ...oidc }).oidc).toMatchObject({
      name: "SSO",
      allowSignupBypass: false,
      scopes: ["openid", "email", "profile"],
    });
    expect(
      loadEnv({ ...base, ...oidc, OIDC_ALLOW_SIGNUP_BYPASS: "true" }).oidc?.allowSignupBypass,
    ).toBe(true);
  });
});
