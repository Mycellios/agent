import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import type { DeploymentModelDefaults, MemberMainModel } from "./model-roles.js";
import {
  deploymentModelRole,
  effectiveModelRole,
  isAutomaticModelAccount,
  resolveMemberMainModel,
  selectConfiguredModel,
} from "./model-roles.js";

type SelectionInput = Parameters<typeof selectConfiguredModel>[0];

function credential(provider: string, defaultModel: string | null) {
  return {
    id: `credential-${provider}`,
    userId: "user-1",
    provider,
    label: provider,
    secretId: `secret-${provider}`,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    defaultModel,
    thinkingLevel: null,
  };
}

const scope = { userId: "user-1", spaceId: "space-1" };
const spaceCredential = credential("space-provider", "space-model");
const overrideCredential = credential("bot-provider", "stored-model");
const bot = { modelProvider: "bot-provider", modelId: "bot-model", thinkingLevel: "high" };
const main: MemberMainModel = {
  provider: "space-provider",
  modelId: "space-model",
  credential: spaceCredential,
};
const deploymentDefaults: DeploymentModelDefaults = {
  settings: { defaultModelProvider: "settings-provider", defaultModelId: "settings-model" },
  deployment: { provider: "deployment-provider", model: "deployment-model" },
};
const defaults: SelectionInput = {
  override: null,
  overrideCredential: null,
  main,
  defaults: deploymentDefaults,
};

type RoleRow = {
  role: string;
  position: number;
  provider: string;
  modelId: string;
  thinkingLevel: string | null;
};
function roleClient(rows: RoleRow[]) {
  return {
    spaceSettingOverride: { findUnique: vi.fn(async () => null) },
    userModelRoleChoice: {
      findMany: vi.fn(async ({ where }: { where: { role: string } }) =>
        rows.filter((row) => row.role === where.role),
      ),
    },
  } as unknown as PrismaClient;
}

describe("configured model selection", () => {
  it.each<{
    name: string;
    input: Partial<SelectionInput>;
    expected: ReturnType<typeof selectConfiguredModel>;
  }>([
    {
      name: "uses the bot's model with its own credential",
      input: { override: bot, overrideCredential },
      expected: {
        provider: "bot-provider",
        id: "bot-model",
        credential: overrideCredential,
        thinkingLevel: "high",
      },
    },
    {
      name: "drops override thinking when its provider has no credential",
      input: { override: bot },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: null,
      },
    },
    {
      name: "keeps bot thinking with the main model",
      input: { override: { modelProvider: null, modelId: null, thinkingLevel: "high" } },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: "high",
      },
    },
    {
      name: "does not select an incomplete or sentinel bot override",
      input: { override: { ...bot, modelId: "null" }, overrideCredential },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: "high",
      },
    },
    {
      name: "uses the owner's saved default before the environment's",
      input: { main: null },
      expected: {
        provider: "settings-provider",
        id: "settings-model",
        credential: null,
        thinkingLevel: null,
      },
    },
    {
      name: "uses the environment's model when nothing is saved",
      input: { main: null, defaults: { ...deploymentDefaults, settings: null } },
      expected: {
        provider: "deployment-provider",
        id: "deployment-model",
        credential: null,
        thinkingLevel: null,
      },
    },
    {
      name: "leaves missing configuration for the caller's runtime fallback or failure path",
      input: { main: null, defaults: {} },
      expected: { provider: undefined, id: null, credential: null, thinkingLevel: null },
    },
    {
      name: "falls back to the deployment when the main model's connection is gone",
      input: { main: { ...main, credential: null } },
      expected: {
        provider: "settings-provider",
        id: "settings-model",
        credential: null,
        thinkingLevel: null,
      },
    },
    {
      name: "runs a deployment-managed main model on the funded provider",
      input: {
        main: { provider: "deployment-provider", modelId: "managed-model", credential: null },
        hostedProvider: "deployment-provider",
      },
      expected: {
        provider: "deployment-provider",
        id: "managed-model",
        credential: null,
        thinkingLevel: null,
      },
    },
    {
      name: "applies the main model's own thinking level",
      input: { main: { ...main, thinkingLevel: "low" } },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: "low",
      },
    },
    {
      name: "bot thinking beats the main model's level",
      input: {
        override: { modelProvider: null, modelId: null, thinkingLevel: "high" },
        main: { ...main, thinkingLevel: "low" },
      },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: "high",
      },
    },
    {
      name: "does not leak the main model's level onto a different override model",
      input: {
        override: { modelProvider: "bot-provider", modelId: "other-model", thinkingLevel: null },
        overrideCredential,
        main: { ...main, thinkingLevel: "xhigh" },
      },
      expected: {
        provider: "bot-provider",
        id: "other-model",
        credential: overrideCredential,
        thinkingLevel: null,
      },
    },
    {
      name: "inherits the main model's level when the override names that model",
      input: {
        override: { modelProvider: "space-provider", modelId: "space-model", thinkingLevel: null },
        overrideCredential: spaceCredential,
        main: { ...main, thinkingLevel: "xhigh" },
      },
      expected: {
        provider: "space-provider",
        id: "space-model",
        credential: spaceCredential,
        thinkingLevel: "xhigh",
      },
    },
  ])("$name", ({ input, expected }) => {
    expect(selectConfiguredModel({ ...defaults, ...input })).toEqual(expected);
  });
});

