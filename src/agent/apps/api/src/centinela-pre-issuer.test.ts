import { generateKeyPairSync, hash, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedSecretStore } from "@mycellios/adapters";
import { createAuth } from "@mycellios/auth";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  approvePreEnrollment,
  previewOwnerEnrollment,
  privatePreApprovalRouter,
} from "./centinela-pre-account.js";
import { preAccountConfig } from "./centinela-pre-config.js";
import { type Claim, identityBytes, verifyPreMicoIdentity } from "./centinela-pre-identity.js";
import {
  attestPreOwner,
  type OwnerRequest,
  type PreIssuerHost,
  preMicoIssuer,
  preOwnerSigner,
  preparePreEnrollment,
  splitPreIssuer,
  verifyPreOwnerNow,
} from "./centinela-pre-issuer.js";

function pair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { key: publicKey.export({ format: "pem", type: "spki" }).toString(), privateKey };
}

async function setup() {
  const ledger = await mkdtemp(join(tmpdir(), "pre-issuer-"));
  onTestFinished(() => rm(ledger, { recursive: true, force: true }));
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const subject = {
    environment: "PRE",
    userId: "owner",
    spaceId: "space",
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
  } as const;
  const issuer = pair(),
    mico = pair();
  const reservation = {
    ...subject,
    challenge: randomBytes(32).toString("hex"),
    createdAt: iso(-2000),
    deadline: iso(60000),
    identityLimit: iso(300000),
    issuerKey: issuer.key,
    operatorKey: pair().key,
    supervisorKey: pair().key,
    authorityKey: pair().key,
  };
  const bot = {
    id: subject.reviewer,
    userId: subject.userId,
    spaceId: subject.spaceId,
    createdAt: new Date(now - 90000),
  };
  const grant = {
    ...subject,
    reviewerKey: mico.key,
    expiresAt: iso(200000),
    botCreatedAt: bot.createdAt.toISOString(),
    notBefore: iso(-60000),
    issuerKey: issuer.key,
    generation: randomUUID(),
  };
  const grantPath = join(ledger, "grant");
  const grantData = JSON.stringify(grant);
  await writeFile(grantPath, grantData, { mode: 0o600 });
  const findFirst = vi.fn(async (): Promise<typeof bot | null> => ({ ...bot }));
  const stop = new AbortController();
  async function protect(k: ReturnType<typeof pair>) {
    const store = new EncryptedSecretStore(randomBytes(32).toString("hex"));
    const record = await store.put(
      k.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      { signal: stop.signal, operationId: "qa", traceId: "pre", ...subject } as Parameters<
        typeof store.put
      >[1],
    );
    return { store, recordId: record.id, ref: record.ref };
  }
  const host: PreIssuerHost = {
    ledger,
    grantPath,
    grantDigest: hash("sha256", grantData),
    prisma: { bot: { findFirst } } as unknown as PreIssuerHost["prisma"],
    stop: stop.signal,
    issuer: await protect(issuer),
    mico: await protect(mico),
  };
  const service = preMicoIssuer(host, reservation);
  return { host, reservation, service, grantData, findFirst, bot, stop, issuer, mico };
}

it("issues verifiable public evidence with separate encrypted stores and checks live ownership", async () => {
  const { host, reservation, service, findFirst, bot } = await setup();
  const evidence = await service.issue();
  expect(Object.keys(evidence)).toEqual(["claim", "issuerSignature", "proof"]);
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: bot.id,
        userId: bot.userId,
        spaceId: bot.spaceId,
        archivedAt: null,
        agentEngine: "pi",
        space: { deletingAt: null, memberships: { some: { userId: bot.userId, role: "owner" } } },
      }),
    }),
  );
  const restarted = preMicoIssuer(host, reservation);
  const verified = await verifyPreMicoIdentity(
    { reservation, stop: host.stop, ledger: host.ledger, lookup: restarted.lookup },
    evidence,
  );
  await verified.assertActive();
  await expect(restarted.issue()).rejects.toThrow();
  findFirst.mockResolvedValue(null);
  await expect(verified.assertActive()).rejects.toThrow();
});

