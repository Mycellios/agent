// Private PRE account process only. Never register on the public API or forward cookies.
import type { Auth } from "@mycellios/auth";
import { type PreEnrollmentHost, preparePreEnrollment } from "./centinela-pre-issuer.js";

type AccountHost = Omit<PreEnrollmentHost, "consumeOwnerApproval"> & {
  auth: Pick<Auth["api"], "getSession">;
  // Independently provisioned personal account and private PRE browser origin.
  ownerId: string;
  origin: string;
};

function requireApproval(ok: unknown): asserts ok {
  if (!ok) throw new Error("PRE owner approval denied");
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
        signal.throwIfAborted();
        const expected = JSON.stringify({ action: "centinela-pre-enroll", grantDigest: digest });
        requireApproval(
          headers.get("content-length") === String(expected.length) &&
            (await request.text()) === expected,
        );
        signal.throwIfAborted();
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
        return {
          action: "centinela-pre-enroll",
          userId: ownerId,
          grantDigest: digest,
          approvedAt: new Date(received).toISOString(),
        };
      },
    },
    proposal,
  );
}
