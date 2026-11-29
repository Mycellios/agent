import { randomUUID } from "node:crypto";
import type { Actor } from "@mycellios/contracts";
import { getLogger } from "@mycellios/logging";
import type { Context, Hono } from "hono";
import {
  DIRECT_CHANNEL_VERSION,
  DIRECT_TICKET_TTL_MS,
  type DirectTicketClaims,
  parseDirectClientSignal,
  parseDirectPcDevice,
  parseDirectPcRegistration,
  parseDirectPcSignal,
  parseDirectPoll,
  parseDirectTicketRequest,
} from "../../../../contracts/direct-device-channel.js";
import {
  signDirectTicket,
  verifyDirectTicket,
} from "../../../packages/contracts/src/direct-channel/crypto.js";
import {
  type DirectChannelEnv,
  DirectSignalError,
  DirectSignalingHub,
} from "./direct-channel-signaling.js";
import { readBoundedBody } from "./http-body.js";

const BODY_MAX_BYTES = 24_000;
const CLIENT_WAIT_MS = 20_000;
const PC_WAIT_MS = 25_000;

type Session = { actor: Actor; sessionId: string };

/**
 * Direct device channel (specs/direct-device-channel/spec.md): tickets and signaling only.
 * Browser routes need the signed-in owner, a same-site request and the `x-mycellios-direct`
 * header (no form can send it). PC routes need the native Desktop session, as the Desktop
 * relay does. Logs carry codes only: never SDP, candidates (they hold addresses) or tickets.
 */
