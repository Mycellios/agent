import { createHash, randomBytes } from "node:crypto";
import {
  MICO_API_KEY_PREFIX,
  MICO_API_KEYS_PER_MICO_MAX,
  MICO_ROUTINE_EXPIRY_DAYS_DEFAULT,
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
import { runAsSystem, runAsTenant } from "./row-security.js";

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

// The same model credential is bound to independent per-Mico ledgers. The group is
// determined by the upstream key ID, never by its public prefix or display name.
const ACCOUNT_GRANT = "account:";
// Keep expired grants as provenance for later revocation, without consuming a live slot.
function keyCapacityFilter() {
  return { OR: [{ NOT: { id: { startsWith: ACCOUNT_GRANT } } }, { expiresAt: { gt: new Date() } }] };
}
const accountHash = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function accountGroup(owner: Owner, keyId: string) {
  return ACCOUNT_GRANT + accountHash(owner.userId, owner.spaceId, keyId) + ":";
}

export function isAccountMicoKey(token: string) {
  return /^myc_live_[A-Za-z0-9_-]{10}_[A-Za-z0-9_-]{43}$/.test(token);
}

function credentialDigest(botId: string, token: string) {
  return isAccountMicoKey(token)
    ? accountHash("mycellios:account-mico:v1", botId, token)
    : micoApiKeyDigest(token);
}

const rootDigest = (token: string) => accountHash("mycellios:account-wide:v1", token);
type VerifyAccount = (token: string, remoteUserId?: string) => Promise<boolean>;

export async function issueGlobalMicoGrant(
  prisma: PrismaClient, userId: string, remoteUserId: string,
  key: { id: string; name: string; prefix: string; secret: string },
) {
  if (!remoteUserId || !isAccountMicoKey(key.secret) || key.prefix !== key.secret.slice(0, 19)) {
    throw new Error("Invalid account key");
  }
  return runAsSystem("register explicit owner authorization across Spaces", () =>
    prisma.$transaction(async (tx) => {
      const micos = await tx.bot.findMany({
        where: { userId, archivedAt: null, space: { deletingAt: null, memberships: { some: { userId, role: "owner" } } } },
        select: { id: true, name: true }, orderBy: { id: "asc" },
      });
      await tx.accountMicoGrant.create({
        data: {
          userId, remoteUserId, keyId: key.id, digest: rootDigest(key.secret),
          name: key.name, hint: key.prefix,
          expiresAt: new Date(Date.now() + MICO_ROUTINE_EXPIRY_DAYS_DEFAULT * DAY_MS),
        },
      });
      return micos;
    }),
  );
}

// A separate digest domain prevents a surviving child from ever authenticating
// as a legacy snapshot grant after the root has been revoked.
async function admittedDigest(
  prisma: PrismaClient, botId: string, token: string, verify?: VerifyAccount,
) {
  const legacy = credentialDigest(botId, token);
  if (!legacy || !isAccountMicoKey(token)) return legacy;
  if (!verify) return null;
  const digest = rootDigest(token);
  const root = await prisma.accountMicoGrant.findUnique({ where: { digest } });
  if (!root) {
    const snapshot = await prisma.micoApiKey.findFirst({
      where: { botId, digest: legacy, expiresAt: { gt: new Date() }, bot: { archivedAt: null } },
      select: { id: true },
    });
    return snapshot && await verify(token) ? legacy : null;
  }
  if (root.expiresAt.getTime() <= Date.now()) return null;
  const { userId, keyId, remoteUserId } = root;
  const bot = await prisma.bot.findFirst({
    where: { id: botId, userId, archivedAt: null, space: { deletingAt: null, memberships: { some: { userId, role: "owner" } } } },
    select: { spaceId: true },
  });
  if (!bot || !(await verify(token, remoteUserId))) return null;
  const scope = { userId, spaceId: bot.spaceId, botId };
  const child = accountHash("mycellios:account-wide-mico:v1", bot.spaceId, botId, token);
  return prisma.$transaction(async (tx) => {
    // Never hold a database lock during the network call. Recheck both the
    // root and current membership under lock before admitting even a repeat.
    const roots = await tx.$queryRaw<{ expiresAt: Date }[]>`
      SELECT "expiresAt" FROM account_mico_grants
      WHERE digest = ${digest} AND "userId" = ${userId} AND "keyId" = ${keyId}
      AND "remoteUserId" = ${remoteUserId} FOR SHARE
    `;
    if (!roots[0] || !(await lockOwnedMico(tx, scope))) return null;
    const access = await tx.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM space_members m JOIN spaces s ON s.id = m."spaceId"
      WHERE m."spaceId" = ${scope.spaceId} AND m."userId" = ${userId}
      AND m.role = 'owner' AND s."deletingAt" IS NULL FOR SHARE OF m, s
    `;
    if (!access.length || roots[0].expiresAt.getTime() <= Date.now()) return null;
    const group = accountGroup(scope, keyId);
    const existing = await tx.micoApiKey.findUnique({ where: { digest: child }, select: { id: true } });
    if (existing) return existing.id.startsWith(group) ? child : null;
    const used = await tx.micoApiKey.count({ where: { botId, ...keyCapacityFilter() } });
    if (used >= MICO_API_KEYS_PER_MICO_MAX) return null;
    await tx.micoScriptSettings.createMany({
      data: [{ ...scope, enabled: true, requestsPerHour: MICO_SCRIPT_REQUESTS_PER_HOUR }],
      skipDuplicates: true,
    });
    await tx.micoApiKey.create({
      data: {
        ...scope, id: group + randomBytes(16).toString("hex"), name: root.name, hint: root.hint,
        digest: child, permissions: ["micos.message", "micos.routines"], expiresAt: roots[0].expiresAt,
        ...MicoApiKeyRoutineLimitsSchema.parse({}),
      },
    });
    return child;
  });
}

/** Only called with a newly issued credential from the actor's authenticated account session. */
export async function issueAccountMicoGrants(
  prisma: PrismaClient, owner: Owner, key: { id: string; name: string; prefix: string; secret: string },
) {
  if (!isAccountMicoKey(key.secret) || key.prefix !== key.secret.slice(0, 19)) {
    throw new Error("Invalid account key");
  }
  const group = accountGroup(owner, key.id);
  const expiresAt = new Date(Date.now() + MICO_ROUTINE_EXPIRY_DAYS_DEFAULT * DAY_MS);
  return prisma.$transaction(async (tx) => {
    // Lock the entire snapshot in stable order, including the cap checks. A failure
    // on any one Mico must leave no grants or newly enabled settings on the others.
    const bots = await tx.$queryRaw<Array<{ id: string; name: string }>>`
      SELECT id, name FROM bots WHERE "spaceId" = ${owner.spaceId} AND "userId" = ${owner.userId}
      AND "archivedAt" IS NULL ORDER BY id FOR UPDATE
    `;
    if (!bots.length) return { status: "unavailable" as const };
    const full = await tx.micoApiKey.groupBy({
      by: ["botId"], where: { botId: { in: bots.map((bot) => bot.id) }, ...keyCapacityFilter() },
      having: { botId: { _count: { gte: MICO_API_KEYS_PER_MICO_MAX } } },
    });
    if (full.length) {
      const blocked = new Set(full.map((row) => row.botId));
      const mico = bots.find((row) => blocked.has(row.id));
      if (!mico) throw new Error("Unexpected Mico capacity result");
      return { status: "limit" as const, mico };
    }
    // Existing settings, including an explicit owner pause and hourly limits, win.
    await tx.micoScriptSettings.createMany({
      data: bots.map(({ id: botId }) => ({
        ...owner, botId, enabled: true, requestsPerHour: MICO_SCRIPT_REQUESTS_PER_HOUR,
      })),
      skipDuplicates: true,
    });
    await tx.micoApiKey.createMany({
      data: bots.map(({ id: botId }) => ({
        ...owner, botId, id: group + randomBytes(16).toString("hex"), name: key.name,
        hint: key.prefix, digest: credentialDigest(botId, key.secret)!,
        permissions: ["micos.message", "micos.routines"], expiresAt,
        ...MicoApiKeyRoutineLimitsSchema.parse({}),
      })),
    });
    return { status: "issued" as const, micos: bots };
  });
}

/** Only call after reading key IDs from the owner's authenticated network session.
 * The network account spans Spaces. Discover only this user's grant references,
 * verify each original Space binding, then restore tenant scope for every operation.
 */
export async function accountMicoGrants(
  prisma: PrismaClient, userId: string, keyIds: string[], countRoutines = false,
) {
  const matches = new Map<string, { spaces: Set<string>; accountWide?: boolean; active: boolean; routines: number }>();
  if (!keyIds.length) return matches;
  const roots = await runAsSystem("list authenticated owner account-wide grants", () =>
    prisma.accountMicoGrant.findMany({
      where: { userId, keyId: { in: keyIds } }, select: { keyId: true, expiresAt: true },
    }),
  );
  for (const root of roots) {
    matches.set(root.keyId, {
      spaces: new Set(), accountWide: true, active: root.expiresAt.getTime() > Date.now(), routines: 0,
    });
  }
  const rows = await runAsSystem("locate authenticated owner's account key grants across Spaces", () =>
    prisma.micoApiKey.findMany({
      where: { userId, id: { startsWith: ACCOUNT_GRANT } },
      select: { id: true, spaceId: true, expiresAt: true },
    }),
  );
  const bySpace = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = bySpace.get(row.spaceId) ?? [];
    group.push(row);
    bySpace.set(row.spaceId, group);
  }
  for (const [spaceId, grants] of bySpace) {
    const owner = { userId, spaceId };
    const keys = new Map(keyIds.map((id) => [accountGroup(owner, id), id]));
    const matched = new Map<string, string>();
    for (const row of grants) {
      const keyId = keys.get(row.id.slice(0, row.id.lastIndexOf(":") + 1));
      if (!keyId) continue;
      matched.set(row.id, keyId);
      const entry = matches.get(keyId) ?? { spaces: new Set<string>(), active: false, routines: 0 };
      entry.spaces.add(spaceId);
      if (!entry.accountWide) entry.active ||= row.expiresAt.getTime() > Date.now();
      matches.set(keyId, entry);
    }
    if (!countRoutines || !matched.size) continue;
    const counts = await runAsTenant(owner, () => prisma.routine.groupBy({
      by: ["createdByTokenId"],
      where: { ...owner, createdByTokenId: { in: [...matched.keys()] } },
      _count: { _all: true },
    }));
    for (const row of counts) {
      const keyId = row.createdByTokenId && matched.get(row.createdByTokenId);
      if (keyId) matches.get(keyId)!.routines += row._count._all;
    }
  }
  return matches;
}

export async function stopAccountMicoGrants(
  prisma: PrismaClient, userId: string, keyId: string, action: "pause" | "revoke",
) {
  // DELETE waits for in-flight materializations. Discover their committed
  // children afterwards so a concurrent first request cannot escape cleanup.
  const removed = action === "revoke" && await runAsSystem("end owner account-wide grant", () =>
    prisma.accountMicoGrant.deleteMany({ where: { userId, keyId } }),
  );
  const match = (await accountMicoGrants(prisma, userId, [keyId])).get(keyId);
  if (!match) return removed && removed.count ? [] : null;
  const stopped: string[] = [];
  for (const spaceId of match.spaces) {
    const owner = { userId, spaceId };
    const ids = await runAsTenant(owner, () => stopSpaceGrants(prisma, owner, keyId, action));
    stopped.push(...ids);
  }
  return stopped;
}

async function stopSpaceGrants(
  prisma: PrismaClient, owner: Owner, keyId: string, action: "pause" | "revoke",
) {
  const group = accountGroup(owner, keyId);
  return prisma.$transaction(async (tx) => {
    // The group contains only a fixed label, hex and colons. Lock in issuance
    // order and use bounded round trips even in Spaces with hundreds of Micos.
    const grants = await tx.$queryRaw<Array<{ id: string; botId: string }>>`
      SELECT k.id, k."botId" FROM mico_api_keys k
      JOIN bots b ON b.id = k."botId" AND b."spaceId" = k."spaceId" AND b."userId" = k."userId"
      WHERE k."spaceId" = ${owner.spaceId} AND k."userId" = ${owner.userId}
      AND k.id LIKE ${group + "%"} ORDER BY b.id FOR UPDATE OF b, k
    `;
    if (!grants.length) return [];
    const ids = grants.map((row) => row.id);
    if (action === "revoke") await tx.micoApiKey.deleteMany({ where: { ...owner, id: { in: ids } } });
    const paused = await tx.routine.updateManyAndReturn({
      where: { ...owner, createdByTokenId: { in: ids }, active: true },
      data: { active: false, nextRunAt: null, pausedByRunId: null, pausedByRunAt: null },
      select: { id: true, createdByTokenId: true },
    });
    const counts = new Map<string | null, number>();
    for (const { createdByTokenId: id } of paused) counts.set(id, (counts.get(id) ?? 0) + 1);
    await tx.micoRoutineAudit.createMany({
      data: grants.map(({ id, botId }) => ({
        ...owner, tokenId: id, botId, action, outcome: "ok", detail: `paused ${counts.get(id) ?? 0}`,
      })),
    });
    return paused.map((row) => row.id);
  });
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
    prisma.micoApiKey.findMany({ where: { ...owner, bot: live, NOT: { id: { startsWith: ACCOUNT_GRANT } } }, select: keySelect }),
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
      (await tx.micoApiKey.count({ where: { botId: scope.botId, ...keyCapacityFilter() } })) >= MICO_API_KEYS_PER_MICO_MAX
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
  if (target.keyId.startsWith(ACCOUNT_GRANT)) return null;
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
  if (target.keyId.startsWith(ACCOUNT_GRANT)) return null;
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
  verifyAccount?: VerifyAccount,
) {
  const digest = await admittedDigest(prisma, botId, token, verifyAccount);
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
  verifyAccount?: VerifyAccount,
) {
  const digest = await admittedDigest(prisma, botId, token, verifyAccount);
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
