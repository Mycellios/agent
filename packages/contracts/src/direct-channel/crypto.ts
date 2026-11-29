/**
 * Ed25519 through WebCrypto only, so the API, Desktop main (Node) and the browser share it.
 * Private keys are created non-extractable unless a caller must persist one (Desktop seals its
 * PC key with the OS keychain; the API imports its ticket key from the environment).
 */
import {
  base64UrlDecode,
  base64UrlEncode,
  type DirectRefusalCode,
  type DirectTicketClaims,
  directTicketTimeError,
  splitDirectTicket,
} from "../../../../../contracts/direct-device-channel.js";

type Subtle = NonNullable<typeof globalThis.crypto>["subtle"];
/** A WebCrypto key, typed without the DOM library (Node and browsers share the shape). */
export type DirectCryptoKey = Awaited<ReturnType<Subtle["importKey"]>>;

const ED25519 = { name: "Ed25519" } as const;
const encoder = new TextEncoder();

function subtle(): Subtle {
  const value = globalThis.crypto?.subtle;
  if (!value) throw new Error("WebCrypto is unavailable");
  return value;
}

function bytes(value: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(value);
}

export interface DirectKeyPair {
  publicKey: DirectCryptoKey;
  privateKey: DirectCryptoKey;
  /** The raw public key, base64url (43 characters). */
  publicId: string;
}

export async function generateDirectKeyPair(extractable = false): Promise<DirectKeyPair> {
  const pair = (await subtle().generateKey(ED25519, extractable, ["sign", "verify"])) as {
    publicKey: DirectCryptoKey;
    privateKey: DirectCryptoKey;
  };
  return { ...pair, publicId: await exportDirectPublicKey(pair.publicKey) };
}

export async function exportDirectPublicKey(key: DirectCryptoKey): Promise<string> {
  return base64UrlEncode(new Uint8Array(await subtle().exportKey("raw", key)));
}

export async function importDirectPublicKey(publicId: string): Promise<DirectCryptoKey> {
  return subtle().importKey("raw", bytes(base64UrlDecode(publicId)), ED25519, true, ["verify"]);
}

/** A PKCS#8 private key (DER); its public half is derived through JWK. */
export async function importDirectPrivateKey(pkcs8: Uint8Array): Promise<DirectKeyPair> {
  const extractable = await subtle().importKey("pkcs8", bytes(pkcs8), ED25519, true, ["sign"]);
  const jwk = await subtle().exportKey("jwk", extractable);
  if (!jwk.x) throw new Error("Invalid Ed25519 key");
  const privateKey = await subtle().importKey("pkcs8", bytes(pkcs8), ED25519, false, ["sign"]);
  const publicKey = await importDirectPublicKey(jwk.x);
  return { privateKey, publicKey, publicId: jwk.x };
}

export async function exportDirectPrivateKey(key: DirectCryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await subtle().exportKey("pkcs8", key));
}

export async function signDirect(privateKey: DirectCryptoKey, text: string): Promise<string> {
  return base64UrlEncode(
    new Uint8Array(await subtle().sign(ED25519, privateKey, encoder.encode(text))),
  );
}

export async function verifyDirect(
  publicId: string,
  text: string,
  signature: string,
): Promise<boolean> {
  try {
    return await subtle().verify(
      ED25519,
      await importDirectPublicKey(publicId),
      bytes(base64UrlDecode(signature)),
      encoder.encode(text),
    );
  } catch {
    return false;
  }
}

export function randomDirectNonce(): string {
  const value = new Uint8Array(32);
  globalThis.crypto.getRandomValues(value);
  return base64UrlEncode(value);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await subtle().digest("SHA-256", bytes(data)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signDirectTicket(
  claims: DirectTicketClaims,
  privateKey: DirectCryptoKey,
): Promise<string> {
  const payload = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  return `${payload}.${await signDirect(privateKey, payload)}`;
}

/**
 * The claims of a ticket signed by one of `keys` (kid → public key) that holds at `now`, or
 * the refusal code. Signature first: an unsigned ticket's claims are never trusted.
 */
export async function verifyDirectTicket(
  ticket: unknown,
  keys: ReadonlyMap<string, string>,
  now: number,
): Promise<{ claims: DirectTicketClaims } | { error: DirectRefusalCode }> {
  let parts: ReturnType<typeof splitDirectTicket>;
  try {
    parts = splitDirectTicket(ticket);
  } catch {
    return { error: "bad_ticket" };
  }
  const key = keys.get(parts.claims.kid);
  if (!key || !(await verifyDirect(key, parts.payload, parts.signature)))
    return { error: "bad_ticket" };
  const timeError = directTicketTimeError(parts.claims, now);
  return timeError ? { error: timeError } : { claims: parts.claims };
}

/** Claims of a ticket without checking it: the client reads what it was given, the PC never does. */
export function readDirectTicket(ticket: string): DirectTicketClaims {
  return splitDirectTicket(ticket).claims;
}

/** Whether this runtime has Ed25519 in WebCrypto (Chrome 137+, Firefox 129+, Safari 17+, Node 20+). */
export async function directCryptoSupported(): Promise<boolean> {
  try {
    await generateDirectKeyPair();
    return true;
  } catch {
    return false;
  }
}