export function mountDirectChannel(
  app: Hono,
  deps: DirectChannelEnv & {
    authenticate(request: Request): Promise<Session | null>;
    /** CSRF gate for cookie-authenticated browser writes (isSameSiteRpcRequest). */
    sameSite(request: Request): boolean;
    now?: () => number;
  },
) {
  const now = deps.now ?? Date.now;
  const hub = new DirectSignalingHub(now);
  const unavailable = (c: Context) =>
    c.json({ enabled: false, code: "direct_channel_unavailable" }, 404);
  const refuse = (c: Context, error: unknown, action: string) => {
    if (error instanceof DirectSignalError) {
      getLogger().info("direct.signal.refused", {
        "direct.action": action,
        "direct.code": error.code,
      });
      return c.json({ error: error.code, code: error.code }, error.status);
    }
    getLogger().info("direct.signal.refused", {
      "direct.action": action,
      "direct.code": "bad_request",
    });
    return c.json({ error: "bad_request", code: "bad_request" }, 400);
  };
  const keys = async () => {
    const key = await deps.signingKey();
    return key ? new Map([[key.kid, key.publicId]]) : new Map<string, string>();
  };

  /** A browser session and its ticket for the session it names. */
  const browser = async (c: Context) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return null;
    if (c.req.header("x-mycellios-direct") !== "1" || !deps.sameSite(c.req.raw))
      return "forbidden" as const;
    return (await deps.authenticate(c.req.raw)) ?? ("unauthorized" as const);
  };
  const browserGate = async (c: Context) => {
    const session = await browser(c);
    if (session === null) return { response: unavailable(c) };
    if (session === "forbidden") return { response: c.json({ error: "forbidden" }, 403) };
    if (session === "unauthorized") return { response: c.json({ error: "Sign in again" }, 401) };
    return { session };
  };
  const ticketClaims = async (
    ticket: string,
    userId: string,
  ): Promise<DirectTicketClaims | null> => {
    const verified = await verifyDirectTicket(ticket, await keys(), now());
    return "claims" in verified && verified.claims.sub === userId ? verified.claims : null;
  };

  app.get("/api/direct-channel/config", async (c) => {
    const gate = await browserGate(c);
    if (gate.response) return gate.response;
    if (!(await deps.signingKey())) return unavailable(c);
    return c.json({
      enabled: true,
      version: DIRECT_CHANNEL_VERSION,
      pcs: hub.onlinePcs(gate.session.actor.userId).map(({ pcId, caps }) => ({ pcId, caps })),
    });
  });

  app.post("/api/direct-channel/:action", async (c) => {
    const action = c.req.param("action");
    if (action !== "ticket" && action !== "signal" && action !== "poll")
      return c.json({ error: "Unavailable" }, 404);
    const gate = await browserGate(c);
    if (gate.response) return gate.response;
    const { actor } = gate.session;
    const key = await deps.signingKey();
    if (!key) return unavailable(c);
    const body = await readBoundedBody(c.req.raw, BODY_MAX_BYTES);
    if (body === null) return c.json({ error: "Too large" }, 413);
    try {
      const input: unknown = JSON.parse(body);
      if (action === "ticket") {
        const request = parseDirectTicketRequest(input);
        const pc = hub.choosePc(actor.userId, request.pcId);
        const issuedAt = now();
        const claims: DirectTicketClaims = {
          v: 1,
          kid: key.kid,
          jti: randomUUID(),
          sub: actor.userId,
          spc: actor.spaceId,
          dev: request.deviceId,
          pc: pc.pcId,
          pck: pc.publicKey,
          ck: request.clientKey,
          role: request.role,
          iat: issuedAt,
          exp: issuedAt + DIRECT_TICKET_TTL_MS,
        };
        if (!request.reauth) hub.openSession(claims);
        return c.json({
          ticket: await signDirectTicket(claims, key.privateKey),
          session: claims.jti,
          pcId: pc.pcId,
          pcKey: pc.publicKey,
          expiresAt: claims.exp,
          iceServers: deps.iceServers(actor.userId, issuedAt),
        });
      }
      if (action === "signal") {
        const signal = parseDirectClientSignal(input);
        const claims = await ticketClaims(signal.ticket, actor.userId);
        if (!claims) return c.json({ error: "bad_ticket", code: "bad_ticket" }, 403);
        hub.clientSignal(
          actor.userId,
          claims.jti,
          signal.payload === undefined
            ? { kind: signal.kind }
            : { kind: signal.kind, payload: signal.payload },
        );
        return c.json({ ok: true });
      }
      const value = input && typeof input === "object" ? (input as { ticket?: unknown }) : {};
      const claims =
        typeof value.ticket === "string" ? await ticketClaims(value.ticket, actor.userId) : null;
      if (!claims) return c.json({ error: "bad_ticket", code: "bad_ticket" }, 403);
      const wait = parseDirectPoll(input).wait;
      return c.json({
        signals: await hub.clientPoll(
          actor.userId,
          claims.jti,
          c.req.raw.signal,
          wait ? CLIENT_WAIT_MS : 0,
        ),
      });
    } catch (error) {
      return refuse(c, error, action);
    }
  });

  app.post("/api/direct-channel/pc/:action", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return unavailable(c);
    // Native main is the only caller, as for the Desktop relay: no browser origin.
    if (c.req.header("origin") || c.req.header("x-mycellios-desktop") !== "1")
      return c.json({ error: "Native client required" }, 403);
    const session = await deps.authenticate(c.req.raw);
    if (!session) return c.json({ error: "Sign in again" }, 401);
    const key = await deps.signingKey();
    if (!key) return unavailable(c);
    const owner = {
      userId: session.actor.userId,
      spaceId: session.actor.spaceId,
      sessionId: session.sessionId,
    };
    const action = c.req.param("action");
    const body = await readBoundedBody(c.req.raw, BODY_MAX_BYTES);
    if (body === null) return c.json({ error: "Too large" }, 413);
    try {
      const input: unknown = JSON.parse(body);
      switch (action) {
        case "register": {
          const registration = parseDirectPcRegistration(input);
          hub.registerPc(owner, registration);
          return c.json({
            version: DIRECT_CHANNEL_VERSION,
            accountId: owner.userId,
            ticketKeys: [{ kid: key.kid, publicKey: key.publicId }],
            iceServers: deps.iceServers(owner.userId, now()),
          });
        }
        case "poll": {
          const poll = parseDirectPcDevice(input);
          return c.json({
            signals: await hub.pcPoll(
              owner,
              poll.deviceId,
              c.req.raw.signal,
              poll.wait ? PC_WAIT_MS : 0,
            ),
          });
        }
        case "signal": {
          const signal = parseDirectPcSignal(input);
          hub.pcSignal(
            owner,
            signal.deviceId,
            signal.session,
            signal.payload === undefined
              ? { kind: signal.kind }
              : { kind: signal.kind, payload: signal.payload },
          );
          return c.json({ ok: true });
        }
        case "leave": {
          hub.leavePc(owner, parseDirectPcDevice(input).deviceId);
          return c.json({ ok: true });
        }
        default:
          return c.json({ error: "Unavailable" }, 404);
      }
    } catch (error) {
      return refuse(c, error, `pc.${action}`);
    }
  });

  return Object.assign(() => hub.close(), { hub });
}
