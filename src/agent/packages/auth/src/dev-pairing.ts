import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { isMessagingEmail } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import type { AuthContext, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { isCurrentOidcAccount } from "./oidc.js";

const AUTH_ORIGIN = "https://www.mycellios.com";
const AUTH_BASE = `${AUTH_ORIGIN}/agent/api/auth`;
const PATH = "/dev-pair";
const REQUEST_PREFIX = "dev-pair:request:";
const DEVICE_PREFIX = "dev-pair:device:";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const DEV_PAIR_TTL_SECONDS = 300;

const userCodeSchema = z.strictObject({
  userCode: z
    .string()
    .length(8)
    .regex(/^[A-Z0-9]+$/u),
});
const deviceCodeSchema = z.strictObject({
  deviceCode: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/u),
});

export const isDevPairPath = (path: string) => path.startsWith(`${PATH}/`);
export const devPairSessionProof = (sessionId: string) => `dev-pair:oidc-fresh:${sessionId}`;

export function devPairingConfig(env: {
  devPairing?: boolean;
  rateLimit?: boolean;
  baseURL: string;
  webOrigin: string;
  oidc?: { issuer: string };
  qaAccount?: { email: string };
}) {
  const web = env.webOrigin.replace(/\/$/u, "");
  if (
    env.devPairing !== true ||
    env.rateLimit === false ||
    env.baseURL.replace(/\/$/u, "") !== AUTH_BASE ||
    (web !== AUTH_ORIGIN && web !== `${AUTH_ORIGIN}/agent`) ||
    !env.oidc?.issuer.startsWith("https://")
  ) {
    return undefined;
  }
  return { issuer: env.oidc.issuer, qaEmail: env.qaAccount?.email };
}

type PairingConfig = NonNullable<ReturnType<typeof devPairingConfig>>;

function userCodeId(secret: string, code: string) {
  return REQUEST_PREFIX + createHmac("sha256", secret).update(code).digest("hex");
}

function deviceIdentifier(code: string) {
  return DEVICE_PREFIX + createHash("sha256").update(code).digest("hex");
}

function requireDeviceRequest(request: Request) {
  const headers = request.headers;
  if (
    headers.has("origin") ||
    headers.has("sec-fetch-site") ||
    headers.has("cookie") ||
    headers.has("authorization")
  ) {
    throw new APIError("FORBIDDEN");
  }
}

