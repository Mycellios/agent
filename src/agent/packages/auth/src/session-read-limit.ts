import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@mycellios/db";
import type { BetterAuthOptions } from "better-auth";
import { getIP } from "better-auth/api";

type Rule = { window: number; max: number };
type Bucket = { count: number; lastRequest: bigint; sessionHits: bigint[] };
const suffix = "|/get-session";

class SessionReadLimit extends Error {
  constructor(readonly retryAfter: number) {
    super("Too many requests. Please try again later.");
  }
}

function availableWindow(row: Bucket, rule: Rule) {
  const clock = BigInt(Date.now());
  const now = clock < row.lastRequest ? row.lastRequest : clock;
  const cutoff = now - BigInt(rule.window * 1_000);
  // A previous revision may have written this key during a rolling deploy.
  // Without individual times, count all of its hits at the latest known time.
  const previous: bigint[] =
    row.sessionHits.length === row.count && row.sessionHits.at(-1) === row.lastRequest
      ? row.sessionHits
      : Array(Math.min(row.count, rule.max)).fill(row.lastRequest);
  const hits = previous.filter((at) => at > cutoff);
  if (hits.length >= rule.max) {
    throw new SessionReadLimit(Math.ceil(Number(hits[0]! - cutoff) / 1_000));
  }
  return { now, cutoff, hits };
}

/**
 * The default database counter needs an entire idle window to reset. Multiple
 * devices behind one proxy can keep it alive indefinitely. For session reads
 * expire each accepted hit independently, keeping the same IP, key and budget.
 */
export function sessionReadRule(
  prisma: PrismaClient,
  ipAddress: { ipAddressHeaders: string[] },
  logger?: BetterAuthOptions["logger"],
) {
  return async (request: Request, rule: Rule): Promise<false> => {
    const ip = getIP(request, { advanced: { ipAddress } }) ?? "no-trusted-ip";
    const key = ip + suffix;
    // Reject an already full window without contending for a write lock. This
    // read cannot grant a slot. Every admission still checks under the lock.
    const full = await prisma.rateLimit.findUnique({ where: { key, count: { gte: rule.max } } });
    if (full) availableWindow(full, rule);
    const expiredBefore = await prisma.$transaction(async (tx) => {
      // A native Postgres upsert also locks an existing row until this transaction
      // ends. Read the time after taking the lock, including on concurrent first use.
      const row = await tx.rateLimit.upsert({
        where: { key },
        create: { id: randomUUID(), key, count: 0, lastRequest: 0n },
        update: { count: { increment: 0 } },
      });
      const { now, cutoff, hits } = availableWindow(row, rule);
      hits.push(now);
      await tx.rateLimit.update({
        where: { key },
        data: { count: hits.length, lastRequest: now, sessionHits: hits },
      });
      return row.count > 0 && row.lastRequest <= cutoff ? cutoff : null;
    });
    if (expiredBefore !== null) {
      // Prune after releasing our lock. Never delete a different endpoint's budget.
      try {
        await prisma.rateLimit.deleteMany({
          where: { key: { endsWith: suffix }, lastRequest: { lte: expiredBefore } },
        });
      } catch {
        // The reservation committed. Cleanup can retry after the next idle window.
        const message = "Failed to prune expired session rate limits";
        logger?.log?.("error", message, new Error(message));
      }
    }
    // Better Auth's per-route rule skips a second charge only after ours committed.
    return false;
  };
}

/** Better Auth runs the rate rule before the endpoint's error handler. */
export function withSessionReadLimit(
  handler: (request: Request) => Promise<Response>,
): typeof handler {
  return async (request: Request) => {
    try {
      return await handler(request);
    } catch (error) {
      if (!(error instanceof SessionReadLimit)) throw error;
      const delay = String(error.retryAfter);
      return Response.json(
        { message: error.message },
        { status: 429, headers: { "X-Retry-After": delay, "Retry-After": delay } },
      );
    }
  };
}
