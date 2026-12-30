// Unmounted PRE service. The trusted controller, never an HTTP request, supplies all capabilities.
import { createPrivateKey, createPublicKey, hash, randomBytes, sign, verify } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { SecretStore } from "@mycellios/adapter-kit";
import { type PrismaClient, runAsTenant } from "@mycellios/db";
import { z } from "zod";
import {
  type Claim,
  checkSignature,
  claim,
  consume,
  identityBytes,
  publicKey,
  reservation,
} from "./centinela-pre-identity.js";

const enrollment = claim.omit({ challenge: true, issuedAt: true }).extend({
  botCreatedAt: claim.shape.issuedAt,
  notBefore: claim.shape.issuedAt,
  issuerKey: claim.shape.reviewerKey,
  generation: z.uuidv4(),
});

type KeySource = Readonly<{ store: Pick<SecretStore, "load">; ref: string; recordId: string }>;
export interface PreIssuerHost {
  // Independently provisioned by Mycellios PRE. Removing or replacing the file revokes it.
  grantPath: string;
  grantDigest: string;
  prisma: Pick<PrismaClient, "bot">;
  ledger: string;
  issuer: KeySource;
  mico: KeySource;
  stop: AbortSignal;
}

function check(value: boolean): asserts value {
  if (!value) throw new Error("PRE issuer denied");
}

// Read-only preflight. The caller supplies the authenticated PRE identity registry.
export async function checkPreOwner(prisma: PreIssuerHost["prisma"], proposal: unknown) {
  const g = enrollment.parse(proposal);
  const bot = await runAsTenant(g, () =>
    prisma.bot.findFirst({
      where: {
        id: g.reviewer,
        userId: g.userId,
        spaceId: g.spaceId,
        archivedAt: null,
        createdAt: new Date(g.botCreatedAt),
        agentEngine: "pi",
        space: { deletingAt: null, memberships: { some: { userId: g.userId, role: "owner" } } },
      },
      select: { id: true, userId: true, spaceId: true, createdAt: true },
    }),
  );
  check(
    bot !== null &&
      bot.id === g.reviewer &&
      bot.spaceId === g.spaceId &&
      bot.userId === g.userId &&
      bot.createdAt.toISOString() === g.botCreatedAt,
  );
  return g;
}

