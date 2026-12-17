import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

// A fresh loopback cluster and synthetic accounts only. No existing database, models or keys.
process.env.RAKAZO_PROJECT_LOCAL = "1";
process.env.CONTENT_ENCRYPTION = "off";
const { createDb, asSystem, createThreadEvents, ensureRoutineThread, isOwnedRoutineThread, routineDeliveryRouting, claimMicoRun, controlWorkTree, workStatus, isOwnedWorkflowThread, stopWorkflowExecution,
  archiveRoutineThreadInTransaction, followRoutineRenameInTransaction, loadRunHistoryMessages, createRepos, runAsTenant } = await import("@mycellios/db");
const { createWorkflowExecution, reconcileWorkflowExecutions } = await import("../packages/adapters/src/workflows.js");
const { executeWorkflowTool } = await import("../packages/adapters/src/workflow-tools.js");
const { acquireComputerExecutionLease, releaseComputerExecutionLease } = await import("../packages/adapters/src/computer-lifecycle.js");
const { deliverWebhookEvent, inboundDeliveryClientNonce } = await import("../apps/api/src/webhook-inbound.js");
const { routinesRoutes } = await import("../apps/api/src/routes/routines.js");
const { findPendingRoutineTick, routineTimerNonce } = await import("../packages/adapters/src/routine-coalescing.js");
const server = createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port; await new Promise<void>(resolve => server.close(() => resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-routine-acceptance-"));
const password = randomBytes(24).toString("hex");
const database = new EmbeddedPostgres({ databaseDir: path.join(directory, "pg"), port, user: "postgres", password,
  persistent: true, autoRehydrateSymlinks: true, onLog: () => {}, onError: () => {} });
let db: ReturnType<typeof createDb> | undefined;
const checks: string[] = [];
try {
  await database.initialise(); await database.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "db", "push", "--config", "packages/db/prisma.config.ts"],
    { windowsHide: true, env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url }, maxBuffer: 1024 * 1024 });
  const sql = database.getPgClient(); await sql.connect();
  try {
    const address = await sql.query("SHOW listen_addresses");
    assert.match(address.rows[0].listen_addresses, /^(localhost|127\.0\.0\.1|::1)$/);
    await sql.query('DROP TABLE "routine_delivery_receipts"');
    await sql.query(await readFile("packages/db/prisma/migrations/20261104200000_routine_delivery_routing/migration.sql", "utf8"));
    checks.push("actual additive routing migration applies to an isolated PostgreSQL schema");
    await sql.query('ALTER TABLE bots DROP COLUMN "taskConcurrency"');
    await sql.query(await readFile("packages/db/prisma/migrations/20261105100000_mico_concurrency/migration.sql", "utf8"));
    // Every later table that references workflows is dropped by name and rebuilt by its own migration, so a new
    // dependent table fails here loudly instead of silently losing its owned foreign key.
    await sql.query('DROP TABLE workflow_webhooks; DROP TABLE workflow_versions; DROP TABLE workflow_executions; DROP TABLE workflows');
    for (const migration of ["20261105101000_workflow_canvas", "20261125200000_workflow_revision_history",
      "20261125210000_workflow_signed_webhooks", "20261202120000_slack_workflow_reply"])
      await sql.query(await readFile(`packages/db/prisma/migrations/${migration}/migration.sql`, "utf8"));
    checks.push("actual additive Mico concurrency and workflow migrations apply with owned foreign keys");
    await sql.query('ALTER TABLE runs DROP COLUMN quiet, DROP COLUMN "missedRuns", DROP COLUMN "missedReason"');
    await sql.query('ALTER TABLE routines DROP COLUMN "pausedByRunId", DROP COLUMN "pausedByRunAt"');
    await sql.query(await readFile("packages/db/prisma/migrations/20261122180000_routine_run_markers/migration.sql", "utf8"));
    const added = await sql.query(`SELECT table_name, column_name, column_default, is_nullable FROM information_schema.columns
      WHERE (table_name = 'runs' AND column_name IN ('quiet', 'missedRuns', 'missedReason'))
        OR (table_name = 'routines' AND column_name IN ('pausedByRunId', 'pausedByRunAt')) ORDER BY table_name, column_name`);
    assert.equal(added.rows.length, 5);
    assert.deepEqual(added.rows.filter((row: { is_nullable: string }) => row.is_nullable === "NO").map((row: { column_name: string }) => row.column_name).sort(), ["missedRuns", "quiet"]);
    checks.push("actual additive routine run migration applies with not-quiet, nothing-missed defaults");
  } finally { await sql.end(); }
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-routine-acceptance" });
  const prisma = asSystem(db.prisma, "isolated routine acceptance fixtures");
  const suffix = randomUUID();
  const scope = { spaceId: `space-${suffix}`, userId: `owner-${suffix}` };
  await prisma.user.create({ data: { id: scope.userId, name: "Synthetic owner", email: `${suffix}@example.invalid` } });
  await prisma.organization.create({ data: { id: `org-${suffix}`, name: "Synthetic", slug: suffix, createdAt: new Date() } });
  await prisma.space.create({ data: { id: scope.spaceId, name: "Synthetic", organizationId: `org-${suffix}` } });
  await prisma.member.create({ data: { id: `member-${suffix}`, organizationId: `org-${suffix}`, userId: scope.userId, role: "owner", createdAt: new Date() } });
  await prisma.spaceMember.create({ data: { id: `membership-${suffix}`, ...scope, organizationId: `org-${suffix}`, role: "owner", createdAt: new Date() } });
  const bot = await prisma.bot.create({ data: { ...scope, name: "Synthetic Mico", color: "#10B981", thread: { create: { ...scope } } }, include: { thread: true } });
  const routines = await Promise.all(["A", "B"].map(name => prisma.routine.create({ data: {
    ...scope, botId: bot.id, name: `Synthetic ${name}`, prompt: `Synthetic ${name} task`, crons: [], active: true,
    webhookEnabled: true, modelProvider: "openai-compatible", modelId: `synthetic-${name}`,
  } })));
  const archivedBot = await prisma.bot.create({ data: { ...scope, name: "Archived Mico", color: "#10B981", archivedAt: new Date() } });
  await prisma.routine.create({ data: { ...scope, botId: archivedBot.id, name: "Archived routine", prompt: "Hidden", crons: [] } });
  const authed = { routines: new Proxy({}, { get: () => ({ handler: (fn: unknown) => fn }) }) };
  const mentions = routinesRoutes({ deps: { prisma }, authed } as never).routines.mentions as unknown as
    (input: { context: { actor: typeof scope } }) => Promise<unknown>;
  const expected = routines.map(({ id, botId, name, crons }) => ({ id, botId, name, crons })).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(await mentions({ context: { actor: scope } }), expected);
  assert.deepEqual(await mentions({ context: { actor: { ...scope, userId: "foreign" } } }), []);
  assert.deepEqual(await mentions({ context: { actor: { ...scope, spaceId: "foreign" } } }), []);
  checks.push("one routine mention query omits prompt fields, archived Micos and routines of other owners or Spaces");
  const [one, duplicate] = await Promise.all([ensureRoutineThread(prisma, scope, routines[0]!.id), ensureRoutineThread(prisma, scope, routines[0]!.id)]);
  assert.equal(one.id, duplicate.id); assert.notEqual(one.id, bot.thread!.id);
  const own = await prisma.thread.findUniqueOrThrow({ where: { id: one.id } });
  assert.equal(await isOwnedRoutineThread(prisma, scope, own), true);
  await assert.rejects(ensureRoutineThread(prisma, { ...scope, userId: "foreign" }, routines[0]!.id));
  assert.equal(await isOwnedRoutineThread(prisma, { ...scope, spaceId: "foreign" }, own), false);
  checks.push("concurrent first preparation creates one private thread and refuses another owner or Space");
  const events = createThreadEvents(prisma);
  const jobs: unknown[] = [];
  const deps = { prisma, events, jobs: { enqueue: async (job: unknown) => { jobs.push(job); } } };
  const target = { bot: { id: bot.id, ...scope }, threadId: bot.thread!.id };
  const input = { source: "webhook" as const, idempotencyKey: "synthetic-delivery", prompt: "Untrusted synthetic event data", routines };
  await Promise.all([deliverWebhookEvent(deps, target, input), deliverWebhookEvent(deps, target, input)]);
  assert.equal(await prisma.run.count({ where: { botId: bot.id } }), 2);
  assert.equal(await prisma.message.count({ where: { threadId: bot.thread!.id } }), 0);
  const runs = await prisma.run.findMany({ where: { botId: bot.id }, include: { thread: true }, orderBy: { modelId: "asc" } });
  assert.equal(new Set(runs.map(run => run.threadId)).size, 2);
  assert.deepEqual(runs.map(run => run.modelId), ["synthetic-A", "synthetic-B"]);
  assert.ok(runs.every(run => run.modelPinned && run.routineId && run.thread.taskBotId === bot.id));
  assert.equal(await prisma.routineDeliveryReceipt.count({ where: { botId: bot.id } }), 1);
  checks.push("duplicate signed delivery produces one run per routine with independent models and no primary-chat messages");
  await events.clearThread({ ...scope, botId: bot.id, threadId: one.id });
  const later = await prisma.routine.create({ data: { ...scope, botId: bot.id, name: "Synthetic C", prompt: "Do not run on an earlier delivery", crons: [], active: true, webhookEnabled: true } });
  await deliverWebhookEvent(deps, target, { ...input, routines: [...routines, later] });
  assert.equal(await prisma.run.count({ where: { botId: bot.id } }), 2);
  assert.equal(await prisma.message.count({ where: { threadId: one.id } }), 0);
  assert.equal(await prisma.run.count({ where: { routineId: later.id } }), 0);
  checks.push("clearing history or adding another routine cannot replay an accepted delivery or change its recipients");
  const old = await events.sendUserMessage({ ...scope, botId: bot.id, threadId: bot.thread!.id, blocks: [{ kind: "text", text: "Synthetic legacy event" }],
    prompt: "Synthetic legacy event", trigger: "webhook", clientNonce: inboundDeliveryClientNonce("webhook", bot.id, "legacy-delivery") });
  const reply = await deliverWebhookEvent(deps, target, { ...input, idempotencyKey: "legacy-delivery" });
  assert.equal(reply.runId, old.runId);
  assert.equal(await prisma.run.count({ where: { botId: bot.id } }), 3);
  checks.push("an older shared-chat delivery is acknowledged without replaying it into new threads");
  const frozen = await routineDeliveryRouting(prisma, { ...scope, botId: bot.id }, { source: "webhook", keyDigest: "a".repeat(64), routineIds: [routines[0]!.id] });
  const unchanged = await routineDeliveryRouting(prisma, { ...scope, botId: bot.id }, { source: "webhook", keyDigest: "a".repeat(64), routineIds: [later.id] });
  assert.deepEqual(unchanged.routineIds, frozen.routineIds);
  await assert.rejects(routineDeliveryRouting(prisma, { ...scope, userId: "foreign", botId: bot.id }, { source: "webhook", keyDigest: "a".repeat(64), routineIds: [] }));
  checks.push("routing receipts retain their first recipients and enforce Mico ownership");
  await deliverWebhookEvent(deps, target, { ...input, source: "github", routines: [], idempotencyKey: "github-disabled" });
  await prisma.routine.update({ where: { id: later.id }, data: { githubEnabled: true } });
  const ignored = await deliverWebhookEvent(deps, target, { ...input, source: "github", routines: [later], idempotencyKey: "github-disabled" });
  assert.equal(ignored.runId, null);
  assert.equal(await prisma.run.count({ where: { routineId: later.id } }), 0);
  checks.push("a GitHub delivery ignored before routines were enabled stays ignored on retry");
  const timer = await prisma.routine.create({ data: { ...scope, botId: bot.id, name: "Upgrade timer", prompt: "Synthetic timer", crons: ["* * * * *"], active: true } });
  const timerThread = await ensureRoutineThread(prisma, scope, timer.id);
  const timerRuns = [];
  for (const [index, threadId] of [bot.thread!.id, timerThread.id].entries()) {
    const task = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId, prompt: timer.prompt, status: "queued" } });
    timerRuns.push(await prisma.run.create({ data: { ...scope, botId: bot.id, threadId, taskId: task.id, routineId: timer.id,
      status: "queued", trigger: "routine", clientNonce: routineTimerNonce(timer.id, new Date(1000 + index).toISOString()), createdAt: new Date(1000 + index) } }));
  }
  const retained = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM routines WHERE id = ${timer.id} FOR UPDATE`;
    return findPendingRoutineTick(tx, { ...scope, botId: bot.id, routineId: timer.id, threadId: timerThread.id,
      legacyPrimaryThreadId: bot.thread!.id, prompt: timer.prompt });
  });
  assert.equal(retained?.id, timerRuns[0]!.id);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: timerRuns[0]!.id } })).threadId, bot.thread!.id);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: timerRuns[1]!.id } })).status, "cancelled");
  assert.equal(retained?.cancelledEvents?.[0]?.threadId, timerThread.id);
  checks.push("upgrade catch-up retains unattempted timer work in its original thread without creating another tick");
  const slots = [];
  for (let n = 0; n < 6; n++) {
    const thread = await prisma.thread.create({ data: { ...scope, taskBotId: bot.id, projectKey: `mico:${bot.id}`, taskKey: `mico-task:${bot.id}:${n}` } });
    const task = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: thread.id, prompt: "Synthetic concurrency", status: "queued" } });
    slots.push(await prisma.run.create({ data: { ...scope, botId: bot.id, taskId: task.id, threadId: thread.id, status: "queued", trigger: "user" } }));
  }
  const claim = (run: typeof slots[number]) => claimMicoRun(prisma, run, { id: run.id, status: "queued", leaseFence: 0 },
    { status: "leased", leaseOwner: "synthetic-worker", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 60000) });
  const claims = await Promise.all(slots.map(claim)); assert.equal(claims.filter(value => value.count === 1).length, 4);
  const held = slots.find((_, index) => claims[index]!.count === 1)!;
  await prisma.run.updateMany({ where: { botId: bot.id, id: { not: held.id }, status: "leased" }, data: { status: "completed", leaseOwner: null, leaseExpiresAt: null } });
  const duplicateTask = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: held.threadId, prompt: "Same conversation", status: "queued" } });
  const duplicateRun = await prisma.run.create({ data: { ...scope, botId: bot.id, taskId: duplicateTask.id, threadId: held.threadId, status: "queued", trigger: "user" } });
  assert.equal((await claim(duplicateRun)).count, 0);
  const waiting = slots.find((_, index) => claims[index]!.count === 0)!;
  // The legacy native rule (one Codex turn in total) holds only with native concurrency off; it is on by
  // default now and its lanes are covered by packages/db/src/mico-concurrency.test.ts.
  const nativeConcurrency = process.env.MYCELLIOS_NATIVE_CONCURRENCY;
  process.env.MYCELLIOS_NATIVE_CONCURRENCY = "false";
  try {
    await prisma.bot.update({ where: { id: bot.id }, data: { agentEngine: "codex" } });
    assert.equal((await claim(waiting)).count, 0);
  } finally {
    if (nativeConcurrency === undefined) delete process.env.MYCELLIOS_NATIVE_CONCURRENCY;
    else process.env.MYCELLIOS_NATIVE_CONCURRENCY = nativeConcurrency;
  }
  await prisma.bot.update({ where: { id: bot.id }, data: { agentEngine: "pi", taskConcurrency: 1 } });
  assert.equal((await claim(waiting)).count, 0);
  assert.equal((await claimMicoRun(prisma, { ...waiting, userId: "foreign" }, { id: waiting.id }, { status: "leased" })).count, 0);
  await prisma.run.updateMany({ where: { botId: bot.id, status: "leased" }, data: { status: "completed", leaseOwner: null, leaseExpiresAt: null } });
  assert.equal((await claimMicoRun(prisma, { ...waiting, threadId: held.threadId }, { id: waiting.id, status: "queued" }, { status: "leased" })).count, 0);
  checks.push("simultaneous workers admit at most four Mico lanes, preserve one turn per thread, and enforce native/owner/configured limits");
  const computer = await prisma.computer.create({ data: { ...scope, scope: "team", scopeKey: `synthetic:${suffix}`, homeKey: `synthetic:${suffix}`, kind: "docker", state: "running" } });
  await prisma.bot.update({ where: { id: bot.id }, data: { computerId: computer.id } });
  const firstLease = await acquireComputerExecutionLease(prisma, { computerId: computer.id, botId: bot.id, runId: held.id });
  assert.ok(firstLease);
  await assert.rejects(acquireComputerExecutionLease(prisma, { computerId: computer.id, botId: bot.id, runId: waiting.id }));
  await releaseComputerExecutionLease(prisma, firstLease);
  const nextLease = await acquireComputerExecutionLease(prisma, { computerId: computer.id, botId: bot.id, runId: waiting.id });
  assert.ok(nextLease); await releaseComputerExecutionLease(prisma, nextLease);
  checks.push("parallel conversation admission never shares the same Mico computer lease across runs");
  const delegated = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: bot.thread!.id, prompt: "Synthetic parent", status: "queued", delegationState: "waiting" } });
  const child = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: held.threadId, prompt: "Synthetic child", status: "queued", parentTaskId: delegated.id, delegationRootId: delegated.id, delegationState: "queued" } });
  await controlWorkTree(prisma, { ...scope, email: "not-a-Prisma-field" } as typeof scope, { taskId: child.id, expectedRevision: child.delegationRevision, action: "pause" });
  const paused = await prisma.task.findUniqueOrThrow({ where: { id: child.id } }); assert.equal(paused.paused, true);
  await assert.rejects(controlWorkTree(prisma, scope, { taskId: child.id, expectedRevision: child.delegationRevision, action: "cancel" }));
  await prisma.task.update({ where: { id: child.id }, data: { workStopPending: false } });
  await controlWorkTree(prisma, scope, { taskId: child.id, expectedRevision: paused.delegationRevision, action: "cancel" });
  const cancelled = await prisma.task.findUniqueOrThrow({ where: { id: child.id } }); assert.equal(cancelled.delegationState, "cancelled");
  await assert.rejects(controlWorkTree(prisma, scope, { taskId: child.id, expectedRevision: cancelled.delegationRevision, action: "resume" }));
  assert.ok((await workStatus(prisma, { ...scope, taskId: delegated.id })).some(value => value.id === child.id && value.delegationState === "cancelled"));
  checks.push("delegated controls preserve version fences, reject stale changes and never silently resume cancelled work");
  const graph = { nodes: [
    { id: "start", kind: "trigger", trigger: "manual", title: "Start", text: "approved", x: 0, y: 0 },
    { id: "condition", kind: "condition", title: "Decision", text: "", x: 200, y: 0, condition: { operator: "contains", value: "approved" } },
    { id: "agent", kind: "agent", botId: bot.id, title: "Mico", text: "Synthetic task", x: 400, y: 0 },
    { id: "no", kind: "output", title: "No", text: "Rejected", x: 400, y: 200 },
    { id: "result", kind: "output", title: "Result", text: "", x: 600, y: 0 },
  ], edges: [{ id: "a", from: "start", to: "condition" }, { id: "b", from: "condition", to: "agent", branch: "yes" }, { id: "c", from: "condition", to: "no", branch: "no" }, { id: "d", from: "agent", to: "result" }] };
  const flow = await executeWorkflowTool(prisma, scope, "save_workflow", { name: "Synthetic workflow", graph }, "synthetic-save");
  const replayFlow = await executeWorkflowTool(prisma, scope, "save_workflow", { name: "Synthetic workflow", graph }, "synthetic-save");
  assert.equal((flow as { id: string }).id, (replayFlow as { id: string }).id);
  const flowId = (flow as { id: string }).id;
  // run_workflow starts only from the owner's own request: a leased chat turn whose message names the workflow.
  const ownerRequest = async (key: string) => {
    const thread = await prisma.thread.create({ data: { ...scope, taskBotId: bot.id, projectKey: `mico:${bot.id}`, taskKey: `mico-task:${bot.id}:${key}` } });
    const sent = await events.sendUserMessage({ ...scope, botId: bot.id, threadId: thread.id, blocks: [{ kind: "text", text: "Run Synthetic workflow" }],
      prompt: "Run Synthetic workflow", trigger: "user" });
    const lease = { leaseOwner: "synthetic-worker", leaseFence: 1 };
    await prisma.run.update({ where: { id: sent.runId! }, data: { status: "running", ...lease, leaseExpiresAt: new Date(Date.now() + 600000) } });
    return { ...scope, ...lease, id: sent.runId!, taskId: sent.taskId!, botId: bot.id, threadId: thread.id };
  };
  const request = await ownerRequest("workflow-execute");
  await assert.rejects(executeWorkflowTool(prisma, scope, "run_workflow", { id: flowId, expectedVersion: 1, triggerId: "start" }, "unrequested-execute"), /owner's direct request/);
  const execution = await executeWorkflowTool(prisma, scope, "run_workflow", { id: flowId, expectedVersion: 1, triggerId: "start" }, "synthetic-execute", request) as { id: string };
  await reconcileWorkflowExecutions(prisma, deps.jobs);
  const stepRun = await prisma.run.findFirstOrThrow({ where: { clientNonce: `workflow:${execution.id}:agent` }, include: { thread: true } });
  assert.equal(stepRun.thread.taskBotId, bot.id); assert.notEqual(stepRun.threadId, bot.thread!.id);
  assert.equal(await isOwnedWorkflowThread(prisma, scope, stepRun.thread), true);
  await reconcileWorkflowExecutions(prisma, deps.jobs);
  assert.equal(await prisma.run.count({ where: { clientNonce: stepRun.clientNonce } }), 1);
  await prisma.message.create({ data: { threadId: stepRun.threadId, role: "bot", seq: 1, runId: stepRun.id, blocks: [{ kind: "text", text: "Synthetic verified result" }] } });
  await prisma.run.update({ where: { id: stepRun.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, deps.jobs);
  const finished = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: execution.id } });
  assert.equal(finished.status, "completed");
  assert.equal((finished.steps as Record<string, { status: string }>).no?.status, "skipped");
  assert.match((finished.steps as Record<string, { output?: string }>).result?.output ?? "", /Synthetic verified result/);
  await assert.rejects(executeWorkflowTool(prisma, { ...scope, userId: "foreign" }, "run_workflow", { id: flowId, expectedVersion: 1, triggerId: "start" }, "foreign-execute", request), /No original owner request/);
  await assert.rejects(executeWorkflowTool(prisma, scope, "save_workflow", { id: flowId, expectedVersion: 99, name: "Stale edit", graph }, "stale-save"));
  checks.push("workflows resume durable steps exactly once, use private Mico conversations, select a condition branch and retain output across reconciliations");
  checks.push("workflow tools enforce ownership, the owner's own request to run, deterministic creation identity and optimistic graph versions");
  const stoppedExecution = await executeWorkflowTool(prisma, scope, "run_workflow", { id: flowId, expectedVersion: 1, triggerId: "start" }, "synthetic-stop",
    await ownerRequest("workflow-stop")) as { id: string };
  await reconcileWorkflowExecutions(prisma, deps.jobs);
  const stoppedRun = await prisma.run.findFirstOrThrow({ where: { clientNonce: `workflow:${stoppedExecution.id}:agent` } });
  await assert.rejects(stopWorkflowExecution(prisma, { ...scope, userId: "foreign" }, stoppedExecution.id));
  await stopWorkflowExecution(prisma, scope, stoppedExecution.id);
  await stopWorkflowExecution(prisma, scope, stoppedExecution.id);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: stoppedRun.id } })).status, "cancelled");
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: stoppedRun.taskId } })).workStopPending, true);
  await reconcileWorkflowExecutions(prisma, deps.jobs);
  assert.equal(await prisma.run.count({ where: { clientNonce: stoppedRun.clientNonce } }), 1);
  checks.push("workflow Stop atomically cancels its exact runs and persists teardown across retries and reconciliation");
  // Routine runs in their own conversation leave a marker in the main chat (specs/mico-routine-runs).
  const brief = await prisma.routine.create({ data: { ...scope, botId: bot.id, name: "Synthetic brief", prompt: "Synthetic brief", crons: [], active: true, webhookEnabled: true } });
  const briefThread = await ensureRoutineThread(prisma, scope, brief.id);
  const mainId = bot.thread!.id;
  const finishBrief = async (options: { quiet?: boolean; reportedFailure?: string; text?: string; nonce?: string; pauses?: boolean }) => {
    const task = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: briefThread.id, prompt: brief.prompt, status: "running" } });
    const run = await prisma.run.create({ data: { ...scope, botId: bot.id, threadId: briefThread.id, taskId: task.id, routineId: brief.id,
      trigger: "routine", status: "running", leaseOwner: "synthetic-worker", leaseFence: 1, startedAt: new Date(), clientNonce: options.nonce ?? null } });
    const attempt = await prisma.attempt.create({ data: { runId: run.id, fence: 1, status: "running" } });
    // What schedule_update records when the run turns its own routine off.
    if (options.pauses) await prisma.routine.update({ where: { id: brief.id }, data: { active: false, pausedByRunId: run.id, pausedByRunAt: run.startedAt } });
    const finished = await events.finalizeRun({ spaceId: scope.spaceId, threadId: briefThread.id, botId: bot.id, runId: run.id, taskId: task.id,
      attemptId: attempt.id, leaseOwner: "synthetic-worker", leaseFence: 1, outcome: "completed",
      blocks: options.text ? [{ kind: "text", text: options.text }] : [], quiet: options.quiet, reportedFailure: options.reportedFailure });
    assert.ok(finished);
    return prisma.run.findUniqueOrThrow({ where: { id: run.id } });
  };
  const roster = async () => (await runAsTenant(scope, () => createRepos(db!.prisma).listBots({ ...scope, email: "owner@example.invalid", isDeploymentOwner: false })))
    .find(row => row.id === bot.id)!;
  const markers = () => prisma.message.findMany({ where: { threadId: mainId, clientNonce: { startsWith: "routine-run:" } }, orderBy: { seq: "asc" } });
  await prisma.thread.update({ where: { id: mainId }, data: { unread: false } });
  const beforeBot = await roster();
  const quietRun = await finishBrief({ quiet: true });
  assert.equal(quietRun.quiet, true);
  await assert.rejects(prisma.run.update({ where: { id: quietRun.id }, data: { missedReason: "later" } }));
  await prisma.run.update({ where: { id: quietRun.id }, data: { missedRuns: 2, missedReason: "offline" } });
  checks.push("the missed-run reason accepts only offline or busy");
  let marked = await markers();
  assert.equal(marked.length, 1);
  assert.deepEqual(marked[0]!.blocks, [{ kind: "routine_run", fromBotId: bot.id, routineId: brief.id, routineName: "Synthetic brief",
    taskId: briefThread.id, runId: quietRun.id, status: "quiet" }]);
  assert.equal(marked[0]!.role, "system");
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: mainId } })).unread, false);
  const afterBot = await roster();
  assert.equal(afterBot.unread, false);
  assert.equal(afterBot.preview, beforeBot.preview);
  assert.equal(afterBot.updatedAt, beforeBot.updatedAt);
  checks.push("a quiet routine run adds a folded marker that is never unread and keeps the Mico's preview and place");
  const reported = await finishBrief({ text: "Synthetic news" });
  assert.equal(reported.quiet, false);
  marked = await markers();
  assert.equal((marked[1]!.blocks as Array<{ status: string }>)[0]!.status, "reported");
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: mainId } })).unread, true);
  assert.equal(await prisma.message.count({ where: { threadId: mainId, role: "bot" } }), 0);
  assert.equal(await prisma.message.count({ where: { threadId: briefThread.id, runId: reported.id, role: "bot" } }), 1);
  assert.equal((await roster()).preview, "Synthetic brief");
  const reason = "The synthetic source refused the login, so nothing was checked.";
  const failed = await finishBrief({ text: "Could not check today.", reportedFailure: reason, quiet: true });
  assert.equal(failed.status, "failed"); assert.equal(failed.error, reason); assert.equal(failed.quiet, false);
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: failed.taskId } })).status, "failed");
  assert.equal(await prisma.message.count({ where: { threadId: briefThread.id, runId: failed.id, role: "bot" } }), 1);
  marked = await markers();
  assert.equal((marked[2]!.blocks as Array<{ status: string }>)[0]!.status, "failed");
  assert.equal(marked.length, 3);
  checks.push("a reported routine run marks the main chat unread and keeps its answer in the routine conversation");
  checks.push("routine_report_failure ends the run failed with its reason while keeping its reply");
  const history = await loadRunHistoryMessages(prisma, { id: "synthetic-next-turn", threadId: mainId }, 50);
  assert.equal(history.some(message => message.clientNonce?.startsWith("routine-run:")), false);
  checks.push("routine run markers never enter the main chat model history");
  await prisma.thread.update({ where: { id: mainId }, data: { unread: false } });
  const pausing = await finishBrief({ pauses: true, quiet: true });
  assert.equal(pausing.quiet, false);
  assert.equal((await markers()).at(-1)!.blocks && ((await markers()).at(-1)!.blocks as Array<{ status: string }>)[0]!.status, "paused");
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: mainId } })).unread, true);
  checks.push("a run that pauses its own routine is never a silent marker, even with nothing else to say");
  const legacyTask = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: mainId, prompt: "Legacy target", status: "running" } });
  const legacyRun = await prisma.run.create({ data: { ...scope, botId: bot.id, threadId: mainId, taskId: legacyTask.id, routineId: brief.id,
    trigger: "routine", status: "running", leaseOwner: "synthetic-worker", leaseFence: 1 } });
  const legacyAttempt = await prisma.attempt.create({ data: { runId: legacyRun.id, fence: 1, status: "running" } });
  await events.finalizeRun({ spaceId: scope.spaceId, threadId: mainId, botId: bot.id, runId: legacyRun.id, taskId: legacyTask.id,
    attemptId: legacyAttempt.id, leaseOwner: "synthetic-worker", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Legacy" }] });
  assert.equal((await markers()).length, 4);
  checks.push("runs in an older main-chat target add no marker; each run in its own conversation adds exactly one");
  await prisma.routine.update({ where: { id: brief.id }, data: { active: true, pausedByRunId: null, pausedByRunAt: null } });
  await prisma.$transaction(tx => followRoutineRenameInTransaction(tx, { ...brief, threadId: briefThread.id, name: "Renamed brief" }));
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: briefThread.id } })).title, "Renamed brief");
  await prisma.thread.update({ where: { id: briefThread.id }, data: { title: "My own name", titleSource: "user" } });
  await prisma.$transaction(tx => followRoutineRenameInTransaction(tx, { ...brief, threadId: briefThread.id, name: "Renamed again" }));
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: briefThread.id } })).title, "My own name");
  await prisma.$transaction(tx => followRoutineRenameInTransaction(tx, { ...brief, threadId: mainId, name: "Never the main chat" }));
  assert.notEqual((await prisma.thread.findUniqueOrThrow({ where: { id: mainId } })).title, "Never the main chat");
  checks.push("a routine conversation follows routine renames unless the person named it; other targets keep their title");
  await prisma.thread.update({ where: { id: briefThread.id }, data: { archivedAt: new Date() } });
  await ensureRoutineThread(prisma, scope, brief.id, { reopen: false });
  assert.ok((await prisma.thread.findUniqueOrThrow({ where: { id: briefThread.id } })).archivedAt);
  await ensureRoutineThread(prisma, scope, brief.id);
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: briefThread.id } })).archivedAt, null);
  checks.push("a run brings an archived routine conversation back; a change check that starts no run does not");
  await prisma.routine.update({ where: { id: brief.id }, data: { threadId: null } });
  assert.equal((await ensureRoutineThread(prisma, scope, brief.id)).id, briefThread.id);
  assert.equal((await prisma.routine.findUniqueOrThrow({ where: { id: brief.id } })).threadId, briefThread.id);
  await prisma.routine.update({ where: { id: brief.id }, data: { threadId: mainId } });
  assert.equal((await ensureRoutineThread(prisma, scope, brief.id)).id, mainId);
  checks.push("a routine moved to the main chat runs there; moved back it reuses its own conversation, never a second one");
  // Deleted while it runs in the main chat: its own conversation is still archived.
  const briefRow = await prisma.routine.findUniqueOrThrow({ where: { id: brief.id } });
  assert.equal(await prisma.$transaction(tx => archiveRoutineThreadInTransaction(tx, { ...briefRow, userId: "foreign" })), false);
  await prisma.$transaction(async tx => {
    assert.equal(await archiveRoutineThreadInTransaction(tx, briefRow), true);
    await tx.routine.delete({ where: { id: brief.id } });
  });
  const kept = await prisma.thread.findUniqueOrThrow({ where: { id: briefThread.id } });
  assert.ok(kept.archivedAt);
  assert.equal(await prisma.message.count({ where: { threadId: briefThread.id } }), 2);
  assert.equal((await prisma.thread.findUniqueOrThrow({ where: { id: mainId } })).archivedAt, null);
  checks.push("deleting a routine archives its own conversation with its history, never another owner's or the main chat");
  const rls = database.getPgClient(); await rls.connect();
  try {
    await rls.query('CREATE ROLE routine_receipt_probe NOLOGIN');
    await rls.query('GRANT SELECT, INSERT ON routine_delivery_receipts, workflows, workflow_executions TO routine_receipt_probe');
    await rls.query('SET ROLE routine_receipt_probe');
    await rls.query("SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false)", [scope.spaceId, scope.userId]);
    assert.ok(Number((await rls.query('SELECT count(*) AS count FROM routine_delivery_receipts')).rows[0].count) > 0);
    assert.ok(Number((await rls.query('SELECT count(*) AS count FROM workflows')).rows[0].count) > 0);
    assert.ok(Number((await rls.query('SELECT count(*) AS count FROM workflow_executions')).rows[0].count) > 0);
    await rls.query("SELECT set_config('app.user_id', 'foreign', false)");
    assert.equal(Number((await rls.query('SELECT count(*) AS count FROM routine_delivery_receipts')).rows[0].count), 0);
    assert.equal(Number((await rls.query('SELECT count(*) AS count FROM workflows')).rows[0].count), 0);
    assert.equal(Number((await rls.query('SELECT count(*) AS count FROM workflow_executions')).rows[0].count), 0);
    await rls.query("SELECT set_config('app.space_id', 'foreign', false), set_config('app.user_id', $1, false)", [scope.userId]);
    assert.equal(Number((await rls.query('SELECT count(*) AS count FROM routine_delivery_receipts')).rows[0].count), 0);
    await assert.rejects(rls.query('INSERT INTO routine_delivery_receipts (id, "spaceId", "userId", "botId", source, "keyDigest", "routineIds") VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(), scope.spaceId, scope.userId, bot.id, "webhook", "b".repeat(64), []]));
    checks.push("PostgreSQL RLS denies receipt reads and writes from a different owner or Space");
  } finally { await rls.end(); }
  const result = { passed: true, checks, productionAccess: false, modelsCalled: false, receipt: path.join(directory, "result.json") };
  await writeFile(result.receipt, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
} finally {
  if (db) { await db.prisma.$disconnect(); await db.pool.end(); }
  await database.stop();
}
