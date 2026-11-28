import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * Viewer-bound document addresses for apps that are not public
 * (specs/hosted-web-platform/spec.md, Sharing and roles). The sandboxed frame never carries a
 * session: its URL names one app revision and one viewer, signed by the server and short-lived,
 * and the document route checks that viewer's access again on every file. The token grants
 * nothing beyond the files of that app that the viewer could already open.
 */
export const HOSTED_WEB_VIEW_TTL_MS = 30 * 60 * 1000;

export type HostedWebViewClaim = {
  siteId: string;
  revisionId: string;
  userId: string;
  spaceId: string;
  expiresAt: number;
};

/** One key per purpose, so a view signature and a person id never share key material. */
const key = (secret: string, purpose: string) =>
  Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.from("mycellios"), `mycellios/${purpose}`, 32));

/**
 * The secret behind person ids. Apps store these ids, so they must outlive every credential
 * rotation: derived (HKDF, own purpose label) from ENCRYPTION_KEY, which a deployment can never
 * change without losing its encrypted content, never from SCREEN_PROXY_SECRET. View addresses
 * keep SCREEN_PROXY_SECRET: rotating it only ends open 30-minute addresses, which the frame
 * renews.
 */
export function hostedWebPersonKey(encryptionKey: string): string {
  return key(encryptionKey, "hosted-web-person-secret/v1").toString("hex");
}
const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

export function signHostedWebView(secret: string, claim: HostedWebViewClaim): string {
  const body = base64url(
    JSON.stringify([claim.siteId, claim.revisionId, claim.userId, claim.spaceId, claim.expiresAt]),
  );
  const mac = createHmac("sha256", key(secret, "hosted-web-view:v1")).update(body).digest();
  return `${body}.${base64url(mac)}`;
}

export function readHostedWebView(
  secret: string,
  token: string,
  now = Date.now(),
): HostedWebViewClaim | null {
  if (token.length > 1024) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", key(secret, "hosted-web-view:v1")).update(body).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 5) return null;
    const [siteId, revisionId, userId, spaceId, expiresAt] = value;
    if (
      typeof siteId !== "string" ||
      typeof revisionId !== "string" ||
      typeof userId !== "string" ||
      typeof spaceId !== "string" ||
      typeof expiresAt !== "number" ||
      expiresAt <= now
    )
      return null;
    return { siteId, revisionId, userId, spaceId, expiresAt };
  } catch {
    return null;
  }
}

/**
 * The opaque id an app sees for one person (`user.id()`): stable per (app, person), never the
 * account id, and different in every app so two apps cannot join their viewers.
 */
export function hostedWebPersonId(secret: string, siteId: string, userId: string): string {
  return createHmac("sha256", key(secret, "hosted-web-person:v1"))
    .update(`${siteId}\u0000${userId}`)
    .digest("hex")
    .slice(0, 32);
}