describe("model roles", () => {
  it("follows a changed main model and its pinned connection without saving an approval choice", async () => {
    const current = { role: "main", position: 0, provider: "a", modelId: "first", thinkingLevel: "high", credentialId: "first-key" };
    const prisma = roleClient([current]);
    await expect(effectiveModelRole(prisma, scope, "approval", deploymentDefaults)).resolves.toMatchObject({
      primary: { modelId: "first", credentialId: "first-key" }, primarySource: "main",
    });
    current.modelId = "second";
    current.credentialId = "second-key";
    await expect(effectiveModelRole(prisma, scope, "approval", deploymentDefaults)).resolves.toMatchObject({
      primary: { modelId: "second", credentialId: "second-key" }, primarySource: "main",
    });
  });

  it("keeps an explicit approval override and falls back to the legacy checker only without a main model", async () => {
    const prisma = roleClient([
      { role: "main", position: 0, provider: "a", modelId: "main", thinkingLevel: null },
      { role: "approval", position: 0, provider: "b", modelId: "custom", thinkingLevel: null },
    ]);
    await expect(effectiveModelRole(prisma, scope, "approval", deploymentDefaults)).resolves.toMatchObject({
      primary: { modelId: "custom" }, primarySource: "member",
    });
    await expect(effectiveModelRole(roleClient([]), scope, "approval", {
      env: { RAKAZO_AUTO_REVIEW_PROVIDER: "legacy", RAKAZO_AUTO_REVIEW_MODEL: "checker" },
    })).resolves.toMatchObject({ primary: { modelId: "checker" }, primarySource: "deployment" });
  });

  it("inherits the deployment main model rather than an unrelated approval checker", async () => {
    await expect(effectiveModelRole(roleClient([]), scope, "approval", {
      ...deploymentDefaults,
      env: { RAKAZO_AUTO_REVIEW_PROVIDER: "legacy", RAKAZO_AUTO_REVIEW_MODEL: "checker" },
    })).resolves.toMatchObject({ primary: { modelId: "settings-model" }, primarySource: "main" });
  });

  it("inherits the main model in the requested account or overridden Space scope", async () => {
    const client = {
      spaceSettingOverride: { findUnique: vi.fn(async () => ({ setting: "models" })) },
      userModelRoleChoice: { findMany: vi.fn(async ({ where }: { where: { role: string } }) => where.role === "main" ? [{ role: "main", position: 0, provider: "a", modelId: "account-main", thinkingLevel: null }] : []) },
      spaceModelRoleChoice: { findMany: vi.fn(async ({ where }: { where: { role: string } }) => where.role === "main" ? [{ role: "main", position: 0, provider: "b", modelId: "space-main", thinkingLevel: null }] : []) },
    } as unknown as PrismaClient;
    await expect(effectiveModelRole(client, scope, "approval", deploymentDefaults)).resolves.toMatchObject({ primary: { modelId: "space-main" }, primarySource: "main" });
    await expect(effectiveModelRole(client, scope, "approval", deploymentDefaults, "account")).resolves.toMatchObject({ primary: { modelId: "account-main" }, primarySource: "main" });
  });
  it("derives each purpose's deployment default in the shape of a member's choices", () => {
    expect(deploymentModelRole("main", deploymentDefaults)).toEqual({
      primary: { provider: "settings-provider", modelId: "settings-model" },
      backups: [],
    });
    expect(
      deploymentModelRole("approval", {
        env: { RAKAZO_AUTO_REVIEW_PROVIDER: "local-provider", RAKAZO_AUTO_REVIEW_MODEL: "judge" },
      }),
    ).toEqual({ primary: { provider: "local-provider", modelId: "judge" }, backups: [] });
  });

  it("uses the deployment's defaults for a member who chose nothing", async () => {
    await expect(
      effectiveModelRole(roleClient([]), scope, "main", deploymentDefaults),
    ).resolves.toEqual({
      primary: { provider: "settings-provider", modelId: "settings-model" },
      backups: [],
      primarySource: "deployment",
    });
    await expect(effectiveModelRole(roleClient([]), scope, "main", {})).resolves.toEqual({
      primary: null,
      backups: [],
      primarySource: null,
    });
  });

  it("uses the member's own ordered list, with their effort", async () => {
    const prisma = roleClient([
      { role: "main", position: 0, provider: "a", modelId: "m", thinkingLevel: "high" },
      { role: "main", position: 1, provider: "b", modelId: "n", thinkingLevel: null },
      { role: "approval", position: 0, provider: "c", modelId: "o", thinkingLevel: null },
    ]);
    await expect(effectiveModelRole(prisma, scope, "main", deploymentDefaults)).resolves.toEqual({
      primary: { provider: "a", modelId: "m", thinkingLevel: "high" },
      backups: [{ provider: "b", modelId: "n" }],
      primarySource: "member",
    });
  });

  it("follows the account's list unless the Space keeps its own", async () => {
    const account = { role: "main", position: 0, provider: "a", modelId: "account" };
    const own = { role: "main", position: 0, provider: "b", modelId: "space-own" };
    const client = (overridden: boolean) =>
      ({
        spaceSettingOverride: {
          findUnique: vi.fn(async () => (overridden ? { setting: "models" } : null)),
        },
        userModelRoleChoice: { findMany: vi.fn(async () => [{ ...account, userId: "user-1" }]) },
        spaceModelRoleChoice: {
          findMany: vi.fn(async ({ where }: { where: { spaceId: string } }) =>
            where.spaceId === scope.spaceId ? [{ ...own, ...scope }] : [],
          ),
        },
      }) as unknown as PrismaClient;

    await expect(
      effectiveModelRole(client(false), scope, "main", deploymentDefaults),
    ).resolves.toMatchObject({ primary: { modelId: "account" }, primarySource: "member" });
    await expect(
      effectiveModelRole(client(true), scope, "main", deploymentDefaults),
    ).resolves.toMatchObject({ primary: { modelId: "space-own" }, primarySource: "member" });
    // Asking for the account copy reads it even where the Space overrides.
    await expect(
      effectiveModelRole(client(true), scope, "main", deploymentDefaults, "account"),
    ).resolves.toMatchObject({ primary: { modelId: "account" }, primarySource: "member" });
  });

  it("keeps the member's fallbacks behind the deployment's model", async () => {
    const prisma = roleClient([
      { role: "main", position: 1, provider: "b", modelId: "n", thinkingLevel: null },
    ]);
    await expect(effectiveModelRole(prisma, scope, "main", deploymentDefaults)).resolves.toEqual({
      primary: { provider: "settings-provider", modelId: "settings-model" },
      backups: [{ provider: "b", modelId: "n" }],
      primarySource: "deployment",
    });
  });

  it.each([0, 1])("serves a compatible model saved at position %s from the connection that enables it", async (position) => {
    // Connection A is the provider's default; the main model is enabled only on B.
    const connectionA = { ...credential("openai-compatible", "model-a"), id: "a", secretId: "a" };
    const connectionB = { ...credential("openai-compatible", null), id: "b", secretId: "b" };
    const secrets: Record<string, string> = {
      a: JSON.stringify({
        kind: "openai_compatible",
        baseUrl: "https://a.example/v1",
        enabledModelIds: ["model-a"],
      }),
      b: JSON.stringify({
        kind: "openai_compatible",
        baseUrl: "https://b.example/v1",
        enabledModelIds: ["model-b"],
      }),
    };
    const preferences = [
      {
        id: "preference-a",
        credential: connectionA,
        modelId: "model-a",
        thinkingLevel: null,
        updatedAt: new Date(0),
      },
    ];
    const prisma = {
      ...roleClient([
        {
          role: "main",
          position,
          provider: "openai-compatible",
          modelId: "model-b",
          thinkingLevel: null,
        },
      ]),
      userModelPreference: { findMany: vi.fn(async () => preferences) },
      userModelCredential: { findMany: vi.fn(async () => [connectionA, connectionB]) },
      secret: {
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          ciphertext: secrets[where.id],
        })),
      },
    } as unknown as PrismaClient;

    const resolved = await resolveMemberMainModel(
      { prisma, secretStore: { load: async (plaintext: string) => plaintext } },
      scope,
    );

    expect(resolved).toMatchObject({ provider: "openai-compatible", modelId: "model-b" });
    expect(resolved?.credential?.id).toBe("b");
  });
});

