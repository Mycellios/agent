// Private PRE process only. Accepts one owner decision signed by Mycellios.
// PRE holds no account, session or profile of the owner.
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { currentEnrollment, type Enrollment, grantDigestOf } from "./centinela-enrollment.js";
import {
  audienceOf,
  OWNER_PROOF_MS,
  OWNER_STATUS_MS,
  type OwnerProof,
  ownerProof,
  ownerStatus,
  signedByOrigin,
} from "./centinela-owner-proof.js";
import { publicKey } from "./centinela-pre-identity.js";
import {
  type OfficialOwner,
  ownerTarget,
  type PreEnrollmentHost,
  preparePreEnrollment,
} from "./centinela-pre-issuer.js";
import { centinelaReturnPage } from "./centinela-pre-page.js";

type OriginPins = Readonly<{
  // Independently provisioned by the PRE administrator, never read from a browser.
  officialUrl: string;
  originKey: string;
  fetch?: typeof fetch;
}>;

function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new Error("PRE owner proof denied");
}

function originUrl(value: string, path: string) {
  const url = new URL(value);
  requireProof(
    url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
  );
  return `${url.href.replace(/\/$/, "")}/api/private/centinela-owner/${path}`;
}

async function smallJson(response: Response) {
  requireProof(
    response.status === 200 &&
      response.headers.get("content-type")?.split(";")[0]?.trim() === "application/json" &&
      response.body,
  );
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    requireProof(size <= 2048);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

// Fresh ownership for every protected operation. No cache, retry or local fallback.
// The accepted proof only identifies the confirmed proposal here, so it outlives its
// decision window. Mycellios still refuses once the proposal or the ownership ends.
export function officialOwner(pins: OriginPins, accepted: OwnerProof): OfficialOwner {
  const proof = ownerProof.parse(accepted);
  const { originKey } = pins;
  const send = pins.fetch ?? fetch;
  const url = originUrl(pins.officialUrl, "status");
  requireProof(signedByOrigin(originKey, proof));
  return {
    grantDigest: proof.grantDigest,
    async check(grant: Enrollment, signal: AbortSignal) {
      requireProof(grantDigestOf(grant) === proof.grantDigest);
      const query = randomBytes(32).toString("hex");
      const start = Date.now();
      const response = await send(url, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposal: grant, proof, query }),
      });
      const status = ownerStatus.parse(await smallJson(response));
      signal.throwIfAborted();
      const now = Date.now();
      requireProof(
        signedByOrigin(originKey, status) &&
          status.query === query &&
          status.grantDigest === proof.grantDigest &&
          status.nonce === proof.nonce &&
          status.audience === proof.audience &&
          // Both hosts keep synchronized clocks. Allow one second of drift.
          start - 1000 <= status.issuedAt &&
          status.issuedAt <= now + 1000 &&
          now < status.expiresAt &&
          status.expiresAt <= status.issuedAt + OWNER_STATUS_MS,
      );
    },
  };
}

type ProofHost = OriginPins &
  Pick<PreEnrollmentHost, "ledger" | "stop" | "issuerKey" | "reviewerKey"> & {
    port: number;
    retain(
      record: { data: string; digest: string; proof: OwnerProof },
      signal: AbortSignal,
    ): Promise<void>;
  };

// Returns the personal link and an isolated router, never a listener. Deliver the link
// to the owner through the administrator, not through the Mico or a public page.
export function privateOwnerProof(host: ProofHost, proposal: unknown) {
  const { ledger, stop, issuerKey, reviewerKey, port, officialUrl, originKey } = host;
  const retain = host.retain.bind(host);
  const send = host.fetch;
  const confirmUrl = originUrl(officialUrl, "confirmar");
  stop.throwIfAborted();
  publicKey(originKey);
  requireProof(originKey !== issuerKey && originKey !== reviewerKey);
  const grant = currentEnrollment(proposal);
  const grantDigest = grantDigestOf(grant);
  ownerTarget({ grantDigest, issuerKey, reviewerKey, stop }, grant);
  const audience = audienceOf(port);
  const nonce = randomBytes(32).toString("hex");
  const opening = Buffer.from(JSON.stringify({ proposal: grant, nonce, port })).toString(
    "base64url",
  );
  let used = false;

  function accept(input: unknown) {
    const proof = ownerProof.parse(input);
    const now = Date.now();
    requireProof(
      !used &&
        signedByOrigin(originKey, proof) &&
        proof.grantDigest === grantDigest &&
        proof.nonce === nonce &&
        proof.audience === audience &&
        proof.issuedAt <= now + 1000 &&
        now < proof.expiresAt &&
        proof.expiresAt <= proof.issuedAt + OWNER_PROOF_MS,
    );
    // Burn it before any asynchronous work, even if the outcome becomes uncertain.
    used = true;
    return proof;
  }

  const app = new Hono();
  app.onError(() => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } }));
  app.get("/private/centinela-pre/volver", (c) => {
    stop.throwIfAborted();
    const { headers, url } = c.req.raw;
    requireProof(
      url === `${audience}/private/centinela-pre/volver` &&
        headers.get("sec-fetch-mode") === "navigate" &&
        headers.get("sec-fetch-dest") === "document",
    );
    return centinelaReturnPage();
  });
  app.post(
    "/private/centinela-pre/proof",
    bodyLimit({ maxSize: 1024, onError: () => new Response(null, { status: 413 }) }),
    async (c) => {
      const request = c.req.raw;
      const { headers } = request;
      requireProof(
        request.url === `${audience}/private/centinela-pre/proof` &&
          headers.get("origin") === audience &&
          headers.get("sec-fetch-site") === "same-origin" &&
          headers.get("content-type") === "application/json" &&
          !headers.has("authorization") &&
          !headers.has("cookie") &&
          !headers.has("transfer-encoding") &&
          !headers.has("content-encoding"),
      );
      const signal = AbortSignal.any([stop, request.signal]);
      signal.throwIfAborted();
      const proof = accept(await request.json());
      const official = officialOwner(
        { officialUrl, originKey, ...(send ? { fetch: send } : {}) },
        proof,
      );
      const approved = await preparePreEnrollment(
        {
          ledger,
          stop: signal,
          issuerKey,
          reviewerKey,
          official,
          async consumeOwnerApproval(digest, active) {
            active.throwIfAborted();
            requireProof(digest === proof.grantDigest && Date.now() < proof.expiresAt);
            return {
              action: "centinela-pre-enroll",
              userId: grant.userId,
              grantDigest: digest,
              // A clock slightly ahead at the origin never postdates the decision here.
              approvedAt: new Date(Math.min(proof.issuedAt, Date.now())).toISOString(),
            };
          },
        },
        grant,
      );
      signal.throwIfAborted();
      await retain({ ...approved, proof }, signal);
      signal.throwIfAborted();
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    },
  );
  return { url: `${confirmUrl}#${opening}`, grantDigest, router: app };
}
