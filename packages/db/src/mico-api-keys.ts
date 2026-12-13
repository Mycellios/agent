import { createHash, randomBytes } from "node:crypto";
import {
  MICO_API_KEY_PREFIX,
  MICO_API_KEYS_PER_MICO_MAX,
  MICO_ROUTINE_MAX_ROUTINES_DEFAULT,
  MICO_ROUTINE_MIN_INTERVAL_DEFAULT,
  MICO_SCRIPT_REQUESTS_PER_HOUR,
  type MicoApiKeyCreateParsed,
  type MicoApiKeyKind,
  type MicoApiKeyPermission,
  MicoApiKeyRoutineLimitsSchema,
  type MicoApiKeyView,
} from "@mycellios/contracts";
import type { PrismaClient } from "./generated/prisma/client.js";
import { pauseCredentialRoutines, revokeMicoRoutineToken } from "./mico-routine-credentials.js";
import { lockOwnedMico, revokeMicoScriptToken } from "./mico-script-credentials.js";

/**
 * specs/scoped-api-keys: one key (myck_) per Mico with the permissions the owner ticked. Older
 * mycs_ script tokens and mycr_ routine tokens stay in their tables, are listed here and can be
 * revoked here, but are no longer issued.
 */
type Owner = { spaceId: string; userId: string };
type Scope = Owner & { botId: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const TOUCH_AFTER_MS = 5 * 60 * 1000;

export function micoApiKeyDigest(token: string): string | null {
  if (!/^myck_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

const keySelect = {
  id: true,
  botId: true,
  name: true,
  hint: true,
  permissions: true,
  maxRoutines: true,
  namePrefix: true,
  minIntervalMinutes: true,
  allowWatch: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
} as const;

type KeyRow = {
  id: string;
  botId: string;
  name: string;
  hint: string;
  permissions: string[];
  maxRoutines: number | null;
  namePrefix: string | null;
  minIntervalMinutes: number | null;
  allowWatch: boolean | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
};

function permissionsOf(row: { permissions: string[] }): MicoApiKeyPermission[] {
  return row.permissions.filter(
    (item): item is MicoApiKeyPermission => item === "micos.message" || item === "micos.routines",
  );
}

export function micoApiKeyView(row: KeyRow, routines: number): MicoApiKeyView {
  return {
    id: row.id,
    kind: "key",
    botId: row.botId,
    name: row.name,
    hint: row.hint,
    permissions: permissionsOf(row),
    maxRoutines: row.maxRoutines,
    namePrefix: row.namePrefix,
    minIntervalMinutes: row.minIntervalMinutes,
    allowWatch: row.allowWatch,
    routines,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** Every key of the owner, newest first: the new keys and the older script and routine tokens. */
export async function listMicoApiKeys(
  prisma: PrismaClient,
  owner: Owner,
): Promise<MicoApiKeyView[]> {
  const live = { archivedAt: null };
  const [keys, routineTokens, scriptTokens] = await Promise.all([
    prisma.micoApiKey.findMany({ where: { ...owner, bot: live }, select: keySelect }),
    prisma.micoRoutineToken.findMany({
      where: { ...owner, bot: live },
      select: {
        id: true,
        botId: true,
        name: true,
        hint: true,
        maxRoutines: true,
        namePrefix: true,
        minIntervalMinutes: true,
        allowWatch: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
    }),
    prisma.micoScriptToken.findMany({
      where: { ...owner, settings: { bot: live } },
      select: { id: true, botId: true, hint: true, createdAt: true, lastUsedAt: true },
    }),
  ]);
  const creatorIds = [...keys, ...routineTokens].map((row) => row.id);
  const counts = creatorIds.length
    ? await prisma.routine.groupBy({
        by: ["createdByTokenId"],
        where: { ...owner, createdByTokenId: { in: creatorIds } },
        _count: { _all: true },
      })
    : [];
  const byCreator = new Map(counts.map((row) => [row.createdByTokenId, row._count._all]));
  const views: MicoApiKeyView[] = [
    ...keys.map((row) => micoApiKeyView(row, byCreator.get(row.id) ?? 0)),
    ...routineTokens.map(
      (row): MicoApiKeyView => ({
        id: row.id,
        kind: "legacy-routine",
        botId: row.botId,
        name: row.name,
        hint: row.hint,
        permissions: ["micos.routines"],
        maxRoutines: row.maxRoutines,
        namePrefix: row.namePrefix,
        minIntervalMinutes: row.minIntervalMinutes,
        allowWatch: row.allowWatch,
        routines: byCreator.get(row.id) ?? 0,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        expiresAt: row.expiresAt.toISOString(),
      }),
    ),
    ...scriptTokens.map(
      (row): MicoApiKeyView => ({
        id: row.id,
        kind: "legacy-script",
        botId: row.botId,
        name: "Script token",
        hint: row.hint,
        permissions: ["micos.message"],
        maxRoutines: null,
        namePrefix: null,
        minIntervalMinutes: null,
        allowWatch: null,
        routines: 0,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        expiresAt: null,
      }),
    ),
  ];
  return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function issueMicoApiKey(
  prisma: PrismaClient,
  owner: Owner,
  input: MicoApiKeyCreateParsed,
) {
  const scope: Scope = { ...owner, botId: input.botId };
  const wantsMessage = input.permissions.includes("micos.message");
  const wantsRoutines = input.permissions.includes("micos.routines");
  const limits = wantsRoutines ? MicoApiKeyRoutineLimitsSchema.parse(input.routines ?? {}) : null;
  return prisma.$transaction(async (tx) => {
    if (!(await lockOwnedMico(tx, scope))) return { status: "unavailable" as const };
    if (
      (await tx.micoApiKey.count({ where: { botId: scope.botId } })) >= MICO_API_KEYS_PER_MICO_MAX
    ) {
      return { status: "limit" as const };
    }
    if (wantsMessage) {
      const settings = await tx.micoScriptSettings.findUnique({
        where: { botId_spaceId_userId: scope },
        select: { requestsPerHour: true },
      });
      const requestsPerHour =
        input.requestsPerHour ?? settings?.requestsPerHour ?? MICO_SCRIPT_REQUESTS_PER_HOUR;
      await tx.micoScriptSettings.upsert({
        where: { botId_spaceId_userId: scope },
        create: { ...scope, enabled: true, requestsPerHour },
        update: { enabled: true, requestsPerHour },
      });
    }
    const token = MICO_API_KEY_PREFIX + randomBytes(32).toString("base64url");
    const record = await tx.micoApiKey.create({
      data: {
        ...scope,
        name: input.name,
        digest: micoApiKeyDigest(token)!,
        hint: token.slice(0, 13),
        permissions: input.permissions,
        maxRoutines: limits?.maxRoutines ?? null,
        namePrefix: limits?.namePrefix ?? null,
        minIntervalMinutes: limits?.minIntervalMinutes ?? null,
        allowWatch: limits?.allowWatch ?? null,
        expiresAt: new Date(Date.now() + input.expiresInDays * DAY_MS),
      },
      select: keySelect,
    });
    return { status: "issued" as const, token, key: micoApiKeyView(record, 0) };
  });
}

/** Ends the key and pauses every routine it created. The caller cancels the returned wakeups. */
export async function revokeMicoApiKey(
  prisma: PrismaClient,
  owner: Owner,
  target: { kind: MicoApiKeyKind; botId: string; keyId: string },
): Promise<{ routineIds: string[] } | null> {
  const scope: Scope = { ...owner, botId: target.botId };
  if (target.kind === "legacy-script") {
    return (await revokeMicoScriptToken(prisma, scope, target.keyId)) ? { routineIds: [] } : null;
  }
  if (target.kind === "legacy-routine") return revokeMicoRoutineToken(prisma, scope, target.keyId);
  return prisma.$transaction(async (tx) => {
    if (!(await lockOwnedMico(tx, scope))) return null;
    const removed = await tx.micoApiKey.deleteMany({ where: { id: target.keyId, ...scope } });
    if (removed.count !== 1) return null;
    const routineIds = await pauseCredentialRoutines(tx, {
      ...scope,
      createdByTokenId: target.keyId,
    });
    await tx.micoRoutineAudit.create({
      data: {
        tokenId: target.keyId,
        ...scope,
        action: "revoke",
        outcome: "ok",
        detail: `paused ${routineIds.length}`,
      },
    });
    return { routineIds };
  });
}

/** Pauses every routine one key created, without revoking it. */
export async function pauseMicoApiKeyRoutines(
  prisma: PrismaClient,
  owner: Owner,
  target: { kind: MicoApiKeyKind; botId: string; keyId: string },
): Promise<{ routineIds: string[] } | null> {
  const scope: Scope = { ...owner, botId: target.botId };
  return prisma.$transaction(async (tx) => {
    if (!(await lockOwnedMico(tx, scope))) return null;
    if (target.kind === "legacy-script") {
      return (await tx.micoScriptToken.count({ where: { id: target.keyId, ...scope } })) === 1
        ? { routineIds: [] }
        : null;
    }
    const exists =
      target.kind === "key"
        ? await tx.micoApiKey.count({ where: { id: target.keyId, ...scope } })
        : await tx.micoRoutineToken.count({ where: { id: target.keyId, ...scope } });
    if (exists !== 1) return null;
    return {
      routineIds: await pauseCredentialRoutines(tx, { ...scope, createdByTokenId: target.keyId }),
    };
  });
}

/** Run in the system context for header admission, then use the returned tenant for each request. */
export async function findMicoApiKeyRoutineCredential(
  prisma: PrismaClient,
  botId: string,
  token: string,
) {
  const digest = micoApiKeyDigest(token);
  if (!digest) return null;
  const now = new Date();
  const resolved = await prisma.micoApiKey.findFirst({
    where: {
      digest,
      botId,
      expiresAt: { gt: now },
      permissions: { has: "micos.routines" },
      bot: { archivedAt: null },
    },
    select: {
      ...keySelect,
      spaceId: true,
      userId: true,
      bot: { select: { spaceId: true, userId: true } },
    },
  });
  if (
    !resolved ||
    resolved.spaceId !== resolved.bot.spaceId ||
    resolved.userId !== resolved.bot.userId
  )
    return null;
  if (!resolved.lastUsedAt || now.getTime() - resolved.lastUsedAt.getTime() > TOUCH_AFTER_MS) {
    await prisma.micoApiKey.updateMany({
      where: {
        id: resolved.id,
        OR: [
          { lastUsedAt: null },
          { lastUsedAt: { lt: new Date(now.getTime() - TOUCH_AFTER_MS) } },
        ],
      },
      data: { lastUsedAt: now },
    });
  }
  const { bot: _bot, permissions: _permissions, ...credential } = resolved;
  return {
    ...credential,
    maxRoutines: credential.maxRoutines ?? MICO_ROUTINE_MAX_ROUTINES_DEFAULT,
    minIntervalMinutes: credential.minIntervalMinutes ?? MICO_ROUTINE_MIN_INTERVAL_DEFAULT,
    allowWatch: credential.allowWatch ?? false,
  };
}

export async function findMicoApiKeyScriptCredential(
  prisma: PrismaClient,
  botId: string,
  token: string,
) {
  const digest = micoApiKeyDigest(token);
  if (!digest) return null;
  const resolved = await prisma.micoApiKey.findFirst({
    where: {
      digest,
      botId,
      expiresAt: { gt: new Date() },
      permissions: { has: "micos.message" },
      bot: { archivedAt: null, scriptSettings: { enabled: true } },
    },
    select: {
      id: true,
      botId: true,
      spaceId: true,
      userId: true,
      bot: {
        select: {
          spaceId: true,
          userId: true,
          scriptSettings: { select: { requestsPerHour: true } },
        },
      },
    },
  });
  const settings = resolved?.bot.scriptSettings;
  if (
    !resolved ||
    !settings ||
    resolved.spaceId !== resolved.bot.spaceId ||
    resolved.userId !== resolved.bot.userId
  ) {
    return null;
  }
  const { bot: _bot, ...scope } = resolved;
  return { ...scope, requestsPerHour: settings.requestsPerHour, source: "key" as const };
}
