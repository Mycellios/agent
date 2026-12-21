import type { PrismaClient } from "@mycellios/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunExecutor } from "./executor.js";
import { modelCredentialAuthKindsForSpace } from "./model-selection.js";
import { serializeModelSecret } from "./pi-oauth.js";

const SCOPE = { userId: "user-1", spaceId: "ws-1" };
const PROVIDER = "openai-codex";
const MODEL_ID = "gpt-6-luna";

const stamp = new Date("2026-08-30T00:00:00.000Z");

/**
 * Minimal stateful prisma for the model-credential path: preference finders,
 * the secret row resolver, and the $transaction retireModelCredential uses.
 */
function oauthPrisma() {
  const state = {
    credentials: [
      {
        id: "cred-codex",
        userId: SCOPE.userId,
        provider: PROVIDER,
        label: "ChatGPT Plus/Pro",
        secretId: "secret-codex",
        supportsImages: false,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    preferences: [
      {
        userId: SCOPE.userId,
        credentialId: "cred-codex",
        modelId: MODEL_ID,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    secrets: [
      {
        id: "secret-codex",
        userId: SCOPE.userId,
        spaceId: null,
        kind: "model",
        ciphertext: "cipher-codex",
      },
    ],
  };
  const tx = {
    userModelCredential: {
      findFirst: vi.fn(
        async (args: { where: { id: string; userId: string } }) =>
          state.credentials.find(
            (row) => row.id === args.where.id && row.userId === args.where.userId,
          ) ?? null,
      ),
      delete: vi.fn(async (args: { where: { id: string } }) => {
        const index = state.credentials.findIndex((row) => row.id === args.where.id);
        if (index < 0) return null;
        const [removed] = state.credentials.splice(index, 1);
        // The foreign key removes the connection's own model with it.
        state.preferences = state.preferences.filter((row) => row.credentialId !== removed!.id);
        return removed;
      }),
      count: vi.fn(
        async (args: { where: { secretId: string; id?: { not: string } } }) =>
          state.credentials.filter(
            (row) => row.secretId === args.where.secretId && row.id !== args.where.id?.not,
          ).length,
      ),
    },
    userVoiceCredential: {
      count: vi.fn(async () => 0),
    },
    secret: {
      findFirst: vi.fn(
        async (args: { where: { id: string }; select?: Record<string, boolean> }) =>
          state.secrets.find((row) => row.id === args.where.id) ?? null,
      ),
      deleteMany: vi.fn(async (args: { where: { id: string } }) => {
        const before = state.secrets.length;
        state.secrets = state.secrets.filter((row) => row.id !== args.where.id);
        return { count: before - state.secrets.length };
      }),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (txArg: typeof tx) => Promise<unknown>) => callback(tx)),
    userModelCredential: {
      findMany: vi.fn(async () => [...state.credentials]),
      findFirst: vi.fn(async () => state.credentials[0] ?? null),
    },
    userModelPreference: {
      findMany: vi.fn(async () =>
        state.preferences.map((preference) => ({
          ...preference,
          credential: state.credentials.find((row) => row.id === preference.credentialId) ?? null,
        })),
      ),
      findFirst: vi.fn(async () => {
        const preference = state.preferences[0];
        if (!preference) return null;
        return {
          ...preference,
          credential: state.credentials.find((row) => row.id === preference.credentialId) ?? null,
        };
      }),
    },
    secret: {
      findFirst: vi.fn(
        async (args: { where: { id: string; userId: string; spaceId: null } }) =>
          state.secrets.find(
            (row) =>
              row.id === args.where.id && row.userId === args.where.userId && row.spaceId === null,
          ) ?? null,
      ),
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        state.secrets.filter((row) => args.where.id.in.includes(row.id)),
      ),
      update: vi.fn(async () => null),
    },
  } as unknown as PrismaClient;
  return { prisma, state };
}

function expiredOAuthPlaintext() {
  return serializeModelSecret({
    kind: "oauth",
    credential: { type: "oauth", access: "access-token", refresh: "refresh-token", expires: 1 },
  });
}

function rotatedOAuthPlaintext() {
  return serializeModelSecret({
    kind: "oauth",
    credential: {
      type: "oauth",
      access: "rotated-access",
      refresh: "rotated-refresh",
      expires: Date.now() + 3600_000,
    },
  });
}

function oauthExecutor(
  prisma: PrismaClient,
  load: (ciphertext: string, secretId: string) => string = () => expiredOAuthPlaintext(),
) {
  return createRunExecutor({
    billingEnabled: false,
    prisma,
    secretStore: { load: vi.fn(load), put: vi.fn() },
  } as unknown as Parameters<typeof createRunExecutor>[0]);
}

describe("OAuth credential retirement on terminal refresh rejection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shares one persisted Codex renewal between concurrent rejected calls", async () => {
    const { prisma } = oauthPrisma();
    let stored = rotatedOAuthPlaintext();
    const put = vi.fn(async (next: string) => {
      stored = next;
      return { ciphertext: "rotated" };
    });
    const executor = createRunExecutor({
      billingEnabled: false,
      prisma,
      secretStore: { load: async () => stored, put },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } };
    const access = `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test`;
    const fetchMock = vi.fn(async () => Response.json({
      access_token: access, refresh_token: "next-refresh", expires_in: 3600,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const model = await executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID);
    const renew = model!.oauth!.renew!;
    const signal = new AbortController().signal;
    const results = await Promise.all([renew("rotated-access", signal), renew("rotated-access", signal)]);
    expect(results.map((result) => result?.access)).toEqual([access, access]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(prisma.secret.update).toHaveBeenCalledTimes(1);
  });

  it("keeps the rotated Codex credential when the run stops during its renewal", async () => {
    const { prisma, state } = oauthPrisma();
    let stored = rotatedOAuthPlaintext();
    const executor = createRunExecutor({
      billingEnabled: false,
      prisma,
      secretStore: {
        load: async () => stored,
        put: async (next: string) => {
          stored = next;
          return { ciphertext: "rotated" };
        },
      },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } };
    const access = `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test`;
    // The provider spends the refresh token on receipt, whether or not the client waits.
    let respond!: () => void;
    let refreshSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          refreshSignal = init.signal;
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          respond = () =>
            resolve(
              Response.json({ access_token: access, refresh_token: "next-refresh", expires_in: 3600 }),
            );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const model = await executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID);
    const renew = model!.oauth!.renew!;
    const stop = new AbortController();

    const renewal = renew("rotated-access", stop.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    stop.abort();
    expect(refreshSignal?.aborted).toBe(false);
    // The refresh keeps a bound of its own.
    expect(timeout.mock.results.map((result) => result.value)).toContain(refreshSignal);
    respond();

    expect((await renewal)?.access).toBe(access);
    expect(stored).toContain("next-refresh");
    // The next run starts from the renewed session instead of the spent refresh token.
    const next = await renew("rotated-access", new AbortController().signal);
    expect(next?.access).toBe(access);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(state.credentials).toHaveLength(1);
    timeout.mockRestore();
  });

  it("does not start a Codex renewal for a run that already stopped", async () => {
    const { prisma } = oauthPrisma();
    const executor = oauthExecutor(prisma, () => rotatedOAuthPlaintext());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const model = await executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID);
    await expect(model!.oauth!.renew!("rotated-access", AbortSignal.abort())).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes the credential and leaves the provider disconnected after invalid_grant", async () => {
    // The real pi codex refresh posts to the token endpoint; a 400 body with a
    // terminal marker surfaces in the thrown error's message.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid_grant", error_description: "gone" }), {
          status: 400,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, state } = oauthPrisma();
    const executor = oauthExecutor(prisma);

    await expect(executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID)).rejects.toThrow(
      /invalid_grant/,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.credentials).toEqual([]);
    expect(state.preferences).toEqual([]);
    expect(state.secrets).toEqual([]);

    // Catalog machinery reports the provider as disconnected, and the next run
    // gets the readable not-connected error instead of another refresh crash.
    const auth = await modelCredentialAuthKindsForSpace(prisma, { load: vi.fn() }, SCOPE);
    expect(auth.byProvider[PROVIDER]).toBeUndefined();
    await expect(executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID)).rejects.toThrow(
      "Connect that model provider first",
    );
  });

  it("keeps the credential when the refresh failure is transient", async () => {
    const fetchMock = vi.fn(async () => new Response("upstream exploded", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, state } = oauthPrisma();
    const executor = oauthExecutor(prisma);

    await expect(executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID)).rejects.toThrow(/500/);

    expect(state.credentials).toHaveLength(1);
    expect(state.preferences).toHaveLength(1);
    expect(state.secrets).toHaveLength(1);
    const auth = await modelCredentialAuthKindsForSpace(
      prisma,
      { load: vi.fn(async () => expiredOAuthPlaintext()) },
      SCOPE,
    );
    expect(auth.byProvider[PROVIDER]).toBe("oauth");
  });

  it("keeps the credential when a 5xx response quotes a terminal marker", async () => {
    // A gateway error can echo an OAuth error body; the 5xx status means the
    // rejection is not a terminal judgment on the stored refresh token.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid_grant", error_description: "gone" }), {
          status: 502,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, state } = oauthPrisma();
    const executor = oauthExecutor(prisma);

    await expect(executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID)).rejects.toThrow(/502/);

    expect(state.credentials).toHaveLength(1);
    expect(state.preferences).toHaveLength(1);
    expect(state.secrets).toHaveLength(1);
  });

  it("keeps a credential a concurrent refresh already rewrote", async () => {
    // The refresh raced a sibling run that persisted rotated tokens into the
    // same secret row; the stale failure must not delete the newer material.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid_grant", error_description: "gone" }), {
          status: 400,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { prisma, state } = oauthPrisma();
    const load = vi
      .fn()
      .mockImplementationOnce(() => expiredOAuthPlaintext())
      .mockImplementation(() => rotatedOAuthPlaintext());
    const executor = oauthExecutor(prisma, load);

    await expect(executor.resolveConnectedModel(SCOPE, PROVIDER, MODEL_ID)).rejects.toThrow(
      /invalid_grant/,
    );

    expect(state.credentials).toHaveLength(1);
    expect(state.preferences).toHaveLength(1);
    expect(state.secrets).toHaveLength(1);
    const auth = await modelCredentialAuthKindsForSpace(
      prisma,
      { load: vi.fn(async () => rotatedOAuthPlaintext()) },
      SCOPE,
    );
    expect(auth.byProvider[PROVIDER]).toBe("oauth");
  });
});