it("rejects wrong scope, changed enrollment and absent owner before reading a key", async () => {
  const { host, reservation, service, findFirst, bot } = await setup();
  const load = vi.spyOn(host.issuer.store, "load");
  for (const field of ["userId", "spaceId", "issuerKey"]) {
    const input = { ...reservation, [field]: field === "issuerKey" ? pair().key : "different" };
    await expect(preMicoIssuer(host, input).issue()).rejects.toThrow();
  }
  findFirst.mockResolvedValueOnce({ ...bot, id: "other" }).mockResolvedValueOnce(null);
  await expect(service.issue()).rejects.toThrow();
  await expect(service.issue()).rejects.toThrow();
  await writeFile(host.grantPath, "{}");
  await expect(service.issue()).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
});

it("rejects replacement of an enrollment even with identical bytes after restart", async () => {
  const { host, reservation, service, grantData } = await setup();
  const { claim } = await service.issue();
  await writeFile(`${host.grantPath}.next`, grantData);
  await rename(`${host.grantPath}.next`, host.grantPath);
  await expect(preMicoIssuer(host, reservation).lookup(claim, host.stop)).rejects.toThrow();
});

it("fails closed on swapped key custody and never retries an uncertain challenge", async () => {
  const { host, reservation, service } = await setup();
  await expect(
    preMicoIssuer({ ...host, issuer: host.mico, mico: host.issuer }, reservation).issue(),
  ).rejects.toThrow("PRE issuer unavailable");
  await expect(service.issue()).rejects.toThrow();
});

it("withholds evidence on revocation during signing", async () => {
  const { host, service } = await setup();
  const load = host.mico.store.load.bind(host.mico.store);
  vi.spyOn(host.mico.store, "load").mockImplementationOnce(async (...args) => {
    const key = await load(...args);
    await rm(host.grantPath);
    return key;
  });
  await expect(service.issue()).rejects.toThrow("PRE issuer unavailable");
});

it("denies expired reservations, reused supervisor keys and Stop", async () => {
  const { host, reservation, service, stop } = await setup();
  await expect(
    preMicoIssuer(host, {
      ...reservation,
      deadline: new Date(Date.parse(reservation.createdAt) + 500).toISOString(),
    }).issue(),
  ).rejects.toThrow();
  await expect(
    preMicoIssuer(host, { ...reservation, supervisorKey: reservation.issuerKey }).issue(),
  ).rejects.toThrow();
  stop.abort();
  await expect(service.issue()).rejects.toThrow();
});

it("bounds a stalled ownership check and never loads a key after Stop", async () => {
  const { host, service, findFirst, stop } = await setup();
  const load = vi.spyOn(host.issuer.store, "load");
  findFirst.mockImplementationOnce(() => {
    queueMicrotask(() => stop.abort());
    return new Promise<never>(() => {});
  });
  await expect(service.issue()).rejects.toThrow("PRE issuer unavailable");
  expect(load).not.toHaveBeenCalled();
});

async function enrollmentFixture() {
  const { host, grantData, findFirst, service } = await setup();
  const grant = JSON.parse(grantData);
  const receipt = {
    action: "centinela-pre-enroll",
    userId: grant.userId,
    grantDigest: host.grantDigest,
    approvedAt: new Date().toISOString(),
  };
  const admin = {
    prisma: host.prisma,
    stop: host.stop,
    ledger: host.ledger,
    issuerKey: grant.issuerKey,
    reviewerKey: grant.reviewerKey,
    consumeOwnerApproval: vi.fn(async () => receipt),
  };
  return { admin, grant, receipt, grantData, findFirst, service };
}

it("prepares the exact issuer record once after personal approval and live ownership checks", async () => {
  const { admin, grant, grantData, findFirst, service } = await enrollmentFixture();
  const digest = hash("sha256", grantData);
  expect(await preparePreEnrollment(admin, grant)).toEqual({ data: grantData, digest });
  expect(admin.consumeOwnerApproval).toHaveBeenCalledWith(digest, expect.any(AbortSignal));
  expect(findFirst).toHaveBeenCalledTimes(2);
  await expect(preparePreEnrollment(admin, grant)).rejects.toThrow();
  await expect(service.preflight()).resolves.toBeGreaterThan(Date.now());
});