export function devPairing(prisma: PrismaClient, config: PairingConfig): BetterAuthPlugin {
  const eligible = async (
    context: AuthContext,
    user: { id: string; email: string; emailVerified: boolean },
  ) => {
    if (
      !user.emailVerified ||
      isMessagingEmail(user.email) ||
      user.email.toLowerCase() === config.qaEmail?.toLowerCase()
    ) {
      return false;
    }
    const accounts = await context.internalAdapter.findAccounts(user.id);
    for (const account of accounts) {
      if (await isCurrentOidcAccount(account, config.issuer, context.secretConfig)) return true;
    }
    return false;
  };

  const decision = (action: "approve" | "deny") =>
    createAuthEndpoint(
      `${PATH}/${action}`,
      { method: "POST", requireRequest: true, body: userCodeSchema },
      async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        if (
          ctx.request.headers.get("origin") !== AUTH_ORIGIN ||
          ctx.request.headers.has("authorization")
        ) {
          throw new APIError("FORBIDDEN");
        }

        // Read the signed browser cookie directly. This endpoint must never refresh it.
        const token = await ctx.getSignedCookie(
          ctx.context.authCookies.sessionToken.name,
          ctx.context.secret,
        );
        const current = token ? await ctx.context.internalAdapter.findSession(token) : null;
        if (!current || current.session.expiresAt.getTime() <= Date.now()) {
          throw new APIError("UNAUTHORIZED");
        }
        if (!(await eligible(ctx.context, current.user))) throw new APIError("FORBIDDEN");
        const proof = await ctx.context.internalAdapter.findVerificationValue(
          devPairSessionProof(current.session.id),
        );
        if (proof?.value !== current.user.id || proof.expiresAt.getTime() <= Date.now()) {
          throw new APIError("FORBIDDEN", { code: "REAUTHENTICATION_REQUIRED" });
        }

        // The verification primary key prevents collisions between live user codes.
        // Both decisions compare the pending value in the write, so only one wins.
        const id = userCodeId(ctx.context.secret, ctx.body.userCode);
        const result = await prisma.verification.updateMany({
          where: { id, value: "pending", expiresAt: { gt: new Date() } },
          data: { value: action === "approve" ? `approved:${current.session.id}` : "denied" },
        });
        if (result.count !== 1) throw new APIError("NOT_FOUND");
        return ctx.json({ ok: true });
      },
    );

  return {
    id: "mycellios-dev-pair",
    rateLimit: [
      { pathMatcher: (path) => path === `${PATH}/start`, window: 300, max: 8 },
      { pathMatcher: (path) => path === `${PATH}/poll`, window: 60, max: 30 },
      {
        pathMatcher: (path) => path === `${PATH}/approve` || path === `${PATH}/deny`,
        window: 300,
        max: 5,
      },
    ],
    endpoints: {
      devPairStatus: createAuthEndpoint(`${PATH}/status`, { method: "GET" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        return ctx.json({ enabled: true });
      }),
      devPairStart: createAuthEndpoint(
        `${PATH}/start`,
        { method: "POST", requireRequest: true, body: z.strictObject({}) },
        async (ctx) => {
          ctx.setHeader("cache-control", "no-store");
          requireDeviceRequest(ctx.request);

          await prisma.verification.deleteMany({
            where: { identifier: { startsWith: DEVICE_PREFIX }, expiresAt: { lte: new Date() } },
          });

          const deviceCode = randomBytes(32).toString("base64url");
          const identifier = deviceIdentifier(deviceCode);
          for (let attempt = 0; attempt < 3; attempt++) {
            const userCode = Array.from(
              { length: 8 },
              () => ALPHABET[randomInt(ALPHABET.length)],
            ).join("");
            try {
              await prisma.verification.create({
                data: {
                  id: userCodeId(ctx.context.secret, userCode),
                  identifier,
                  value: "pending",
                  expiresAt: new Date(Date.now() + DEV_PAIR_TTL_SECONDS * 1000),
                },
              });
              return ctx.json({ deviceCode, userCode, expiresIn: DEV_PAIR_TTL_SECONDS });
            } catch (error) {
              if (
                !(typeof error === "object" && error && "code" in error && error.code === "P2002")
              )
                throw error;
            }
          }
          throw new APIError("SERVICE_UNAVAILABLE");
        },
      ),
      devPairApprove: decision("approve"),
      devPairDeny: decision("deny"),
      devPairPoll: createAuthEndpoint(
        `${PATH}/poll`,
        { method: "POST", requireRequest: true, body: deviceCodeSchema },
        async (ctx) => {
          ctx.setHeader("cache-control", "no-store");
          requireDeviceRequest(ctx.request);

          const identifier = deviceIdentifier(ctx.body.deviceCode);
          const record = await prisma.verification.findFirst({ where: { identifier } });
          if (!record || record.expiresAt.getTime() <= Date.now())
            return ctx.json({ status: "expired" });
          if (record.value === "pending" || record.value === "denied")
            return ctx.json({ status: record.value });
          if (!record.value.startsWith("approved:")) return ctx.json({ status: "expired" });

          // A single conditional deletion consumes the approval across all API processes.
          const result = await prisma.verification.deleteMany({
            where: {
              id: record.id,
              identifier,
              value: record.value,
              expiresAt: { gt: new Date() },
            },
          });
          if (result.count !== 1) return ctx.json({ status: "expired" });

          const source = await prisma.session.findFirst({
            where: { id: record.value.slice("approved:".length), expiresAt: { gt: new Date() } },
            select: { user: true },
          });
          if (!source || !(await eligible(ctx.context, source.user)))
            return ctx.json({ status: "denied" });

          try {
            const session = await ctx.context.internalAdapter.createSession(source.user.id);
            if (!session) throw new APIError("SERVICE_UNAVAILABLE");
            await setSessionCookie(ctx, { session, user: source.user });
          } catch {
            // Session persistence errors can carry query parameters from an adapter.
            throw new APIError("SERVICE_UNAVAILABLE");
          }
          return ctx.json({ status: "approved" });
        },
      ),
    },
  };
}
