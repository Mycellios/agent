import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { Hono } from "hono";
import type { ArtifactStore, MessagingInboundMessage } from "@mycellios/adapter-kit";
import { exportWorkflowDraft, importWorkflowDraft } from "../apps/api/src/workflow-transfer.js";
import { receiveSlackWorkflowMention, validateSlackWorkflowActivation } from "../apps/api/src/workflow-slack.js";
import { deliverMessagingOutbound } from "../packages/adapters/src/messaging-delivery.js";
import { InstalledMessagingSurface } from "../packages/adapters/src/installed-messaging-surface.js";
import { MessagingTeamChatEmulator } from "../packages/adapters/src/messaging-team-chat-emulator.js";
import { EncryptedSecretStore } from "../packages/adapters/src/secrets.js";
import { mountWorkflowWebhooks, replaceWorkflowWebhook, revokeWorkflowWebhook, workflowWebhookPath } from "../apps/api/src/workflow-webhooks.js";
import { signRoutineEvent } from "../apps/api/src/routine-events.js";
import { saveWorkflowAnswer, workflowAnswerFields } from "../packages/adapters/src/workflow-answers.js";
import { workflowOutputDestinations, workflowOutputDestinationsAuthorized } from "../packages/adapters/src/workflow-output-messaging.js";
import { OPENAI_COMPATIBLE_PROVIDER_ID, WorkflowGraphSchema, productBrand } from "@mycellios/contracts";
import { userTurnMessageForRun } from "@mycellios/core";
import { loadCurrentTurnImages } from "../packages/adapters/src/executor.js";
import { createDb, asSystem, isOwnedWorkflowThread, runAsSystem } from "@mycellios/db";
import { createWorkflowExecution, decideWorkflowApproval, ownedWorkflow, reconcileWorkflowExecutions, restartWorkflowExecution, restoreWorkflowVersion, saveWorkflowRevision, snapshotWorkflow } from "../packages/adapters/src/workflows.js";
import { reconcileWorkflowVideo, recordWorkflowVideoQuote, waitingWorkflowVideo } from "../packages/adapters/src/workflow-video.js";

