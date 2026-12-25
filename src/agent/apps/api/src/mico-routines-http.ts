import { verifyAccountMicoKey } from "./account-mico-key.js";
import { createHash } from "node:crypto";
import {
  isReservedCredentialName,
  MICO_API_KEY_PREFIX,
  MICO_ROUTINE_MAX_BODY_BYTES,
  MICO_ROUTINE_NAME_MAX_LENGTH,
  MicoRoutinePutInputSchema,
  type MicoRoutinePutInput,
  type MicoRoutineView,
} from "@mycellios/contracts";
import {
  cancelScheduleFromTool,
  commandWatchFromTool,
  createScheduleFromTool,
  minimumRepeatMinutes,
  updateScheduleFromTool,
  userTimeZone,
  type ScheduleToolDeps,
} from "@mycellios/adapters";
import type { PrismaClient } from "@mycellios/db";
import {
  countMicoRoutineWrites,
  findMicoApiKeyRoutineCredential,
  findMicoRoutineCredential,
  MICO_ROUTINE_WRITES_LIMIT,
  recordMicoRoutineWrite,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import type { Hono } from "hono";
import { readBoundedBody } from "./http-body.js";

/** specs/mico-routine-api: create and manage timed routines with an owner-issued mycr_ token or a myck_ key with micos.routines. */
export async function authenticateMicoRoutine(
  prisma: PrismaClient, botId: string, authorization: string | undefined,
) {
  if (!authorization || authorization.length > 70 || botId.length > 128) return null;
  const bearer = /^Bearer ((?:myc[rk]_|myc_live_[A-Za-z0-9_-]{10}_)[A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!bearer) return null;
  const token = bearer[1]!;
  return runAsSystem("resolve bearer credential for the Mico routine API", () =>
    token.startsWith(MICO_API_KEY_PREFIX) || token.startsWith("myc_live_")
      ? findMicoApiKeyRoutineCredential(prisma, botId, token, verifyAccountMicoKey)
      : findMicoRoutineCredential(prisma, botId, token),
  );
}

type Credential = NonNullable<Awaited<ReturnType<typeof authenticateMicoRoutine>>>;
type Deps = ScheduleToolDeps;

const routineSelect = {
  id: true, name: true, active: true, timezone: true, crons: true, watch: true, nextRunAt: true,
  lastRunAt: true, scriptVersion: true, createdAt: true, createdByTokenId: true, ownerEditedAt: true,
  scriptDigest: true,
} as const;

type Row = {
  id: string; name: string; active: boolean; timezone: string; crons: string[]; watch: unknown;
  nextRunAt: Date | null; lastRunAt: Date | null; scriptVersion: number; createdAt: Date;
};

function view(row: Row): MicoRoutineView {
  return {
    id: row.id, name: row.name, active: row.active, timezone: row.timezone,
    cron: row.crons[0] ?? null, watch: row.watch != null,
    nextRunAt: row.nextRunAt?.toISOString() ?? null, lastRunAt: row.lastRunAt?.toISOString() ?? null,
    version: row.scriptVersion, createdAt: row.createdAt.toISOString(),
  };
}

/** The digest of what a body asks for, so the same body replayed changes nothing. */
function bodyDigest(input: MicoRoutinePutInput): string {
  const canonical = JSON.stringify({
    prompt: input.prompt.trim(), schedule: sortKeys(input.schedule), timezone: input.timezone ?? null,
    runIn: input.runIn ?? null, paused: input.paused ?? false,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => [key, sortKeys(v)]));
  }
  return value;
}

function validName(raw: string): string | null {
  const name = raw.trim();
  return name && name.length <= MICO_ROUTINE_NAME_MAX_LENGTH && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

export function mountMicoRoutinesHttp(app: Hono, deps: Deps) {
  const { prisma } = deps;
  const unavailable = (c: { json: (body: unknown, status: 404) => Response }) =>
    c.json({ error: "Mico unavailable" }, 404);

  async function mainThreadId(scope: Credential): Promise<string | null> {
    const main = await prisma.thread.findFirst({
      where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId },
      select: { id: true },
    });
    return main?.id ?? null;
  }

  async function ownRoutine(scope: Credential, id: string) {
    return prisma.routine.findFirst({
      where: { id, botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId, createdByTokenId: scope.id },
      select: routineSelect,
    });
  }

  /** Counts the attempt first, so refused and accepted writes share the hourly limit. */
  async function admitWrite(scope: Credential, action: string, routineName?: string) {
    if (await countMicoRoutineWrites(prisma, scope.botId) >= MICO_ROUTINE_WRITES_LIMIT) return false;
    await recordMicoRoutineWrite(prisma, scope, { action, outcome: "attempt", routineName });
    return true;
  }
  const settle = (scope: Credential, action: string, outcome: string, entry: { routineId?: string; routineName?: string; detail?: string } = {}) =>
    recordMicoRoutineWrite(prisma, scope, { action, outcome, ...entry }).catch(() => undefined);

  app.get("/api/v1/micos/:botId/routines", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoRoutine(prisma, c.req.param("botId"), c.req.header("authorization"));
    if (!scope) return unavailable(c);
    return runAsTenant(scope, async () => {
      const rows = await prisma.routine.findMany({
        where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId, createdByTokenId: scope.id },
        select: routineSelect, orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      return c.json({ routines: rows.map(view), limits: {
        maxRoutines: scope.maxRoutines, namePrefix: scope.namePrefix,
        minIntervalMinutes: scope.minIntervalMinutes, allowWatch: scope.allowWatch,
        expiresAt: scope.expiresAt.toISOString(),
      } });
    });
  });

  app.put("/api/v1/micos/:botId/routines/by-name/:name", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoRoutine(prisma, c.req.param("botId"), c.req.header("authorization"));
    if (!scope) return unavailable(c);
    const name = validName(c.req.param("name"));
    if (!name) return c.json({ error: "Invalid routine name" }, 400);
    const raw = await readBoundedBody(c.req.raw, MICO_ROUTINE_MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: "Payload too large" }, 413);
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
    const parsed = MicoRoutinePutInputSchema.safeParse(json);
    if (!parsed.success) return c.json({ error: "Invalid routine", issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
    const input = parsed.data;

    return runAsTenant(scope, async () => {
      if (!await admitWrite(scope, "put", name)) {
        return c.json({ error: "Hourly write limit reached" }, 429, { "retry-after": "3600" });
      }
      const refuse = (status: 400 | 409 | 422, error: string, code: string) => {
        void settle(scope, "put", "refused", { routineName: name, detail: code });
        return c.json({ error, code }, status);
      };
      if (scope.namePrefix && !name.startsWith(scope.namePrefix)) {
        return refuse(422, `Names must start with "${scope.namePrefix}"`, "name_prefix");
      }
      const schedule = { ...input.schedule };
      const hasWatch = schedule.watch !== undefined;
      if (hasWatch) {
        if (!scope.allowWatch) return refuse(422, "This token may not create change watches", "watch_not_allowed");
        if (commandWatchFromTool(schedule.watch) !== undefined) {
          return refuse(422, "Command watches need the owner's approval in Mycellios", "watch_command");
        }
      }
      const timezone = input.timezone ?? await userTimeZone(prisma, scope.userId);
      if (!hasWatch) {
        const gap = minimumRepeatMinutes(schedule, timezone);
        if (!gap.ok) return refuse(400, gap.error, "invalid_schedule");
        if (gap.minutes !== null && gap.minutes < scope.minIntervalMinutes) {
          return refuse(422, `This token repeats at most every ${scope.minIntervalMinutes} minutes`, "interval_too_short");
        }
      }
      const digest = bodyDigest(input);
      const mine = await prisma.routine.findFirst({
        where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId, createdByTokenId: scope.id, name },
        select: routineSelect,
      });
      const threadId = await mainThreadId(scope);
      if (!threadId) return refuse(422, "This Mico has no main chat", "no_main_chat");

      if (mine) {
        if (mine.ownerEditedAt) return refuse(409, "The owner edited this routine", "owner_modified");
        if (input.expectedVersion !== undefined && input.expectedVersion !== mine.scriptVersion) {
          return refuse(409, "The routine changed since that version", "version_conflict");
        }
        if (mine.scriptDigest === digest) {
          void settle(scope, "put", "unchanged", { routineId: mine.id, routineName: name });
          return c.json({ routine: view(mine), changed: false });
        }
        const result = await updateScheduleFromTool(deps, {
          spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, threadId,
          routineId: mine.id, prompt: input.prompt, timezone: input.timezone,
          runIn: input.runIn, active: !(input.paused ?? false), schedule: hasWatch ? {} : schedule,
        });
        if ("error" in result) return refuse(422, String(result.error), "rejected");
        const row = await prisma.routine.update({
          where: { id: mine.id },
          data: { scriptVersion: { increment: 1 }, scriptDigest: digest },
          select: routineSelect,
        });
        void settle(scope, "put", "updated", { routineId: mine.id, routineName: name });
        return c.json({ routine: view(row), changed: true });
      }

      // A credential named like a managed routine's provenance (refused at issue; older ones may
      // remain) never writes that name into a routine: it could pass for the brief, a look or a review.
      if (isReservedCredentialName(scope.name)) {
        return refuse(422, "Rename this credential: names starting with \"mycellios:\" are reserved", "reserved_name");
      }
      const owned = await prisma.routine.count({
        where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId, createdByTokenId: scope.id },
      });
      if (owned >= scope.maxRoutines) {
        return refuse(422, `This token may own at most ${scope.maxRoutines} routines`, "routine_limit");
      }
      const created = await createScheduleFromTool(deps, {
        spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, threadId,
        runIn: input.runIn, name, prompt: input.prompt, timezone, schedule,
        provenance: { createdByTokenId: scope.id, createdByTokenName: scope.name, scriptVersion: 1, scriptDigest: digest },
      });
      if ("error" in created || !("routineId" in created)) {
        return refuse(409, "error" in created ? String(created.error) : "Could not create the routine", "rejected");
      }
      if (input.paused) {
        await updateScheduleFromTool(deps, {
          spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, threadId,
          routineId: created.routineId, active: false, schedule: {},
        });
      }
      const row = await prisma.routine.findFirst({ where: { id: created.routineId }, select: routineSelect });
      void settle(scope, "put", "created", { routineId: created.routineId, routineName: name });
      return row ? c.json({ routine: view(row), changed: true }, 201) : unavailable(c);
    });
  });

  for (const action of ["pause", "resume"] as const) {
    app.post(`/api/v1/micos/:botId/routines/:id/${action}`, async (c) => {
      c.header("cache-control", "private, no-store");
      const scope = await authenticateMicoRoutine(prisma, c.req.param("botId"), c.req.header("authorization"));
      const id = c.req.param("id");
      if (!scope || id.length > 128) return unavailable(c);
      return runAsTenant(scope, async () => {
        const mine = await ownRoutine(scope, id);
        if (!mine) return c.json({ error: "Routine not found" }, 404);
        if (!await admitWrite(scope, action, mine.name)) {
          return c.json({ error: "Hourly write limit reached" }, 429, { "retry-after": "3600" });
        }
        if (mine.ownerEditedAt) {
          void settle(scope, action, "refused", { routineId: id, routineName: mine.name, detail: "owner_modified" });
          return c.json({ error: "The owner edited this routine", code: "owner_modified" }, 409);
        }
        const threadId = await mainThreadId(scope);
        if (!threadId) return c.json({ error: "This Mico has no main chat" }, 422);
        const result = await updateScheduleFromTool(deps, {
          spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, threadId,
          routineId: id, active: action === "resume", schedule: {},
        });
        if ("error" in result) {
          void settle(scope, action, "refused", { routineId: id, routineName: mine.name, detail: "rejected" });
          return c.json({ error: String(result.error), code: "rejected" }, 422);
        }
        const row = await prisma.routine.update({
          where: { id }, data: { scriptVersion: { increment: 1 } }, select: routineSelect,
        });
        void settle(scope, action, "ok", { routineId: id, routineName: mine.name });
        return c.json({ routine: view(row) });
      });
    });
  }

  app.delete("/api/v1/micos/:botId/routines/:id", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoRoutine(prisma, c.req.param("botId"), c.req.header("authorization"));
    const id = c.req.param("id");
    if (!scope || id.length > 128) return unavailable(c);
    return runAsTenant(scope, async () => {
      const mine = await ownRoutine(scope, id);
      if (!mine) return c.json({ error: "Routine not found" }, 404);
      if (!await admitWrite(scope, "delete", mine.name)) {
        return c.json({ error: "Hourly write limit reached" }, 429, { "retry-after": "3600" });
      }
      if (mine.ownerEditedAt) {
        void settle(scope, "delete", "refused", { routineId: id, routineName: mine.name, detail: "owner_modified" });
        return c.json({ error: "The owner edited this routine", code: "owner_modified" }, 409);
      }
      const result = await cancelScheduleFromTool(deps, {
        spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, routineId: id,
      });
      if ("error" in result) return c.json({ error: String(result.error) }, 404);
      void settle(scope, "delete", "ok", { routineId: id, routineName: mine.name });
      return c.json({ ok: true });
    });
  });
}
