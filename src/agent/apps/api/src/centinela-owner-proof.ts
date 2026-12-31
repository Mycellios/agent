// Signed messages from Mycellios to one private PRE. They carry no account data.
import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import { z } from "zod";
import { publicKey } from "./centinela-pre-identity.js";

export const OWNER_PROOF_MS = 110_000;
export const OWNER_STATUS_MS = 10_000;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
export const port = z.int().min(1024).max(65535);
export const audienceOf = (value: number) => `https://127.0.0.1:${port.parse(value)}`;

const target = z.strictObject({
  grantDigest: digest,
  nonce: digest,
  audience: z.string().regex(/^https:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/),
});
const signed = { issuedAt: z.int(), expiresAt: z.int(), signature };
export const ownerProof = target.extend(signed);
export const ownerStatus = target.extend({ query: digest, ...signed });
export type OwnerProof = Readonly<z.infer<typeof ownerProof>>;
export type OwnerStatus = Readonly<z.infer<typeof ownerStatus>>;

// Separate domains keep a status from ever standing in for a personal decision.
function bytes(m: Omit<OwnerProof, "signature"> | Omit<OwnerStatus, "signature">) {
  const { grantDigest, nonce, audience, issuedAt, expiresAt } = m;
  const head =
    "query" in m
      ? ["mycellios-centinela-owner-status-v1", m.query]
      : ["mycellios-centinela-owner-confirmed-v1"];
  return Buffer.from(JSON.stringify([...head, grantDigest, nonce, audience, issuedAt, expiresAt]));
}

export function signOwner<T extends Omit<OwnerProof, "signature"> | Omit<OwnerStatus, "signature">>(
  key: KeyObject,
  message: T,
) {
  return { ...message, signature: sign(null, bytes(message), key).toString("base64") };
}

export function signedByOrigin(originKey: string, message: OwnerProof | OwnerStatus) {
  const raw = Buffer.from(message.signature, "base64");
  return (
    raw.toString("base64") === message.signature &&
    verify(null, bytes(message), publicKey(originKey), raw)
  );
}

export const publicPem = (key: KeyObject) =>
  createPublicKey(key).export({ type: "spki", format: "pem" }).toString();

// A malformed value keeps the feature closed instead of stopping the API.
export function ownerOriginKey(value: string | undefined): KeyObject | undefined {
  if (!value) return undefined;
  try {
    const key = createPrivateKey({
      key: Buffer.from(value, "base64"),
      format: "der",
      type: "pkcs8",
    });
    return key.asymmetricKeyType === "ed25519" ? key : undefined;
  } catch {
    return undefined;
  }
}