describe("automatic account model", () => {
  const stored: RoleRow & { credentialId: string } = { role: "main", position: 0, provider: "manual", modelId: "chosen", thinkingLevel: null, credentialId: "manual" };
  const oauth = JSON.stringify({ type: "oauth", access: "test", refresh: "test", expires: 9999999999999 });
  function resolve(automaticModel?: boolean, rows = [stored], space = false, subscribed = true, effortModel?: string) {
    const roles = roleClient(rows);
    const connection = (provider: string) => ({ ...credential(provider, null), id: provider, userPreferences: effortModel ? [{ modelId: effortModel, thinkingLevel: "high" }] : [] });
    const prisma = {
      ...roles,
      spaceModelRoleChoice: roles.userModelRoleChoice,
      spaceSettingOverride: { findUnique: async () => space ? { setting: "models" } : null },
      user: { findUnique: async () => ({ automaticModel }) },
      userModelCredential: {
        findMany: async () => subscribed ? [connection("openrouter"), connection("openai-codex")] : [connection("openrouter")],
        findFirst: async ({where}: {where:{id:string}}) => connection(where.id),
      },
      secret: { findFirst: async ({where}: {where:{id:string}}) =>
        ({ id: where.id, ciphertext: where.id === "secret-openai-codex" ? oauth : "metered" }) },
    } as unknown as PrismaClient;
    return resolveMemberMainModel({ prisma, secretStore: { load: async (text: string) => text } }, scope);
  }
  it("prefers an included subscription on a new account and when explicitly enabled", async () => {
    for (const result of [await resolve(undefined, []), await resolve(true)]) {
      expect(result).toMatchObject({ provider: "openai-codex", credentialId: "openai-codex", automatic: true });
      expect(result?.modelId).toBeTruthy();
    }
    expect((await resolve(true))?.configured).toMatchObject({ modelId: "chosen", credentialId: "manual" });
  });
  it("preserves effort for the same automatic model only", async () => {
    const automatic = await resolve(true);
    const same = { ...stored, provider: automatic!.provider, modelId: automatic!.modelId, thinkingLevel: "low" };
    expect((await resolve(true, [same]))?.thinkingLevel).toBe("low");
    expect((await resolve(true, [stored], false, true, automatic?.modelId))?.thinkingLevel).toBe("high");
    expect((await resolve(true, [stored], false, true, "different"))?.thinkingLevel).toBeUndefined();
  });
  it("uses the active subscription for inherited reviews without the custom backups", async () => {
    const main = await resolve(true);
    const roles = roleClient([stored, { ...stored, position: 1, modelId: "suspended" }]);
    for (const role of ["main", "approval"] as const) {
      const active = await effectiveModelRole(roles, scope, role, {}, undefined, main);
      expect(active.primary).toMatchObject({ provider: "openai-codex", modelId: main?.modelId });
      expect(active.primary).not.toHaveProperty("credential");
      expect(active.backups).toEqual([]);
    }
    const explicit = roleClient([{ ...stored, role: "approval" }]);
    expect((await effectiveModelRole(explicit, scope, "approval", {}, undefined, main)).primary?.modelId).toBe("chosen");
  });
  it("keeps only an explicitly configured primary when no subscription is available", async () => {
    expect(await resolve(true, [], false, false)).toBeNull();
    expect(await resolve(true, [stored], false, false)).toMatchObject({ modelId: "chosen", automatic: true });
  });
  it("respects existing choices, custom mode and Space overrides", async () => {
    for (const result of [await resolve(), await resolve(false), await resolve(true, [stored], true)]) {
      expect(result?.modelId).toBe("chosen");
    }
  });

  it("counts OpenCode Go as a subscription, behind sign-ins, and no other key", async () => {
    const connection = (provider: string) => ({ ...credential(provider, null), id: provider, userPreferences: [] });
    const pick = async (providers: string[]) => {
      const roles = roleClient([stored]);
      const prisma = {
        ...roles,
        user: { findUnique: async () => ({ automaticModel: true }) },
        userModelCredential: {
          findMany: async () => providers.map(connection),
          findFirst: async ({ where }: { where: { id: string } }) => connection(where.id),
        },
        secret: { findFirst: async ({ where }: { where: { id: string } }) =>
          ({ id: where.id, ciphertext: where.id === "secret-openai-codex" ? oauth : "a-key" }) },
      } as unknown as PrismaClient;
      return resolveMemberMainModel({ prisma, secretStore: { load: async (text: string) => text } }, scope);
    };
    expect(await pick(["openrouter", "opencode-go"])).toMatchObject({ provider: "opencode-go", rankedConnections: [] });
    // Saved more recently, the plan billed through a key still yields to a sign-in.
    const both = await pick(["opencode-go", "openai-codex"]);
    expect(both).toMatchObject({ provider: "openai-codex" });
    expect(both?.rankedConnections?.map((choice) => choice.provider)).toEqual(["opencode-go"]);
    expect(await pick(["opencode", "openrouter"])).toMatchObject({ provider: "manual" });
  });
});

describe("automatic mode of an account with no main model to resolve", () => {
  const account = (automaticModel: boolean | null, rows: RoleRow[] = []) => isAutomaticModelAccount(
    Object.assign(roleClient(rows), { user: { findUnique: async () => ({ automaticModel }) } }), scope);
  const backup = { role: "main", position: 1, provider: "openai", modelId: "m", thinkingLevel: null };

  it("follows the saved switch, and is on while nothing is saved", async () => {
    expect(await account(true, [backup])).toBe(true);
    expect(await account(false)).toBe(false);
    expect(await account(null)).toBe(true);
    expect(await account(null, [backup])).toBe(false);
  });
});