it("rejects swapped keys, other Micos and inactive ownership before asking for approval", async () => {
  const { admin, grant, findFirst } = await enrollmentFixture();
  for (const change of [
    { reviewerKey: pair().key },
    { issuerKey: pair().key },
    { reviewer: "other" },
    { environment: "LIVE" },
    { expiresAt: grant.notBefore },
  ]) {
    await expect(preparePreEnrollment(admin, { ...grant, ...change })).rejects.toThrow();
  }
  findFirst.mockResolvedValueOnce(null);
  await expect(preparePreEnrollment(admin, grant)).rejects.toThrow();
  expect(admin.consumeOwnerApproval).not.toHaveBeenCalled();
});

it("rejects approval for another account, record, action or time and withdrawal mid-enrollment", async () => {
  const { admin, grant, receipt, findFirst } = await enrollmentFixture();
  for (const change of [
    { userId: "other" },
    { grantDigest: "0".repeat(64) },
    { action: "other" },
    { approvedAt: new Date(Date.now() - 150000).toISOString() },
  ]) {
    admin.consumeOwnerApproval.mockResolvedValueOnce({ ...receipt, ...change });
    await expect(preparePreEnrollment(admin, grant)).rejects.toThrow();
  }
  admin.consumeOwnerApproval.mockImplementationOnce(async () => {
    findFirst.mockResolvedValueOnce(null);
    return receipt;
  });
  await expect(preparePreEnrollment(admin, grant)).rejects.toThrow();
  await expect(preparePreEnrollment(admin, grant)).rejects.toThrow();
});

async function accountFixture(origin = "https://pre.invalid") {
  const { admin, grant, receipt, grantData } = await enrollmentFixture();
  const session = {
    user: { id: grant.userId, emailVerified: true },
    session: {
      userId: grant.userId,
      createdAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 60000),
    },
  };
  const getSession = vi.fn(async (): Promise<typeof session | null> => session);
  const host = {
    ...admin,
    ownerId: grant.userId,
    origin,
    auth: { getSession } as unknown as Parameters<typeof approvePreEnrollment>[0]["auth"],
  };
  const request = (headers: Record<string, string> = {}, digest = receipt.grantDigest) => {
    const body = JSON.stringify({ action: receipt.action, grantDigest: digest });
    return new Request(`${origin}/private/centinela-pre/enroll`, {
      method: "POST",
      body,
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "content-length": String(body.length),
        cookie: "fixture=1",
        ...headers,
      },
    });
  };
  return { host, grant, request, session, getSession, grantData };
}

it("binds the exact PRE decision to a fresh account lookup without renewal or cached claims", async () => {
  const { host, grant, request, getSession, grantData } = await accountFixture();
  expect((await approvePreEnrollment(host, grant, request())).data).toBe(grantData);
  expect(getSession).toHaveBeenCalledWith({
    headers: expect.any(Headers),
    query: { disableCookieCache: true, disableRefresh: true },
  });
  await expect(approvePreEnrollment(host, grant, request())).rejects.toThrow();
});

it("excludes foreign origins, demo and bearer channels and changed grants before account lookup", async () => {
  const { host, grant, request, getSession } = await accountFixture();
  for (const key of [
    "origin",
    "authorization",
    "x-mycellios-demo-event",
    "sec-fetch-site",
    "content-length",
  ]) {
    await expect(approvePreEnrollment(host, grant, request({ [key]: "other" }))).rejects.toThrow();
  }
  await expect(approvePreEnrollment(host, grant, request({}, "0".repeat(64)))).rejects.toThrow();
  expect(getSession).not.toHaveBeenCalled();
});

it("denies missing, wrong, expired and stale personal sessions", async () => {
  const { host, grant, request, getSession, session } = await accountFixture();
  for (const result of [
    null,
    { ...session, user: { ...session.user, id: "other" } },
    { ...session, user: { ...session.user, emailVerified: false } },
    { ...session, session: { ...session.session, expiresAt: new Date(0) } },
    { ...session, session: { ...session.session, createdAt: new Date(0) } },
  ]) {
    getSession.mockResolvedValueOnce(result);
    await expect(approvePreEnrollment(host, grant, request())).rejects.toThrow();
  }
});

async function routerFixture() {
  const fixture = await accountFixture("https://127.0.0.1:7443");
  const { host } = fixture;
  const context = {
    baseURL: `${host.origin}/api/auth`,
    isTrustedOrigin: (v: string) => v === host.origin,
  };
  const auth = { api: host.auth, $context: Promise.resolve(context) } as unknown as Parameters<
    typeof privatePreApprovalRouter
  >[0]["auth"];
  const retain = vi.fn(async () => {});
  return { ...fixture, context, accounts: { ...host, auth, retain }, retain };
}

