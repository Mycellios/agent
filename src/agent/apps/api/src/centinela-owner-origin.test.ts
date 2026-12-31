import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { grantDigestOf } from "./centinela-enrollment.js";
import { centinelaOwnerOrigin, OWNER_ORIGIN_PATH } from "./centinela-owner-origin.js";
import { type OwnerProof, publicPem, signOwner } from "./centinela-owner-proof.js";
import { splitPreIssuer } from "./centinela-pre-issuer.js";
import { officialOwner, privateOwnerProof } from "./centinela-pre-owner-proof.js";

const web = "https://www.example.test";
const pre = "https://127.0.0.1:4443";
const pair = () => generateKeyPairSync("ed25519").privateKey;
const json = { "content-type": "application/json", "sec-fetch-site": "same-origin" };

async function setup() {
  const ledger = await mkdtemp(join(tmpdir(), "owner-proof-"));
  onTestFinished(() => rm(ledger, { recursive: true, force: true }));
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const key = pair();
  const pins = { issuerKey: publicPem(pair()), reviewerKey: publicPem(pair()) };
  const grant = {
    environment: "PRE" as const,
    userId: "owner",
    spaceId: "space",
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu" as const,
    reviewerKey: pins.reviewerKey,
    expiresAt: iso(600_000),
    botCreatedAt: iso(-90_000),
    notBefore: iso(-1000),
    issuerKey: pins.issuerKey,
    generation: randomUUID(),
  };
  const bot = {
    id: grant.reviewer,
    userId: "owner",
    spaceId: "space",
    createdAt: new Date(grant.botCreatedAt),
  };
  const findFirst = vi.fn(async (): Promise<typeof bot | null> => bot);
  const session = {
    user: { id: "owner", emailVerified: true, email: "private@example.test" },
    session: {
      userId: "owner",
      createdAt: new Date(now - 200_000),
      expiresAt: new Date(now + 900_000),
    },
  };
  const getSession = vi.fn(async (): Promise<typeof session | null> => session);
  const origin = centinelaOwnerOrigin({
    prisma: { bot: { findFirst } },
    auth: { getSession },
    webOrigin: `${web}/agent`,
    key,
  } as never);
  // The public proxy removes the /agent prefix before the API.
  const send = vi.fn(async (url: string, init: RequestInit) =>
    origin.request(url.replace("/agent/api/", "/api/"), init),
  );
  const stop = new AbortController();
  const retain = vi.fn(async (_: { data: string; digest: string; proof: OwnerProof }) => {});
  const host = {
    ...pins,
    ledger,
    stop: stop.signal,
    port: 4443,
    retain,
    officialUrl: `${web}/agent`,
    originKey: publicPem(key),
    fetch: send as unknown as typeof fetch,
  };
  const target = privateOwnerProof(host, grant);
  const opening = JSON.parse(
    Buffer.from(new URL(target.url).hash.slice(1), "base64url").toString(),
  ) as { proposal: typeof grant; nonce: string; port: number };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    origin.request(`${web}${OWNER_ORIGIN_PATH}/${path}`, {
      method: "POST",
      headers: { ...json, origin: web, cookie: "session=1", ...headers },
      body: JSON.stringify(body),
    });
  const decision = {
    ...opening,
    action: "centinela-pre-enroll",
    grantDigest: target.grantDigest,
  };
  const accept = (proof: unknown, headers: Record<string, string> = {}) =>
    target.router.request(`${pre}/private/centinela-pre/proof`, {
      method: "POST",
      headers: { ...json, origin: pre, ...headers },
      body: JSON.stringify(proof),
    });
  const confirm = async () => (await (await post("confirm", decision)).json()) as OwnerProof;
  return {
    accept,
    bot,
    confirm,
    decision,
    findFirst,
    getSession,
    grant,
    host,
    key,
    ledger,
    opening,
    origin,
    post,
    retain,
    send,
    session,
    stop,
    target,
  };
}

it("confirms in Mycellios and retains one signed decision in PRE without account data", async () => {
  const t = await setup();
  expect(new URL(t.target.url).search).toBe("");
  expect(await (await t.post("preview", t.opening)).json()).toEqual({
    grant: t.grant,
    grantDigest: t.target.grantDigest,
  });
  const response = await t.post("confirm", t.decision);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const proof = (await response.json()) as OwnerProof;
  expect(Object.keys(proof).sort()).toEqual(
    ["audience", "expiresAt", "grantDigest", "issuedAt", "nonce", "signature"].sort(),
  );
  expect(proof.expiresAt - proof.issuedAt).toBeLessThan(120_000);
  expect((await t.accept(proof)).status).toBe(204);
  expect(t.retain).toHaveBeenCalledTimes(1);
  expect(t.retain.mock.calls[0]?.[0]).toEqual({
    data: JSON.stringify(t.grant),
    digest: t.target.grantDigest,
    proof,
  });
  // Ownership was read again on both sides of the recorded decision.
  expect(t.send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(t.send.mock.calls)).not.toMatch(/cookie|private@example/);
  expect((await t.accept(proof)).status).toBe(403);
  // A restarted PRE has another nonce, and the ledger already holds this generation.
  const again = privateOwnerProof(t.host, t.grant);
  const next = JSON.parse(Buffer.from(new URL(again.url).hash.slice(1), "base64url").toString());
  const second = await (await t.post("confirm", { ...t.decision, nonce: next.nonce })).json();
  const replay = await again.router.request(`${pre}/private/centinela-pre/proof`, {
    method: "POST",
    headers: { ...json, origin: pre },
    body: JSON.stringify(second),
  });
  expect(replay.status).toBe(403);
  expect(t.retain).toHaveBeenCalledTimes(1);
});

