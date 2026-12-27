// Offline wiring only. No environment fallbacks, secret lookup, listener or session.
import type { createAuth } from "@mycellios/auth";
import { z } from "zod";
import { publicKey } from "./centinela-pre-identity.js";
import { checkPreOwner, type PreEnrollmentHost } from "./centinela-pre-issuer.js";

const ref = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const resources = z.strictObject({
  database: ref,
  sessions: ref,
  cookieScope: ref,
  signingSecret: ref,
});

const inventory = z.strictObject({
  environment: z.literal("PRE"),
  deployment: ref,
  port: z.int().min(1024).max(65535),
  ownerId: ref,
  spaceId: ref,
  dedicated: resources,
  sharedOrLive: z.array(ref).min(1),
});

// The trusted operator resolves canonical resource IDs from the authenticated
// inventory. Names, aliases and browser input cannot establish isolation.
export async function preAccountConfig(
  host: Pick<PreEnrollmentHost, "prisma" | "issuerKey" | "reviewerKey" | "stop">,
  metadata: unknown,
  proposal: unknown,
) {
  host.stop.throwIfAborted();
  const cfg = inventory.parse(metadata);
  const denied = new Set(cfg.sharedOrLive);
  if ([cfg.deployment, ...Object.values(cfg.dedicated)].some((id) => denied.has(id))) {
    throw Error("Shared PRE account resource");
  }
  const grant = await checkPreOwner(host.prisma, proposal);
  host.stop.throwIfAborted();
  publicKey(grant.issuerKey);
  publicKey(grant.reviewerKey);
  const now = Date.now();
  if (
    grant.userId !== cfg.ownerId ||
    grant.spaceId !== cfg.spaceId ||
    grant.issuerKey !== host.issuerKey ||
    grant.reviewerKey !== host.reviewerKey ||
    grant.issuerKey === grant.reviewerKey ||
    Date.parse(grant.botCreatedAt) > Date.parse(grant.notBefore) ||
    Date.parse(grant.notBefore) > now ||
    now >= Date.parse(grant.expiresAt)
  ) {
    throw Error("PRE identity mismatch");
  }
  const origin = `https://127.0.0.1:${cfg.port}`;
  const options = {
    baseURL: origin,
    webOrigin: origin,
    signupsEnabled: "false",
    signupAllowlist: "",
    extraOrigins: [],
    devPairing: false,
    rateLimit: true,
  } satisfies Omit<Parameters<typeof createAuth>[1], "secret">;
  return {
    deployment: cfg.deployment,
    dedicated: cfg.dedicated,
    origin,
    ownerId: cfg.ownerId,
    options,
  };
}
