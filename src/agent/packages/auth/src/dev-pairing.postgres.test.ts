import { createHmac, randomUUID } from "node:crypto";
import { bootstrapUserSpace, createDb, runAsSystem } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { devPairingConfig, devPairSessionProof } from "./dev-pairing.js";
import { type Auth, CLIENT_IP_HEADER, createAuth } from "./index.js";
import { oidcAccountSubject } from "./oidc.js";
import { sealIdToken } from "./token-storage.js";

const origin = "https://www.mycellios.com";
const baseURL = `${origin}/agent/api/auth`;
const issuer = "https://oidc.example.test";
const secret = "offline-device-pairing-test-secret-minimum-32";
const qaEmail = "offline-dev-pairing-qa@example.test";
const options = {
  secret,
  baseURL,
  webOrigin: origin,
  devPairing: true,
  oidc: {
    issuer,
    clientId: "offline-client",
    clientSecret: "offline-client-secret",
    name: "SSO",
    scopes: ["openid", "email", "profile"],
    allowSignupBypass: false,
  },
  signupsEnabled: "true",
  signupAllowlist: undefined,
};
const qaAccount = {
  email: qaEmail,
  passwordHash: { N: 16_384, r: 8, p: 1, salt: Buffer.alloc(16), key: Buffer.alloc(32) },
};

describe("Dev pairing configuration", () => {
  it("requires explicit opt-in, the hosted Agent path, OIDC and rate limiting", () => {
    expect(devPairingConfig(options)).toMatchObject({ issuer });
    for (const rejected of [
      { devPairing: undefined },
      { baseURL: `${origin}/api/auth` },
      { baseURL: "http://www.mycellios.com/agent/api/auth" },
      { webOrigin: "https://mycellios.com" },
      { webOrigin: `${origin}/another-app` },
      { oidc: undefined },
      { rateLimit: false },
    ]) {
      expect(devPairingConfig({ ...options, ...rejected })).toBeUndefined();
    }
  });
});