it("signs only for the fresh owner session on its own page", async () => {
  const t = await setup();
  for (const headers of [
    { origin: "https://other.test" },
    { "sec-fetch-site": "cross-site" },
    { "content-type": "text/plain" },
    { authorization: "Bearer token" },
    { "x-mycellios-demo-event": "demo" },
    { cookie: "" },
  ]) {
    expect((await t.post("confirm", t.decision, headers as never)).status).toBe(403);
  }
  const { user, session } = t.session;
  for (const found of [
    null,
    { user: { ...user, id: "other" }, session: { ...session, userId: "other" } },
    { user: { ...user, emailVerified: false }, session },
    { user, session: { ...session, createdAt: new Date(Date.now() - 300_001) } },
    { user, session: { ...session, createdAt: new Date(Date.now() + 60_000) } },
    { user, session: { ...session, expiresAt: new Date(Date.now() - 1) } },
  ]) {
    t.getSession.mockResolvedValue(found);
    expect((await t.post("confirm", t.decision)).status).toBe(403);
    expect((await t.post("preview", t.opening)).status).toBe(403);
  }
  expect(t.findFirst).not.toHaveBeenCalled();
  // Signing out during the registry lookup withholds the signature.
  t.getSession.mockReset().mockResolvedValueOnce(t.session).mockResolvedValue(null);
  expect((await t.post("confirm", t.decision)).status).toBe(403);
  expect(t.findFirst).toHaveBeenCalledTimes(1);
});

it("signs nothing for a changed, expired, overlong or foreign proposal", async () => {
  const t = await setup();
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  for (const change of [
    { expiresAt: at(-1) },
    { expiresAt: at(90_000_000) },
    { notBefore: at(60_000) },
    { reviewer: "another" },
    { reviewerKey: t.grant.issuerKey },
    { extra: true },
  ]) {
    const proposal = { ...t.grant, ...change };
    const grantDigest = grantDigestOf(proposal as never);
    expect((await t.post("confirm", { ...t.decision, proposal, grantDigest })).status).toBe(403);
  }
  expect(
    (await t.post("confirm", { ...t.decision, grantDigest: randomBytes(32).toString("hex") }))
      .status,
  ).toBe(403);
  expect(t.findFirst).not.toHaveBeenCalled();
  for (const found of [null, { ...t.bot, userId: "other" }]) {
    t.findFirst.mockResolvedValueOnce(found);
    expect((await t.post("confirm", t.decision)).status).toBe(403);
  }
  expect((await t.post("confirm", { ...t.decision, pad: "x".repeat(5000) })).status).toBe(413);
});

it("rejects proofs for another PRE, nonce, signer or time before spending the decision", async () => {
  const t = await setup();
  const { signature: _, ...message } = await t.confirm();
  for (const proof of [
    signOwner(t.key, { ...message, audience: "https://127.0.0.1:4444" }),
    signOwner(t.key, { ...message, nonce: randomBytes(32).toString("hex") }),
    signOwner(t.key, { ...message, grantDigest: randomBytes(32).toString("hex") }),
    signOwner(t.key, { ...message, expiresAt: Date.now() - 1 }),
    signOwner(t.key, { ...message, expiresAt: message.issuedAt + 110_001 }),
    signOwner(t.key, { ...message, issuedAt: Date.now() + 5000 }),
    signOwner(pair(), message),
    { ...signOwner(t.key, message), extra: true },
  ]) {
    expect((await t.accept(proof)).status).toBe(403);
  }
  const good = signOwner(t.key, message);
  for (const headers of [{ origin: web }, { cookie: "x=1" }, { "sec-fetch-site": "cross-site" }]) {
    expect((await t.accept(good, headers as never)).status).toBe(403);
  }
  expect(t.send).not.toHaveBeenCalled();
  expect(await readdir(t.ledger)).toEqual([]);
  expect((await t.accept(good)).status).toBe(204);
});

