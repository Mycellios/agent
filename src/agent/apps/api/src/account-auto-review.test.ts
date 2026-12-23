import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountRoutes } from "./routes/account.js";

const actor = { userId: "user-1", spaceId: "space-1" };
const oauth = JSON.stringify({ type: "oauth", access: "test", refresh: "test", expires: 9999999999999 });
const accountMain = [
  { role: "main", position: 0, provider: "manual", modelId: "chosen", thinkingLevel: null, credentialId: "manual" },
  { role: "main", position: 1, provider: "suspended", modelId: "suspended", thinkingLevel: null, credentialId: null },
];
const spaceMain = [
  { role: "main", position: 0, provider: "space-provider", modelId: "space-model", thinkingLevel: null, credentialId: "space-cred" },
];
const connection = (provider: string) => ({
  id: provider,
  userId: actor.userId,
  provider,
  label: provider,
  secretId: `secret-${provider}`,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  defaultModel: null,
  thinkingLevel: null,
  userPreferences: [],
});

const ENV_KEYS = [
  "RAKAZO_AUTO_REVIEW",
  "RAKAZO_AUTO_REVIEW_PROVIDER",
  "RAKAZO_AUTO_REVIEW_MODEL",
  "RAKAZO_LOCAL_MODELS",
  "TYPESAFE_API_KEY",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "PI_DEFAULT_PROVIDER",
  "PI_DEFAULT_MODEL",
  "PI_DEFAULT_CREDENTIALS",
  "AGENT_RUNTIME",
];
let savedEnv: Record<string, string | undefined>;
beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function fixture(approvalRows: Array<Record<string, unknown>> = []) {
  const findFirstIds: string[] = [];
  const loadedSecrets: string[] = [];
  const prisma = {
    deploymentSettings: { findUnique: async () => null },
    spaceSettingOverride: {
      findUnique: async ({ where }: { where: { spaceId_userId_setting: { setting: string } } }) =>
        where.spaceId_userId_setting.setting === "models" ? { setting: "models" } : null,
    },
    userModelRoleChoice: {
      findMany: async ({ where }: { where: { role: string } }) =>
        where.role === "main" ? accountMain : approvalRows,
    },
    spaceModelRoleChoice: {
      findMany: async ({ where }: { where: { role: string } }) => (where.role === "main" ? spaceMain : []),
    },
    user: { findUnique: async () => ({ automaticModel: true }) },
    userModelCredential: {
      findMany: async ({ where }: { where: { provider?: string } }) =>
        where.provider ? [] : [connection("openrouter"), connection("openai-codex")],
      findFirst: async ({ where }: { where: { id: string } }) => {
        findFirstIds.push(where.id);
        return where.id === "openai-codex" || where.id === "space-cred" ? connection(where.id) : null;
      },
    },
    userModelPreference: { findMany: async () => [] },
    secret: {
      findFirst: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        ciphertext: where.id === "secret-openai-codex" ? oauth : "metered",
      }),
    },
    userActionAutoReviewPreference: { findUnique: async () => null },
    actionAutoReviewPreference: { findUnique: async () => null },
    space: { findFirst: async () => null },
  };
  const deps = {
    prisma,
    env: { deploymentModelConfigured: false, defaultProvider: "deployment-provider", defaultModel: "deployment-model" },
    secrets: { load: async (text: string) => { loadedSecrets.push(text); return text; } },
  };
  const authed: Record<string, unknown> = new Proxy({}, {
    get(_target, prop) {
      if (prop === "handler") return (fn: unknown) => fn;
      return authed;
    },
  });
  const routes = accountRoutes({ deps, authed, os: authed } as never) as unknown as {
    autoReview: { get: (request: { context: { actor: typeof actor }; input?: { scope?: string } }) => Promise<{ checkerAvailable: boolean }> };
  };
  return { get: routes.autoReview.get, findFirstIds, loadedSecrets };
}

describe("account auto review checker availability", () => {
  it("uses the resolved automatic main instead of a suspended custom main or its backups", async () => {
    const { get, findFirstIds } = fixture();
    const result = await get({ context: { actor }, input: { scope: "account" } });
    expect(result.checkerAvailable).toBe(true);
    // Only the active subscription connection is probed: no suspended main, backup or Space model.
    expect(findFirstIds).toEqual(["openai-codex"]);
  });

  it("follows the Space override when no account scope is requested", async () => {
    const { get, findFirstIds } = fixture();
    const result = await get({ context: { actor } });
    expect(result.checkerAvailable).toBe(true);
    expect(findFirstIds).toContain("space-cred");
    expect(findFirstIds).not.toContain("openai-codex");
  });

  it("keeps an explicit approval choice instead of the automatic main", async () => {
    const { get, findFirstIds, loadedSecrets } = fixture([
      { role: "approval", position: 0, provider: "explicit", modelId: "explicit-checker", thinkingLevel: null, credentialId: null },
    ]);
    const result = await get({ context: { actor }, input: { scope: "account" } });
    expect(result.checkerAvailable).toBe(false);
    expect(loadedSecrets).toHaveLength(0);
    expect(findFirstIds).not.toContain("openai-codex");
  });
});
