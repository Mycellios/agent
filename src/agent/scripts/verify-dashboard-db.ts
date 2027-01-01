// Qualifies dashboard synchronization, scheduled reads and protected links against a fresh loopback
// PostgreSQL with the actual migrations and a runtime role without superuser or RLS bypass.
// Synthetic data only; never point it at a real database.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Actor } from "@mycellios/contracts";
import {
  asSystem,
  createDb,
  IsolationError,
  LocalKeyProvider,
  runAsTenant,
  sharedArtifactByToken,
} from "@mycellios/db";
import { createArtifactStore } from "@mycellios/adapters";
import EmbeddedPostgres from "embedded-postgres";
import {
  SHARED_ARTIFACT_CSP,
  artifactShareHttp,
  getArtifactShare,
  shareArtifact,
  unshareArtifact,
} from "../apps/api/src/artifact-shares.js";

process.env.MYCELLIOS_ISOLATED_DATABASE = "1";
const socket = createServer();
await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = (socket.address() as { port: number }).port;
await new Promise<void>((resolve) => socket.close(() => resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-artifact-shares-"));
const password = randomBytes(24).toString("hex");
const database = new EmbeddedPostgres({
  databaseDir: path.join(directory, "pg"),
  port,
  user: "postgres",
  password,
  persistent: true,
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
});
let db: ReturnType<typeof createDb> | undefined;
const checks: string[] = [];
try {
  await database.initialise();
  await database.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(
    process.execPath,
    [
      path.resolve("node_modules/prisma/build/index.js"),
      "db",
      "push",
      "--config",
      "packages/db/prisma.config.ts",
    ],
    {
      windowsHide: true,
      env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url },
      maxBuffer: 1024 * 1024,
    },
  );
  const sql = database.getPgClient();
  await sql.connect();
  try {
    // Recreate this table from its actual migration, not a db-push approximation.
    await sql.query(
      "DROP TABLE artifact_shares, artifact_protected_shares, dashboard_drafts, dashboard_items, dashboard_states CASCADE",
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261120230000_artifact_shares/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261227210000_dashboard_sync/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261228160000_artifact_share_rollback_compat/migration.sql",
        "utf8",
      ),
    );
    const guards = await sql.query(
      `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
       AND tgrelid IN ('artifact_shares'::regclass, 'artifact_protected_shares'::regclass)`,
    );
    assert.deepEqual(guards.rows, [{ tgname: "guard_protected_share" }]);
    const secured = await sql.query(
      `SELECT relname FROM pg_class WHERE relrowsecurity AND relforcerowsecurity
       AND relname IN ('artifact_shares', 'artifact_protected_shares') ORDER BY relname`,
    );
    assert.deepEqual(secured.rows, [
      { relname: "artifact_protected_shares" },
      { relname: "artifact_shares" },
    ]);
    await sql.query(
      `CREATE ROLE share_test LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO share_test; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO share_test`,
    );
  } finally {
    await sql.end();
  }
  checks.push(
    "actual migrations applied to fresh loopback PostgreSQL; runtime role has no superuser or RLS bypass",
  );

  db = createDb(`postgresql://share_test:${password}@127.0.0.1:${port}/postgres`, {
    encryptContent: true,
    keyProvider: new LocalKeyProvider([{ id: "synthetic", key: randomBytes(32) }]),
    applicationName: "artifact-shares-qualification",
  });
  const prisma = db.prisma;
  const system = asSystem(prisma, "synthetic artifact share fixtures");
  const org = randomUUID(),
    space = randomUUID();
  await system.organization.create({
    data: { id: org, name: "Synthetic", slug: org, createdAt: new Date() },
  });
  await system.space.create({ data: { id: space, organizationId: org, name: "Synthetic" } });
  const owner = { userId: randomUUID(), spaceId: space } as Actor;
  const other = { userId: randomUUID(), spaceId: space } as Actor;
  const roles = await runAsTenant(
    owner,
    () =>
      prisma.$queryRaw`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  assert.deepEqual(roles, [{ rolname: "share_test", rolsuper: false, rolbypassrls: false }]);
  console.log("Verified share_test runtime role without superuser or RLS bypass");
  for (const actor of [owner, other]) {
    await system.user.create({
      data: { id: actor.userId, name: "Synthetic", email: `${actor.userId}@example.invalid` },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: org,
        userId: actor.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        ...actor,
        organizationId: org,
        role: "member",
        createdAt: new Date(),
      },
    });
  }

  const store = createArtifactStore(path.join(directory, "data"), prisma, {});

  const bot = await system.bot.create({ data: { ...owner, name: "Dashboard", color: "blue" } });
  const thread = await system.thread.create({ data: { ...owner, botId: bot.id } });
  const scope = { ...owner, botId: bot.id, threadId: thread.id };
  const task = await system.task.create({
    data: { ...scope, prompt: "Dashboard", status: "completed" },
  });
  const run = await system.run.create({
    data: { ...scope, taskId: task.id, trigger: "user", status: "completed" },
  });
  const { saveDashboardEntry } = await import("../packages/adapters/src/dashboard.js");
  const { listDashboard, syncDashboard } = await import("../apps/api/src/dashboard.js");
  const write = (title: string) =>
    runAsTenant(owner, () =>
      saveDashboardEntry(
        { prisma, artifacts: store },
        { ...scope, runId: run.id, operationId: randomUUID() },
        { key: "panel", title, content: { kind: "live", source: "completed_runs" } },
      ),
    );
  const a = await write("Test");
  const b = await write("Updated");
  const rows = await runAsTenant(owner, () => listDashboard(prisma, owner));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.familyId, a.artifactId);
  assert.equal(rows[0]?.id, b.artifactId);
  assert.equal(rows[0]?.version, 2);
  assert.equal(rows[0]?.liveValue, 1);
  assert.deepEqual(await runAsTenant(other, () => listDashboard(prisma, other)), []);
  const familyId = a.artifactId;
  const layout = { main: familyId, order: [familyId], sizes: { [familyId]: "2x2" } };
  const save = () =>
    runAsTenant(owner, () =>
      syncDashboard(prisma, owner, { kind: "layout", write: { revision: 0, value: layout } }),
    );
  assert.deepEqual((await Promise.all([save(), save()])).map((r) => r.conflict).sort(), [
    false,
    true,
  ]);
  assert.deepEqual(
    (await runAsTenant(owner, () => syncDashboard(prisma, owner, { kind: "layout" }))).value,
    layout,
  );
  assert.equal(
    (await runAsTenant(other, () => syncDashboard(prisma, other, { kind: "layout" }))).revision,
    0,
  );
  const value = {
    nonce: randomUUID(),
    comment: "private draft text",
    notes: [{ section: 0, title: "intro", version: 1, text: "earlier" }],
    choices: [],
  };
  const draft = (revision: number, comment: string, clearVersion?: number) =>
    runAsTenant(owner, () =>
      syncDashboard(prisma, owner, {
        kind: "draft",
        familyId,
        write: { revision, value: { ...value, comment }, clearVersion },
      }),
    );
  await draft(0, value.comment);
  assert.equal((await draft(1, "", 1)).conflict, true);
  assert.equal((await draft(1, "client B")).conflict, false);
  assert.equal((await draft(1, "client A")).conflict, true);
  await assert.rejects(
    runAsTenant(other, () => syncDashboard(prisma, other, { kind: "draft", familyId })),
    IsolationError,
  );
  assert.equal(await runAsTenant(other, () => prisma.dashboardDraft.count()), 0);
  const raw = await runAsTenant(owner, () => prisma.$queryRaw`SELECT value FROM dashboard_drafts`);
  assert(!JSON.stringify(raw).includes("client B"));
  console.log("Dashboard isolated, encrypted, optimistic layout/draft races and stale clear OK");
  const share = (id: string, pw?: string | null) =>
    runAsTenant(owner, () => shareArtifact({ prisma }, owner, id, pw));
  const { token } = await share(familyId);
  const secret = "contraseña-privada";
  assert.equal((await share(familyId, secret)).token, token);
  assert.equal(await system.artifactShare.count(), 0);
  assert.equal(await runAsTenant(other, () => prisma.artifactProtectedShare.count()), 0);
  const app = artifactShareHttp(prisma, store);
  const address = "/api/shared/" + token;
  const post = (password: string) =>
    app.request(address, { method: "POST", body: new URLSearchParams({ password }) });
  for (const method of ["GET", "HEAD"]) {
    const r = await app.request(address, { method });
    assert.equal(r.status, 200);
    assert(!/Test|Updated|mico-panel/.test(await r.text()));
    assert.match(r.headers.get("content-security-policy") ?? "", /form-action 'self'/);
  }
  assert.equal((await post("notright")).status, 403);
  const pinned = await post(secret.normalize("NFD"));
  assert.equal(pinned.status, 200);
  assert.equal(pinned.headers.get("set-cookie"), null);
  assert.equal(pinned.headers.get("content-security-policy"), SHARED_ARTIFACT_CSP);
  assert.match(await pinned.text(), /Test/);
  assert.equal((await share(b.artifactId)).protected, true);
  assert.match(await (await post(secret)).text(), /Updated/);
  await share(b.artifactId, secret + "2");
  assert.equal((await post(secret)).status, 403);
  for (let i = 0; i < 7; i++) assert.equal((await post("incorrect")).status, 403);
  assert.equal((await post(secret + "2")).status, 429);
  assert.equal((await share(b.artifactId, null)).token, token);
  assert.equal(await system.artifactProtectedShare.count(), 0);
  await Promise.all([share(familyId, secret), share(b.artifactId)]);
  assert.equal(await system.artifactShare.count(), 0);
  await runAsTenant(owner, () => unshareArtifact({ prisma }, owner, familyId));
  assert.equal((await app.request(address)).status, 404);
  console.log("Password pin, NFC, rotation, throttling, parallel updates and revocation OK");

  // Reproduce the public upsert and delete from 9a3548f6 against the migrated schema.
  // Both releases use sharedArtifactByToken. This test does not start the old binary.
  const snapshot = async (html: string, root?: string, version = 1) => {
    const bytes = new TextEncoder().encode(html);
    const stored = await store.put(
      { name: "report.html", mimeType: "text/html", bytes },
      {
        operationId: "fixture",
        traceId: "fixture",
        spaceId: space,
        userId: owner.userId,
        botId: "fixture",
        signal: new AbortController().signal,
      },
    );
    const id = randomUUID();
    await system.artifact.create({
      data: {
        ...owner,
        id,
        name: "report.html",
        mimeType: "text/html",
        size: bytes.byteLength,
        hash: stored.hash,
        storageKey: stored.id,
        rootArtifactId: root ?? null,
        version,
      },
    });
    return id;
  };
  const v1 = await snapshot("<h1>version one</h1>");
  const v2 = await snapshot("<h1>version two</h1>", v1, 2);
  const family = { rootArtifactId: v1 };
  const legacyShare = (id: string) =>
    runAsTenant(owner, () =>
      prisma.artifactShare.upsert({
        where: family,
        create: {
          id: randomUUID(),
          token: randomBytes(32).toString("base64url"),
          rootArtifactId: v1,
          artifactId: id,
          spaceId: owner.spaceId,
          userId: owner.userId,
        },
        update: { artifactId: id },
        select: {
          token: true,
          artifactId: true,
          updatedAt: true,
          artifact: { select: { version: true } },
        },
      }),
    );
  const legacyRead = async (token: string) =>
    (await sharedArtifactByToken(prisma, token))?.artifact.id ?? null;
  const legacyRevoke = () =>
    runAsTenant(owner, () => prisma.artifactShare.deleteMany({ where: family }));
  const revoke = () => runAsTenant(owner, () => unshareArtifact({ prisma }, owner, v2));
  const listed = () => runAsTenant(owner, () => getArtifactShare({ prisma }, owner, v1));
  const publicLink = () => system.artifactShare.findUnique({ where: family });
  const protectedLink = () => system.artifactProtectedShare.findUnique({ where: family });
  const reader = artifactShareHttp(prisma, store);
  const open = async (token: string, password?: string) => {
    const response = await reader.request(
      "/api/shared/" + token,
      password === undefined
        ? undefined
        : { method: "POST", body: new URLSearchParams({ password }) },
    );
    return { status: response.status, body: await response.text() };
  };
  const one = { status: 200, body: "<h1>version one</h1>" };
  const two = { status: 200, body: "<h1>version two</h1>" };
  // The old reader finds nothing for a protected token and the new one asks for the password.
  const assertPrivate = async (token: string) => {
    assert.equal(await legacyRead(token), null);
    const prompt = await open(token);
    assert.equal(prompt.status, 200);
    assert.match(prompt.body, /<form method="post">/);
    assert(!/version (one|two)/.test(prompt.body));
  };

  const locked = await share(v1, secret);
  assert.equal(locked.protected, true);
  const rolledBack = await legacyShare(v2);
  assert.match(rolledBack.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(rolledBack.token, locked.token);
  assert.equal(await legacyRead(rolledBack.token), v2);
  assert.deepEqual(await open(rolledBack.token), two);
  await assertPrivate(locked.token);
  assert.deepEqual(await open(locked.token, secret), one);
  const visible = await listed();
  assert.equal(visible?.token, rolledBack.token);
  assert.equal(visible?.artifactId, v2);
  assert.equal(visible?.protected, false);
  // Sharing again from the old release moves its own link only.
  assert.equal((await legacyShare(v1)).token, rolledBack.token);
  assert.deepEqual(await open(rolledBack.token), one);
  assert.equal((await protectedLink())?.token, locked.token);

  const repinned = await share(v2);
  assert.equal(repinned.token, locked.token);
  assert.equal(repinned.protected, true);
  assert.equal(await publicLink(), null);
  assert.equal((await open(rolledBack.token)).status, 404);
  await assertPrivate(locked.token);
  assert.deepEqual(await open(locked.token, secret), two);

  const second = await legacyShare(v1);
  assert(![locked.token, rolledBack.token].includes(second.token));
  const rotated = await share(v1, secret + "2");
  assert.equal(rotated.token, locked.token);
  assert.equal(rotated.protected, true);
  assert.equal(await publicLink(), null);
  assert.equal((await open(second.token)).status, 404);
  await assertPrivate(locked.token);
  assert.equal((await open(locked.token, secret)).status, 403);
  assert.deepEqual(await open(locked.token, secret + "2"), one);

  const third = await legacyShare(v1);
  assert.equal((await legacyRevoke()).count, 1);
  assert.equal((await open(third.token)).status, 404);
  await assertPrivate(locked.token);
  const fourth = await legacyShare(v1);
  await revoke();
  assert.equal(await publicLink(), null);
  assert.equal(await protectedLink(), null);
  assert.equal((await open(fourth.token)).status, 404);
  assert.equal((await open(locked.token)).status, 404);
  assert.equal((await open(locked.token, secret + "2")).status, 404);

  const alone = await legacyShare(v1);
  await assert.rejects(
    runAsTenant(owner, () =>
      prisma.artifactProtectedShare.create({
        data: {
          ...owner,
          ...family,
          id: randomUUID(),
          artifactId: v1,
          token: randomBytes(32).toString("base64url"),
          salt: "synthetic",
          digest: "synthetic",
        },
      }),
    ),
    /Share family already in use/,
  );
  assert.equal(await protectedLink(), null);
  assert.deepEqual(await open(alone.token), one);
  await revoke();
  console.log("Rollback shares keep protected tokens private, get their own link and retire OK");

  // Hold the contested row until both releases queue on it, so each order really overlaps.
  const race = async <A, B>(
    table: "artifacts" | "artifact_shares",
    id: string,
    first: () => Promise<A>,
    then: () => Promise<B>,
  ) => {
    const gate = database.getPgClient();
    await gate.connect();
    const settle = async <T>(work: Promise<T>) => (await Promise.allSettled([work]))[0]!;
    const queued = async (count: number) => {
      const deadline = Date.now() + 3000;
      for (;;) {
        const waiting = await gate.query(
          "SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted",
        );
        if (waiting.rows[0].n === count) return;
        assert(Date.now() < deadline, `writer ${count} never reached the lock on ${table}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try {
      await gate.query("BEGIN");
      const held = await gate.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [id]);
      assert.equal(held.rowCount, 1);
      const a = settle(first());
      await queued(1);
      const b = settle(then());
      await queued(2);
      await gate.query("COMMIT");
      return [await a, await b] as const;
    } finally {
      await gate.end();
    }
  };
  const done = <T>(result: PromiseSettledResult<T>) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  };
  const protect = () => share(v1, secret);
  const publish = () => legacyShare(v2);

  // No public link yet, password first. The old upsert then adds a separate link.
  {
    const [mine, old] = await race("artifacts", v1, protect, publish);
    const token = done(mine).token;
    assert.notEqual(done(old).token, token);
    assert.equal((await protectedLink())?.token, token);
    assert.equal((await publicLink())?.token, done(old).token);
    await assertPrivate(token);
    assert.deepEqual(await open(done(old).token), two);
    await revoke();
  }
  // No public link yet, old upsert first. The password takes over its link.
  {
    const [old, mine] = await race("artifacts", v1, publish, protect);
    assert.equal(done(mine).token, done(old).token);
    assert.equal(done(mine).protected, true);
    assert.equal(await publicLink(), null);
    await assertPrivate(done(mine).token);
    await revoke();
  }
  // Existing public link, old upsert first. It moves the link before the password takes it.
  {
    const { token } = await legacyShare(v1);
    const [old, mine] = await race("artifact_shares", (await publicLink())!.id, publish, protect);
    assert.equal(done(old).token, token);
    assert.equal(done(mine).token, token);
    assert.equal(await publicLink(), null);
    await assertPrivate(token);
    await revoke();
  }
  // Existing public link, password first. The old upsert finds its row gone and must fail
  // instead of putting the now protected token back in the public table.
  {
    const { token } = await legacyShare(v1);
    const [mine, old] = await race("artifact_shares", (await publicLink())!.id, protect, publish);
    assert.equal(done(mine).token, token);
    assert.equal(old.status, "rejected");
    assert.equal(old.status === "rejected" && old.reason.code, "P2025");
    assert.equal(await publicLink(), null);
    await assertPrivate(token);
    await revoke();
  }
  await system.artifact.delete({ where: { id: v1 } });
  assert.equal(await system.artifactShare.count(), 0);
  assert.equal(await system.artifactProtectedShare.count(), 0);
  console.log("Old upserts racing a password never leave one token in both tables OK");
  const { dashboardSources, scheduleDashboard, refreshDashboards, dashboardReadings } =
    await import("../packages/adapters/src/dashboard-refresh.js");
  const { runAsSystem } = await import("@mycellios/db");
  const { prepareApiInstall, InstalledConnectorProvider } =
    await import("../packages/adapters/src/installed-connectors.js");
  const base = "https://93.184.216.34";
  const prepared = await prepareApiInstall({
    source: base + "/openapi.json",
    config: { openApi: true, auth: { type: "none" } },
    remote: {
      fetch: async () => Response.json({
        openapi: "3.1.0",
        servers: [{ url: base }],
        paths: {
          "/unknown": { get: { operationId: "get_count" } },
          "/paid": { get: { operationId: "get_paid", "x-mycellios-cost-micros": 1 } },
          "/invalid": { get: { operationId: "get_invalid", "x-mycellios-cost-micros": "0" } },
          "/write": { post: { operationId: "write", "x-mycellios-cost-micros": 0 } },
          "/count": { get: { operationId: "get_free", "x-mycellios-cost-micros": 0,
            parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }] } },
        },
      }),
    },
  });
  const install = await system.capabilityInstall.create({
    data: { ...owner, kind: "api", name: "Fixture", source: prepared.source,
      config: JSON.parse(JSON.stringify(prepared.config)) },
  });
  const sources = await runAsTenant(owner, () => dashboardSources(prisma, owner));
  assert.equal(sources.length, 1);
  const { install: installId, signature, tool } = sources[0]!;
  const source = { install: installId, signature, tool };
  const input = {
    familyId,
    source: { ...source, minutes: 5, path: "counts.0.total", args: { limit: 1 } },
  };
  await runAsTenant(owner, () => scheduleDashboard(prisma, owner, input));
  const { dashboardRoutines, linkDashboardRoutine, routineDashboardTargets, updateRoutineDashboard } =
    await import("../packages/adapters/src/dashboard-routines.js");
  const { lookupDashboard, dashboardToolHelp } = await import("../packages/adapters/src/dashboard.js");
  const deps = { prisma, artifacts: store };
  // Exercise the complete report as advertised to a Mico, including a timer
  // changing its underlying data while the owner's shared version stays fixed.
  const pinnedBoard = { ...dashboardToolHelp().board.example, body: "Pinned" };
  const updatedBoard = structuredClone(pinnedBoard);
  updatedBoard.body = "Private update";
  updatedBoard.board.datasets[0]!.rows.push(["Private region", 75, 63]);
  const report = await runAsTenant(owner, () => saveDashboardEntry(deps,
    { ...scope, runId: run.id, operationId: randomUUID() },
    { key: "digest", title: "Weekly", content: pinnedBoard }));
  const reportId = report.artifactId;
  assert.equal(report.open, `/app/${bot.id}?view=dashboard&report=${reportId}`);
  const pin = await share(reportId);
  const reportDraft = { kind: "draft" as const, familyId: reportId };
  await runAsTenant(owner, () => syncDashboard(prisma, owner, {
    ...reportDraft, write: { revision: 0, value },
  }));
  const routineId = randomUUID();
  const routineThread = await system.thread.create({ data: {
    ...owner, taskBotId: bot.id, taskKey: "routine:" + routineId, projectKey: "routine:" + routineId,
  } });
  const timer = { ...owner, botId: bot.id, threadId: routineThread.id, name: "Synthetic weekly",
    prompt: "Synthetic", crons: ["0 9 * * 1"], active: true, nextRunAt: new Date(Date.now() + 60000) };
  const routine = await system.routine.create({ data: { ...timer, id: routineId } });
  const foreign = await system.routine.create({ data: { ...timer, threadId: null, userId: other.userId } });
  const change = (id: string, card = reportId) => runAsTenant(owner, () =>
    linkDashboardRoutine(prisma, owner, { familyId: card, routineId: id }));
  const inspect = () => runAsTenant(owner, () => dashboardRoutines(prisma, owner, reportId));
  assert.deepEqual((await inspect()).options.map((r) => r.id), [routineId]);
  await assert.rejects(change(foreign.id), IsolationError);
  await assert.rejects(runAsTenant(other, () => dashboardRoutines(prisma, other, reportId)), IsolationError);
  const routineScope = { ...scope, threadId: routineThread.id };
  const taskRow = await system.task.create({ data: { ...routineScope, prompt: "Synthetic", status: "running" } });
  const routineTick = async () => {
    const row = await system.run.create({ data: { ...routineScope, taskId: taskRow.id, trigger: "routine",
      routineId, status: "running", clientNonce: "routine-timer:" + routineId + ":" + new Date().toISOString() } });
    return { ...routineScope, runId: row.id, routineId, fence: row.leaseFence };
  };
  const previous = await routineTick();
  await change(routineId);
  assert.deepEqual(await system.routine.findUnique({ where: { id: routineId } }), routine);
  assert.equal(await system.run.count({ where: { routineId } }), 1);
  assert.deepEqual(await runAsTenant(owner, () => routineDashboardTargets(prisma, previous)), []);
  await assert.rejects(runAsTenant(owner, () => scheduleDashboard(prisma, owner,
    { ...input, familyId: reportId })), IsolationError);
  await assert.rejects(runAsTenant(owner, () => scheduleDashboard(prisma, owner,
    { familyId: reportId, source: null })), IsolationError);
  const rawLink = await runAsTenant(owner, () => prisma.$queryRaw`SELECT value FROM dashboard_items WHERE "familyId"=${reportId}`);
  assert(!JSON.stringify(rawLink).includes(routineId));
  const currentTick = await routineTick();
  const allowed = await runAsTenant(owner, () => routineDashboardTargets(prisma, currentTick));
  assert.deepEqual(allowed.map((r) => r.familyId), [reportId]);
  const update = (context = currentTick, card = reportId) => runAsTenant(owner, () =>
    updateRoutineDashboard(deps, context, allowed, {
      action: "update", familyId: card, content: updatedBoard,
    }, randomUUID()));
  await assert.rejects(update(currentTick, familyId), IsolationError);
  await assert.rejects(update({ ...currentTick, routineId: foreign.id }), IsolationError);
  await assert.rejects(update({ ...currentTick, threadId: thread.id }), IsolationError);
  await assert.rejects(update({ ...currentTick, fence: 99 }), IsolationError);
  const manual = await system.run.create({ data: {
    ...routineScope, taskId: taskRow.id, trigger: "routine", routineId,
    status: "running", clientNonce: "routine-test:" + randomUUID(),
  } });
  await assert.rejects(update({ ...currentTick, runId: manual.id }), IsolationError);
  await system.thread.update({ where: { id: thread.id }, data: { archivedAt: new Date() } });
  await assert.rejects(update(), IsolationError);
  await system.thread.update({ where: { id: thread.id }, data: { archivedAt: null } });
  await Promise.all([update(), update()]);
  const latest = async () => (await runAsTenant(owner, () => listDashboard(prisma, owner, reportId)))[0]!;
  assert.equal((await latest()).version, 2);
  assert.equal((await latest()).threadId, thread.id);
  const read = (threadId: string) => runAsTenant(owner, () =>
    lookupDashboard(deps, { ...scope, threadId, operationId: randomUUID() }, "digest"));
  assert.deepEqual((await read(thread.id)).entry?.content, updatedBoard);
  assert.equal((await read(routineThread.id)).entry, undefined);
  assert.equal((await runAsTenant(owner, () => syncDashboard(prisma, owner, reportDraft))).revision, 1);
  const sharedBoard = await (await app.request("/api/shared/" + pin.token)).text();
  assert.match(sharedBoard, /Pinned/);
  assert.match(sharedBoard, /60 \/ 80/);
  assert.doesNotMatch(sharedBoard, /Private update|Private region|mico-panel:/);
  const next = await routineTick();
  await system.routine.update({ where: { id: routineId }, data: { active: false } });
  assert.equal((await inspect()).linked?.active, false);
  await assert.rejects(update(next), IsolationError);
  await runAsTenant(owner, async () => linkDashboardRoutine(prisma, owner,
    { familyId: reportId, unlink: (await inspect()).linked!.linkId }));
  assert.equal((await system.routine.findUnique({ where: { id: routineId } }))?.active, false);
  await system.routine.update({ where: { id: routineId }, data: { active: true } });
  await assert.rejects(update(next), IsolationError);
  await change(routineId);
  await assert.rejects(update(next), IsolationError);
  assert.deepEqual(await runAsTenant(owner, () => routineDashboardTargets(prisma, next)), []);
  assert.equal((await latest()).version, 2);
  await runAsTenant(owner, async () => linkDashboardRoutine(prisma, owner,
    { familyId: reportId, unlink: (await inspect()).linked!.linkId }));
  await runAsTenant(owner, () => scheduleDashboard(prisma, owner, { ...input, familyId: reportId }));
  await assert.rejects(change(routineId), IsolationError);
  await system.artifact.delete({ where: { id: reportId } });
  console.log("Encrypted future timer links, private updates, duplicate retries, revocation, original chat, draft and pin OK");
  let calls = 0;
  assert.equal(tool, "get_free");
  const connector = new InstalledConnectorProvider(prisma, {} as never, {
    fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), base + "/count?limit=1");
      assert.equal(init?.method, "GET");
      return Response.json({ counts: [{ total: 42 }] });
    },
  });
  const tick = () =>
    runAsSystem("dashboard test", () => refreshDashboards(prisma, connector));
  await Promise.all([tick(), tick()]);
  const current = async () =>
    (await runAsTenant(owner, () => dashboardReadings(prisma, owner)))[0]!;
  assert.equal(calls, 1);
  assert.equal((await current()).last, 42);
  await system.dashboardItem.updateMany({ data: { nextRunAt: new Date(0) } });
  // Revoke while the read is in flight. It must not replace the previous value.
  const revoking = {
    async *execute() {
      await system.userActionApprovalRule.create({
        data: {
          userId: owner.userId,
          effect: "require_approval",
          matchKind: "tool",
          matchValue: source.tool,
        },
      });
      yield { type: "result", data: { data: { counts: [{ total: 99 }] } } };
    },
  };
  await runAsSystem("dashboard revocation test", () =>
    refreshDashboards(prisma, revoking as never),
  );
  assert.equal((await current()).last, 42);
  assert((await current()).paused);
  assert.deepEqual(await runAsTenant(owner, () => dashboardSources(prisma, owner)), []);
  await system.userActionApprovalRule.deleteMany({ where: { userId: owner.userId } });
  await system.dashboardItem.updateMany({ data: { nextRunAt: new Date(0) } });
  await system.capabilityInstall.delete({ where: { id: install.id } });
  await tick();
  assert.equal(calls, 1);
  assert.equal((await current()).last, 42);
  assert((await current()).paused);
  await system.artifact.delete({ where: { id: familyId } });
  assert.equal(await system.dashboardItem.count(), 0);
  assert.equal(await system.dashboardDraft.count(), 0);
  console.log(
    "Only free installed reads, single lease, revocation, last good reading and deletion OK",
  );
} finally {
  try {
    await db?.prisma.$disconnect();
    await db?.pool.end();
  } finally {
    await database.stop();
    await rm(directory, { recursive: true, force: true });
  }
}