it("retains nothing if ownership ends, the answer is forged or PRE stops", async () => {
  const revoked = await setup();
  const proof = await revoked.confirm();
  revoked.findFirst.mockResolvedValueOnce(revoked.bot).mockResolvedValue(null);
  expect((await revoked.accept(proof)).status).toBe(403);
  expect(revoked.retain).not.toHaveBeenCalled();

  const forged = await setup();
  const accepted = await forged.confirm();
  forged.send.mockImplementation(async (_url, init) => {
    const { query } = JSON.parse(String(init.body));
    const { signature: _, ...rest } = accepted;
    return Response.json(signOwner(pair(), { ...rest, query, expiresAt: Date.now() + 5000 }));
  });
  expect((await forged.accept(accepted)).status).toBe(403);
  // A personal decision never doubles as a live status, nor the other way round.
  forged.send.mockImplementation(async () => Response.json(accepted));
  const owner = officialOwner(forged.host, accepted);
  await expect(owner.check(forged.grant, new AbortController().signal)).rejects.toThrow();
  expect(forged.retain).not.toHaveBeenCalled();

  const stopped = await setup();
  const late = await stopped.confirm();
  stopped.stop.abort();
  expect((await stopped.accept(late)).status).toBe(403);
  expect(stopped.retain).not.toHaveBeenCalled();
});

it("answers status only to its own proof, without cookies, while ownership lasts", async () => {
  const t = await setup();
  const proof = await t.confirm();
  const query = randomBytes(32).toString("hex");
  const ask = (body: unknown, headers: Record<string, string> = {}) =>
    t.origin.request(`${web}${OWNER_ORIGIN_PATH}/status`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const good = { proposal: t.grant, proof, query };
  expect((await ask(good)).status).toBe(200);
  expect((await ask(good, { cookie: "session=1" })).status).toBe(403);
  expect((await ask(good, { authorization: "Bearer token" })).status).toBe(403);
  const { signature: _, ...message } = proof;
  t.findFirst.mockClear();
  for (const body of [
    { ...good, proof: signOwner(pair(), message) },
    { ...good, proposal: { ...t.grant, generation: randomUUID() } },
  ]) {
    expect((await ask(body)).status).toBe(403);
  }
  expect(t.findFirst).not.toHaveBeenCalled();
  t.findFirst.mockResolvedValue(null);
  expect((await ask(good)).status).toBe(403);
});

it("feeds the identity issuer from the official source without mixing or misbinding it", async () => {
  const t = await setup();
  const official = officialOwner(t.host, await t.confirm());
  const reservation = {
    environment: "PRE" as const,
    userId: "owner",
    spaceId: "space",
    reviewer: t.grant.reviewer,
    challenge: randomBytes(32).toString("hex"),
    createdAt: new Date(Date.now() - 100).toISOString(),
    deadline: new Date(Date.now() + 60_000).toISOString(),
    identityLimit: t.grant.expiresAt,
    issuerKey: t.grant.issuerKey,
    supervisorKey: publicPem(pair()),
    operatorKey: publicPem(pair()),
    authorityKey: publicPem(pair()),
  };
  const never = async () => "";
  const base = {
    ledger: t.ledger,
    grantPath: join(t.ledger, "grant"),
    stop: t.stop.signal,
    certify: never,
    prove: never,
  };
  const grantDigest = t.target.grantDigest;
  await writeFile(base.grantPath, JSON.stringify(t.grant), { mode: 0o600 });
  const issuer = splitPreIssuer({ ...base, grantDigest, official }, reservation);
  await expect(issuer.preflight()).resolves.toBe(Date.parse(t.grant.expiresAt));
  expect(t.send).toHaveBeenCalledTimes(1);
  t.findFirst.mockResolvedValue(null);
  await expect(issuer.preflight()).rejects.toThrow();
  expect(t.send).toHaveBeenCalledTimes(2);
  expect(() =>
    splitPreIssuer({ ...base, grantDigest: "0".repeat(64), official }, reservation),
  ).toThrow();
  expect(() =>
    splitPreIssuer({ ...base, grantDigest, official, prisma: {} } as never, reservation),
  ).toThrow();
});

it("serves locked-down pages that never contain the proposal or the account", async () => {
  const t = await setup();
  const navigate = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
  const page = (headers: Record<string, string>) =>
    t.origin.request(`${web}${OWNER_ORIGIN_PATH}/confirmar`, { headers });
  const open = await page({ ...navigate, cookie: "session=1" });
  const back = await t.target.router.request(`${pre}/private/centinela-pre/volver`, {
    headers: { ...navigate, "sec-fetch-site": "cross-site" },
  });
  for (const response of [open, back]) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await response.text();
    expect(html).not.toMatch(/private@example|sessionEnd = \D/);
    expect(html).not.toContain(t.grant.generation);
  }
  // Signed out, the page only asks to sign in again.
  expect(await (await page(navigate)).text()).toContain("const sessionEnd = 0;");
  expect((await page({})).status).toBe(403);
});
