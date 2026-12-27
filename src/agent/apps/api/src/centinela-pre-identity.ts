// Private PRE controller only. No HTTP route, model tool or signing key.
import { createPublicKey, verify } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
const pem = z.string().max(256).startsWith("-----BEGIN PUBLIC KEY-----\n");
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const instant = z.iso.datetime({ precision: 3 }).refine((v) => new Date(v).toISOString() === v);
const subject = z.strictObject({
  environment: z.literal("PRE"),
  userId: id,
  spaceId: id,
  reviewer: z.literal("cmy4zjjjfpbqaqn1vlt4ehyxu"),
});
const binding = subject.extend({ challenge: z.string().regex(/^[0-9a-f]{64}$/) });
export const reservation = binding.extend({
  createdAt: instant,
  deadline: instant,
  identityLimit: instant,
  issuerKey: pem,
  supervisorKey: pem,
  operatorKey: pem,
  authorityKey: pem,
});
export const claim = binding.extend({ reviewerKey: pem, issuedAt: instant, expiresAt: instant });
const evidence = z.strictObject({ claim, issuerSignature: signature, proof: signature });
const status = subject.extend({ reviewerKey: pem, active: z.literal(true), validUntil: instant });
export type Claim = Readonly<z.infer<typeof claim>>;

export interface PreMicoIdentityHost {
  // Supplied by authenticated custody, independently of the evidence.
  reservation: Readonly<z.infer<typeof reservation>>;
  // One private persistent directory shared by all verifiers of this audience.
  ledger: string;
  stop: AbortSignal;
  // Fresh authenticated issuer status for this exact claim. No cache or default.
  lookup(claim: Claim, signal: AbortSignal): Promise<unknown>;
}

function requireValid(condition: boolean): asserts condition {
  if (!condition) throw new Error("Invalid PRE identity");
}

export function publicKey(value: string) {
  const key = createPublicKey(value);
  requireValid(
    key.asymmetricKeyType === "ed25519" && key.export({ format: "pem", type: "spki" }) === value,
  );
  return key;
}

export function identityBytes(
  domain: "qa-pre-mico-identity-v1" | "qa-pre-mico-possession-v1",
  c: Claim,
) {
  return Buffer.from(
    JSON.stringify([
      domain,
      c.environment,
      c.userId,
      c.spaceId,
      c.reviewer,
      c.reviewerKey,
      c.challenge,
      c.issuedAt,
      c.expiresAt,
    ]),
  );
}

export function checkSignature(
  key: string,
  domain: Parameters<typeof identityBytes>[0],
  c: Claim,
  encoded: string,
) {
  const bytes = Buffer.from(encoded, "base64");
  requireValid(
    bytes.toString("base64") === encoded &&
      verify(null, identityBytes(domain, c), publicKey(key), bytes),
  );
}

export async function consume(ledger: string, challenge: string, issuerBinding?: string) {
  requireValid(/^[a-f0-9]{64}$/.test(challenge));
  const info = await lstat(ledger);
  requireValid(
    isAbsolute(ledger) &&
      info.isDirectory() &&
      info.uid === process.getuid?.() &&
      (info.mode & 0o077) === 0,
  );
  // Never remove a reservation after an uncertain write, cancellation or withdrawal.
  const purpose = issuerBinding === undefined ? "mico" : "issuer";
  const marker = await open(join(ledger, `${purpose}-${challenge}`), "wx", 0o600);
  try {
    if (issuerBinding !== undefined) await marker.writeFile(issuerBinding);
    await marker.sync();
  } finally {
    await marker.close();
  }
  const directory = await open(ledger, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function verifyPreMicoIdentity(host: PreMicoIdentityHost, input: unknown) {
  try {
    const r = reservation.parse(host.reservation);
    const { ledger, stop } = host;
    const lookup = host.lookup.bind(host);
    const parsed = evidence.parse(input);
    const c = Object.freeze(parsed.claim);
    const start = Date.parse(r.createdAt);
    const deadline = Date.parse(r.deadline);
    const issued = Date.parse(c.issuedAt);
    const expires = Date.parse(c.expiresAt);
    requireValid(
      c.userId === r.userId &&
        c.spaceId === r.spaceId &&
        c.challenge === r.challenge &&
        start <= issued &&
        issued < deadline &&
        deadline - start <= 120_000 &&
        expires <= Date.parse(r.identityLimit),
    );
    const keys = [r.issuerKey, r.authorityKey, r.supervisorKey, r.operatorKey, c.reviewerKey];
    keys.forEach(publicKey);
    requireValid(new Set(keys).size === keys.length);
    checkSignature(r.issuerKey, "qa-pre-mico-identity-v1", c, parsed.issuerSignature);
    checkSignature(c.reviewerKey, "qa-pre-mico-possession-v1", c, parsed.proof);

    function current(limit: number) {
      stop.throwIfAborted();
      const now = Date.now();
      requireValid(issued <= now && now < limit);
    }
    async function confirm(limit: number) {
      current(limit);
      const signal = AbortSignal.any([
        stop,
        AbortSignal.timeout(Math.max(1, Math.min(5000, limit - Date.now()))),
      ]);
      signal.throwIfAborted();
      let cancel = () => {};
      const aborted = new Promise<never>((_, reject) => {
        cancel = () => reject(new Error("Stopped"));
        signal.addEventListener("abort", cancel, { once: true });
      });
      const live = status.parse(
        await Promise.race([
          aborted,
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            return lookup(c, signal);
          }),
        ]).finally(() => signal.removeEventListener("abort", cancel)),
      );
      signal.throwIfAborted();
      requireValid(
        live.userId === c.userId &&
          live.spaceId === c.spaceId &&
          live.reviewerKey === c.reviewerKey &&
          Date.parse(live.validUntil) >= expires,
      );
      current(limit);
    }

    const limit = Math.min(deadline, expires);
    await confirm(limit);
    await consume(ledger, c.challenge);
    await confirm(limit);
    return Object.freeze({
      evidence: Object.freeze(parsed),
      // Custody must recheck before opening, assigning and releasing a result.
      async assertActive() {
        try {
          await confirm(expires);
        } catch {
          throw new Error("PRE identity unavailable");
        }
      },
    });
  } catch {
    throw new Error("PRE identity unavailable");
  }
}
