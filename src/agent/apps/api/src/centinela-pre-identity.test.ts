import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmod, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { type PreMicoIdentityHost, verifyPreMicoIdentity } from "./centinela-pre-identity.js";

function pair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { key: publicKey.export({ format: "pem", type: "spki" }).toString(), privateKey };
}

async function fixture() {
  const ledger = await mkdtemp(join(tmpdir(), "qa-identity-"));
  onTestFinished(() => rm(ledger, { recursive: true, force: true }));
  const issuer = pair();
  const mico = pair();
  const now = Date.now();
  const time = (delta: number) => new Date(now + delta).toISOString();
  const subject = {
    environment: "PRE",
    userId: "owner",
    spaceId: "space",
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
  } as const;
  const scope = { ...subject, challenge: randomBytes(32).toString("hex") };
  const reservation = {
    ...scope,
    createdAt: time(-5000),
    deadline: time(60000),
    identityLimit: time(900000),
    issuerKey: issuer.key,
    supervisorKey: pair().key,
    authorityKey: pair().key,
    operatorKey: pair().key,
  };
  const live = { ...subject, reviewerKey: mico.key, active: true, validUntil: time(900000) };
  const lookup = vi.fn(async () => ({ ...live }));
  const control = new AbortController();
  const host = { reservation, ledger, stop: control.signal, lookup } satisfies PreMicoIdentityHost;
  function envelope(overrides: Record<string, string> = {}) {
    const claim = {
      ...scope,
      reviewerKey: mico.key,
      issuedAt: time(-1000),
      expiresAt: time(600000),
      ...overrides,
    };
    const fields = [
      claim.environment,
      claim.userId,
      claim.spaceId,
      claim.reviewer,
      claim.reviewerKey,
      claim.challenge,
      claim.issuedAt,
      claim.expiresAt,
    ];
    function signature(domain: string, signer: ReturnType<typeof pair>) {
      return sign(
        null,
        Buffer.from(JSON.stringify([domain, ...fields])),
        signer.privateKey,
      ).toString("base64");
    }
    return {
      claim,
      issuerSignature: signature("qa-pre-mico-identity-v1", issuer),
      proof: signature("qa-pre-mico-possession-v1", mico),
    };
  }
  return { host, envelope, live, time, control };
}

it("accepts public evidence once across concurrent controllers and rejects replay after restart", async () => {
  const { host, envelope } = await fixture();
  const input = envelope();
  const results = await Promise.allSettled([
    verifyPreMicoIdentity(host, input),
    verifyPreMicoIdentity({ ...host }, input),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(verifyPreMicoIdentity({ ...host }, input)).rejects.toThrow(
    "PRE identity unavailable",
  );
});

it("checks revocation after the challenge window without extending the credential", async () => {
  const { host, envelope, live, time } = await fixture();
  const input = envelope();
  const result = await verifyPreMicoIdentity(host, input);
  expect(result.evidence).toEqual(input);
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date(time(180000)));
  await result.assertActive();
  live.active = false;
  await expect(result.assertActive()).rejects.toThrow();
  live.active = true;
  vi.setSystemTime(new Date(time(600000)));
  await expect(result.assertActive()).rejects.toThrow();
});

it.each(["userId", "spaceId", "reviewer", "environment", "challenge"])(
  "rejects a signed substitution of %s",
  async (field) => {
    const { host, envelope } = await fixture();
    await expect(
      verifyPreMicoIdentity(
        host,
        envelope({ [field]: field === "challenge" ? "a".repeat(64) : "other" }),
      ),
    ).rejects.toThrow();
    expect(host.lookup).not.toHaveBeenCalled();
  },
);

it("rejects a forged issuer or proof and overlapping roles", async () => {
  const { host, envelope } = await fixture();
  const e = envelope();
  for (const field of ["proof", "issuerSignature"]) {
    await expect(
      verifyPreMicoIdentity(host, { ...e, [field]: randomBytes(64).toString("base64") }),
    ).rejects.toThrow();
  }
  for (const field of ["supervisorKey", "operatorKey", "authorityKey", "issuerKey"]) {
    await expect(
      verifyPreMicoIdentity(
        { ...host, reservation: { ...host.reservation, [field]: e.claim.reviewerKey } },
        e,
      ),
    ).rejects.toThrow();
  }
  expect(host.lookup).not.toHaveBeenCalled();
});

it("rejects stale or future credentials and expired or overlong reservations", async () => {
  const { host, envelope, time } = await fixture();
  for (const overrides of [
    { issuedAt: time(50000) },
    { issuedAt: time(-6000) },
    { expiresAt: time(-1) },
    { expiresAt: time(910000) },
  ]) {
    await expect(verifyPreMicoIdentity(host, envelope(overrides))).rejects.toThrow();
  }
  for (const deadline of [time(-1), time(120000)]) {
    await expect(
      verifyPreMicoIdentity(
        { ...host, reservation: { ...host.reservation, deadline } },
        envelope(),
      ),
    ).rejects.toThrow();
  }
  expect(host.lookup).not.toHaveBeenCalled();
});

it("burns the challenge on withdrawal during consumption", async () => {
  const { host, envelope, live } = await fixture();
  host.lookup.mockResolvedValueOnce({ ...live }).mockResolvedValueOnce({ ...live, active: false });
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow();
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow();
});

it("denies a changed live key, missing status or cancellation", async () => {
  const { host, envelope, live, control } = await fixture();
  host.lookup
    .mockResolvedValueOnce({ ...live, reviewerKey: pair().key })
    .mockRejectedValueOnce(new Error("private failure"));
  for (let i = 0; i < 2; i++)
    await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow(
      "PRE identity unavailable",
    );
  control.abort();
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow();
  expect(host.lookup).toHaveBeenCalledTimes(2);
});

it("cleans up cancellation when lookup throws synchronously", async () => {
  const { host, envelope, control } = await fixture();
  host.lookup.mockImplementationOnce(() => {
    throw new Error("service unavailable");
  });
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow("PRE identity unavailable");
  control.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
});

it("interrupts an unresponsive registry on Stop", async () => {
  const { host, envelope, control } = await fixture();
  host.lookup.mockImplementationOnce(() => {
    queueMicrotask(() => control.abort());
    return new Promise<never>(() => {});
  });
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow("PRE identity unavailable");
});

it("rejects a symlink or shared permissions on the challenge ledger", async () => {
  const { host, envelope } = await fixture();
  const link = join(host.ledger, "alias");
  await symlink(host.ledger, link);
  await expect(verifyPreMicoIdentity({ ...host, ledger: link }, envelope())).rejects.toThrow();
  await chmod(host.ledger, 0o755);
  await expect(verifyPreMicoIdentity(host, envelope())).rejects.toThrow();
});
