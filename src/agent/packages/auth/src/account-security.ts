import { randomBytes } from "node:crypto";
import type { TransactionalEmailProvider } from "@mycellios/adapter-kit";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  freshSessionMiddleware,
  sensitiveSessionMiddleware,
  sessionMiddleware,
} from "better-auth/api";
import { bearer } from "better-auth/plugins";
import { z } from "zod";
import { accountDeletionEmail, mycelliosDeletionRequestEmail } from "./email.js";
import { isCurrentOidcAccount } from "./oidc.js";

export const oidcProofKey = (sessionId: string) => `oidc-reauth-${sessionId}`;

export function accountSecurity(
  email: TransactionalEmailProvider | undefined,
  ssoName?: string,
  ssoIssuer?: string,
  passwordChangeEnabled = true,
  /** Where manual central-account deletion requests go. Unset keeps the route closed. */
  deletionRequest: {
    contact?: string;
    delivery?: TransactionalEmailProvider;
    onError?: (error: unknown) => void;
  } = {},
): BetterAuthPlugin {
  const privacyContact = z.email().safeParse(deletionRequest.contact?.trim()).data;
  return {
    id: "account-security",
    endpoints: {
      revokeOwnedSession: createAuthEndpoint(
        "/revoke-owned-session",
        { method: "POST", requireHeaders: true, use: [freshSessionMiddleware],
          body: z.object({ sessionId: z.string().min(1).max(160) }).strict() },
        async ctx => {
          // Session IDs are public metadata; bearer tokens never leave the server.
          const target = await ctx.context.adapter.findOne<{ token: string }>({
            model: "session", where: [
              { field: "id", value: ctx.body.sessionId },
              { field: "userId", value: ctx.context.session.user.id },
            ],
          });
          if (target) await ctx.context.internalAdapter.deleteSession(target.token);
          // Match the built-in endpoint's idempotent, non-enumerating response.
          return ctx.json({ status: true });
        },
      ),
      accountSecurity: createAuthEndpoint(
        "/account-security",
        { method: "GET", use: [sessionMiddleware] },
        async (ctx) => {
          const credential = await ctx.context.internalAdapter.findCredentialAccount(
            ctx.context.session.user.id,
          );
          const proof = await ctx.context.internalAdapter.findVerificationValue(
            oidcProofKey(ctx.context.session.session.id),
          );
          const accounts = await ctx.context.internalAdapter.findAccounts(
            ctx.context.session.user.id,
          );
          return ctx.json({
            freshOidcAuth: Boolean(
              proof &&
                proof.value === ctx.context.session.user.id &&
                proof.expiresAt.getTime() > Date.now(),
            ),
            ssoLinked: (
              await Promise.all(
                accounts.map((account) =>
                  isCurrentOidcAccount(account, ssoIssuer, ctx.context.secretConfig),
                ),
              )
            ).some(Boolean),
            hasPassword: Boolean(credential?.password),
            passwordChangeEnabled,
            emailDeletion: Boolean(email),
            sso: ssoName ? { name: ssoName } : null,
          });
        },
      ),
      requestAccountDeletion: createAuthEndpoint(
        "/request-account-deletion",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const user = ctx.context.session.user;
          if (
            !email ||
            (await ctx.context.internalAdapter.findCredentialAccount(user.id))?.password
          ) {
            throw new APIError("BAD_REQUEST", {
              message: "Email deletion is not available",
              code: "EMAIL_DELETION_UNAVAILABLE",
            });
          }
          const token = randomBytes(16).toString("hex");
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: `delete-account-${token}`,
            value: user.id,
            expiresAt: new Date(Date.now() + 10 * 60_000),
          });
          await email.send(await accountDeletionEmail(user.email, token));
          return ctx.json({ success: true });
        },
      ),
      requestMycelliosDeletion: createAuthEndpoint(
        "/request-mycellios-deletion",
        {
          method: "POST",
          requireHeaders: true,
          use: [sensitiveSessionMiddleware],
          // The holder comes from the session: no client field is accepted.
          body: z.object({}).strict().optional(),
        },
        async (ctx) => {
          const user = ctx.context.session.user;
          // Dedicated SMTP is never exposed to sign-in, invitations or deletion codes.
          const delivery = deletionRequest.delivery ?? email;
          if (!delivery || !privacyContact || !ssoIssuer) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "DELETION_REQUEST_UNAVAILABLE",
              message: "Account deletion requests are not available",
            });
          }
          if (!user.emailVerified) {
            throw new APIError("FORBIDDEN", {
              code: "EMAIL_VERIFICATION_REQUIRED",
              message: "Email verification required",
            });
          }
          const accounts = await ctx.context.internalAdapter.findAccounts(user.id);
          const linked = await Promise.all(
            accounts.map((account) =>
              isCurrentOidcAccount(account, ssoIssuer, ctx.context.secretConfig),
            ),
          );
          if (!linked.some(Boolean)) {
            throw new APIError("FORBIDDEN", {
              code: "OIDC_ACCOUNT_REQUIRED",
              message: "A linked account is required",
            });
          }
          // Only asks a person to act. Nothing is deleted or changed here.
          try {
            await delivery.send(await mycelliosDeletionRequestEmail(privacyContact, user.email));
          } catch {
            deletionRequest.onError?.(new Error("Privacy request delivery failed"));
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "DELETION_REQUEST_NOT_SENT",
              message: "The request could not be sent. Try again.",
            });
          }
          return ctx.json({ success: true });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/delete-user" || ctx.path === "/delete-user/callback",
          handler: createAuthMiddleware(async (ctx) => {
            // Deletion codes are submitted through the CSRF-protected POST endpoint.
            // Never delete an account through a navigable GET callback.
            if (ctx.path === "/delete-user/callback") throw new APIError("FORBIDDEN");
            const session = await sessionForAuthHook(ctx);
            if (!session) throw new APIError("UNAUTHORIZED");
            const credential = await ctx.context.internalAdapter.findCredentialAccount(
              session.user.id,
            );
            if (credential?.password) {
              if (!ctx.body?.password) {
                throw new APIError("BAD_REQUEST", {
                  message: "Invalid password",
                  code: "INVALID_PASSWORD",
                });
              }
              return;
            }
            // Better Auth consumes and validates email deletion tokens against this user.
            if (ctx.body?.token) return;
            const proof = await ctx.context.internalAdapter.findVerificationValue(
              oidcProofKey(session.session.id),
            );
            if (
              !proof ||
              proof.value !== session.user.id ||
              proof.expiresAt.getTime() <= Date.now()
            ) {
              throw new APIError("FORBIDDEN", {
                code: "REAUTHENTICATION_REQUIRED",
                message: "Sign in again or use an email code to delete your account",
              });
            }
          }),
        },
      ],
    },
  };
}

/**
 * Session rows hold the raw token, so a raw bearer could be replayed from a database
 * copy. A bearer must carry the signature the session cookie has.
 */
export const signedBearer = bearer({ requireSignature: true });

/** Hook results are applied after all before hooks, so native bearer conversion is explicit here. */
export async function sessionForAuthHook(ctx: Parameters<typeof getSessionFromCtx>[0]) {
  const converted = await signedBearer.hooks.before[0]!.handler({ ...ctx, returnHeaders: false });
  return getSessionFromCtx(
    { ...ctx, headers: converted?.context.headers ?? ctx.headers },
    { disableCookieCache: true },
  );
}
