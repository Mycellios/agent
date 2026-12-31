// Mycellios confirms its own signed-in owner and hands PRE a short signed proof.
// Off unless the operator provisions a dedicated key. Never sends account data.
import type { KeyObject } from "node:crypto";
import type { Auth } from "@mycellios/auth";
import type { PrismaClient } from "@mycellios/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  checkPreOwner,
  currentEnrollment,
  type Enrollment,
  grantDigestOf,
} from "./centinela-enrollment.js";
import {
  audienceOf,
  OWNER_PROOF_MS,
  OWNER_STATUS_MS,
  ownerProof,
  port,
  publicPem,
  signedByOrigin,
  signOwner,
} from "./centinela-owner-proof.js";
import { centinelaOriginPage } from "./centinela-pre-page.js";

export const OWNER_ORIGIN_PATH = "/api/private/centinela-owner";
// Time to sign in again, open the link and read the proposal.
const FRESH_SESSION_MS = 300_000;
const MAX_GRANT_MS = 86_400_000;

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const opening = z.strictObject({ proposal: z.unknown(), nonce: digest, port });
const decision = opening.extend({
  action: z.literal("centinela-pre-enroll"),
  grantDigest: digest,
});
const statusQuery = z.strictObject({ proposal: z.unknown(), proof: ownerProof, query: digest });

export type OwnerOriginHost = {
  prisma: Pick<PrismaClient, "bot">;
  auth: Pick<Auth["api"], "getSession">;
  webOrigin: string;
  key: KeyObject;
};

function allow(ok: unknown): asserts ok {
  if (!ok) throw new Error("Owner confirmation denied");
}

export function centinelaOwnerOrigin(host: OwnerOriginHost): Hono {
  const { prisma, auth, key } = host;
  const origin = new URL(host.webOrigin).origin;
  const originKey = publicPem(key);
  const app = new Hono();
  app.onError(() => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } }));

  // End of the window in which this session may decide, or 0 without a usable session.
  async function sessionOf(request: Request) {
    const { headers } = request;
    const cookie = headers.get("cookie");
    if (!cookie || headers.has("authorization") || headers.has("x-mycellios-demo-event")) {
      return { userId: "", end: 0 };
    }
    const found = await auth.getSession({
      headers: new Headers({ cookie }),
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (
      found?.user.emailVerified !== true ||
      found.session.userId !== found.user.id ||
      found.session.createdAt.getTime() > Date.now()
    ) {
      return { userId: "", end: 0 };
    }
    const end = Math.min(
      found.session.createdAt.getTime() + FRESH_SESSION_MS,
      found.session.expiresAt.getTime(),
    );
    return { userId: found.user.id, end: end > Date.now() ? end : 0 };
  }

  async function requireOwner(request: Request, grant: Enrollment) {
    const session = await sessionOf(request);
    allow(session.end > Date.now() && session.userId === grant.userId);
  }

  function requirePagePost(request: Request) {
    const { headers } = request;
    allow(
      headers.get("origin") === origin &&
        headers.get("sec-fetch-site") === "same-origin" &&
        headers.get("content-type") === "application/json" &&
        !headers.has("content-encoding"),
    );
  }

  function proposed(proposal: unknown) {
    const grant = currentEnrollment(proposal);
    allow(Date.parse(grant.expiresAt) - Date.now() <= MAX_GRANT_MS);
    return { grant, grantDigest: grantDigestOf(grant) };
  }

  const limit = bodyLimit({
    maxSize: 4096,
    onError: () => new Response(null, { status: 413, headers: { "Cache-Control": "no-store" } }),
  });

  app.get(`${OWNER_ORIGIN_PATH}/confirmar`, async (c) => {
    const { headers } = c.req.raw;
    allow(
      headers.get("sec-fetch-mode") === "navigate" && headers.get("sec-fetch-dest") === "document",
    );
    // The proposal stays in the fragment, so this request never carries it.
    return centinelaOriginPage((await sessionOf(c.req.raw)).end);
  });

  app.post(`${OWNER_ORIGIN_PATH}/preview`, limit, async (c) => {
    requirePagePost(c.req.raw);
    const { grant, grantDigest } = proposed(opening.parse(await c.req.json()).proposal);
    await requireOwner(c.req.raw, grant);
    await checkPreOwner(prisma, grant);
    return c.json({ grant, grantDigest }, 200, { "Cache-Control": "private, no-store" });
  });

  app.post(`${OWNER_ORIGIN_PATH}/confirm`, limit, async (c) => {
    requirePagePost(c.req.raw);
    const input = decision.parse(await c.req.json());
    const { grant, grantDigest } = proposed(input.proposal);
    allow(input.grantDigest === grantDigest);
    await requireOwner(c.req.raw, grant);
    await checkPreOwner(prisma, grant);
    // The registry lookup may have outlived the session.
    await requireOwner(c.req.raw, grant);
    const issuedAt = Date.now();
    const proof = signOwner(key, {
      grantDigest,
      nonce: input.nonce,
      audience: audienceOf(input.port),
      issuedAt,
      expiresAt: Math.min(issuedAt + OWNER_PROOF_MS, Date.parse(grant.expiresAt)),
    });
    return c.json(proof, 200, { "Cache-Control": "private, no-store" });
  });

  // Called by PRE without cookies. Only a proof signed here opens it, and it answers
  // nothing except that the same proposal still has the same owner right now.
  app.post(`${OWNER_ORIGIN_PATH}/status`, limit, async (c) => {
    const { headers } = c.req.raw;
    allow(!headers.has("cookie") && !headers.has("authorization") && !headers.has("origin"));
    const { proposal, proof, query } = statusQuery.parse(await c.req.json());
    const { grant, grantDigest } = proposed(proposal);
    allow(
      signedByOrigin(originKey, proof) &&
        proof.grantDigest === grantDigest &&
        proof.issuedAt <= Date.now(),
    );
    await checkPreOwner(prisma, grant);
    const issuedAt = Date.now();
    const expiresAt = Math.min(issuedAt + OWNER_STATUS_MS, Date.parse(grant.expiresAt));
    allow(issuedAt < expiresAt);
    const { nonce, audience } = proof;
    return c.json(
      signOwner(key, { query, grantDigest, nonce, audience, issuedAt, expiresAt }),
      200,
      { "Cache-Control": "no-store" },
    );
  });
  return app;
}