it("mounts no login or public routes and retains the approved record only in the private process", async () => {
  const { accounts, grant, request, retain, grantData, getSession } = await routerFixture();
  const router = await privatePreApprovalRouter(accounts, grant);
  expect(getSession).not.toHaveBeenCalled();
  expect(retain).not.toHaveBeenCalled();
  expect((await router.request(`${accounts.origin}/api/auth`)).status).toBe(404);
  expect((await router.request(request().url)).status).toBe(404);
  expect((await router.request(request({ "content-length": "600" }))).status).toBe(413);
  expect(getSession).not.toHaveBeenCalled();
  const response = await router.request(request());
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(retain).toHaveBeenCalledWith(
    { data: grantData, digest: hash("sha256", grantData) },
    expect.any(AbortSignal),
  );
  expect((await router.request(request())).status).toBe(403);
  expect(retain).toHaveBeenCalledTimes(1);
});

it("shows only the signed-in owner's private confirmation document without embedding the grant", async () => {
  const { accounts, grant, retain, getSession, session } = await routerFixture();
  const stop = new AbortController();
  const router = await privatePreApprovalRouter({ ...accounts, stop: stop.signal }, grant);
  const url = `${accounts.origin}/private/centinela-pre/confirmar`;
  const headers = {
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    cookie: "fixture=1",
  };
  const open = (extra: Record<string, string> = {}) =>
    router.request(url, { headers: { ...headers, ...extra } });
  for (const extra of [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-mode": "cors" },
    { "sec-fetch-dest": "iframe" },
    { authorization: "fixture" },
    { cookie: "" },
  ]) {
    expect((await open(extra)).status).toBe(403);
  }
  expect((await router.request(`${url}?digest=untrusted`, { headers })).status).toBe(403);
  expect(getSession).not.toHaveBeenCalled();
  const first = await open();
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toContain("text/html");
  expect(first.headers.get("cache-control")).toContain("no-store");
  const policy = first.headers.get("content-security-policy");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("connect-src 'self'");
  expect(policy).not.toContain("unsafe-inline");
  const page = await first.text();
  expect(page).not.toContain(grant.issuerKey);
  expect(page).not.toContain(grant.generation);
  expect(page).not.toContain("fixture=1");
  const second = await open({ "sec-fetch-site": "same-origin" });
  expect(second.status).toBe(200);
  expect(second.headers.get("content-security-policy")).not.toBe(policy);
  session.session.createdAt = new Date(Date.now() - 120000);
  expect((await open()).status).toBe(403);
  stop.abort();
  expect((await open()).status).toBe(403);
  expect(retain).not.toHaveBeenCalled();
});

it("serves only the exact private preview without retaining or consuming the decision", async () => {
  const { accounts, grant, grantData, getSession, retain, request, context } =
    await routerFixture();
  const router = await privatePreApprovalRouter(accounts, grant);
  const url = `${accounts.origin}/private/centinela-pre/preview`;
  const headers = { cookie: "fixture=1", "sec-fetch-site": "same-origin" };
  const read = () => router.request(url, { headers });
  for (const init of [{}, { ...headers, "sec-fetch-site": "cross-site" }]) {
    const denied = await router.request(url, { headers: init });
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe("");
  }
  expect(getSession).not.toHaveBeenCalled();
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(await response.json()).toEqual({ grant, grantDigest: hash("sha256", grantData) });
  expect(retain).not.toHaveBeenCalled();
  expect((await router.request(request())).status).toBe(204);
  context.baseURL = "https://other.invalid/api/auth";
  expect((await read()).status).toBe(403);
  expect(retain).toHaveBeenCalledTimes(1);
});