// Dormant private protocol. Only the registry sees Prisma. Neither side accepts a
// proposal, key or transport selected by a caller of the public API.
const ownerRequest = z.strictObject({
  grantDigest: z.string().regex(/^[0-9a-f]{64}$/),
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
});
const ownerDomain = "mycellios-pre-centinela-owner-v1";
export type OwnerRequest = Readonly<z.infer<typeof ownerRequest>>;
const ownerResponse = ownerRequest.extend({
  active: z.literal(true),
  issuedAt: z.int(),
  expiresAt: z.int(),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
type OwnerPins = Readonly<{
  grantDigest: string;
  issuerKey: string;
  reviewerKey: string;
  stop: AbortSignal;
}>;

function ownerBytes(r: Omit<z.infer<typeof ownerResponse>, "signature">) {
  return Buffer.from(
    JSON.stringify([ownerDomain, r.grantDigest, r.nonce, r.active, r.issuedAt, r.expiresAt]),
  );
}

export function ownerTarget(pins: OwnerPins, proposal: unknown) {
  const g = enrollment.parse(proposal);
  publicKey(pins.issuerKey);
  publicKey(pins.reviewerKey);
  const now = Date.now();
  check(
    g.issuerKey === pins.issuerKey &&
      g.reviewerKey === pins.reviewerKey &&
      g.issuerKey !== g.reviewerKey &&
      hash("sha256", JSON.stringify(g)) === pins.grantDigest &&
      Date.parse(g.botCreatedAt) <= Date.parse(g.notBefore) &&
      Date.parse(g.notBefore) <= now &&
      now < Date.parse(g.expiresAt),
  );
  return g;
}

// Isolated issuer process only, behind the authenticated registry channel.
// The registry retains its own tenant checks. Never offer a generic signing API.
export function preOwnerSigner(
  host: OwnerPins & {
    notBefore: string;
    expiresAt: string;
    issuer: KeySource;
    active(digest: string, signal: AbortSignal): Promise<boolean>;
  },
) {
  const { stop, grantDigest, issuerKey } = host;
  stop.throwIfAborted();
  ownerRequest.shape.grantDigest.parse(grantDigest);
  publicKey(issuerKey);
  publicKey(host.reviewerKey);
  const start = Date.parse(enrollment.shape.notBefore.parse(host.notBefore));
  const deadline = Date.parse(enrollment.shape.expiresAt.parse(host.expiresAt));
  check(issuerKey !== host.reviewerKey && start <= Date.now() && Date.now() < deadline);
  const issuer = { ...host.issuer };
  const active = host.active.bind(host);
  const seen = new Set<string>();
  const frame = z.tuple([
    z.literal(ownerDomain),
    z.literal(grantDigest),
    ownerRequest.shape.nonce,
    z.literal(true),
    z.int(),
    z.int(),
  ]);
  return (bytes: Buffer, request: AbortSignal) =>
    guarded([stop, request], async (signal) => {
      check(Buffer.isBuffer(bytes) && bytes.length <= 256);
      const [, , nonce, , issuedAt, expiresAt] = frame.parse(JSON.parse(bytes.toString("utf8")));
      const data = ownerBytes({ grantDigest, nonce, active: true, issuedAt, expiresAt });
      check(bytes.equals(data) && !seen.has(nonce) && seen.size < 1024);
      const current = () => {
        signal.throwIfAborted();
        const now = Date.now();
        check(
          start <= issuedAt &&
            issuedAt <= now &&
            now < expiresAt &&
            expiresAt <= Math.min(issuedAt + 10000, deadline),
        );
      };
      current();
      seen.add(nonce);
      check((await active(grantDigest, signal)) === true);
      current();
      const signing = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, expiresAt - Date.now())),
      ]);
      const signature = await privateSignature(issuer, issuerKey, data, signing);
      current();
      check((await active(grantDigest, signal)) === true);
      current();
      return signature;
    });
}

// Registry-side capability, never mounted. The authenticated registry supplies
// the pinned proposal, current revocation status and isolated signing process.
export function attestPreOwner(
  host: OwnerPins & {
    prisma: PreIssuerHost["prisma"];
    active(digest: string, signal: AbortSignal): Promise<boolean>;
    signOwner(bytes: Buffer, signal: AbortSignal): Promise<string>;
  },
  proposal: unknown,
  request: unknown,
) {
  return guarded([host.stop], async (signal) => {
    const q = ownerRequest.parse(request);
    const g = ownerTarget(host, proposal);
    check(q.grantDigest === host.grantDigest);
    async function current() {
      signal.throwIfAborted();
      await checkPreOwner(host.prisma, g);
      signal.throwIfAborted();
      check((await host.active(q.grantDigest, signal)) === true);
      signal.throwIfAborted();
    }
    await current();
    const issuedAt = Date.now();
    const expiresAt = Math.min(issuedAt + 10000, Date.parse(g.expiresAt));
    check(issuedAt < expiresAt);
    const proof = { ...q, active: true as const, issuedAt, expiresAt };
    const signature = await host.signOwner(ownerBytes(proof), signal);
    await current();
    check(Date.now() < expiresAt);
    return ownerResponse.parse({ ...proof, signature });
  });
}

// Accounts-side read only. No bot rows, session cookies, reusable verdicts or
// fallback to local ownership. Perform a fresh call at each protected operation.
export function verifyPreOwnerNow(
  host: OwnerPins & {
    query(request: OwnerRequest, signal: AbortSignal): Promise<unknown>;
  },
  proposal: unknown,
): Promise<void> {
  return guarded([host.stop], async (signal) => {
    const g = ownerTarget(host, proposal);
    const q = Object.freeze({
      grantDigest: host.grantDigest,
      nonce: randomBytes(32).toString("hex"),
    });
    const start = Date.now();
    const r = ownerResponse.parse(await host.query(q, signal));
    signal.throwIfAborted();
    const signature = Buffer.from(r.signature, "base64");
    check(
      r.grantDigest === q.grantDigest &&
        r.nonce === q.nonce &&
        signature.toString("base64") === r.signature &&
        verify(null, ownerBytes(r), publicKey(g.issuerKey), signature),
    );
    const now = Date.now();
    check(
      start <= r.issuedAt &&
        r.issuedAt <= now &&
        now < r.expiresAt &&
        r.expiresAt <= Math.min(r.issuedAt + 10000, Date.parse(g.expiresAt)),
    );
  });
}

