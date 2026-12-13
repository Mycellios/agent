import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

/**
 * Release QA sign-in: one dedicated, low-privilege account signs in with a long random password
 * so the release QA runner can test signed-in pages. Every other account keeps its normal sign-in.
 * The server holds only a scrypt hash of that password.
 */
export const QA_SIGN_IN_PATH = "/sign-in/qa-password";
export const QA_ACCOUNT_EMAIL_ENV = "MYCELLIOS_QA_ACCOUNT_EMAIL";
export const QA_ACCOUNT_PASSWORD_HASH_ENV = "MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH";
export const QA_PASSWORD_MIN_LENGTH = 48;
export const QA_PASSWORD_MAX_LENGTH = 256;
/** Per client address, through Better Auth's shared rate limiter. */
export const QA_SIGN_IN_RATE_LIMIT = { window: 15 * 60, max: 6 } as const;
/** Across every address, per API process: once spent, the path refuses everyone until it refills. */
export const QA_SIGN_IN_FAILURE_BUDGET = { windowMs: 15 * 60_000, max: 10 } as const;

const HASH_SCHEME = "scrypt";
const KEY_LENGTH = 32;
const DEFAULT_COST = { N: 16_384, r: 8, p: 1 } as const;

export interface QaPasswordHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

export interface QaAccountConfig {
  /** Lowercase address of the dedicated account. */
  email: string;
  passwordHash: QaPasswordHash;
}

export type QaSignInRejection =
  | "disabled"
  | "locked"
  | "invalid_credentials"
  | "account_not_dedicated";