const databaseUrl = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;
describe.skipIf(!databaseUrl)("Dev pairing (isolated PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let auth: Auth;
  let source: { id: string; cookie: string; userId: string };
  const userIds: string[] = [];
  const verificationIds: string[] = [];
  const organizationIds: string[] = [];
  const pairingIps = [
    "203.0.113.21",
    "203.0.113.22",
    "203.0.113.23",
    "203.0.113.24",
    "203.0.113.25",
  ];

  async function browserSession({
    verified = true,
    linked = true,
    stale = false,
    proof = true,
    email,
  }: {
    verified?: boolean;
    linked?: boolean;
    stale?: boolean;
    proof?: boolean;
    email?: string;
  } = {}) {
    const userId = randomUUID();
    const token = randomUUID();
    const id = randomUUID();
    const createdAt = new Date(Date.now() - (stale ? 600_000 : 0));
    const user = await db.prisma.user.create({
      data: {
        id: userId,
        email: email ?? `${userId}@mycellios.test`,
        emailVerified: verified,
        name: "Tester",
      },
    });
    userIds.push(user.id);
    if (linked) {
      const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: userId })).toString(
        "base64url",
      );
      const key = (await auth.$context).secretConfig;
      await db.prisma.account.create({
        data: {
          id: randomUUID(),
          userId,
          providerId: "oidc",
          accountId: oidcAccountSubject(issuer, userId),
          idToken: await sealIdToken(key, `e30.${payload}.test`),
        },
      });
    }
    await db.prisma.session.create({
      data: { id, userId, token, createdAt, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    if (proof) {
      verificationIds.push(
        (
          await db.prisma.verification.create({
            data: {
              id: randomUUID(),
              identifier: devPairSessionProof(id),
              value: userId,
              expiresAt: new Date(createdAt.getTime() + 300_000),
            },
          })
        ).id,
      );
    }
    const name = (await auth.$context).authCookies.sessionToken.name;
    const signed = `${token}.${createHmac("sha256", secret).update(token).digest("base64")}`;
    return { id, userId, cookie: `${name}=${encodeURIComponent(signed)}` };
  }

  beforeAll(async () => {
    // The provider link is seeded as established, with discovery kept off the network.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    db = createDb(databaseUrl as string);
    auth = createAuth(db.prisma, { ...options, qaAccount });
    const context = await auth.$context;
    context.skipOriginCheck = false;
    context.skipCSRFCheck = false;
    source = await browserSession();
    const user = await db.prisma.user.findUniqueOrThrow({ where: { id: source.userId } });
    const space = await runAsSystem("seed the Dev pairing owner", () =>
      bootstrapUserSpace(db.prisma, user, options),
    );
    const row = await db.prisma.space.findUniqueOrThrow({ where: { id: space.spaceId } });
    organizationIds.push(row.organizationId);
  });

  afterAll(async () => {
    auth?.disposeOidcDiscovery();
    vi.unstubAllGlobals();
    if (!db) return;
    try {
      await db.prisma.verification.deleteMany({ where: { id: { in: verificationIds } } });
      await db.prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  function request(
    path: string,
    ip: string,
    body?: object,
    headers?: Record<string, string>,
    instance = auth,
  ) {
    return runAsSystem("test the API auth route", () =>
      instance.handler(
        new Request(`${baseURL}/dev-pair/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { "content-type": "application/json", [CLIENT_IP_HEADER]: ip, ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      ),
    );
  }

  async function start(ip: string) {
    const response = await request("start", ip, {});
    expect(response.status).toBe(200);
    expect(response.headers.has("set-cookie")).toBe(false);
    const { deviceCode, userCode, expiresIn } = (await response.json()) as {
      deviceCode: string;
      userCode: string;
      expiresIn: number;
    };
    expect(deviceCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(userCode).toMatch(/^[A-Z0-9]{8}$/);
    expect(expiresIn).toBe(300);
    const id = `dev-pair:request:${createHmac("sha256", secret).update(userCode).digest("hex")}`;
    verificationIds.push(id);
    const stored = await db.prisma.verification.findUniqueOrThrow({ where: { id } });
    expect(stored.identifier).not.toContain(deviceCode);
    expect(stored.value).toBe("pending");
    return { id, deviceCode, userCode };
  }

  it("gates requests by feature, session eligibility and precise origin", async () => {
    const ip = pairingIps[0]!;
    const response = await request("status", ip);
    expect(await response.json()).toEqual({ enabled: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const disabled = createAuth(db.prisma, { ...options, devPairing: false });
    try {
      expect((await request("status", ip, undefined, {}, disabled)).status).toBe(404);
      expect((await request("start", ip, {}, {}, disabled)).status).toBe(404);
    } finally {
      disabled.disposeOidcDiscovery();
    }
    const { userCode, deviceCode } = await start(ip);
    const approve = { userCode };
    expect((await request("start", ip, {}, { origin })).status).toBe(403);
    expect(
      (await request("poll", ip, { deviceCode }, { cookie: source.cookie, origin })).status,
    ).toBe(403);
    expect((await request("approve", ip, approve, { origin })).status).toBe(401);
    expect((await request("approve", ip, approve, { cookie: source.cookie })).status).toBe(403);
    expect(
      (
        await request("approve", ip, approve, {
          cookie: source.cookie,
          origin: "https://elsewhere.test",
        })
      ).status,
    ).toBe(403);
    const cases = [
      { verified: false },
      { linked: false },
      { stale: true },
      { proof: false },
      { email: qaEmail },
    ];
    for (const [index, variant] of cases.entries()) {
      const browser = await browserSession(variant);
      const response = await request("approve", `198.51.100.${index + 1}`, approve, {
        origin,
        cookie: browser.cookie,
      });
      expect(response.status).toBe(403);
      if (variant.stale || variant.proof === false)
        expect(await response.json()).toMatchObject({ code: "REAUTHENTICATION_REQUIRED" });
    }
    expect(await (await request("poll", ip, { deviceCode })).json()).toEqual({ status: "pending" });
  });

  it("denies a request and expires untouched requests without issuing cookies", async () => {
    const ip = pairingIps[1]!;
    const denied = await start(ip);
    const browser = { origin, cookie: source.cookie };
    const deny = await request("deny", ip, { userCode: denied.userCode }, browser);
    expect(await deny.json()).toEqual({ ok: true });
    expect(deny.headers.has("set-cookie")).toBe(false);
    expect((await request("approve", ip, { userCode: denied.userCode }, browser)).status).toBe(404);
    const denial = await request("poll", ip, { deviceCode: denied.deviceCode });
    expect(await denial.json()).toEqual({ status: "denied" });
    expect(denial.headers.has("set-cookie")).toBe(false);

    const expired = await start(ip);
    await db.prisma.verification.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    expect((await request("approve", ip, { userCode: expired.userCode }, browser)).status).toBe(
      404,
    );
    const expiration = await request("poll", ip, { deviceCode: expired.deviceCode });
    expect(await expiration.json()).toEqual({ status: "expired" });
    expect(expiration.headers.has("set-cookie")).toBe(false);
  });

  it("allows a single approval and creates a new cookie-only session once", async () => {
    const ip = pairingIps[2]!;
    const { userCode, deviceCode } = await start(ip);
    const browser = { origin, cookie: source.cookie };
    const decisions = await Promise.all([
      request("approve", ip, { userCode }, browser),
      request("approve", ip, { userCode }, browser),
    ]);
    expect(decisions.map((response) => response.status).sort()).toEqual([200, 404]);
    const polls = await Promise.all(
      Array.from({ length: 6 }, () => request("poll", ip, { deviceCode })),
    );
    const statuses = await Promise.all(
      polls.map(async (response) => {
        const body = (await response.json()) as { status: string };
        expect(Object.keys(body)).toEqual(["status"]);
        expect(response.headers.has("set-auth-token")).toBe(false);
        expect(response.headers.get("access-control-expose-headers") ?? "").not.toMatch(
          /set-auth-token/i,
        );
        expect(response.headers.has("set-cookie")).toBe(body.status === "approved");
        return body.status;
      }),
    );
    expect(statuses.filter((status) => status === "approved")).toHaveLength(1);
    expect(statuses.filter((status) => status === "expired")).toHaveLength(5);
    const value = polls[statuses.indexOf("approved")]!.headers.getSetCookie()[0]!;
    expect(value).toMatch(/^__Secure-better-auth\.session_token=/);
    expect(value).toMatch(/; Path=\/agent(?:;|$)/i);
    expect(value).toMatch(/; HttpOnly(?:;|$)/i);
    expect(value).toMatch(/; Secure(?:;|$)/i);
    const cookie = value.split(";")[0];
    expect(cookie).not.toBe(source.cookie);
    const session = await auth.handler(
      new Request(`${baseURL}/get-session`, { headers: { cookie: cookie! } }),
    );
    expect(await session.json()).toMatchObject({ user: { id: source.userId } });
    expect(await db.prisma.session.count({ where: { userId: source.userId } })).toBe(2);
    const next = await start(ip);
    const nested = await request(
      "approve",
      ip,
      { userCode: next.userCode },
      { origin, cookie: cookie! },
    );
    expect(nested.status).toBe(403);
    expect(await nested.json()).toMatchObject({ code: "REAUTHENTICATION_REQUIRED" });
  });

  it("rejects redemption after the authorizing session has been revoked", async () => {
    const ip = pairingIps[3]!;
    const browser = await browserSession();
    const { userCode, deviceCode } = await start(ip);
    const response = await request("approve", ip, { userCode }, { origin, cookie: browser.cookie });
    expect(response.status).toBe(200);
    await db.prisma.session.delete({ where: { id: browser.id } });
    const poll = await request("poll", ip, { deviceCode });
    expect(await poll.json()).toEqual({ status: "denied" });
    expect(poll.headers.has("set-cookie")).toBe(false);
  });

  it("bounds concurrent issuance across a client address", async () => {
    const ip = pairingIps[4]!;
    const responses = await Promise.all(Array.from({ length: 10 }, () => request("start", ip, {})));
    expect(responses.filter((response) => response.status === 200)).toHaveLength(8);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(2);
    for (const response of responses) {
      if (response.status === 200) {
        const { userCode } = (await response.json()) as { userCode: string };
        verificationIds.push(
          `dev-pair:request:${createHmac("sha256", secret).update(userCode).digest("hex")}`,
        );
      }
    }
  });
});