it("refuses an unrelated account origin, Stop and uncertain retention without retry", async () => {
  const { accounts, grant, request, retain, context } = await routerFixture();
  await expect(
    privatePreApprovalRouter({ ...accounts, origin: "https://other.invalid" }, grant),
  ).rejects.toThrow();
  const stop = new AbortController();
  const router = await privatePreApprovalRouter({ ...accounts, stop: stop.signal }, grant);
  context.baseURL = "https://other.invalid/api/auth";
  await expect(privatePreApprovalRouter(accounts, grant)).rejects.toThrow();
  expect((await router.request(request())).status).toBe(403);
  context.baseURL = `${accounts.origin}/api/auth`;
  retain.mockRejectedValueOnce(new Error("private"));
  const response = await router.request(request());
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("");
  expect((await router.request(request())).status).toBe(403);
  expect(retain).toHaveBeenCalledTimes(1);
  stop.abort();
  expect((await router.request(request())).status).toBe(403);
});

it("accepts an isolated Better Auth configuration without signing in or opening a port", async () => {
  const { accounts, grant, retain } = await routerFixture();
  const auth = createAuth({} as never, {
    secret: randomBytes(32).toString("hex"),
    baseURL: accounts.origin,
    webOrigin: accounts.origin,
    signupsEnabled: "false",
    signupAllowlist: "",
  });
  const router = await privatePreApprovalRouter({ ...accounts, auth }, grant);
  expect(
    (await router.request(`${accounts.origin}/private/centinela-pre/enroll`, { method: "POST" }))
      .status,
  ).toBe(403);
  expect(retain).not.toHaveBeenCalled();
});

const isolatedInventory = {
  deployment: "test-pre",
  environment: "PRE",
  port: 7443,
  ownerId: "owner",
  spaceId: "space",
  dedicated: {
    database: "db-pre",
    sessions: "sessions-pre",
    cookieScope: "cookies-pre",
    signingSecret: "key-pre",
  },
  sharedOrLive: ["db-live", "key-live"],
};

it("derives a private auth configuration from isolated metadata and existing ownership only", async () => {
  const { admin, grant, findFirst } = await enrollmentFixture();
  const config = await preAccountConfig(admin, isolatedInventory, grant);
  expect(config.origin).toBe("https://127.0.0.1:7443");
  expect(config.options).toMatchObject({
    webOrigin: config.origin,
    baseURL: config.origin,
    signupsEnabled: "false",
    devPairing: false,
  });
  expect(config.options).not.toHaveProperty("secret");
  expect(admin.consumeOwnerApproval).not.toHaveBeenCalled();
  findFirst.mockResolvedValueOnce(null);
  await expect(preAccountConfig(admin, isolatedInventory, grant)).rejects.toThrow();
  await expect(
    preAccountConfig(admin, { ...isolatedInventory, ownerId: "other" }, grant),
  ).rejects.toThrow();
  await expect(
    preAccountConfig(admin, isolatedInventory, { ...grant, reviewerKey: pair().key }),
  ).rejects.toThrow();
});

it("rejects shared inventory references and missing isolation evidence before database access", async () => {
  const { admin, grant, findFirst } = await enrollmentFixture();
  for (const change of [
    { environment: "staging" },
    { sharedOrLive: [] },
    { port: 443 },
    { origin: "https://other.invalid" },
    ...Object.values(isolatedInventory.dedicated).map((id) => ({ sharedOrLive: [id] })),
  ]) {
    await expect(
      preAccountConfig(admin, { ...isolatedInventory, ...change }, grant),
    ).rejects.toThrow();
  }
  expect(findFirst).not.toHaveBeenCalled();
});

it("previews the same exact grant without consuming the owner's decision", async () => {
  const { host, grant, grantData, request } = await accountFixture("https://127.0.0.1:18443");
  const read = new Request(`${host.origin}/private/centinela-pre/preview`, {
    headers: { cookie: "fixture=1", "sec-fetch-site": "same-origin" },
  });
  const preview = await previewOwnerEnrollment(host, grant, read);
  expect(preview).toEqual({ grant, grantDigest: hash("sha256", grantData) });
  expect(host.consumeOwnerApproval).not.toHaveBeenCalled();
  expect((await approvePreEnrollment(host, grant, request())).digest).toBe(preview.grantDigest);
});