// Only the private PRE administrator supplies the proposed record and key pins.
// The account service must authenticate personal approval of these exact bytes.
export interface PreEnrollmentHost extends Pick<PreIssuerHost, "stop" | "ledger"> {
  prisma?: PreIssuerHost["prisma"];
  registry?: {
    grantDigest: string;
    query(request: OwnerRequest, signal: AbortSignal): Promise<unknown>;
  };
  issuerKey: string;
  reviewerKey: string;
  consumeOwnerApproval(grantDigest: string, signal: AbortSignal): Promise<unknown>;
}

const approval = z.strictObject({
  action: z.literal("centinela-pre-enroll"),
  userId: claim.shape.userId,
  grantDigest: z.string().regex(/^[a-f0-9]{64}$/),
  approvedAt: claim.shape.issuedAt,
});

export type EnrollmentReader = Omit<PreEnrollmentHost, "ledger" | "consumeOwnerApproval">;

export async function enrollmentOwner(
  host: EnrollmentReader,
  proposal: unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const grant = enrollment.parse(proposal);
  if (host.registry !== undefined) {
    check(host.prisma === undefined);
    const registry = host.registry;
    await verifyPreOwnerNow(
      {
        grantDigest: registry.grantDigest,
        issuerKey: host.issuerKey,
        reviewerKey: host.reviewerKey,
        stop: signal,
        query: (request, stop) => registry.query(request, stop),
      },
      grant,
    );
  } else {
    if (!host.prisma) throw new Error("Missing PRE registry");
    await checkPreOwner(host.prisma, grant);
  }
  signal.throwIfAborted();
  return grant;
}

type VerifyDecision = (ownerId: string, digest: string, signal: AbortSignal) => Promise<void>;

async function inspectEnrollment(
  host: EnrollmentReader,
  proposal: unknown,
  signal: AbortSignal,
  verifyDecision?: VerifyDecision,
) {
  const g = enrollment.parse(proposal);
  publicKey(g.issuerKey);
  publicKey(g.reviewerKey);
  const start = Date.parse(g.notBefore);
  const end = Date.parse(g.expiresAt);
  check(
    g.issuerKey === host.issuerKey &&
      g.reviewerKey === host.reviewerKey &&
      g.issuerKey !== g.reviewerKey &&
      Date.parse(g.botCreatedAt) <= start &&
      start <= Date.now() &&
      Date.now() < end,
  );
  const data = JSON.stringify(g);
  const digest = hash("sha256", data);
  // Browser decisions must authenticate before the first registry challenge.
  if (verifyDecision) await verifyDecision(g.userId, digest, signal);
  signal.throwIfAborted();
  check(Date.now() < end);
  await enrollmentOwner(host, g, signal);
  signal.throwIfAborted();
  check(Date.now() < end);
  return { g, data, digest };
}

// Private account process only. No ledger, publication or approval capability.
export function previewPreEnrollment(host: EnrollmentReader, proposal: unknown) {
  return guarded([host.stop], async (signal) => {
    const { g, digest } = await inspectEnrollment(host, proposal, signal);
    return { grant: g, grantDigest: digest };
  });
}

