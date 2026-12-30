// Private PRE account process only. Never register on the public API or forward cookies.

import type { Auth } from "@mycellios/auth";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  type PreEnrollmentHost,
  preparePreEnrollment,
  previewPreEnrollment,
} from "./centinela-pre-issuer.js";
import { centinelaOwnerPage } from "./centinela-pre-page.js";

type AccountHost = Omit<PreEnrollmentHost, "consumeOwnerApproval"> & {
  auth: Pick<Auth["api"], "getSession">;
  // Independently provisioned personal account and private PRE browser origin.
  ownerId: string;
  origin: string;
};

function requireApproval(ok: unknown): asserts ok {
  if (!ok) throw new Error("PRE owner approval denied");
}

async function requireOwnerSession(
  auth: AccountHost["auth"],
  ownerId: string,
  cookie: string,
  received: number,
  signal: AbortSignal,
) {
  const session = await auth.getSession({
    headers: new Headers({ cookie }),
    query: { disableCookieCache: true, disableRefresh: true },
  });
  signal.throwIfAborted();
  requireApproval(
    session?.user.id === ownerId &&
      session.user.emailVerified === true &&
      session.session.userId === ownerId &&
      session.session.createdAt.getTime() <= received &&
      Date.now() - session.session.createdAt.getTime() < 120000 &&
      session.session.expiresAt.getTime() > Date.now(),
  );
  return session.session;
}

// Called internally by the trusted account process. This does not mount a route.
export async function previewOwnerEnrollment(
  host: Omit<AccountHost, "ledger">,
  proposal: unknown,
  request: Request,
) {
  const received = Date.now();
  const origin = new URL(host.origin);
  const cookie = request.headers.get("cookie");
  requireApproval(
    origin.origin === host.origin &&
      origin.protocol === "https:" &&
      origin.hostname === "127.0.0.1" &&
      Number(origin.port) >= 1024 &&
      request.url === `${host.origin}/private/centinela-pre/preview` &&
      request.method === "GET" &&
      request.headers.get("sec-fetch-site") === "same-origin" &&
      !request.headers.has("authorization") &&
      !request.headers.has("x-mycellios-demo-event") &&
      cookie &&
      host.ownerId,
  );
  const stop = AbortSignal.any([host.stop, request.signal, AbortSignal.timeout(10000)]);
  stop.throwIfAborted();
  const session = await requireOwnerSession(host.auth, host.ownerId, cookie, received, stop);
  const preview = await previewPreEnrollment({ ...host, stop }, proposal);
  stop.throwIfAborted();
  requireApproval(
    preview.grant.userId === host.ownerId &&
      session.expiresAt.getTime() > Date.now() &&
      Date.now() - session.createdAt.getTime() < 120000,
  );
  return preview;
}

// The browser confirms only the digest displayed by the trusted account service.
// Neither the proposed record nor the key pins are read from this request.
export async function approvePreEnrollment(host: AccountHost, proposal: unknown, request: Request) {
  const { auth, ownerId, origin } = host;
  const { headers } = request;
  const url = new URL(origin);
  const received = Date.now();
  const cookie = headers.get("cookie");
  requireApproval(
    url.protocol === "https:" &&
      url.origin === origin &&
      request.url === `${origin}/private/centinela-pre/enroll` &&
      request.method === "POST" &&
      headers.get("origin") === origin &&
      headers.get("sec-fetch-site") === "same-origin" &&
      headers.get("content-type") === "application/json" &&
      !headers.has("authorization") &&
      !headers.has("x-mycellios-demo-event") &&
      cookie &&
      ownerId,
  );
  const stop = AbortSignal.any([host.stop, request.signal]);
  return preparePreEnrollment(
    {
      ...host,
      stop,
      async consumeOwnerApproval(digest, signal) {
        // The registry lookup may have outlived the owner's session.
        signal.throwIfAborted();
        await requireOwnerSession(auth, ownerId, cookie, received, signal);
        return {
          action: "centinela-pre-enroll",
          userId: ownerId,
          grantDigest: digest,
          approvedAt: new Date(received).toISOString(),
        };
      },
    },
    proposal,
    async (proposedOwner, digest, signal) => {
      signal.throwIfAborted();
      const expected = JSON.stringify({ action: "centinela-pre-enroll", grantDigest: digest });
      requireApproval(
        proposedOwner === ownerId &&
          headers.get("content-length") === String(expected.length) &&
          (await request.text()) === expected,
      );
      signal.throwIfAborted();
      await requireOwnerSession(auth, ownerId, cookie, received, signal);
    },
  );
}

type PrivateAccounts = Omit<AccountHost, "auth"> & {
  auth: Pick<Auth, "$context" | "api">;
  retain(record: { data: string; digest: string }, signal: AbortSignal): Promise<void>;
};

// Return an isolated router, never a listening server. Only the PRE account process
// can retain the approved candidate; publication is a separate administrator action.
export async function privatePreApprovalRouter(accounts: PrivateAccounts, proposal: unknown) {
  const { auth, origin, retain, ...config } = accounts;
  config.stop.throwIfAborted();
  const base = new URL(origin);
  requireApproval(
    base.origin === origin &&
      base.protocol === "https:" &&
      base.hostname === "127.0.0.1" &&
      Number(base.port) >= 1024,
  );
  const context = await auth.$context;
  const checkOrigin = () =>
    requireApproval(context.baseURL === `${origin}/api/auth` && context.isTrustedOrigin(origin));
  checkOrigin();
  config.stop.throwIfAborted();
  const record = structuredClone(proposal);
  const host = { ...config, origin, auth: auth.api };
  const app = new Hono();
  app.onError(() => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } }));
  app.get("/private/centinela-pre/confirmar", async (c) => {
    checkOrigin();
    const received = Date.now();
    const request = c.req.raw;
    const { headers } = request;
    const cookie = headers.get("cookie");
    const site = headers.get("sec-fetch-site");
    requireApproval(
      request.method === "GET" &&
        request.url === `${origin}/private/centinela-pre/confirmar` &&
        (site === "same-origin" || site === "none") &&
        headers.get("sec-fetch-mode") === "navigate" &&
        headers.get("sec-fetch-dest") === "document" &&
        !headers.has("authorization") &&
        !headers.has("x-mycellios-demo-event") &&
        cookie,
    );
    const stop = AbortSignal.any([config.stop, request.signal, AbortSignal.timeout(10000)]);
    stop.throwIfAborted();
    const session = await requireOwnerSession(auth.api, config.ownerId, cookie, received, stop);
    stop.throwIfAborted();
    checkOrigin();
    return centinelaOwnerPage(
      Math.min(session.createdAt.getTime() + 120000, session.expiresAt.getTime()),
    );
  });
  app.get("/private/centinela-pre/preview", async (c) => {
    checkOrigin();
    const request = c.req.raw;
    const preview = await previewOwnerEnrollment(host, record, request);
    config.stop.throwIfAborted();
    request.signal.throwIfAborted();
    checkOrigin();
    return c.json(preview, 200, {
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
  });
  app.post(
    "/private/centinela-pre/enroll",
    bodyLimit({ maxSize: 256, onError: () => new Response(null, { status: 413 }) }),
    async (c) => {
      checkOrigin();
      const request = c.req.raw;
      requireApproval(
        !request.headers.has("transfer-encoding") && !request.headers.has("content-encoding"),
      );
      const approved = await approvePreEnrollment(host, record, request);
      const signal = AbortSignal.any([config.stop, request.signal]);
      signal.throwIfAborted();
      checkOrigin();
      await retain(approved, signal);
      signal.throwIfAborted();
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    },
  );
  return app;
}
