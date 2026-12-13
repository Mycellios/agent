import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAuth } from "./index.js";
import {
  hashQaPassword,
  parseQaPasswordHash,
  QA_SIGN_IN_FAILURE_BUDGET,
  qaAccountFromEnv,
  qaFailureBudget,
  verifyQaPassword,
} from "./qa-sign-in.js";

// Better Auth's real routes, cookies and session hooks over its offline memory adapter.
vi.mock("better-auth/adapters/prisma", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return {
    prismaAdapter: (prisma: { authData: Record<string, unknown[]> }) =>
      memoryAdapter(prisma.authData),
  };
});
vi.mock("@mycellios/db", () => ({
  bootstrapUserSpace: vi.fn(async () => ({ spaceId: "space-1" })),
  recordSecurityEvent: vi.fn(async () => undefined),
}));
const { bootstrapUserSpace } = await import("@mycellios/db");
// Production runs SSO-only; discovery is stubbed so no request leaves the test.
vi.mock("./oidc.js", () => ({
  oidcDiscovery: () => ({
    plugin: { id: "oidc-discovery-stub" },
    availability: () => "available",
    dispose: () => undefined,
  }),
  isCurrentOidcAccount: async () => false,
}));

const baseURL = "http://auth.example.test";
const webOrigin = "http://web.example.test";
const qaEmail = "release-qa@example.test";
const qaPassword = randomBytes(48).toString("base64url");

async function fixture(
  options: {
    configured?: boolean;
    passwordAuth?: boolean;
    loginMethods?: { accounts?: number; passkeys?: number };
    /** Absent: the first QA sign-in creates the account. */
    existing?: { emailVerified: boolean };
  } = {},
) {
  vi.mocked(bootstrapUserSpace).mockClear();
  const now = new Date();
  const data: Record<string, Record<string, unknown>[]> = {
    user: [
      ...(options.existing
        ? [
            {
              id: "qa-user",
              name: "Release QA",
              email: qaEmail,
              emailVerified: options.existing.emailVerified,
              createdAt: now,
              updatedAt: now,
            },
          ]
        : []),
      {
        id: "real-user",
        name: "Ada",
        email: "ada@example.test",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    account: [],
    session: [],
    verification: [],
  };
  const passwordHash = parseQaPasswordHash(await hashQaPassword(qaPassword))!;
  const rejected = vi.fn();
  const prisma = {
    authData: data,
    deploymentSettings: {
      findUnique: vi.fn(async () => ({
        signupsEnabled: false,
        signupAllowlist: "",
        signupPolicyInitialized: true,
      })),
    },
    // The QA account's Space is provisioned on its first sign-in.
    spaceMember: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string } }) =>
        vi.mocked(bootstrapUserSpace).mock.calls.some(([, user]) => user.id === where.userId)
          ? { spaceId: "space-1" }
          : null,
      ),
    },
    user: {
      findUnique: vi.fn(
        async ({ where }: { where: { email: string } }) =>
          data.user!.find((row) => row.email === where.email) ?? null,
      ),
      create: vi.fn(async ({ data: row }: { data: Record<string, unknown> }) => {
        const created = { ...row, createdAt: now, updatedAt: now };
        data.user!.push(created);
        return created;
      }),
    },
    account: {
      count: vi.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "real-user" ? 1 : (options.loginMethods?.accounts ?? 0),
      ),
    },
    passkey: {
      count: vi.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "real-user" ? 0 : (options.loginMethods?.passkeys ?? 0),
      ),
    },
  };
  const passwordAuth = options.passwordAuth ?? false;
  const auth = createAuth(prisma as never, {
    secret: "offline-auth-secret-at-least-32-characters",
    baseURL,
    webOrigin,
    signupsEnabled: "false",
    signupAllowlist: "",
    passwordAuth,
    ...(passwordAuth
      ? {}
      : {
          oidc: {
            issuer: "https://id.example.test",
            clientId: "agent",
            clientSecret: "secret",
            name: "Mycellios",
            allowSignupBypass: false,
            scopes: ["openid"],
          },
        }),
    qaAccount: options.configured === false ? undefined : { email: qaEmail, passwordHash },
    onQaSignInRejected: rejected,
  });
  const signIn = (body: unknown) =>
    auth.handler(
      new Request(`${baseURL}/api/auth/sign-in/qa-password`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: webOrigin },
        body: JSON.stringify(body),
      }),
    );
  return { auth, data, signIn, rejected };
}