export function preparePreEnrollment(
  host: PreEnrollmentHost,
  proposal: unknown,
  verifyDecision?: VerifyDecision,
) {
  return guarded([host.stop], async (signal) => {
    const { g, data, digest } = await inspectEnrollment(host, proposal, signal, verifyDecision);
    const start = Date.parse(g.notBefore);
    const end = Date.parse(g.expiresAt);
    const receipt = approval.parse(await host.consumeOwnerApproval(digest, signal));
    const approved = Date.parse(receipt.approvedAt);
    signal.throwIfAborted();
    check(
      receipt.userId === g.userId &&
        receipt.grantDigest === digest &&
        start <= approved &&
        approved <= Date.now() &&
        Date.now() - approved < 120000,
    );
    await consume(host.ledger, hash("sha256", `centinela-pre-enroll:${g.generation}`));
    signal.throwIfAborted();
    await enrollmentOwner(host, g, signal);
    signal.throwIfAborted();
    check(Date.now() < Math.min(end, approved + 120000));
    return { data, digest };
  });
}

// Canonical bytes prevent duplicate fields. Pin the generation as well as the content.
async function readGrant(path: string, digest: string) {
  check(isAbsolute(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    check(info.isFile() && (info.mode & 0o022n) === 0n && info.size > 0n && info.size <= 4096n);
    const buf = Buffer.alloc(4097);
    const { bytesRead } = await file.read(buf);
    const data = buf.subarray(0, bytesRead);
    check(BigInt(bytesRead) === info.size && hash("sha256", data) === digest);
    const grant = enrollment.parse(JSON.parse(data.toString("utf8")));
    check(Buffer.from(JSON.stringify(grant)).equals(data));
    return { grant, version: [info.dev, info.ino, info.ctimeNs].join(":") };
  } finally {
    await file.close();
  }
}

async function privateSignature(
  source: KeySource,
  expected: string,
  data: Buffer,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  check(
    !!source.recordId && (source.ref.startsWith("v2:") || source.ref.startsWith("infisical:v1:")),
  );
  const key = createPrivateKey(
    await source.store.load(source.ref, { recordId: source.recordId, signal }),
  );
  signal.throwIfAborted();
  check(
    key.asymmetricKeyType === "ed25519" &&
      createPublicKey(key).export({ type: "spki", format: "pem" }) === expected,
  );
  return sign(null, data, key).toString("base64");
}

async function guarded<T>(signals: AbortSignal[], work: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.any([...signals, AbortSignal.timeout(10000)]);
  let cancel = () => {};
  try {
    signal.throwIfAborted();
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error("Stopped"));
      signal.addEventListener("abort", cancel, { once: true });
    });
    return await Promise.race([stopped, work(signal)]);
  } catch {
    throw new Error("PRE issuer unavailable");
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// One instance per authenticated Jarvis reservation. Only public evidence leaves this boundary.
export function preMicoIssuer(host: PreIssuerHost, trusted: z.input<typeof reservation>) {
  const { issuerKey } = trusted;
  const issuer = { ...host.issuer };
  const mico = { ...host.mico };
  check(
    issuer.store !== mico.store && issuer.ref !== mico.ref && issuer.recordId !== mico.recordId,
  );
  return splitPreIssuer(
    {
      ...host,
      certify: (c, signal) =>
        privateSignature(issuer, issuerKey, identityBytes("qa-pre-mico-identity-v1", c), signal),
      prove: (c, _signature, signal) =>
        privateSignature(
          mico,
          c.reviewerKey,
          identityBytes("qa-pre-mico-possession-v1", c),
          signal,
        ),
    },
    trusted,
  );
}

export type IssuerOwner =
  | { prisma: PreIssuerHost["prisma"]; registry?: never }
  | { registry: NonNullable<EnrollmentReader["registry"]>; prisma?: never };

// Pin one source before the first async check. A signed reader must be bound
// to the same independently authenticated grant as the identity issuer.
export function pinIssuerOwner(host: IssuerOwner, grantDigest: string): IssuerOwner {
  const { prisma, registry } = host;
  if (registry !== undefined) {
    check(prisma === undefined && registry.grantDigest === grantDigest);
    return { registry: { grantDigest, query: registry.query.bind(registry) } };
  }
  check(!!prisma);
  return { prisma };
}

export type SplitHost = Omit<PreIssuerHost, "issuer" | "mico" | "prisma"> &
  IssuerOwner & {
    assertCurrent?(reviewerKey: string, signal: AbortSignal): Promise<void>;
    withdraw?(): void;
    certify(c: Claim, signal: AbortSignal): Promise<string>;
    prove(c: Claim, issuerSignature: string, signal: AbortSignal): Promise<string>;
  };

export function splitPreIssuer(host: SplitHost, trusted: z.input<typeof reservation>) {
  const r = reservation.parse(trusted);
  const { grantPath, grantDigest, ledger, stop, certify, prove, assertCurrent, withdraw } = host;
  const source = pinIssuerOwner(host, grantDigest);
  const start = Date.parse(r.createdAt);
  const deadline = Date.parse(r.deadline);
  const limit = Date.parse(r.identityLimit);
  check(start < deadline && deadline - start <= 120000);

  function current(signal: AbortSignal, end: number) {
    stop.throwIfAborted();
    signal.throwIfAborted();
    const now = Date.now();
    check(start <= now && now < end);
  }

  async function active(signal: AbortSignal, end: number) {
    current(signal, end);
    const { grant: g, version } = await readGrant(grantPath, grantDigest);
    const keys = [g.reviewerKey, r.issuerKey, r.authorityKey, r.operatorKey, r.supervisorKey];
    keys.forEach(publicKey);
    check(
      new Set(keys).size === keys.length &&
        g.userId === r.userId &&
        g.spaceId === r.spaceId &&
        g.issuerKey === r.issuerKey &&
        Date.parse(g.notBefore) <= start,
    );
    const until = Math.min(limit, Date.parse(g.expiresAt));
    current(signal, until);
    try {
      await enrollmentOwner(
        { ...source, issuerKey: r.issuerKey, reviewerKey: g.reviewerKey, stop },
        g,
        signal,
      );
    } catch (error) {
      withdraw?.();
      throw error;
    }
    await assertCurrent?.(g.reviewerKey, signal);
    check((await readGrant(grantPath, grantDigest)).version === version);
    current(signal, Math.min(end, until));
    return { key: g.reviewerKey, until, version };
  }

  function stamp(c: Claim, version: string) {
    return hash("sha256", JSON.stringify([c, version, grantDigest]));
  }

  return {
    preflight: () => guarded([stop], async (signal) => (await active(signal, deadline)).until),
    issue: () =>
      guarded([stop], async (signal) => {
        const { key, until, version } = await active(signal, deadline);
        current(signal, Math.min(deadline, until));
        const c = Object.freeze(
          claim.parse({
            environment: r.environment,
            userId: r.userId,
            spaceId: r.spaceId,
            reviewer: r.reviewer,
            reviewerKey: key,
            challenge: r.challenge,
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(until).toISOString(),
          }),
        );
        await consume(ledger, r.challenge, stamp(c, version));
        check((await active(signal, deadline)).version === version);
        const issuerSignature = await certify(c, signal);
        checkSignature(r.issuerKey, "qa-pre-mico-identity-v1", c, issuerSignature);
        check((await active(signal, deadline)).version === version);
        const proof = await prove(c, issuerSignature, signal);
        checkSignature(key, "qa-pre-mico-possession-v1", c, proof);
        check((await active(signal, deadline)).version === version);
        return Object.freeze({ claim: c, issuerSignature, proof });
      }),
    lookup: (input: Claim, request: AbortSignal) =>
      guarded([stop, request], async (signal) => {
        const c = claim.parse(input);
        const issued = Date.parse(c.issuedAt);
        check(
          c.challenge === r.challenge &&
            c.userId === r.userId &&
            c.spaceId === r.spaceId &&
            issued >= start &&
            issued < deadline &&
            issued <= Date.now(),
        );
        const recorded = await readFile(join(ledger, `issuer-${r.challenge}`), "utf8");
        const { key, until, version } = await active(signal, Date.parse(c.expiresAt));
        check(recorded === stamp(c, version));
        check(c.reviewerKey === key && Date.parse(c.expiresAt) === until);
        return {
          environment: r.environment,
          userId: r.userId,
          spaceId: r.spaceId,
          reviewer: r.reviewer,
          reviewerKey: key,
          active: true,
          validUntil: c.expiresAt,
        };
      }),
  };
}