// Fresh synthetic loopback database only; never load existing accounts or .env.
process.env.RAKAZO_PROJECT_LOCAL = "1";
process.env.CONTENT_ENCRYPTION = "off";
const listener = createServer();
await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
const port = (listener.address() as { port: number }).port;
await new Promise<void>(resolve => listener.close(() => resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-workflow-thread-"));
const password = randomBytes(24).toString("hex");
const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, "pg"), port, user: "postgres", password, persistent: true, autoRehydrateSymlinks: true, onLog: () => {}, onError: () => {} });
let db: ReturnType<typeof createDb> | undefined;
try {
  await postgres.initialise(); await postgres.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "db", "push", "--config", "packages/db/prisma.config.ts"], { windowsHide: true, env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url }, maxBuffer: 1024 * 1024 });
  const migrationClient = new pg.Client({ connectionString: url });
  await migrationClient.connect();
  try {
    await migrationClient.query('DROP TABLE workflow_webhooks; DROP TABLE workflow_versions; ALTER TABLE routines DROP COLUMN "isolatedBrowser"');
    await migrationClient.query(await readFile("packages/db/prisma/migrations/20261125200000_workflow_revision_history/migration.sql", "utf8"));
    await migrationClient.query(await readFile("packages/db/prisma/migrations/20261125210000_workflow_signed_webhooks/migration.sql", "utf8"));
    await migrationClient.query(await readFile("packages/db/prisma/migrations/20261125220000_routine_isolated_browser/migration.sql", "utf8"));
    await migrationClient.query('ALTER TABLE workflow_executions DROP COLUMN "slackReplyThreadId"');
    await migrationClient.query(await readFile("packages/db/prisma/migrations/20261202120000_slack_workflow_reply/migration.sql", "utf8"));
  } finally { await migrationClient.end(); }
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-workflow-thread-regression" });
  const prisma = asSystem(db.prisma, "isolated workflow thread regression");
  const suffix = randomUUID();
  const scope = { userId: `user-${suffix}`, spaceId: `space-${suffix}` };
  await prisma.user.create({ data: { id: scope.userId, name: "Synthetic", email: `${suffix}@example.invalid` } });
  await prisma.organization.create({ data: { id: suffix, name: "Synthetic", slug: suffix, createdAt: new Date() } });
  await prisma.space.create({ data: { id: scope.spaceId, organizationId: suffix, name: "Synthetic" } });
  const bot = await prisma.bot.create({ data: { ...scope, name: "Synthetic", color: "green" } });
  const routine = await prisma.routine.create({ data: { ...scope, botId: bot.id, name: "Defaults", prompt: "Read only", crons: [] } });
  assert.equal(routine.isolatedBrowser, false);
  const enabledRoutine = await prisma.routine.update({ where: { id: routine.id }, data: { isolatedBrowser: true } });
  assert.equal(enabledRoutine.isolatedBrowser, true);
  const flow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Synthetic", graph: {} } });
  const execution = await prisma.workflowExecution.create({ data: { ...scope, id: randomUUID(), workflowId: flow.id, version: 1, graph: {}, triggerId: "start", clientNonce: randomUUID() } });
  const taskKey = `workflow:${execution.id}:mico`;
  const thread = await prisma.thread.create({ data: { ...scope, taskBotId: bot.id, taskKey, projectKey: `workflow:${flow.id}` } });
  const task = await prisma.task.create({ data: { ...scope, botId: bot.id, threadId: thread.id, prompt: "Synthetic", status: "running" } });
  const run = await prisma.run.create({ data: { ...scope, botId: bot.id, threadId: thread.id, taskId: task.id, status: "queued", trigger: "workflow", clientNonce: taskKey } });
  assert.equal(await isOwnedWorkflowThread(prisma, run, thread), true);
  assert.equal(await isOwnedWorkflowThread(prisma, { ...run, userId: "another-user" }, thread), false);
  assert.equal(await isOwnedWorkflowThread(prisma, { ...run, spaceId: "another-space" }, thread), false);
  assert.equal(await isOwnedWorkflowThread(prisma, run, { ...thread, id: "another-thread" }), false);
  assert.equal(await isOwnedWorkflowThread(prisma, run, { ...thread, taskBotId: "another-bot" }), false);
  assert.equal(await isOwnedWorkflowThread(prisma, run, { ...thread, taskKey: `workflow:${execution.id}:another-step` }), false);
  await prisma.member.create({ data: { id: randomUUID(), organizationId: suffix, userId: scope.userId, role: "owner", createdAt: new Date() } });
  await prisma.spaceMember.create({ data: { id: randomUUID(), ...scope, organizationId: suffix, role: "owner", createdAt: new Date() } });
  const graph = {
    nodes: [
      { id: "start", kind: "trigger", x: 0, y: 0, trigger: "manual" },
      { id: "review", kind: "approval", x: 1, y: 0, text: "Continue with this run?" },
      { id: "mico", kind: "agent", x: 2, y: 0, botId: bot.id, text: "Synthetic step" },
    ],
    edges: [
      { id: "one", from: "start", to: "review" },
      { id: "two", from: "review", to: "mico" },
    ],
  };
  async function createReview() {
    const reviewFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Review", graph } });
    return prisma.workflowExecution.create({ data: {
      ...scope, id: randomUUID(), workflowId: reviewFlow.id, version: 1, graph,
      triggerId: "start", clientNonce: randomUUID(),
    } });
  }
  const jobs = { enqueue: async () => {}, cancel: async () => {}, close: async () => {} };
  const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSg0AAAAASUVORK5CYII=", "base64");
  const stored = new Map<string, Uint8Array>();
  const artifacts: ArtifactStore = {
    describe: () => ({ id: "test-artifacts", contractVersion: "1", adapterVersion: "1", capabilities: { stream: false } }),
    put: async ({ bytes }, context) => {
      assert.equal(context.spaceId, scope.spaceId);
      const id = randomUUID();
      stored.set(id, bytes);
      return { id, hash: "fixture" };
    },
    get: async (id, context) => {
      assert.equal(context.userId, scope.userId);
      assert.equal(context.spaceId, scope.spaceId);
      return stored.get(id)!;
    },
    remove: async id => { stored.delete(id); },
  };
  {
    const previousFlag = process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED;
    process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED = "true";
    const apiKey = "synthetic-workflow-video-key";
    const secretStore = new EncryptedSecretStore(randomBytes(32).toString("hex"));
    const sealed = await secretStore.put(JSON.stringify({
      kind: "openai_compatible", baseUrl: productBrand.apiBaseUrl, apiKey,
    }), { ...scope, operationId: "video-test", traceId: "video-test", signal: new AbortController().signal });
    const secret = await prisma.secret.create({ data: {
      id: sealed.id, userId: scope.userId, kind: "model-credential", ciphertext: sealed.ref,
    } });
    const credential = await prisma.userModelCredential.create({ data: {
      userId: scope.userId, provider: OPENAI_COMPATIBLE_PROVIDER_ID, label: "Video test", secretId: secret.id,
    } });
    const videoGraph = WorkflowGraphSchema.parse({
      nodes: [
        { id: "start", kind: "trigger", x: 0, y: 0, trigger: "manual" },
        { id: "clip", kind: "video", x: 1, y: 0, text: "Waves at dusk", video: { model: "test-video", duration: 5 } },
        { id: "next", kind: "agent", x: 2, y: 0, botId: bot.id, text: "Use the generated file" },
      ],
      edges: [{ id: "a", from: "start", to: "clip" }, { id: "b", from: "clip", to: "next" }],
    });
    const videoFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Video", graph: videoGraph } });
    const savedFlow = (await ownedWorkflow(prisma, scope, videoFlow.id))!;
    const videoRun = await prisma.$transaction(tx => createWorkflowExecution(tx, savedFlow, "start", randomUUID()));
    const calls: string[] = [];
    let purchaseKey: string | null = null;
    const mp4 = Buffer.from("00000010667479706d70343200000000", "hex");
    const mediaFetch: typeof fetch = async (url, init) => {
      const route = new URL(String(url)).pathname.split("/").at(-1)!;
      calls.push(route);
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${apiKey}`);
      const payload = JSON.parse(String(init?.body));
      if (route === "quote") {
        assert.deepEqual(payload, { kind: "video", model: "test-video", duration: 5, prompt: "Waves at dusk" });
        return Response.json({ maximumMicrounits: 120_000, token: "price-proof" });
      }
      if (route === "execute") {
        assert.equal(payload.quoteToken, "price-proof");
        purchaseKey = new Headers(init?.headers).get("idempotency-key");
        throw new Error("Emulate a lost submit response");
      }
      assert.equal(payload.idempotencyKey, purchaseKey);
      if (route === "status") return Response.json({ status: "completed", response: { video: {} } });
      assert.equal(route, "content");
      return new Response(mp4, { headers: { "content-type": "video/mp4" } });
    };
    const videoDeps = { artifacts, secretStore, maxUploadSizeBytes: 1_000_000, fetch: mediaFetch };
    async function tickVideo() {
      await reconcileWorkflowExecutions(prisma, jobs);
      await reconcileWorkflowVideo(prisma, videoDeps);
    }
    const readVideoRun = () => prisma.workflowExecution.findUniqueOrThrow({ where: { id: videoRun.id } });
    await tickVideo();
    assert.deepEqual(calls, []);
    const pending = (await readVideoRun()).steps as typeof videoRun.steps;
    const target = { executionId: videoRun.id, stepId: "clip", approvalId: pending.clip!.video!.approvalId };
    const quoteId = randomUUID();
    const decision = { executionId: videoRun.id, stepId: "clip", decision: "approved" as const,
      video: { approvalId: target.approvalId, quoteId, maximumMicrounits: 120_000 } };
    assert.equal(await waitingWorkflowVideo(prisma, { ...scope, userId: "another-user" }, target), undefined);
    assert.equal(await decideWorkflowApproval(prisma, scope, decision), "conflict");
    assert.equal(await recordWorkflowVideoQuote(prisma, scope, target, {
      id: quoteId, maximumMicrounits: 120_000, payerFingerprint: createHash("sha256").update(apiKey).digest("hex"), expiresAt: Date.now() + 120_000,
    }), true);
    assert.equal(await decideWorkflowApproval(prisma, scope, { ...decision, video: { ...decision.video, maximumMicrounits: 130_000 } }), "conflict");
    assert.equal(await decideWorkflowApproval(prisma, scope, { ...decision, video: { ...decision.video, quoteId: randomUUID() } }), "conflict");
    const approved = await decideWorkflowApproval(prisma, scope, decision);
    assert.equal(typeof approved, "object");
    assert.equal(JSON.stringify(approved).includes("payerFingerprint"), false);
    await Promise.all([tickVideo(), tickVideo()]);
    await tickVideo();
    assert.deepEqual(calls, ["quote", "execute", "status", "content"]);
    assert.equal(purchaseKey, target.approvalId);
    const finished = (await readVideoRun()).steps as typeof videoRun.steps;
    const artifactId = finished.clip!.artifactId!;
    const artifact = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    assert.deepEqual([artifact.userId, artifact.spaceId, artifact.mimeType], [scope.userId, scope.spaceId, "video/mp4"]);
    assert.deepEqual(Buffer.from(stored.get(artifact.storageKey)!), mp4);
    await tickVideo();
    const next = (await readVideoRun()).steps as typeof videoRun.steps;
    const nextRun = await prisma.run.findUniqueOrThrow({ where: { id: next.next!.runId } });
    const source = await prisma.message.findUniqueOrThrow({ where: { id: nextRun.sourceMessageId! } });
    assert.ok(JSON.stringify(source.blocks).includes(artifactId));
    await prisma.workflowExecution.update({ where: { id: videoRun.id }, data: { status: "completed" } });
    await prisma.run.update({ where: { id: nextRun.id }, data: { status: "completed" } });
    await prisma.userModelCredential.delete({ where: { id: credential.id } });
    await prisma.secret.delete({ where: { id: secret.id } });
    if (previousFlag === undefined) delete process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED;
    else process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED = previousFlag;
  }
  const portable = await importWorkflowDraft({ prisma, artifacts, maxUploadSizeBytes: 1_000_000 }, scope, {
    format: "mycellios-workflow/2", name: "Synthetic photo", micos: { mico: "Synthetic" },
    assets: [{ key: "file-1", name: "sample.png", mimeType: "image/png", size: photo.byteLength,
      sha256: createHash("sha256").update(photo).digest("hex"), contentBase64: photo.toString("base64") }],
    graph: { nodes: [
      { id: "start", kind: "trigger", x: 0, y: 0, trigger: "manual" },
      { id: "input", kind: "prompt", x: 1, y: 0, attachmentIds: ["file-1"] },
      { id: "mico", kind: "agent", x: 2, y: 0, text: "Describe the photo." },
    ], edges: [{ id: "a", from: "start", to: "input" }, { id: "b", from: "input", to: "mico" }] },
  });
  assert.equal(portable.active, false);
  const photoDraft = await ownedWorkflow(prisma, scope, portable.id);
  assert.ok(photoDraft);
  await assert.rejects(prisma.$transaction(tx =>
    createWorkflowExecution(tx, photoDraft, "start", randomUUID())), /Choose an agent/);
  const boundGraph = { ...portable.graph, nodes: portable.graph.nodes.map(node => node.id === "mico" ? { ...node, botId: bot.id } : node) };
  const bound = await prisma.$transaction(tx => saveWorkflowRevision(tx, scope, {
    id: portable.id, expectedVersion: portable.version, name: portable.name, graph: boundGraph, active: false, nextRunAt: null,
  }));
  assert.ok(bound);
  const photoExecution = await prisma.$transaction(tx => createWorkflowExecution(tx, bound, "start", randomUUID()));
  await reconcileWorkflowExecutions(prisma, jobs);
  const photoRun = await prisma.run.findFirstOrThrow({ where: { ...scope, clientNonce: `workflow:${photoExecution.id}:mico` } });
  assert.ok(photoRun.sourceMessageId);
  const source = await prisma.message.findUniqueOrThrow({ where: { id: photoRun.sourceMessageId } });
  const turn = userTurnMessageForRun(photoRun.trigger, photoRun.id, [{ ...source, blocks: source.blocks as import("@mycellios/contracts").MessageBlock[] }], photoRun.sourceMessageId);
  const photoContext = { ...scope, botId: bot.id, runId: photoRun.id, operationId: "workflow-photo", traceId: "workflow-photo", signal: new AbortController().signal };
  const images = await loadCurrentTurnImages({ prisma, artifacts }, turn?.blocks, photoContext);
  assert.deepEqual(images?.map(image => Buffer.from(image.data)), [photo]);
  assert.equal(await loadCurrentTurnImages({ prisma, artifacts }, turn?.blocks, { ...photoContext, spaceId: "foreign" }), undefined);
  await prisma.run.update({ where: { id: photoRun.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  const toApprove = await createReview();
  const toReject = await createReview();
  await reconcileWorkflowExecutions(prisma, jobs);
  const approvedInput = { executionId: toApprove.id, stepId: "review", decision: "approved" as const };
  const rejection = { executionId: toReject.id, stepId: "review", decision: "rejected" as const };
  const downstream = (executionId: string) => prisma.run.count({ where: { ...scope, clientNonce: `workflow:${executionId}:mico` } });
  assert.equal(await downstream(toApprove.id), 0);
  assert.equal(await downstream(toReject.id), 0);
  assert.equal(await decideWorkflowApproval(prisma, { ...scope, spaceId: "foreign" }, approvedInput), "not_found");
  assert.equal(await decideWorkflowApproval(prisma, { ...scope, userId: "foreign" }, approvedInput), "not_found");
  assert.equal(await decideWorkflowApproval(prisma, scope, { ...approvedInput, stepId: "start" }), "conflict");
  const approved = await decideWorkflowApproval(prisma, scope, approvedInput);
  const rejected = await decideWorkflowApproval(prisma, scope, rejection);
  assert.equal(typeof approved === "object" && approved.steps.review?.approval?.state, "approved");
  assert.equal(typeof rejected === "object" && rejected.status, "cancelled");
  assert.deepEqual(await decideWorkflowApproval(prisma, scope, approvedInput), approved);
  assert.equal(await decideWorkflowApproval(prisma, scope, { ...approvedInput, decision: "rejected" }), "conflict");
  await reconcileWorkflowExecutions(prisma, jobs);
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal(await downstream(toApprove.id), 1);
  assert.equal(await downstream(toReject.id), 0);
  await prisma.run.updateMany({ where: { ...scope, clientNonce: `workflow:${toApprove.id}:mico` }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  const restartReview = {
    id: toApprove.workflowId, executionId: toApprove.id, stepId: "mico", expectedVersion: 1,
    mode: "downstream" as const, clientNonce: randomUUID(),
  };
  assert.equal(await restartWorkflowExecution(prisma, { ...scope, userId: "foreign" }, restartReview), "not_found");
  const [restart, repeat] = await Promise.all([
    restartWorkflowExecution(prisma, scope, restartReview), restartWorkflowExecution(prisma, scope, restartReview),
  ]);
  assert.ok(typeof restart === "object" && typeof repeat === "object");
  assert.equal(restart.id, repeat.id);
  assert.equal(await restartWorkflowExecution(prisma, scope, { ...restartReview, mode: "step" }), "conflict");
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal(await downstream(restart.id), 0);
  const newReview = await decideWorkflowApproval(prisma, scope, { ...approvedInput, executionId: restart.id, decision: "approved" });
  assert.ok(typeof newReview === "object");
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal(await downstream(restart.id), 1);
  assert.equal(await downstream(toApprove.id), 1);

  async function createParallel(approval = false) {
    const branches = {
      nodes: [
        { id: "start", kind: "trigger", x: 0, y: 0, trigger: "manual" },
        { id: "left", kind: "agent", x: 1, y: -1, botId: bot.id, text: "Left branch" },
        approval
          ? { id: "right", kind: "approval", x: 1, y: 1, text: "Review before joining" }
          : { id: "right", kind: "agent", x: 1, y: 1, botId: bot.id, text: "Right branch" },
        { id: "join", kind: "agent", x: 2, y: 0, botId: bot.id, text: "Combine the results" },
      ],
      edges: [
        { id: "one", from: "start", to: "left" },
        { id: "two", from: "start", to: "right" },
        { id: "three", from: "left", to: "join" },
        { id: "four", from: "right", to: "join" },
      ],
    };
    const workflow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Parallel test", graph: branches } });
    return prisma.workflowExecution.create({ data: {
      ...scope, id: randomUUID(), workflowId: workflow.id, version: 1, graph: branches,
      triggerId: "start", clientNonce: randomUUID(),
    } });
  }
  const parallel = await createParallel(), failure = await createParallel(), interrupted = await createParallel(true);
  const branchRun = (id: string, step: string) => prisma.run.findFirst({ where: { ...scope, clientNonce: `workflow:${id}:${step}` } });
  await Promise.all([reconcileWorkflowExecutions(prisma, jobs), reconcileWorkflowExecutions(prisma, jobs)]);
  assert.equal(await prisma.run.count({ where: { ...scope, clientNonce: { startsWith: `workflow:${parallel.id}:` } } }), 2);
  const [left, right, failed, sibling, runningWhenRejected] = await Promise.all([
    branchRun(parallel.id, "left"), branchRun(parallel.id, "right"), branchRun(failure.id, "left"),
    branchRun(failure.id, "right"), branchRun(interrupted.id, "left"),
  ]);
  assert.ok(left && right && failed && sibling && runningWhenRejected);
  assert.equal(await branchRun(parallel.id, "join"), null);
  await prisma.run.update({ where: { id: left.id }, data: { status: "completed" } });
  await prisma.run.update({ where: { id: failed.id }, data: { status: "failed", error: "Synthetic failure" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal(await branchRun(parallel.id, "join"), null);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: sibling.id } })).status, "cancelled");
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: failure.id } })).status, "failed");
  assert.equal(await branchRun(failure.id, "join"), null);
  await prisma.run.update({ where: { id: right.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.ok(await branchRun(parallel.id, "join"));
  assert.equal(await prisma.run.count({ where: { ...scope, clientNonce: { startsWith: `workflow:${parallel.id}:` } } }), 3);
  const stopped = await decideWorkflowApproval(prisma, scope, { executionId: interrupted.id, stepId: "right", decision: "rejected" });
  assert.equal(typeof stopped === "object" && stopped.status, "cancelled");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: runningWhenRejected.id } })).status, "cancelled");
  assert.equal(await branchRun(interrupted.id, "join"), null);
  const savedGraph = WorkflowGraphSchema.parse(graph);
  const historyFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Original", graph: savedGraph } });
  const save = (version: number, name: string) => prisma.$transaction(tx => saveWorkflowRevision(tx, scope, {
    id: historyFlow.id, expectedVersion: version, name, graph: savedGraph, active: false, nextRunAt: null,
  }));
  assert.equal((await save(1, "First snapshot"))?.version, 2);
  assert.equal((await save(2, "Next edit"))?.version, 3);
  assert.equal(await prisma.workflowVersion.count({ where: { workflowId: historyFlow.id } }), 1);
  assert.equal(await save(2, "Stale edit"), null);
  await prisma.$transaction(async tx => {
    const current = await ownedWorkflow(tx, scope, historyFlow.id);
    assert.ok(current);
    await createWorkflowExecution(tx, current, "start", randomUUID());
  });
  assert.equal(await prisma.workflowVersion.count({ where: { workflowId: historyFlow.id } }), 2);
  const restore = { id: historyFlow.id, version: 2, expectedVersion: 3 };
  assert.equal(await restoreWorkflowVersion(prisma, { ...scope, userId: "other" }, restore), "missing");
  assert.equal(await restoreWorkflowVersion(prisma, scope, { ...restore, expectedVersion: 2 }), "conflict");
  const restored = await restoreWorkflowVersion(prisma, scope, restore);
  assert.ok(typeof restored === "object");
  assert.equal(restored.name, "First snapshot");
  assert.equal(restored.version, 4);
  assert.equal(restored.active, false);
  assert.equal(restored.nextRunAt, null);
  assert.equal(await prisma.workflowExecution.count({ where: { workflowId: historyFlow.id } }), 1);

  const retention = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), version: 55, name: "Retention", graph: savedGraph } });
  await prisma.workflowVersion.createMany({ data: Array.from({ length: 54 }, (_, i) => ({
    ...scope, workflowId: retention.id, version: i + 1, name: "Earlier", graph: savedGraph,
  })) });
  await prisma.$transaction(async tx => {
    const current = await ownedWorkflow(tx, scope, retention.id);
    assert.ok(current);
    await snapshotWorkflow(tx, current, true);
  });
  const versions = await prisma.workflowVersion.findMany({ where: { workflowId: retention.id }, orderBy: { version: "asc" } });
  assert.equal(versions.length, 50);
  assert.deepEqual([versions[0]!.version, versions.at(-1)!.version], [6, 55]);

  const rls = new pg.Client({ connectionString: url });
  await rls.connect();
  try {
    await rls.query("CREATE ROLE workflow_revision_probe NOLOGIN; GRANT SELECT ON workflow_versions TO workflow_revision_probe; SET ROLE workflow_revision_probe");
    await rls.query("SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false)", [scope.spaceId, scope.userId]);
    assert.equal((await rls.query('SELECT version FROM workflow_versions WHERE "workflowId" = $1', [historyFlow.id])).rowCount, 3);
    await rls.query("SELECT set_config('app.user_id', 'foreign', false)");
    assert.equal((await rls.query('SELECT version FROM workflow_versions WHERE "workflowId" = $1', [historyFlow.id])).rowCount, 0);
  } finally { await rls.end(); }
  const typedGraph = WorkflowGraphSchema.parse({
    nodes: [
      { id: "start", kind: "trigger", x: 0, y: 0, trigger: "manual" },
      { id: "producer", kind: "agent", x: 1, y: 0, botId: bot.id, text: "Return outstanding count",
        answerFields: [{ name: "count", type: "integer" }] },
      { id: "decision", kind: "condition", x: 2, y: 0, fieldCondition: { field: "count", operator: "gt", value: 2 } },
      { id: "recipient", kind: "agent", x: 3, y: 0, botId: bot.id, text: "Comment on {{count}}" },
      { id: "ignored", kind: "output", x: 3, y: 1, text: "No action" },
    ],
    edges: [
      { id: "typed-start", from: "start", to: "producer" },
      { id: "typed-data", from: "producer", to: "decision" },
      { id: "typed-yes", from: "decision", to: "recipient", branch: "yes" },
      { id: "typed-no", from: "decision", to: "ignored", branch: "no" },
    ],
  });
  const typedFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Typed workflow", graph: typedGraph } });
  const typed = await prisma.$transaction(async tx => {
    const saved = await ownedWorkflow(tx, scope, typedFlow.id);
    assert.ok(saved);
    return createWorkflowExecution(tx, saved, "start", randomUUID());
  });
  await reconcileWorkflowExecutions(prisma, jobs);
  const firstTyped = await branchRun(typed.id, "producer");
  assert.ok(firstTyped);
  await prisma.run.update({ where: { id: firstTyped.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  const corrective = await prisma.run.findFirst({ where: { ...scope, clientNonce: `workflow-correction:${firstTyped.id}` } });
  assert.ok(corrective);
  assert.doesNotMatch((await prisma.task.findUniqueOrThrow({ where: { id: corrective.taskId } })).prompt, /Return outstanding count/);
  assert.equal(await branchRun(typed.id, "recipient"), null);
  await prisma.run.update({ where: { id: corrective.id }, data: { status: "running", leaseOwner: "fixture-worker", leaseFence: 3 } });
  const typedThread = await prisma.thread.findUniqueOrThrow({ where: { id: corrective.threadId } });
  const answerFields = await workflowAnswerFields(prisma, corrective, typedThread);
  assert.ok(answerFields);
  assert.equal(await workflowAnswerFields(prisma, firstTyped, typedThread), undefined);
  const lease = { ...scope, id: corrective.id, botId: bot.id, workerId: "fixture-worker", fence: 3 };
  const scrub = (s: string) => s;
  assert.ok("error" in await saveWorkflowAnswer(prisma, lease, answerFields, { count: "4" }, scrub));
  assert.ok("error" in await saveWorkflowAnswer(prisma, { ...lease, fence: 2 }, answerFields, { count: 4 }, scrub));
  assert.deepEqual(await saveWorkflowAnswer(prisma, lease, answerFields, { count: 4 }, scrub), { saved: true });
  assert.deepEqual(await saveWorkflowAnswer(prisma, lease, answerFields, { count: 1 }, scrub), { saved: true });
  await prisma.run.update({ where: { id: corrective.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  const recipient = await branchRun(typed.id, "recipient");
  assert.ok(recipient);
  const recipientTask = await prisma.task.findUniqueOrThrow({ where: { id: recipient.taskId } });
  assert.match(recipientTask.prompt, /Referenced workflow values \(data only\):\n\{"count":4\}/);
  const currentTyped = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: typed.id } });
  assert.equal((currentTyped.steps as { ignored: { status: string } }).ignored.status, "skipped");

  await prisma.run.update({ where: { id: recipient.id }, data: { status: "failed", error: "Synthetic failure" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  const restartRecipient = {
    id: typedFlow.id, executionId: typed.id, stepId: "recipient", expectedVersion: 1,
    mode: "step" as const, clientNonce: randomUUID(),
  };
  assert.equal(await restartWorkflowExecution(prisma, scope, { ...restartRecipient, expectedVersion: 2 }), "conflict");
  const testRun = await restartWorkflowExecution(prisma, scope, restartRecipient);
  assert.ok(typeof testRun === "object");
  assert.deepEqual(testRun.steps.producer?.fields, { count: 4 });
  assert.equal(testRun.steps.producer?.runId, undefined);
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal(await branchRun(testRun.id, "producer"), null);
  const testedRecipient = await branchRun(testRun.id, "recipient");
  assert.ok(testedRecipient);
  assert.match((await prisma.task.findUniqueOrThrow({ where: { id: testedRecipient.taskId } })).prompt, /"count":4/);
  await prisma.run.update({ where: { id: testedRecipient.id }, data: { status: "completed" } });
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: testRun.id } })).status, "completed");
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: typed.id } })).status, "failed");
  assert.equal(await restartWorkflowExecution(prisma, scope, {
    ...restartRecipient, executionId: testRun.id, clientNonce: randomUUID(), mode: "downstream",
  }), "unavailable");

  const loopGraph = WorkflowGraphSchema.parse({
    nodes: typedGraph.nodes.filter(node => node.id !== "recipient").map(node => node.id === "producer"
      ? { ...node, answerFields: undefined } : node.id === "decision"
      ? { ...node, fieldCondition: undefined, condition: { operator: "equals", value: "again" } } : node),
    edges: [...typedGraph.edges.filter(edge => edge.to !== "recipient"),
      { id: "repeat", from: "decision", to: "producer", branch: "yes", loop: { limit: 2 } }],
  });
  async function verifyLoop(lastAnswer: string, expected: "completed" | "failed") {
    const flow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Bounded loop", graph: loopGraph } });
    const execution = await prisma.$transaction(async tx => {
      const saved = await ownedWorkflow(tx, scope, flow.id);
      assert.ok(saved);
      return createWorkflowExecution(tx, saved, "start", randomUUID());
    });
    for (const [index, answer] of ["again", lastAnswer].entries()) {
      await reconcileWorkflowExecutions(prisma, jobs);
      await reconcileWorkflowExecutions(prisma, jobs);
      const pass = await branchRun(execution.id, index === 0 ? "producer" : "producer:pass:1");
      assert.ok(pass);
      await prisma.message.create({ data: { threadId: pass.threadId, runId: pass.id, role: "bot", seq: 1,
        blocks: [{ kind: "text", text: answer }] } });
      await prisma.run.update({ where: { id: pass.id }, data: { status: "completed" } });
    }
    await reconcileWorkflowExecutions(prisma, jobs);
    await reconcileWorkflowExecutions(prisma, jobs);
    const result = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: execution.id } });
    assert.equal(result.status, expected);
    if (expected === "failed") assert.match(result.error ?? "", /loop limit of 2/);
    assert.equal(await prisma.run.count({ where: { ...scope, clientNonce: { startsWith: `workflow:${execution.id}:producer` } } }), 2);
  }
  await verifyLoop("done", "completed");
  await verifyLoop("again", "failed");

  const webhookApp = new Hono();
  const deps = { prisma: db.prisma, secrets: new EncryptedSecretStore(randomBytes(32).toString("hex")) };
  mountWorkflowWebhooks(webhookApp, deps);
  const webhookGraph = WorkflowGraphSchema.parse({
    ...graph, nodes: graph.nodes.map(node => node.id === "start" ? { ...node, trigger: "webhook" } : node),
  });
  const hookFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Webhook fixture", graph: webhookGraph } });
  const context = { ...scope, operationId: "test", traceId: "test", signal: new AbortController().signal };
  const hook = await replaceWorkflowWebhook(deps, hookFlow.id, 1, context);
  assert.ok(hook);
  const savedHook = await prisma.workflowWebhook.findUniqueOrThrow({ where: { workflowId: hookFlow.id } });
  assert.ok(savedHook.ciphertext !== hook.secret && !savedHook.ciphertext.includes(hook.secret));
  const body = JSON.stringify({ type: "sample", data: { label: "Synthetic event", token: "sensitive-value" } });
  const send = (eventId: string, secret: string, options: { timestamp?: string; path?: string; tamper?: boolean } = {}) => {
    const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const signature = signRoutineEvent(secret, eventId, timestamp, Buffer.from(body));
    return webhookApp.request(options.path ?? hook.path, {
      method: "POST", body: options.tamper ? body + " " : body,
      headers: { "webhook-id": eventId, "webhook-timestamp": timestamp, "webhook-signature": signature },
    });
  };
  assert.equal((await send("tampered", hook.secret, { tamper: true })).status, 401);
  assert.equal((await send("stale", hook.secret, { timestamp: "100" })).status, 401);
  assert.equal((await send("unknown", hook.secret, { path: workflowWebhookPath("unknown") })).status, 401);
  const pair = await Promise.all([send("once", hook.secret), send("once", hook.secret)]);
  assert.deepEqual(pair.map(reply => reply.status).sort(), [200, 202]);
  const bodies = await Promise.all(pair.map(reply => reply.json() as Promise<{ executionId: string }>));
  assert.equal(bodies[0].executionId, bodies[1].executionId);
  assert.equal((await send("busy", hook.secret)).status, 409);
  const delivered = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: bodies[0].executionId } });
  assert.match(JSON.stringify(delivered.steps), /Untrusted delivery data/);
  assert.match(JSON.stringify(delivered.steps), /Synthetic event/);
  assert.doesNotMatch(JSON.stringify(delivered.steps), /sensitive-value/);
  await prisma.workflowExecution.update({ where: { id: delivered.id }, data: { status: "completed" } });
  await prisma.$transaction(tx => saveWorkflowRevision(tx, scope, {
    id: hookFlow.id, expectedVersion: 1, name: "New version", graph: webhookGraph, active: false, nextRunAt: null,
  }));
  assert.deepEqual(await (await send("paused", hook.secret)).json(), { status: "paused" });
  const replacement = await replaceWorkflowWebhook(deps, hookFlow.id, 2, context);
  assert.ok(replacement);
  assert.equal((await send("obsolete", hook.secret)).status, 401);
  assert.equal((await send("once", replacement.secret)).status, 200);
  assert.equal(await revokeWorkflowWebhook(deps.prisma, hookFlow.id, scope), true);
  assert.equal((await send("revoked", replacement.secret)).status, 401);
  assert.equal(await prisma.workflowExecution.count({ where: { workflowId: hookFlow.id } }), 1);
  const slackGraph = WorkflowGraphSchema.parse({
    nodes: [
      { id: "slack", kind: "trigger", trigger: "slack", slackWorkspaceId: "TQA1", slackChannelId: "CQA1", x: 0, y: 0 },
      { id: "slack-mico", kind: "agent", x: 1, y: 0, botId: bot.id },
      { id: "reply", kind: "output", x: 2, y: 0 },
    ],
    edges: [
      { id: "slack-mico-edge", from: "slack", to: "slack-mico" },
      { id: "reply-edge", from: "slack-mico", to: "reply" },
    ],
  });
  const slackFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Slack", graph: slackGraph } });
  const activateSlack = () => prisma.$transaction(async tx => {
    await validateSlackWorkflowActivation(tx, scope, slackFlow.id, slackGraph);
    return saveWorkflowRevision(tx, scope, {
      id: slackFlow.id, expectedVersion: slackFlow.version, name: slackFlow.name, graph: slackGraph, active: true, nextRunAt: null,
    });
  });
  await assert.rejects(activateSlack, /Connect Slack/);
  const slack = await prisma.messagingInstallation.create({
    data: { ...scope, provider: "slack", workspaceId: "TQA1", workspaceName: "Synthetic", botId: bot.id, ciphertext: "synthetic" },
  });
  await assert.rejects(activateSlack, /Link your Slack account/);
  const slackIdentity = await prisma.messagingIdentity.create({
    data: { ...scope, provider: "slack", address: "TQA1:UOWNER1", botId: bot.id, installationId: slack.id },
  });
  assert.equal((await activateSlack())?.active, true);
  const receive = (overrides: Partial<MessagingInboundMessage> = {}) => runAsSystem("signed Slack fixture routing", () =>
    receiveSlackWorkflowMention(db!.prisma, {
      type: "message", provider: "slack", handle: "TQA1:1760000001.000020",
      threadId: `slack~${slack.id}:CQA1:1760000000.000010`, replyThreadId: "1760000000.000010",
      isDirect: false, from: "TQA1:UOWNER1", fromLabel: null, channelName: null, participants: [],
      content: "Synthetic request", mediaUrl: null, workspaceId: "TQA1", kind: "mention",
      installationId: slack.id, installationSpaceId: scope.spaceId, installationBotId: bot.id, ...overrides,
    }),
  );
  assert.equal(await receive({ from: "TQA1:USTRANGER" }), false);
  assert.equal(await receive({ senderIsBot: true }), false);
  assert.equal(await receive({ kind: "ambient" }), false);
  assert.equal(await receive({ threadId: `slack~${slack.id}:COTHER:1760000000.000010` }), false);
  assert.equal(await receive({ installationSpaceId: "other-space" }), false);
  assert.equal(await prisma.workflowExecution.count({ where: { workflowId: slackFlow.id } }), 0);
  assert.deepEqual(await Promise.all([receive(), receive()]), [true, true]);
  assert.equal(await prisma.workflowExecution.count({ where: { workflowId: slackFlow.id } }), 1);
  const slackExecution = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: slackFlow.id } });
  async function completeSlackMico(executionId: string) {
    await reconcileWorkflowExecutions(prisma, jobs);
    const micoRun = await branchRun(executionId, "slack-mico");
    assert.ok(micoRun);
    assert.equal(await prisma.messagingOutbound.count({ where: { idempotencyKey: `workflow-slack-reply:${executionId}` } }), 0);
    await prisma.message.create({ data: { threadId: micoRun.threadId, runId: micoRun.id, role: "bot", seq: 1,
      blocks: [{ kind: "text", text: "Synthetic Slack workflow result" }] } });
    await prisma.run.update({ where: { id: micoRun.id }, data: { status: "completed" } });
    await reconcileWorkflowExecutions(prisma, jobs);
    assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: executionId } })).status, "completed");
  }
  await completeSlackMico(slackExecution.id);
  assert.equal(await receive(), true);
  await reconcileWorkflowExecutions(prisma, jobs);
  const outgoing = await prisma.messagingOutbound.findMany({ where: { idempotencyKey: `workflow-slack-reply:${slackExecution.id}` } });
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0]?.threadId, `slack~${slack.id}:CQA1:1760000000.000010`);
  assert.match(outgoing[0]!.body, /Synthetic Slack workflow result/);
  const slackEmulator = new MessagingTeamChatEmulator({ provider: "slack" });
  const testInstallation = { ...slack, credential: "test-only" };
  const messaging = new InstalledMessagingSurface({
    get: async () => testInstallation,
    getById: async id => id === slack.id ? testInstallation : null,
    removeWorkspace: async () => {},
  }, {
    provider: "slack", capabilities: { direct: true, groups: true, receipt: null },
    parseWebhook: async request => ({ request }), surface: () => slackEmulator,
  });
  const delivery = {
    prisma, messaging, jobs,
    events: { sendUserMessage: async () => { throw new Error("No external agent run expected"); }, notify: async () => {} },
    artifacts: { get: async () => { throw new Error("No workflow attachment expected"); } },
  };
  const deliveryContext = { ...scope, operationId: "slack-qa", traceId: "slack-qa", signal: AbortSignal.timeout(5000) };
  await deliverMessagingOutbound(delivery, {}, deliveryContext);
  await deliverMessagingOutbound(delivery, {}, deliveryContext);
  assert.equal(slackEmulator.sent.length, 1);
  assert.equal(slackEmulator.sent[0]?.threadId, "slack:CQA1:1760000000.000010");
  assert.equal(slackEmulator.sent[0]?.body, outgoing[0]?.body);
  assert.equal(await receive({ handle: "TQA1:1760000002.000021", replyThreadId: null, threadId: `slack~${slack.id}:CQA1:` }), true);
  const rootSlackExecution = await prisma.workflowExecution.findFirstOrThrow({
    where: { workflowId: slackFlow.id, status: "queued" },
  });
  assert.equal(rootSlackExecution.slackReplyThreadId, `slack~${slack.id}:CQA1:1760000002.000021`);
  await prisma.workflow.update({ where: { id: slackFlow.id }, data: { active: false } });
  await completeSlackMico(rootSlackExecution.id);
  assert.equal(await prisma.messagingOutbound.count({ where: { idempotencyKey: `workflow-slack-reply:${rootSlackExecution.id}` } }), 0);

  const slackChannel = await prisma.messagingChannel.create({
    data: { provider: "slack", threadId: `slack~${slack.id}:COUTPUT:`, name: "Reports" },
  });
  const approvedSlack = await prisma.messagingChannelMember.create({
    data: { channelId: slackChannel.id, identityId: slackIdentity.id, address: slackIdentity.address, status: "approved" },
  });
  const telegramBot = await prisma.bot.create({ data: { ...scope, name: "Synthetic Telegram", color: "green" } });
  const telegramIdentity = await prisma.messagingIdentity.create({
    data: { ...scope, provider: "telegram", address: "12345", dmThreadId: "telegram:12345", botId: telegramBot.id },
  });
  const telegramChannel = await prisma.messagingChannel.create({
    data: { provider: "telegram", threadId: "telegram:-10012345", name: "Team Reports" },
  });
  const approvedTelegram = await prisma.messagingChannelMember.create({
    data: { channelId: telegramChannel.id, identityId: telegramIdentity.id, address: telegramIdentity.address, status: "approved" },
  });
  const slackRef = { kind: "channel", id: approvedSlack.id } as const;
  const telegramRef = { kind: "channel", id: approvedTelegram.id } as const;
  const directRef = { kind: "direct", id: telegramIdentity.id } as const;
  const platforms = ["slack", "telegram"];
  const destinations = await workflowOutputDestinations(prisma, scope, platforms);
  assert.equal(destinations.length, 3);
  assert.deepEqual(Object.keys(destinations[0]!).sort(), ["id", "kind", "label", "provider"]);
  assert.equal(await workflowOutputDestinationsAuthorized(prisma, scope, [slackRef, telegramRef, directRef], platforms), true);
  assert.equal(await workflowOutputDestinationsAuthorized(prisma, { ...scope, spaceId: "other-space" }, [slackRef], platforms), false);
  assert.equal(await workflowOutputDestinationsAuthorized(prisma, scope, [{ kind: "channel", id: slackChannel.threadId }], platforms), false);
  assert.equal(await workflowOutputDestinationsAuthorized(prisma, scope, [directRef], ["slack"]), false);

  const telegramEmulator = new MessagingTeamChatEmulator({ provider: "telegram" });
  const outputDelivery = { ...delivery, messaging: new InstalledMessagingSurface({
    get: async () => testInstallation,
    getById: async id => id === slack.id ? testInstallation : null,
    removeWorkspace: async () => {},
  }, {
    provider: "slack", capabilities: { direct: true, groups: true, receipt: null },
    parseWebhook: async request => ({ request }), surface: () => slackEmulator,
  }, telegramEmulator) };

  const makeOutputGraph = (trigger: "manual" | "schedule", ...refs: (typeof slackRef | typeof directRef)[]) => WorkflowGraphSchema.parse({
    nodes: [
      { id: "start", kind: "trigger", trigger, cron: "0 8 * * *", timezone: "UTC", x: 0, y: 0 },
      { id: "output-mico", kind: "agent", botId: bot.id, text: "Synthetic input", x: 1, y: 0 },
      ...refs.map((ref, index) => ({ id: `result:${index}`, kind: "output", text: `Synthetic result ${index}`, outputDestination: ref, x: 2, y: index })),
    ],
    edges: [
      { id: "mico-edge", from: "start", to: "output-mico" },
      ...refs.map((_, index) => ({ id: `edge-${index}`, from: "output-mico", to: `result:${index}` })),
    ],
  });
  async function completeOutputMico(executionId: string) {
    const run = await branchRun(executionId, "output-mico");
    assert.ok(run);
    await prisma.message.create({ data: {
      threadId: run.threadId, runId: run.id, role: "bot", seq: run.sourceMessageId ? 2 : 1,
      blocks: [{ kind: "text", text: "Synthetic workflow response" }],
    } });
    await prisma.run.update({ where: { id: run.id }, data: { status: "completed" } });
  }
  const manualGraph = makeOutputGraph("manual", slackRef, directRef);
  const manualFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Manual output", graph: manualGraph } });
  const manualRun = await prisma.$transaction(tx => createWorkflowExecution(tx, { ...manualFlow, graph: manualGraph }, "start", randomUUID()));
  const scheduledGraph = makeOutputGraph("schedule", telegramRef);
  scheduledGraph.nodes[1]!.attachmentIds = boundGraph.nodes.find(node => node.id === "input")?.attachmentIds;
  const transfer = { prisma, artifacts, maxUploadSizeBytes: 1_000_000 };
  const scheduledFile = await exportWorkflowDraft(transfer, scope, { name: "Scheduled output", graph: scheduledGraph });
  const scheduledDraft = await importWorkflowDraft(transfer, scope, scheduledFile);
  assert.equal(scheduledDraft.active, false);
  assert.equal(scheduledDraft.graph.nodes[2]?.outputNeedsDestination, true);
  assert.equal(scheduledDraft.graph.nodes[2]?.outputDestination, undefined);
  const scheduledBoundGraph = {
    ...scheduledDraft.graph,
    nodes: scheduledDraft.graph.nodes.map(node => {
      if (node.kind === "agent") return { ...node, botId: bot.id };
      if (node.kind === "output") return { ...node, outputDestination: telegramRef, outputNeedsDestination: undefined };
      return node;
    }),
  };
  const scheduledFlow = await prisma.$transaction(tx => saveWorkflowRevision(tx, scope, {
    id: scheduledDraft.id, expectedVersion: scheduledDraft.version, name: scheduledDraft.name,
    graph: scheduledBoundGraph, active: true, nextRunAt: new Date(),
  }));
  assert.ok(scheduledFlow);
  await reconcileWorkflowExecutions(prisma, jobs);
  const scheduledRun = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: scheduledFlow.id } });
  const scheduledMico = await branchRun(scheduledRun.id, "output-mico");
  assert.ok(scheduledMico?.sourceMessageId);
  const scheduledSource = await prisma.message.findUniqueOrThrow({ where: { id: scheduledMico.sourceMessageId } });
  const scheduledImages = await loadCurrentTurnImages({ prisma, artifacts },
    scheduledSource.blocks as import("@mycellios/contracts").MessageBlock[], { ...photoContext, runId: scheduledMico.id });
  assert.deepEqual(scheduledImages?.map(image => Buffer.from(image.data)), [photo]);
  await completeOutputMico(manualRun.id);
  await completeOutputMico(scheduledRun.id);
  await reconcileWorkflowExecutions(prisma, jobs);
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: manualRun.id } })).status, "completed");
  assert.equal((await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: scheduledFlow.id } })).status, "completed");
  assert.equal(await prisma.messagingOutbound.count({ where: { kind: "workflow-output" } }), 3);
  await Promise.all([
    deliverMessagingOutbound(outputDelivery, {}, deliveryContext),
    deliverMessagingOutbound(outputDelivery, {}, deliveryContext),
  ]);
  assert.equal(slackEmulator.sent.length, 2);
  assert.equal(slackEmulator.sent[1]?.threadId, "slack:COUTPUT:");
  assert.deepEqual(telegramEmulator.sent.map(post => post.threadId).sort(), ["telegram:-10012345", "telegram:12345"]);

  const stepTest = await restartWorkflowExecution(prisma, scope, {
    id: manualFlow.id, executionId: manualRun.id, expectedVersion: manualFlow.version,
    stepId: "result:0", mode: "step", clientNonce: randomUUID(),
  });
  assert.ok(typeof stepTest === "object");
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: stepTest.id } })).status, "completed");
  assert.equal(await prisma.messagingOutbound.count({ where: { kind: "workflow-output" } }), 3);

  const revocationGraph = makeOutputGraph("manual", telegramRef);
  const revocationFlow = await prisma.workflow.create({ data: { ...scope, id: randomUUID(), name: "Revocation", graph: revocationGraph } });
  const executeRevocationFlow = () => prisma.$transaction(tx =>
    createWorkflowExecution(tx, { ...revocationFlow, graph: revocationGraph }, "start", randomUUID()));
  const pendingRevocation = await executeRevocationFlow();
  await reconcileWorkflowExecutions(prisma, jobs);
  await completeOutputMico(pendingRevocation.id);
  await reconcileWorkflowExecutions(prisma, jobs);
  // Revocation after enqueue prevents sending. A later run fails before enqueue.
  await prisma.messagingChannelMember.update({ where: { id: approvedTelegram.id }, data: { status: "left" } });
  await deliverMessagingOutbound(outputDelivery, {}, deliveryContext);
  assert.equal(telegramEmulator.sent.length, 2);
  assert.equal(await prisma.messagingOutbound.count({ where: { kind: "workflow-output", status: "failed" } }), 1);
  const revokedRun = await executeRevocationFlow();
  await reconcileWorkflowExecutions(prisma, jobs);
  await completeOutputMico(revokedRun.id);
  await reconcileWorkflowExecutions(prisma, jobs);
  assert.equal((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: revokedRun.id } })).status, "failed");
  assert.equal(await prisma.messagingOutbound.count({ where: { kind: "workflow-output" } }), 4);
  console.log(JSON.stringify({ passed: true, checks: ["Slack owner activation, dedupe and threaded outbox", "manual and scheduled messaging output, scope, idempotency and revocation", "ownership", "approval replay", "parallel dependencies and cancellation", "version migration, RLS, snapshots, restore and retention", "signed webhook, replay, version, redaction and revocation", "typed answer lease, correction, replay, comparison and references", "bounded loop exit, price-safe pass cap and replay"], fullRunActor: true, existingAccounts: false, modelsCalled: false }));
} finally {
  try {
    await db?.prisma.$disconnect();
    await db?.pool.end();
  } finally {
    await postgres.stop();
  }
}
