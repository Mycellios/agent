import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { Hono } from "hono";
import pg from "pg";
import { mountMicoRoutinesHttp } from "../apps/api/src/mico-routines-http.js";

// specs/mico-routine-api: isolated PostgreSQL check of the migration, the owner-issued token, its
// limits, provenance, idempotency, owner conflicts, hourly limit, revocation and the kill switch.
process.env.NODE_ENV = "test";
const {
  asSystem, createDb, createThreadEvents, issueMicoRoutineToken, readMicoRoutineApiState,
  revokeMicoRoutineToken, pauseAllMicoRoutineApiRoutines,
} = await import("@mycellios/db");
const socket = createServer();
await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
const port = (socket.address() as { port: number }).port;
await new Promise<void>((done) => socket.close(() => done()));
const directory = await mkdtemp(join(tmpdir(), "mycellios-routine-api-"));
const password = randomBytes(24).toString("hex");
const postgres = new EmbeddedPostgres({
  databaseDir: join(directory, "pg"), port, user: "postgres", password,
  persistent: true, createPostgresUser: false, autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {},
});
let db: ReturnType<typeof createDb> | undefined;
try {
  await postgres.initialise();
  await postgres.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(process.execPath, [
    resolve("node_modules/prisma/build/index.js"), "db", "push", "--config", "packages/db/prisma.config.ts",
  ], { env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url }, windowsHide: true });
  const sql = new pg.Client({ connectionString: url });
  await sql.connect();
  try {
    // Replay the real migration over the schema-derived tables, so its SQL is what is verified.
    await sql.query('DROP TABLE "mico_routine_audit", "mico_routine_tokens"');
    await sql.query('DROP INDEX "routines_createdByTokenId_idx"');
    for (const column of ["createdByTokenId", "createdByTokenName", "scriptVersion", "scriptDigest", "ownerEditedAt"]) {
      await sql.query(`ALTER TABLE "routines" DROP COLUMN "${column}"`);
    }
    await sql.query(await readFile("packages/db/prisma/migrations/20261212180000_mico_routine_api/migration.sql", "utf8"));
    const policies = await sql.query("SELECT count(*)::int AS n FROM pg_policies WHERE tablename LIKE 'mico_routine_%'");
    assert.equal(policies.rows[0].n, 4);
    await assert.rejects(sql.query(`INSERT INTO "mico_routine_tokens"
      ("id","botId","spaceId","userId","name","digest","hint","minIntervalMinutes","expiresAt")
      VALUES ('x','none','s','u','n','d','h',5,now())`));
  } finally {
    await sql.end();
  }
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-routine-api" });
  const prisma = asSystem(db.prisma, "isolated routine API fixtures");
  const org = await prisma.organization.create({ data: { id: "routines-org", name: "Synthetic", slug: "routines-check", createdAt: new Date() } });
  const space = await prisma.space.create({ data: { id: "routines-space", name: "Synthetic", organizationId: org.id } });
  const user = await prisma.user.create({ data: { id: "routines-owner", name: "Owner", email: "owner@example.invalid" } });
  const bot = await prisma.bot.create({ data: { spaceId: space.id, userId: user.id, name: "Synthetic", color: "#10B981" } });
  const scope = { botId: bot.id, spaceId: space.id, userId: user.id };
  await prisma.thread.create({ data: scope });

  // Owner side: issue within limits, at most two tokens, owner only.
  assert.deepEqual((await readMicoRoutineApiState(prisma, scope))?.tokens, []);
  assert.equal(await readMicoRoutineApiState(prisma, { ...scope, userId: "other" }), null);
  const limits = (over: object = {}) => ({
    name: "ops", maxRoutines: 3, namePrefix: "ops-" as string | null, minIntervalMinutes: 60,
    allowWatch: false, expiresInDays: 90, ...over,
  });
  assert.equal((await issueMicoRoutineToken(prisma, { ...scope, userId: "other" }, limits())).status, "unavailable");
  const strict = await issueMicoRoutineToken(prisma, scope, limits());
  const loose = await issueMicoRoutineToken(prisma, scope,
    limits({ name: "second", maxRoutines: 1, namePrefix: null, minIntervalMinutes: 15, allowWatch: true }));
  assert.equal(strict.status, "issued");
  assert.equal(loose.status, "issued");
  if (strict.status !== "issued" || loose.status !== "issued") throw new Error("unreachable");
  const extra = await Promise.all([
    issueMicoRoutineToken(prisma, scope, limits({ name: "third" })),
    issueMicoRoutineToken(prisma, scope, limits({ name: "fourth" })),
  ]);
  assert.deepEqual(extra.map((item) => item.status), ["limit", "limit"]);
  assert.match(strict.token, /^mycr_[A-Za-z0-9_-]{43}$/);

  const app = new Hono();
  let wakeups = 0;
  mountMicoRoutinesHttp(app, {
    prisma: db.prisma, events: createThreadEvents(db.prisma),
    jobs: { enqueue: async () => { wakeups++; }, cancel: async () => {} } as never,
  });
  const base = `/api/v1/micos/${bot.id}/routines`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}`, "content-type": "application/json" });
  const put = (token: string, name: string, body: object) => app.request(`${base}/by-name/${encodeURIComponent(name)}`, {
    method: "PUT", headers: auth(token), body: JSON.stringify(body),
  });
  const daily = { prompt: "Review the nightly diff", schedule: { cron: "30 4 * * *" } };

  // Admission: no token, wrong kind, wrong Mico and a messaging-style token are all unavailable.
  assert.equal((await app.request(base)).status, 404);
  assert.equal((await app.request(base, { headers: auth("mycs_" + "a".repeat(43)) })).status, 404);
  assert.equal((await app.request("/api/v1/micos/other/routines", { headers: auth(strict.token) })).status, 404);
  assert.equal((await app.request(base, { headers: auth(strict.token) })).status, 200);

  // Create, provenance, idempotent replay and versions.
  const created = await put(strict.token, "ops-nightly-review", daily);
  assert.equal(created.status, 201);
  const first = (await created.json()).routine;
  assert.equal(first.version, 1);
  assert.equal(first.cron, "30 4 * * *");
  assert.equal(wakeups, 1);
  const stored = await prisma.routine.findUniqueOrThrow({ where: { id: first.id } });
  assert.equal(stored.createdByTokenId, strict.record.id);
  assert.equal(stored.createdByTokenName, "ops");
  const replay = await put(strict.token, "ops-nightly-review", daily);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).changed, false);
  assert.equal(wakeups, 1);
  const edited = await put(strict.token, "ops-nightly-review", { ...daily, prompt: "Review it twice" });
  assert.equal(edited.status, 200);
  const second = await edited.json();
  assert.equal(second.changed, true);
  assert.equal(second.routine.version, 2);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: first.id } })).prompt, "Review it twice");
  const stale = await put(strict.token, "ops-nightly-review", { ...daily, prompt: "Third", expectedVersion: 1 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "version_conflict");

  const refused = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  };
  const ownerRoutine = await prisma.routine.create({ data: {
    ...scope, name: "ops-owner", prompt: "Owner instructions", crons: ["0 1 * * *"], active: true, nextRunAt: new Date(Date.now() + 3600_000),
  } });
  assert.equal((await put(strict.token, "ops-owner", daily)).status, 409);

  // Limits the owner chose.
  await refused(await put(strict.token, "other-name", daily), 422, "name_prefix");
  await refused(await put(strict.token, "ops-fast", { ...daily, schedule: { every: 5, unit: "minutes" } }), 422, "interval_too_short");
  await refused(await put(strict.token, "ops-watch", { ...daily, schedule: { watch: { kind: "files", paths: ["inbox/"] } } }), 422, "watch_not_allowed");
  await refused(await put(loose.token, "watch-command", { ...daily, schedule: { watch: { kind: "command", command: "ls", every: 5, unit: "minutes" } } }), 422, "watch_command");
  assert.equal((await put(strict.token, "ops-once", { ...daily, schedule: { delayMinutes: 90 } })).status, 201);
  assert.equal((await put(strict.token, "ops-again", daily)).status, 201);
  await refused(await put(strict.token, "ops-fourth", daily), 422, "routine_limit");
  assert.equal((await put(loose.token, "fifteen", { ...daily, schedule: { every: 15, unit: "minutes" } })).status, 201);
  await refused(await put(loose.token, "sixteen", daily), 422, "routine_limit");

  // Reach: a token sees only what it created; the owner's routines stay hidden.
  const listed = await (await app.request(base, { headers: auth(strict.token) })).json();
  assert.deepEqual(listed.routines.map((row: { name: string }) => row.name).sort(), ["ops-again", "ops-nightly-review", "ops-once"]);
  const foreign = (path: string, method: string) => app.request(`${base}/${path}`, { method, headers: auth(strict.token) });
  assert.equal((await foreign(`${ownerRoutine.id}/pause`, "POST")).status, 404);
  assert.equal((await foreign(ownerRoutine.id, "DELETE")).status, 404);
  assert.equal((await foreign(`${(await prisma.routine.findFirstOrThrow({ where: { name: "fifteen" } })).id}/pause`, "POST")).status, 404);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: ownerRoutine.id } })).active, true);

  // Pause and resume, then the owner edits by hand and automation loses its reach.
  assert.equal((await (await foreign(`${first.id}/pause`, "POST")).json()).routine.active, false);
  assert.equal((await (await foreign(`${first.id}/resume`, "POST")).json()).routine.active, true);
  await prisma.routine.update({ where: { id: first.id }, data: { ownerEditedAt: new Date() } });
  await refused(await put(strict.token, "ops-nightly-review", { ...daily, prompt: "Overwrite" }), 409, "owner_modified");
  await refused(await foreign(`${first.id}/pause`, "POST"), 409, "owner_modified");
  await refused(await foreign(first.id, "DELETE"), 409, "owner_modified");
  assert.equal((await foreign((await prisma.routine.findFirstOrThrow({ where: { name: "ops-again" } })).id, "DELETE")).status, 200);
  assert.equal(await prisma.routine.count({ where: { name: "ops-again" } }), 0);

  // Expiry ends the token.
  await prisma.micoRoutineToken.update({ where: { id: loose.record.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await app.request(base, { headers: auth(loose.token) })).status, 404);

  // Audit trail and the hourly write limit, which refused attempts also use.
  const audit = await prisma.micoRoutineAudit.groupBy({ by: ["outcome"], where: { botId: bot.id }, _count: { _all: true } });
  const counts = Object.fromEntries(audit.map((row) => [row.outcome, row._count._all]));
  assert.ok(counts.created >= 4 && counts.refused >= 8 && counts.attempt >= 20, JSON.stringify(counts));
  await prisma.micoRoutineAudit.createMany({
    data: Array.from({ length: 60 }, () => ({ tokenId: strict.record.id, ...scope, action: "put", outcome: "attempt" })),
  });
  const limited = await put(strict.token, "ops-late", daily);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "3600");
  assert.equal((await app.request(base, { headers: auth(strict.token) })).status, 200);

  // Kill switch and revocation pause what a token created; a foreign owner cannot use either.
  assert.equal(await pauseAllMicoRoutineApiRoutines(prisma, { ...scope, userId: "other" }), null);
  const paused = await pauseAllMicoRoutineApiRoutines(prisma, scope);
  assert.ok(paused && paused.routineIds.length >= 2);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: ownerRoutine.id } })).active, true);
  await prisma.routine.update({ where: { id: first.id }, data: { active: true, nextRunAt: new Date(Date.now() + 3600_000) } });
  assert.equal(await revokeMicoRoutineToken(prisma, { ...scope, userId: "other" }, strict.record.id), null);
  const revoked = await revokeMicoRoutineToken(prisma, scope, strict.record.id);
  assert.deepEqual(revoked?.routineIds, [first.id]);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: first.id } })).active, false);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: first.id } })).createdByTokenId, strict.record.id);
  assert.equal((await app.request(base, { headers: auth(strict.token) })).status, 404);
  assert.equal(await revokeMicoRoutineToken(prisma, scope, strict.record.id), null);
  console.log("Mico routine API verified");
} finally {
  await db?.prisma.$disconnect().catch(() => undefined);
  await postgres.stop().catch(() => undefined);
}