it("withholds the preview on foreign requests, stale sessions and absent ownership", async () => {
  const { host, grant, getSession, session } = await accountFixture("https://127.0.0.1:18443");
  const read = (site: string) =>
    new Request(`${host.origin}/private/centinela-pre/preview`, {
      headers: { cookie: "fixture=1", "sec-fetch-site": site },
    });
  await expect(previewOwnerEnrollment(host, grant, read("cross-site"))).rejects.toThrow();
  expect(getSession).not.toHaveBeenCalled();
  await expect(
    previewOwnerEnrollment(host, { ...grant, userId: "other" }, read("same-origin")),
  ).rejects.toThrow();
  session.session.createdAt = new Date(Date.now() - 121000);
  await expect(previewOwnerEnrollment(host, grant, read("same-origin"))).rejects.toThrow();
  expect(host.consumeOwnerApproval).not.toHaveBeenCalled();
});

async function ownerRegistry() {
  const { admin, grant, findFirst } = await enrollmentFixture();
  const issuer = pair();
  grant.issuerKey = issuer.key;
  const stop = new AbortController();
  const pins = {
    issuerKey: issuer.key,
    reviewerKey: grant.reviewerKey,
    grantDigest: hash("sha256", JSON.stringify(grant)),
    stop: stop.signal,
  };
  const active = vi.fn(async () => true);
  const signOwner = vi.fn(async (bytes: Buffer) =>
    sign(null, bytes, issuer.privateKey).toString("base64"),
  );
  const source = { ...pins, prisma: admin.prisma, active, signOwner };
  const query = vi.fn(async (q: OwnerRequest) => attestPreOwner(source, grant, q));
  return { client: { ...pins, query }, grant, active, findFirst, signOwner, stop };
}

it("checks the original registry on each nonce without returning account or bot rows", async () => {
  const { client, grant, findFirst } = await ownerRegistry();
  await expect(verifyPreOwnerNow(client, grant)).resolves.toBeUndefined();
  const [q] = client.query.mock.calls[0];
  expect(Object.keys(q).sort()).toEqual(["grantDigest", "nonce"]);
  const stale = await client.query.mock.results[0].value;
  expect(Object.keys(stale).sort()).toEqual([
    "active",
    "expiresAt",
    "grantDigest",
    "issuedAt",
    "nonce",
    "signature",
  ]);
  await expect(verifyPreOwnerNow({ ...client, query: async () => stale }, grant)).rejects.toThrow();
  findFirst.mockResolvedValueOnce(null);
  await expect(verifyPreOwnerNow(client, grant)).rejects.toThrow();
});

it("denies a changed enrollment, foreign signature, extra fields and unsigned claims", async () => {
  const { client, grant, signOwner } = await ownerRegistry();
  for (const change of [
    { spaceId: "other" },
    { reviewer: "other" },
    { generation: randomUUID() },
    { issuerKey: pair().key },
  ]) {
    await expect(verifyPreOwnerNow(client, { ...grant, ...change })).rejects.toThrow();
  }
  expect(client.query).not.toHaveBeenCalled();
  signOwner.mockImplementationOnce(async (bytes) =>
    sign(null, bytes, pair().privateKey).toString("base64"),
  );
  await expect(verifyPreOwnerNow(client, grant)).rejects.toThrow();
  for (const change of [
    { active: false },
    { agent: true },
    { signature: "" },
    { expiresAt: Date.now() - 1 },
    { grantDigest: "0".repeat(64) },
  ]) {
    await expect(
      verifyPreOwnerNow(
        { ...client, query: async (q) => ({ ...(await client.query(q)), ...change }) },
        grant,
      ),
    ).rejects.toThrow();
  }
});

it("fails closed on withdrawal during signing, Stop and expired signed evidence", async () => {
  const { client, grant, active, stop } = await ownerRegistry();
  active.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(verifyPreOwnerNow(client, grant)).rejects.toThrow();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    await expect(
      verifyPreOwnerNow(
        {
          ...client,
          query: async (q) => {
            const r = await client.query(q);
            vi.setSystemTime(r.expiresAt);
            return r;
          },
        },
        grant,
      ),
    ).rejects.toThrow();
  } finally {
    vi.useRealTimers();
  }
  stop.abort();
  await expect(verifyPreOwnerNow(client, grant)).rejects.toThrow();
});