describe("release QA password hash", () => {
  it("round-trips without storing the password and rejects other passwords", async () => {
    const encoded = await hashQaPassword(qaPassword);
    expect(encoded).toMatch(/^scrypt:16384:8:1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(encoded).not.toContain(qaPassword);
    const hash = parseQaPasswordHash(encoded)!;
    expect(await verifyQaPassword(qaPassword, hash)).toBe(true);
    expect(await verifyQaPassword(`${qaPassword}x`, hash)).toBe(false);
    expect(await verifyQaPassword("", hash)).toBe(false);
  });

  it("refuses to hash a short password", async () => {
    await expect(hashQaPassword("x".repeat(47))).rejects.toThrow(/48/);
  });

  it.each([
    "",
    "bcrypt:16384:8:1:c2FsdHNhbHRzYWx0c2FsdA:a2V5",
    `scrypt:1024:8:1:c2FsdHNhbHRzYWx0c2FsdA:${"a".repeat(43)}`,
    `scrypt:16384:8:1:short:${"a".repeat(43)}`,
    "scrypt:16384:8:1:c2FsdHNhbHRzYWx0c2FsdA:tooShortKey",
    `scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA$${"a".repeat(43)}`,
  ])("rejects the malformed hash %j", (value) => {
    expect(parseQaPasswordHash(value)).toBeNull();
  });
});

describe("qaAccountFromEnv", () => {
  it("stays closed without configuration and reports partial or malformed values", async () => {
    const hash = await hashQaPassword(qaPassword);
    expect(qaAccountFromEnv({})).toEqual({});
    expect(qaAccountFromEnv({ MYCELLIOS_QA_ACCOUNT_EMAIL: qaEmail })).toEqual({
      issue: "incomplete configuration",
    });
    expect(qaAccountFromEnv({ MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: hash })).toEqual({
      issue: "incomplete configuration",
    });
    expect(
      qaAccountFromEnv({
        MYCELLIOS_QA_ACCOUNT_EMAIL: "not-an-email",
        MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: hash,
      }),
    ).toEqual({ issue: "invalid account email" });
    expect(
      qaAccountFromEnv({
        MYCELLIOS_QA_ACCOUNT_EMAIL: qaEmail,
        MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: "plain-password",
      }),
    ).toEqual({ issue: "invalid password hash" });
    const parsed = qaAccountFromEnv({
      MYCELLIOS_QA_ACCOUNT_EMAIL: ` ${qaEmail.toUpperCase()} `,
      MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: hash,
    });
    expect(parsed.issue).toBeUndefined();
    expect(parsed.account?.email).toBe(qaEmail);
  });
});

describe("release QA sign-in", () => {
  it("creates the dedicated account on first use and signs it in on an SSO-only deployment", async () => {
    const { auth, data, signIn, rejected } = await fixture();
    const response = await signIn({ email: qaEmail.toUpperCase(), password: qaPassword });
    expect(response.status).toBe(200);
    expect(data.user!.filter((row) => row.email === qaEmail)).toEqual([
      expect.objectContaining({ name: "Release QA", emailVerified: true }),
    ]);
    expect(bootstrapUserSpace).toHaveBeenCalledOnce();
    expect(data.account).toHaveLength(0);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/session_token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(data.session).toHaveLength(1);
    expect(data.session?.[0]?.userId).toBe(data.user!.find((row) => row.email === qaEmail)?.id);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookie.split(";")[0]! }),
    });
    expect(session?.user.email).toBe(qaEmail);
    expect(rejected).not.toHaveBeenCalled();
    // The ordinary password route stays closed on this deployment.
    const ordinary = await auth.handler(
      new Request(`${baseURL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: webOrigin },
        body: JSON.stringify({ email: qaEmail, password: qaPassword }),
      }),
    );
    expect(ordinary.status).toBe(403);
  });

  it("answers 404 and never signs in when the deployment has no QA account", async () => {
    const { data, signIn, rejected } = await fixture({ configured: false });
    const response = await signIn({ email: qaEmail, password: qaPassword });
    expect(response.status).toBe(404);
    expect(data.session).toHaveLength(0);
    expect(rejected).toHaveBeenCalledWith("disabled");
  });

  it.each([
    ["a wrong password", { email: qaEmail, password: `${qaPassword}x` }],
    ["another account's email", { email: "ada@example.test", password: qaPassword }],
    ["an unknown email", { email: "someone@example.test", password: qaPassword }],
    ["an empty password", { email: qaEmail, password: "" }],
  ])("rejects %s without a session", async (_label, body) => {
    const { data, signIn, rejected } = await fixture();
    const response = await signIn(body);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(response.headers.get("set-cookie") ?? "").not.toMatch(/session_token=/);
    expect(data.session).toHaveLength(0);
    expect(rejected).toHaveBeenCalledWith("invalid_credentials");
  });

  it("signs an existing dedicated account in again without provisioning it twice", async () => {
    const { data, signIn } = await fixture({ existing: { emailVerified: true } });
    expect((await signIn({ email: qaEmail, password: qaPassword })).status).toBe(200);
    expect((await signIn({ email: qaEmail, password: qaPassword })).status).toBe(200);
    expect(bootstrapUserSpace).toHaveBeenCalledOnce();
    expect(data.user!.filter((row) => row.email === qaEmail)).toHaveLength(1);
    expect(data.session).toHaveLength(2);
  });

  it.each([
    ["a password or SSO link", { accounts: 1 }, true],
    ["a passkey", { passkeys: 1 }, true],
    ["an unverified address", {}, false],
  ])("never adopts an existing account with %s", async (_label, loginMethods, emailVerified) => {
    const { data, signIn, rejected } = await fixture({
      loginMethods,
      existing: { emailVerified },
    });
    expect((await signIn({ email: qaEmail, password: qaPassword })).status).toBe(401);
    expect(data.session).toHaveLength(0);
    expect(bootstrapUserSpace).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledWith("account_not_dedicated");
  });

  it("closes for everyone once the failure budget is spent", async () => {
    const { data, signIn, rejected } = await fixture({ passwordAuth: true });
    for (let attempt = 0; attempt < QA_SIGN_IN_FAILURE_BUDGET.max; attempt++)
      expect((await signIn({ email: qaEmail, password: "wrong" })).status).toBe(401);
    const locked = await signIn({ email: qaEmail, password: qaPassword });
    expect(locked.status).toBe(429);
    expect(data.session).toHaveLength(0);
    expect(rejected).toHaveBeenLastCalledWith("locked");
  });
});

describe("qaFailureBudget", () => {
  it("refills after its window", () => {
    let now = 0;
    const budget = qaFailureBudget({ windowMs: 1_000, max: 2 }, () => now);
    budget.record();
    budget.record();
    expect(budget.exhausted()).toBe(true);
    now = 1_001;
    expect(budget.exhausted()).toBe(false);
  });
});

describe("provisioning script", () => {
  it("writes a hash this server accepts for the password it generated", async () => {
    // Plain .mjs that runs on the secrets host; loaded by URL so the type checker skips it.
    const script = (await import(
      /* @vite-ignore */ new URL(
        "../../../scripts/provision-release-qa-account.mjs",
        import.meta.url,
      ).href
    )) as { generatePassword: () => string; hashPassword: (password: string) => Promise<string> };
    const password = script.generatePassword();
    expect(password.length).toBeGreaterThanOrEqual(48);
    const encoded = await script.hashPassword(password);
    expect(encoded).not.toContain(password);
    const account = qaAccountFromEnv({
      MYCELLIOS_QA_ACCOUNT_EMAIL: qaEmail,
      MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH: encoded,
    }).account!;
    expect(await verifyQaPassword(password, account.passwordHash)).toBe(true);
  });
});
