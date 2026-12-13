import { createHash, randomBytes } from "node:crypto";
import {
  MICO_ROUTINE_TOKEN_PREFIX,
  MICO_ROUTINE_TOKENS_MAX,
  MICO_ROUTINE_WRITES_PER_HOUR,
  micoRoutinesPath,
  type MicoRoutineTokenLimits,
} from "@mycellios/contracts";
import type { PrismaClient } from "./generated/prisma/client.js";
import { lockOwnedMico } from "./mico-script-credentials.js";

/** specs/mico-routine-api: owner-issued tokens that create and manage timed routines of one Mico. */
type Scope = { botId: string; spaceId: string; userId: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const TOUCH_AFTER_MS = 5 * 60 * 1000;

export function micoRoutineTokenDigest(token: string): string | null {
  if (!/^mycr_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

const tokenSelect = {
  id: true, name: true, hint: true, maxRoutines: true, namePrefix: true, minIntervalMinutes: true,
  allowWatch: true, createdAt: true, lastUsedAt: true, expiresAt: true,
} as const;

type TokenRow = {
  id: string; name: string; hint: string; maxRoutines: number; namePrefix: string | null;
  minIntervalMinutes: number; allowWatch: boolean; createdAt: Date; lastUsedAt: Date | null; expiresAt: Date;
};

export function micoRoutineTokenMetadata(record: TokenRow, routines: number) {
  return {
    id: record.id, name: record.name, hint: record.hint, maxRoutines: record.maxRoutines,
    namePrefix: record.namePrefix, minIntervalMinutes: record.minIntervalMinutes,
    allowWatch: record.allowWatch, createdAt: record.createdAt.toISOString(),
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null, expiresAt: record.expiresAt.toISOString(),
    routines,
  };
}

export async function readMicoRoutineApiState(prisma: PrismaClient, scope: Scope) {
  const mico = await prisma.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { id: true },
  });
  if (!mico) return null;
  const tokens = await prisma.micoRoutineToken.findMany({
    where: scope, select: tokenSelect, orderBy: { createdAt: "desc" },
  });
  const counts = tokens.length
    ? await prisma.routine.groupBy({
        by: ["createdByTokenId"], where: { ...scope, createdByTokenId: { in: tokens.map((t) => t.id) } },
        _count: { _all: true },
      })
    : [];
  const byToken = new Map(counts.map((row) => [row.createdByTokenId, row._count._all]));
  return {
    tokens: tokens.map((token) => micoRoutineTokenMetadata(token, byToken.get(token.id) ?? 0)),
    path: micoRoutinesPath(scope.botId),
  };
}

export async function issueMicoRoutineToken(
  prisma: PrismaClient, scope: Scope, limits: MicoRoutineTokenLimits,
) {
  return prisma.$transaction(async (tx) => {
    if (!await lockOwnedMico(tx, scope)) return { status: "unavailable" as const };
    const count = await tx.micoRoutineToken.count({ where: { botId: scope.botId } });
    if (count >= MICO_ROUTINE_TOKENS_MAX) return { status: "limit" as const };
    const token = MICO_ROUTINE_TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const record = await tx.micoRoutineToken.create({
      data: {
        ...scope, name: limits.name, digest: micoRoutineTokenDigest(token)!, hint: token.slice(0, 13),
        maxRoutines: limits.maxRoutines, namePrefix: limits.namePrefix,
        minIntervalMinutes: limits.minIntervalMinutes, allowWatch: limits.allowWatch,
        expiresAt: new Date(Date.now() + limits.expiresInDays * DAY_MS),
      },
      select: tokenSelect,
    });
    return { status: "issued" as const, record, token };
  });
}

/** Ends the token and pauses every routine it created. The caller cancels the returned wakeups. */
export async function revokeMicoRoutineToken(prisma: PrismaClient, scope: Scope, id: string) {
  return prisma.$transaction(async (tx) => {
    if (!await lockOwnedMico(tx, scope)) return null;
    const removed = await tx.micoRoutineToken.deleteMany({ where: { id, ...scope } });
    if (removed.count !== 1) return null;
    const routines = await pauseCredentialRoutines(tx, { ...scope, createdByTokenId: id });
    await tx.micoRoutineAudit.create({
      data: { tokenId: id, ...scope, action: "revoke", outcome: "ok", detail: `paused ${routines.length}` },
    });
    return { routineIds: routines };
  });
}

/** Kill switch: pauses every routine any routine token created on this Mico. */
export async function pauseAllMicoRoutineApiRoutines(prisma: PrismaClient, scope: Scope) {
  return prisma.$transaction(async (tx) => {
    if (!await lockOwnedMico(tx, scope)) return null;
    const routineIds = await pauseCredentialRoutines(tx, { ...scope, createdByTokenId: { not: null } });
    return { routineIds };
  });
}

export async function pauseCredentialRoutines(
  tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0],
  where: { botId: string; spaceId: string; userId: string; createdByTokenId: string | { not: null } },
) {
  const rows = await tx.routine.findMany({ where: { ...where, active: true }, select: { id: true } });
  if (!rows.length) return [];
  await tx.routine.updateMany({
    where: { id: { in: rows.map((row) => row.id) } },
    data: { active: false, nextRunAt: null, pausedByRunId: null, pausedByRunAt: null },
  });
  return rows.map((row) => row.id);
}

/** Run in the system context for header admission, then use the returned tenant for each request. */
export async function findMicoRoutineCredential(prisma: PrismaClient, botId: string, token: string) {
  const digest = micoRoutineTokenDigest(token);
  if (!digest) return null;
  const now = new Date();
  const resolved = await prisma.micoRoutineToken.findFirst({
    where: { digest, botId, expiresAt: { gt: now }, bot: { archivedAt: null } },
    select: { ...tokenSelect, spaceId: true, userId: true, botId: true, bot: { select: { spaceId: true, userId: true } } },
  });
  if (!resolved || resolved.spaceId !== resolved.bot.spaceId || resolved.userId !== resolved.bot.userId) return null;
  if (!resolved.lastUsedAt || now.getTime() - resolved.lastUsedAt.getTime() > TOUCH_AFTER_MS) {
    await prisma.micoRoutineToken.updateMany({
      where: { id: resolved.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - TOUCH_AFTER_MS) } }] },
      data: { lastUsedAt: now },
    });
  }
  const { bot: _bot, ...credential } = resolved;
  return credential;
}
export type MicoRoutineCredential = NonNullable<Awaited<ReturnType<typeof findMicoRoutineCredential>>>;

/** Write attempts (each is recorded before it is judged) in the last hour: the hourly limit. */
export async function countMicoRoutineWrites(prisma: PrismaClient, botId: string) {
  return prisma.micoRoutineAudit.count({
    where: { botId, outcome: "attempt", createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } },
  });
}
export const MICO_ROUTINE_WRITES_LIMIT = MICO_ROUTINE_WRITES_PER_HOUR;

export async function recordMicoRoutineWrite(
  prisma: PrismaClient,
  credential: { id: string; botId: string; spaceId: string; userId: string },
  entry: { action: string; outcome: string; routineId?: string; routineName?: string; detail?: string },
) {
  await prisma.micoRoutineAudit.create({
    data: {
      tokenId: credential.id, botId: credential.botId, spaceId: credential.spaceId, userId: credential.userId,
      action: entry.action, outcome: entry.outcome, routineId: entry.routineId ?? null,
      routineName: entry.routineName?.slice(0, 200) ?? null, detail: entry.detail?.slice(0, 300) ?? null,
    },
  });
}