it("requires the exact decision and a current owner session before contacting the registry", async () => {
  const { client, grant, signOwner } = await ownerRegistry();
  const { accounts, request, getSession, session, retain } = await routerFixture();
  const router = await privatePreApprovalRouter(
    {
      ...accounts,
      prisma: undefined,
      registry: { grantDigest: client.grantDigest, query: client.query },
      issuerKey: client.issuerKey,
      reviewerKey: client.reviewerKey,
    },
    grant,
  );
  const submit = () => router.request(request({}, client.grantDigest));
  expect((await router.request(request({}, "0".repeat(64)))).status).toBe(403);
  expect(getSession).not.toHaveBeenCalled();
  getSession.mockResolvedValueOnce(null);
  expect((await submit()).status).toBe(403);
  getSession.mockResolvedValueOnce({ ...session, user: { ...session.user, id: "other" } });
  expect((await submit()).status).toBe(403);
  expect(client.query).not.toHaveBeenCalled();
  expect(signOwner).not.toHaveBeenCalled();
  expect(retain).not.toHaveBeenCalled();

  getSession.mockResolvedValueOnce(session).mockResolvedValueOnce(null);
  expect((await submit()).status).toBe(403);
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(retain).not.toHaveBeenCalled();
  expect((await submit()).status).toBe(204);
  expect(retain).toHaveBeenCalledTimes(1);
});

it("uses only the pinned remote registry for account setup and enrollment", async () => {
  const { client, grant, active } = await ownerRegistry();
  const { host, request } = await accountFixture("https://127.0.0.1:7443");
  const remote = {
    ...host,
    prisma: undefined,
    registry: { grantDigest: client.grantDigest, query: client.query },
    issuerKey: client.issuerKey,
    reviewerKey: client.reviewerKey,
  };
  await expect(
    preAccountConfig({ ...remote, prisma: host.prisma }, isolatedInventory, grant),
  ).rejects.toThrow();
  await preAccountConfig(remote, isolatedInventory, grant);
  await expect(
    approvePreEnrollment(remote, grant, request({}, client.grantDigest)),
  ).resolves.toMatchObject({ digest: client.grantDigest });
  expect(client.query).toHaveBeenCalledTimes(3);
  active.mockResolvedValue(false);
  await expect(preAccountConfig(remote, isolatedInventory, grant)).rejects.toThrow();
});

async function signedIssuer() {
  const { host, reservation, grantData, issuer, mico, findFirst } = await setup();
  const grant = JSON.parse(grantData);
  const { grantDigest, ledger, grantPath, stop } = host;
  const signer = {
    grantDigest,
    stop,
    issuerKey: issuer.key,
    reviewerKey: mico.key,
    notBefore: grant.notBefore,
    expiresAt: grant.expiresAt,
    issuer: host.issuer,
    active: vi.fn(async () => true),
  };
  const source = {
    grantDigest,
    stop,
    issuerKey: issuer.key,
    reviewerKey: mico.key,
    prisma: host.prisma,
    active: vi.fn(async () => true),
    signOwner: preOwnerSigner(signer),
  };
  const query = vi.fn(async (q: OwnerRequest) => attestPreOwner(source, grant, q));
  const remote = {
    ledger,
    grantPath,
    grantDigest,
    stop,
    registry: { grantDigest, query },
    certify: vi.fn(async (c: Claim) =>
      sign(null, identityBytes("qa-pre-mico-identity-v1", c), issuer.privateKey).toString("base64"),
    ),
    prove: vi.fn(async (c: Claim) =>
      sign(null, identityBytes("qa-pre-mico-possession-v1", c), mico.privateKey).toString("base64"),
    ),
    withdraw: vi.fn(),
  };
  return { remote, source, reservation, findFirst, query, grant, signer };
}

it("signs only fresh canonical owner challenges for the pinned grant and key", async () => {
  const { signer, source, remote } = await signedIssuer();
  const load = vi.spyOn(signer.issuer.store, "load");
  const now = Date.now();
  const frame = [
    "mycellios-pre-centinela-owner-v1",
    remote.grantDigest,
    randomBytes(32).toString("hex"),
    true,
    now,
    now + 10000,
  ];
  const encode = (fields: unknown[]) => Buffer.from(JSON.stringify(fields));
  const issue = (data: Buffer) => source.signOwner(data, remote.stop);
  const packet = encode(frame);
  for (const invalid of [
    encode(["qa-pre-mico-identity-v1", ...frame.slice(1)]),
    encode([frame[0], "f".repeat(64), ...frame.slice(2)]),
    encode([...frame.slice(0, 3), false, now, now + 10000]),
    encode([...frame.slice(0, 4), now - 2000, now - 1000]),
    encode([...frame.slice(0, 4), now, now + 10001]),
    Buffer.concat([packet, Buffer.from("\n")]),
    Buffer.alloc(257),
  ]) {
    await expect(issue(invalid)).rejects.toThrow();
  }
  expect(load).not.toHaveBeenCalled();
  await expect(issue(packet)).resolves.toEqual(expect.any(String));
  await expect(issue(packet)).rejects.toThrow();
  expect(load).toHaveBeenCalledOnce();
  const wrongKey = preOwnerSigner({ ...signer, issuerKey: pair().key });
  await expect(wrongKey(packet, remote.stop)).rejects.toThrow();
});

