// Private PRE supervisor only. No startup hook, environment fallback or public API.
import { randomBytes, X509Certificate } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { publicKey, reservation } from "./centinela-pre-identity.js";
import {
  type IssuerOwner,
  pinIssuerOwner,
  type SplitHost,
  splitPreIssuer,
} from "./centinela-pre-issuer.js";
import { listenPreIdentity } from "./centinela-pre-transport.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const peer = z.strictObject({ pid: z.int().positive(), uid: z.int().positive() });
export const binding = z.strictObject({
  requestId: z.uuidv4(),
  reservationSha256: digest,
  reservation,
  grantDigest: digest,
  reviewerKey: reservation.shape.issuerKey,
  clientFingerprint: digest,
  serverFingerprint: digest,
  issuer: peer,
  mico: peer,
  operatorUid: z.int().positive(),
});
type Binding = z.infer<typeof binding>;

// The supervisor authenticates the reservation and the kernel identities of the
// already connected signer processes. Never derive peers from a request body.
export type PrivatePreHost = Pick<SplitHost, "stop" | "ledger" | "grantPath"> &
  IssuerOwner & {
    tls: Pick<Parameters<typeof listenPreIdentity>[2], "key" | "cert" | "ca">;
    issuer: Binding["issuer"] & { certify: SplitHost["certify"] };
    mico: Binding["mico"] & { prove: SplitHost["prove"] };
    // Authenticated custody read. Must check the live peers and revocation on each call.
    current(requestId: string, nonce: string, signal: AbortSignal): Promise<unknown>;
  };

function requireValid(ok: boolean): asserts ok {
  if (!ok) throw Error("PRE mount unavailable");
}

export async function mountPreIdentity(host: PrivatePreHost, authenticated: Binding) {
  const b = binding.parse(authenticated);
  const { reservation: r, requestId, grantDigest, clientFingerprint } = b;
  const { stop, ledger, grantPath, current } = host;
  const uid = process.getuid?.();
  requireValid(
    process.platform === "linux" &&
      !!uid &&
      new Set([uid, b.operatorUid, b.issuer.uid, b.mico.uid]).size === 4 &&
      new Set([process.pid, b.issuer.pid, b.mico.pid]).size === 3 &&
      host.issuer.pid === b.issuer.pid &&
      host.issuer.uid === b.issuer.uid &&
      host.mico.pid === b.mico.pid &&
      host.mico.uid === b.mico.uid,
  );
  const keys = [r.issuerKey, r.authorityKey, r.supervisorKey, r.operatorKey, b.reviewerKey];
  keys.forEach(publicKey);
  requireValid(new Set(keys).size === keys.length);
  const cert = Buffer.from(host.tls.cert);
  const ca = Buffer.from(host.tls.ca);
  const certificate = new X509Certificate(cert);
  requireValid(
    certificate.fingerprint256.replaceAll(":", "").toLowerCase() === b.serverFingerprint &&
      clientFingerprint !== b.serverFingerprint &&
      certificate.checkIP("127.0.0.1") === "127.0.0.1",
  );
  const local = new AbortController();
  const close = () => local.abort();
  const combined = AbortSignal.any([stop, local.signal]);
  const snapshot = binding.extend({ nonce: digest, active: z.literal(true) });
  const service: SplitHost = {
    stop: combined,
    ledger,
    grantPath,
    grantDigest,
    ...pinIssuerOwner(host, grantDigest),
    withdraw: close,
    certify: host.issuer.certify.bind(host.issuer),
    prove: host.mico.prove.bind(host.mico),
    async assertCurrent(reviewerKey, signal) {
      try {
        requireValid(reviewerKey === b.reviewerKey);
        const nonce = randomBytes(32).toString("hex");
        const live = snapshot.parse(await current.call(host, requestId, nonce, signal));
        signal.throwIfAborted();
        requireValid(isDeepStrictEqual(live, { ...b, nonce, active: true }));
      } catch {
        close();
        throw Error("PRE custody unavailable");
      }
    },
  };
  const until = await splitPreIssuer(service, r).preflight();
  const now = Date.now();
  const end = Math.min(until, Date.parse(certificate.validTo));
  requireValid(Date.parse(certificate.validFrom) <= now && now < end && end - now <= 2147483647);
  combined.throwIfAborted();
  const channel = { requestId, clientFingerprint, ca, cert, key: Buffer.from(host.tls.key) };
  const timer = setTimeout(close, end - now);
  timer.unref();
  combined.addEventListener("abort", () => clearTimeout(timer), { once: true });
  try {
    const listener = await listenPreIdentity(service, r, channel);
    combined.throwIfAborted();
    requireValid(Date.now() < Math.min(end, Date.parse(r.deadline)));
    return { port: listener.port, close, closed: combined };
  } catch {
    clearTimeout(timer);
    close();
    throw Error("PRE listener unavailable");
  } finally {
    channel.key.fill(0);
  }
}