function scrypt(password: string, hash: Pick<QaPasswordHash, "N" | "r" | "p" | "salt">) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(
      password.normalize("NFKC"),
      hash.salt,
      KEY_LENGTH,
      { N: hash.N, r: hash.r, p: hash.p, maxmem: 256 * hash.N * hash.r },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

const base64url = /^[A-Za-z0-9_-]+$/;

/** `scrypt:<N>:<r>:<p>:<salt>:<key>`, base64url salt and key. No `$`, so env files keep it intact. */
export function parseQaPasswordHash(value: string): QaPasswordHash | null {
  const parts = value.trim().split(":");
  if (parts.length !== 6 || parts[0] !== HASH_SCHEME) return null;
  const [N, r, p] = parts.slice(1, 4).map((part) => (/^\d{1,8}$/.test(part!) ? Number(part) : NaN));
  const [salt, key] = parts
    .slice(4)
    .map((part) => (base64url.test(part!) ? Buffer.from(part!, "base64url") : Buffer.alloc(0)));
  if (
    !N ||
    !r ||
    !p ||
    !salt ||
    !key ||
    N < DEFAULT_COST.N ||
    N > 1 << 20 ||
    (N & (N - 1)) !== 0 ||
    r < 8 ||
    r > 32 ||
    p < 1 ||
    p > 4 ||
    salt.length < 16 ||
    key.length !== KEY_LENGTH
  )
    return null;
  return { N, r, p, salt, key };
}

/** Used by the provisioning script; the password itself is never stored. */
export async function hashQaPassword(password: string): Promise<string> {
  if (password.length < QA_PASSWORD_MIN_LENGTH || password.length > QA_PASSWORD_MAX_LENGTH)
    throw new Error(
      `The QA password must have ${QA_PASSWORD_MIN_LENGTH}-${QA_PASSWORD_MAX_LENGTH} characters`,
    );
  const salt = randomBytes(16);
  const key = await scrypt(password, { ...DEFAULT_COST, salt });
  return [
    HASH_SCHEME,
    DEFAULT_COST.N,
    DEFAULT_COST.r,
    DEFAULT_COST.p,
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join(":");
}

export async function verifyQaPassword(password: string, hash: QaPasswordHash): Promise<boolean> {
  const key = await scrypt(password, hash);
  // Short passwords still cost a full hash, so timing does not reveal the length rule.
  return timingSafeEqual(key, hash.key) && password.length >= QA_PASSWORD_MIN_LENGTH;
}

/**
 * Reads the dedicated account from the environment. Unset leaves the path closed; a partial or
 * malformed value also leaves it closed and reports why, so a bad secret never opens anything.
 */
export function qaAccountFromEnv(source: Record<string, string | undefined>): {
  account?: QaAccountConfig;
  issue?: string;
} {
  const email = source[QA_ACCOUNT_EMAIL_ENV]?.trim().toLowerCase() ?? "";
  const hash = source[QA_ACCOUNT_PASSWORD_HASH_ENV]?.trim() ?? "";
  if (!email && !hash) return {};
  if (!email || !hash) return { issue: "incomplete configuration" };
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return { issue: "invalid account email" };
  const passwordHash = parseQaPasswordHash(hash);
  if (!passwordHash) return { issue: "invalid password hash" };
  return { account: { email, passwordHash } };
}

function sameText(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** Counts rejected attempts across all addresses within a rolling window. */
export function qaFailureBudget(
  limits: { windowMs: number; max: number } = QA_SIGN_IN_FAILURE_BUDGET,
  now: () => number = Date.now,
) {
  let failures: number[] = [];
  const prune = () => {
    const since = now() - limits.windowMs;
    failures = failures.filter((at) => at > since);
  };
  return {
    exhausted: () => {
      prune();
      return failures.length >= limits.max;
    },
    record: () => {
      prune();
      failures.push(now());
    },
  };
}

const invalidCredentials = () =>
  new APIError("UNAUTHORIZED", {
    code: "INVALID_EMAIL_OR_PASSWORD",
    message: "Invalid email or password",
  });

export function qaPasswordSignIn(
  account: QaAccountConfig | undefined,
  options: {
    /**
     * The dedicated account's user id, created with its personal Space on first use. Null when the
     * address belongs to an account that has any login method: that is someone's real account.
     */
    dedicatedUser: (email: string) => Promise<string | null>;
    onRejected?: (reason: QaSignInRejection) => void;
    budget?: ReturnType<typeof qaFailureBudget>;
  },
): BetterAuthPlugin {
  const budget = options.budget ?? qaFailureBudget();
  const reject = (reason: QaSignInRejection, error: APIError): never => {
    options.onRejected?.(reason);
    throw error;
  };
  return {
    id: "qa-password-sign-in",
    endpoints: {
      qaPasswordSignIn: createAuthEndpoint(
        QA_SIGN_IN_PATH,
        {
          method: "POST",
          body: z
            .object({
              email: z.string().max(320),
              password: z.string().max(QA_PASSWORD_MAX_LENGTH),
            })
            .strict(),
        },
        async (ctx) => {
          // Fail closed: without a complete configuration the path does not exist.
          if (!account) return reject("disabled", new APIError("NOT_FOUND"));
          if (budget.exhausted())
            return reject(
              "locked",
              new APIError("TOO_MANY_REQUESTS", {
                code: "QA_SIGN_IN_LOCKED",
                message: "Too many failed attempts",
              }),
            );
          const emailMatches = sameText(ctx.body.email.trim().toLowerCase(), account.email);
          // Always hash, so a wrong address answers in the same time as a wrong password.
          const passwordMatches = await verifyQaPassword(ctx.body.password, account.passwordHash);
          if (!emailMatches || !passwordMatches) {
            budget.record();
            return reject("invalid_credentials", invalidCredentials());
          }
          const userId = await options.dedicatedUser(account.email);
          const user = userId ? await ctx.context.internalAdapter.findUserById(userId) : null;
          if (!user) return reject("account_not_dedicated", invalidCredentials());
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session)
            throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not create session" });
          await setSessionCookie(ctx, { session, user });
          return ctx.json({
            redirect: false,
            token: session.token,
            user: { id: user.id, email: user.email, name: user.name },
          });
        },
      ),
    },
  };
}