it("withholds the signed reply on custody withdrawal or Stop", async () => {
  const { signer, query, remote } = await signedIssuer();
  const load = vi.spyOn(signer.issuer.store, "load");
  signer.active.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const read = () =>
    query({ grantDigest: remote.grantDigest, nonce: randomBytes(32).toString("hex") });
  await expect(read()).rejects.toThrow();
  expect(load).toHaveBeenCalledOnce();
  signer.active.mockResolvedValue(false);
  await expect(read()).rejects.toThrow();
  expect(load).toHaveBeenCalledOnce();
  expect(() => preOwnerSigner({ ...signer, stop: AbortSignal.abort() })).toThrow();
});

it("rechecks the signed owner throughout issuance and lookup without a local bot", async () => {
  const { remote, reservation, findFirst, query, grant } = await signedIssuer();
  const { accounts, request, retain } = await routerFixture();
  const router = await privatePreApprovalRouter(
    {
      ...accounts,
      issuerKey: grant.issuerKey,
      reviewerKey: grant.reviewerKey,
      prisma: undefined,
      registry: remote.registry,
    },
    grant,
  );
  const preview = await router.request(`${accounts.origin}/private/centinela-pre/preview`, {
    headers: { cookie: "fixture=1", "sec-fetch-site": "same-origin" },
  });
  expect(await preview.json()).toEqual({ grant, grantDigest: remote.grantDigest });
  expect((await router.request(request({}, remote.grantDigest))).status).toBe(204);
  expect(retain).toHaveBeenCalledWith(
    { data: JSON.stringify(grant), digest: remote.grantDigest },
    expect.any(AbortSignal),
  );
  expect(query).toHaveBeenCalledTimes(3);
  const service = splitPreIssuer(remote, reservation);
  await service.preflight();
  const evidence = await service.issue();
  expect(query).toHaveBeenCalledTimes(8);
  const restarted = splitPreIssuer(remote, reservation);
  const verified = await verifyPreMicoIdentity(
    { reservation, stop: remote.stop, ledger: remote.ledger, lookup: restarted.lookup },
    evidence,
  );
  await verified.assertActive();
  expect(remote.withdraw).not.toHaveBeenCalled();
  findFirst.mockResolvedValue(null);
  await expect(verified.assertActive()).rejects.toThrow();
  expect(remote.withdraw).toHaveBeenCalledOnce();
  const challenges = query.mock.calls.map(([q]) => q.nonce);
  expect(new Set(challenges).size).toBe(challenges.length);
});

it("denies mixed and misbound sources and stops between signatures on withdrawal", async () => {
  const { remote, source, reservation, findFirst, query } = await signedIssuer();
  const mixed = { ...remote, prisma: source.prisma };
  // @ts-expect-error Also reject a misconfigured JavaScript supervisor at runtime.
  expect(() => splitPreIssuer(mixed, reservation)).toThrow();
  expect(() => splitPreIssuer({ ...remote, grantDigest: "0".repeat(64) }, reservation)).toThrow();
  expect(findFirst).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
  const certify = remote.certify.getMockImplementation();
  if (!certify) throw Error("Missing test issuer");
  remote.certify.mockImplementationOnce(async (c) => {
    source.active.mockResolvedValue(false);
    return certify(c);
  });
  await expect(splitPreIssuer(remote, reservation).issue()).rejects.toThrow();
  expect(remote.certify).toHaveBeenCalledOnce();
  expect(remote.prove).not.toHaveBeenCalled();
  expect(remote.withdraw).toHaveBeenCalledOnce();
});
