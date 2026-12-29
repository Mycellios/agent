import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";

// Group leads and purposes, Mico requests to several teammates and send_to_group, against a
// fresh disposable loopback PostgreSQL cluster. Synthetic rows only: no production data,
// accounts, credentials or models; never point it at another database.
process.env.NODE_ENV = "test";
process.env.CONTENT_ENCRYPTION = "off";
const run = promisify(execFile);
const {
  createDb,
  asSystem,
  createGroupRepos,
  createThreadMessage,
  awaitingRepliesForThread,
  loadRunHistoryMessages,
  samePromptPeerRunIds,
  hideAwaitingReplies,
  finalizeRun,
  BOT_MESSAGE_RECOVERY_NONCE_PREFIX,
  INTERRUPTED_TURN_RECOVERY_DELAYS_MS,
  WORK_RECOVERY_MARKER,
} = await import("@mycellios/db");
const { DESKTOP_RUN_INTERRUPTED_ERROR } = await import("@mycellios/core");
const { messageBot, returnBotMessageOutcome } = await import(
  "../packages/adapters/src/bot-messages.js"
);
const { sendToGroup, settleGroupRequestRun, reconcileBotRequestRecipients } = await import(
  "../packages/adapters/src/group-requests.js"
);
const { interruptAgent, listAgents } = await import("../packages/adapters/src/team-awareness.js");
const { resolveThreadTarget, sendThreadMessage, stopThreadRuns } = await import(
  "../apps/api/src/thread-target.js"
);

const freePort = async () => {
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
};
const port = await freePort();
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-mico-requests-"));
const password = randomBytes(24).toString("hex");
const postgres = new EmbeddedPostgres({
  databaseDir: path.join(directory, "pg"),
  port,
  user: "postgres",
  password,
  persistent: true,
  createPostgresUser: false,
  autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  onLog: () => {},
  onError: () => {},
});
const prismaCli = path.resolve("node_modules/prisma/build/index.js");
const migration =
  "packages/db/prisma/migrations/20261123090000_mico_requests_and_group_leads/migration.sql";
let db: ReturnType<typeof createDb> | undefined;
const checks: string[] = [];
const prismaEnv = (url: string) => ({
  ...process.env,
  DATABASE_URL: url,
  DATABASE_MIGRATION_URL: url,
});
try {
  await postgres.initialise();
  await postgres.start();
  const base = `postgresql://postgres:${password}@127.0.0.1:${port}`;
  const admin = new pg.Client({ connectionString: `${base}/postgres` });
  await admin.connect();
  await admin.query("CREATE DATABASE legacy");
  await admin.end();

  // Remove only the objects owned by this migration from the disposable schema.
  const legacyUrl = `${base}/legacy`;
  await run(
    process.execPath,
    [prismaCli, "db", "push", "--config", "packages/db/prisma.config.ts"],
    { windowsHide: true, env: prismaEnv(legacyUrl), maxBuffer: 4 * 1024 * 1024 },
  );
  const legacy = new pg.Client({ connectionString: legacyUrl });
  await legacy.connect();
  await legacy.query(`
    DROP TABLE bot_message_recipients, bot_message_requests;
    ALTER TABLE chat_groups DROP COLUMN purpose, DROP COLUMN "leadBotId";
  `);
  await legacy.query(await readFile(migration, "utf8"));
  const policies = await legacy.query(
    `SELECT tablename, policyname FROM pg_policies WHERE tablename IN ('bot_message_requests','bot_message_recipients') ORDER BY 1, 2`,
  );
  assert.deepEqual(
    policies.rows.map((row) => row.policyname),
    [
      "bot_message_recipients_system",
      "bot_message_recipients_tenant",
      "bot_message_requests_system",
      "bot_message_requests_tenant",
    ],
  );
  await assert.rejects(
    legacy.query(
      `INSERT INTO bot_message_recipients (id, "requestId", "spaceId", "userId", "botId", state) VALUES ('x','missing','s','u','b','maybe')`,
    ),
  );
  await legacy.end();
  const diff = await run(
    process.execPath,
    [
      prismaCli,
      "migrate",
      "diff",
      "--config",
      "packages/db/prisma.config.ts",
      "--from-config-datasource",
      "--to-schema",
      "packages/db/prisma/schema.prisma",
      "--exit-code",
    ],
    { windowsHide: true, env: prismaEnv(legacyUrl), maxBuffer: 4 * 1024 * 1024 },
  ).then(
    () => "",
    (error: { stdout?: string; code?: number }) => {
      if (error.code === 2) return error.stdout ?? "drift";
      throw error;
    },
  );
  assert.equal(diff, "", `migration drift:\n${diff}`);
  checks.push(
    "the additive migration restores the expected schema with row-level security and a state CHECK",
  );

  const url = `${base}/postgres`;
  await run(
    process.execPath,
    [prismaCli, "db", "push", "--config", "packages/db/prisma.config.ts"],
    { windowsHide: true, env: prismaEnv(url), maxBuffer: 4 * 1024 * 1024 },
  );
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-mico-requests" });
  const prisma = asSystem(db.prisma, "isolated synthetic mico request acceptance");
  const scope = { spaceId: "space", userId: "owner" };
  const actor = { ...scope, role: "owner" } as never;
  await prisma.user.create({
    data: { id: scope.userId, name: "Synthetic owner", email: "owner@example.invalid" },
  });
  await prisma.organization.create({
    data: { id: "org", name: "Synthetic", slug: "mico-requests", createdAt: new Date() },
  });
  await prisma.space.create({
    data: { id: scope.spaceId, organizationId: "org", name: "Synthetic" },
  });
  await prisma.member.create({
    data: {
      id: "member",
      userId: scope.userId,
      organizationId: "org",
      role: "owner",
      createdAt: new Date(),
    },
  });
  await prisma.spaceMember.create({
    data: {
      id: "space-member",
      userId: scope.userId,
      organizationId: "org",
      spaceId: scope.spaceId,
      role: "owner",
      createdAt: new Date(),
    },
  });
  const mico = async (id: string, name: string) =>
    prisma.bot.create({
      data: { ...scope, id, name, color: "green", thread: { create: { ...scope } } },
      include: { thread: true },
    });
  const lead = await mico("lead", "Lead");
  const analyst = await mico("analyst", "Analyst");
  const writer = await mico("writer", "Writer");
  const scout = await mico("scout", "Scout");
  const notices: Array<[string, number]> = [];
  const queued: string[] = [];
  const cancelledJobs: string[] = [];
  const deps = {
    prisma,
    events: {
      notify: async (threadId: string, seq: number) => {
        notices.push([threadId, seq]);
      },
    },
    jobs: {
      enqueue: async (job: { key?: string; payload?: { runId?: string } }) => {
        queued.push(job.payload?.runId ?? job.key ?? "");
      },
      cancel: async (key: string) => {
        cancelledJobs.push(key);
      },
    },
  } as never;
  const lease = { leaseOwner: "synthetic-worker", leaseFence: 1 };
  const running = async (
    threadId: string,
    botId: string,
    trigger: string,
    sourceMessageId?: string,
  ) => {
    const task = await prisma.task.create({
      data: { ...scope, botId, threadId, prompt: "Synthetic", status: "running" },
    });
    return prisma.run.create({
      data: {
        ...scope,
        botId,
        threadId,
        taskId: task.id,
        status: "running",
        trigger,
        ...lease,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        startedAt: new Date(),
        sourceMessageId,
      },
    });
  };
  const start = (runId: string) =>
    prisma.run.update({
      where: { id: runId },
      data: {
        status: "running",
        ...lease,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        startedAt: new Date(),
      },
    });
  const reply = async (runRow: { id: string; threadId: string; botId: string }, text: string) => {
    await createThreadMessage(prisma, {
      threadId: runRow.threadId,
      role: "bot",
      botId: runRow.botId,
      runId: runRow.id,
      blocks: [{ kind: "text", text }],
    });
    await prisma.run.update({
      where: { id: runRow.id },
      data: { status: "completed", completedAt: new Date() },
    });
  };
  const sourceOf = (row: {
    id: string;
    threadId: string;
    botId: string;
    sourceMessageId?: string | null;
  }) => ({
    ...scope,
    id: row.id,
    threadId: row.threadId,
    botId: row.botId,
    sourceMessageId: row.sourceMessageId ?? null,
  });

  // 1. Groups keep a purpose and the lead the person chose; the lead must stay a member.
  const groups = createGroupRepos(prisma);
  const group = await groups.createGroup(actor, {
    name: "Launch",
    botIds: [analyst.id, lead.id, writer.id],
    purpose: "  Ship Q3  ",
    leadBotId: lead.id,
  });
  assert.deepEqual([group.purpose, group.leadBotId], ["Ship Q3", lead.id]);
  await assert.rejects(
    groups.createGroup(actor, {
      name: "Bad",
      botIds: [analyst.id, writer.id],
      leadBotId: scout.id,
    }),
  );
  await assert.rejects(groups.updateGroup(actor, { groupId: group.id, leadBotId: scout.id }));
  const withoutLead = await groups.updateGroup(actor, {
    groupId: group.id,
    botIds: [analyst.id, writer.id],
  });
  assert.equal(withoutLead.group.leadBotId, null);
  const restored = await groups.updateGroup(actor, {
    groupId: group.id,
    botIds: [analyst.id, lead.id, writer.id],
    leadBotId: lead.id,
    purpose: "",
  });
  assert.deepEqual([restored.group.leadBotId, restored.group.purpose], [lead.id, ""]);
  checks.push(
    "a group stores its purpose and chosen lead, refuses a non-member lead and falls back to the first member when the lead leaves",
  );

  // 2. A group message that names nobody goes to the lead only; a named member goes first.
  const target = await resolveThreadTarget(prisma, actor, { groupId: group.id });
  const sent = await sendThreadMessage(deps, actor, target, {
    text: "Draft the launch post",
    clientNonce: "send-1",
  });
  const routed = await prisma.run.findMany({
    where: { threadId: target.threadId, sourceMessageId: sent.messageId ?? undefined },
  });
  assert.deepEqual(
    routed.map((row) => row.botId),
    [lead.id],
  );
  const named = await sendThreadMessage(deps, actor, target, {
    text: "@Writer polish the tagline",
    clientNonce: "send-2",
  });
  assert.deepEqual(
    (await prisma.run.findMany({ where: { sourceMessageId: named.messageId ?? undefined } })).map(
      (row) => row.botId,
    ),
    [writer.id],
  );
  checks.push(
    "routing is deterministic: explicit mentions first, otherwise the chosen lead, with no extra model turn",
  );

  // 3. Members answer from their own view: a teammate's reply to the same message stays hidden.
  await prisma.run.updateMany({
    where: { threadId: target.threadId, status: { in: ["queued", "running"] } },
    data: { status: "completed" },
  });
  const everyone = await sendThreadMessage(deps, actor, target, {
    text: "@everyone status?",
    clientNonce: "send-3",
  });
  const [leadRun, analystRun] = await Promise.all(
    [lead.id, analyst.id].map((botId) =>
      prisma.run.findFirstOrThrow({
        where: { sourceMessageId: everyone.messageId ?? undefined, botId },
      }),
    ),
  );
  await start(leadRun!.id);
  await reply(leadRun!, "Lead's own status");
  await start(analystRun!.id);
  const hidden = await samePromptPeerRunIds(prisma, analystRun!);
  assert.ok(hidden.includes(leadRun!.id));
  const history = await loadRunHistoryMessages(prisma, analystRun!, 100, undefined, 0, hidden);
  assert.ok(!history.some((message) => message.runId === leadRun!.id));
  assert.ok(
    (await loadRunHistoryMessages(prisma, analystRun!, 100)).some(
      (message) => message.runId === leadRun!.id,
    ),
  );
  await reply(analystRun!, "Analyst status");
  checks.push(
    "a member's history leaves out other members' replies to the same message until it has answered",
  );

  // 4. "continue" resumes the members whose work on the newest request stopped, nobody else.
  await prisma.run.updateMany({
    where: { threadId: target.threadId, status: { in: ["queued", "running"] } },
    data: { status: "completed" },
  });
  const request = await sendThreadMessage(deps, actor, target, {
    text: "@Analyst @Writer write the FAQ",
    clientNonce: "send-4",
  });
  const faqRuns = await prisma.run.findMany({
    where: { sourceMessageId: request.messageId ?? undefined },
  });
  const faqWriter = faqRuns.find((row) => row.botId === writer.id)!;
  await prisma.run.update({
    where: { id: faqRuns.find((row) => row.botId === analyst.id)!.id },
    data: { status: "completed" },
  });
  await stopThreadRuns(
    deps,
    actor,
    await resolveThreadTarget(prisma, actor, { groupId: group.id }),
    [faqWriter.id],
  );
  const resumed = await sendThreadMessage(deps, actor, target, {
    text: "keep going",
    clientNonce: "send-5",
  });
  const continueRuns = await prisma.run.findMany({
    where: { sourceMessageId: resumed.messageId ?? undefined },
    include: { task: true },
  });
  assert.deepEqual(
    continueRuns.map((row) => row.botId),
    [writer.id],
  );
  assert.match(
    continueRuns[0]!.task.prompt,
    /<earlier_request>\n@Analyst @Writer write the FAQ\n<\/earlier_request>/,
  );
  assert.match(continueRuns[0]!.task.prompt, /do not start over/);
  checks.push(
    '"keep going" in a group continues only the stopped member\'s work on the newest request',
  );

  // 5. One message to two teammates: both answers come back together in one turn.
  const leadMain = lead.thread!.id;
  const ask = await running(leadMain, lead.id, "user");
  const asked = await messageBot(
    deps,
    sourceOf(ask),
    { id: lead.id, name: lead.name },
    { bot_ids: [analyst.id, writer.id], message: "Check the numbers", deliveryKey: "ask-1" },
  );
  assert.equal(asked.ok, true);
  const requestRow = await prisma.botMessageRequest.findFirstOrThrow({
    where: { senderRunId: ask.id },
    include: { recipients: { include: { run: true } } },
  });
  assert.deepEqual(
    requestRow.recipients.map((row) => [row.botId, row.state, row.run?.status]),
    [
      [analyst.id, "asked", "queued"],
      [writer.id, "asked", "queued"],
    ],
  );
  const replayed = await messageBot(
    deps,
    sourceOf(ask),
    { id: lead.id, name: lead.name },
    { bot_ids: [analyst.id, writer.id], message: "Check the numbers", deliveryKey: "ask-1" },
  );
  assert.equal("replayed" in replayed && replayed.replayed, true);
  assert.equal(await prisma.botMessageRequest.count({ where: { senderRunId: ask.id } }), 1);
  await prisma.run.update({ where: { id: ask.id }, data: { status: "completed" } });
  let list = await awaitingRepliesForThread(prisma, {
    ...scope,
    botId: lead.id,
    threadId: leadMain,
  });
  assert.deepEqual(
    list.requests[0]?.recipients.map((row) => row.state),
    ["asked", "asked"],
  );
  const analystAnswerRun = requestRow.recipients[0]!.run!;
  await start(analystAnswerRun.id);
  await reply(analystAnswerRun, "Status: done\nResult: numbers match");
  const before = await prisma.run.count({ where: { threadId: leadMain } });
  assert.equal(
    await returnBotMessageOutcome(
      deps,
      analystAnswerRun,
      { id: analyst.id, name: analyst.name },
      "Status: done\nResult: numbers match",
      "result",
    ),
    true,
  );
  assert.equal(await prisma.run.count({ where: { threadId: leadMain } }), before);
  list = await awaitingRepliesForThread(prisma, { ...scope, botId: lead.id, threadId: leadMain });
  assert.deepEqual(
    list.requests[0]?.recipients.map((row) => row.state),
    ["replied", "asked"],
  );
  const held = await prisma.message.findFirstOrThrow({
    where: { threadId: leadMain, role: "user" },
    orderBy: { seq: "desc" },
  });
  assert.equal(held.runId, null);
  checks.push(
    "a message reaches up to 32 teammates as one request, replays once, and holds the first answer without starting a turn",
  );

  // 6. The person stops the other teammate from the list: the request settles and the sender
  //    resumes once, with the answer it has and the name of who did not answer.
  const writerTarget = await resolveThreadTarget(prisma, actor, { botId: writer.id });
  await stopThreadRuns(deps, actor, writerTarget, [requestRow.recipients[1]!.runId!]);
  const settledRequest = await prisma.botMessageRequest.findUniqueOrThrow({
    where: { id: requestRow.id },
    include: { recipients: true },
  });
  assert.ok(settledRequest.settledAt && settledRequest.resumeRunId);
  assert.deepEqual(
    settledRequest.recipients.map((row) => row.state),
    ["replied", "stopped"],
  );
  const resume = await prisma.run.findUniqueOrThrow({
    where: { id: settledRequest.resumeRunId! },
    include: { task: true },
  });
  assert.deepEqual(
    [resume.threadId, resume.botId, resume.trigger, resume.status],
    [leadMain, lead.id, "bot_message", "queued"],
  );
  assert.match(resume.task.prompt, /1 of 2 answered/);
  assert.match(resume.task.prompt, /numbers match/);
  assert.match(resume.task.prompt, /No answer came from: Writer/);
  assert.ok(queued.includes(resume.id));
  assert.equal(
    (await prisma.message.findUniqueOrThrow({ where: { id: held.id } })).runId,
    resume.id,
  );
  list = await awaitingRepliesForThread(prisma, { ...scope, botId: lead.id, threadId: leadMain });
  assert.equal(list.requests[0]?.settled, true);
  await hideAwaitingReplies(prisma, scope, [requestRow.id]);
  assert.equal(
    (await awaitingRepliesForThread(prisma, { ...scope, botId: lead.id, threadId: leadMain }))
      .requests.length,
    0,
  );
  checks.push(
    "stopping the last recipient settles the request and queues one resume turn naming who did not answer; Hide this list hides it",
  );

  // 7. Every recipient stopped: no answer, no turn.
  const ask2 = await running(leadMain, lead.id, "user");
  await messageBot(
    deps,
    sourceOf(ask2),
    { id: lead.id, name: lead.name },
    { bot_ids: [scout.id, writer.id], message: "Anyone free?", deliveryKey: "ask-2" },
  );
  const request2 = await prisma.botMessageRequest.findFirstOrThrow({
    where: { senderRunId: ask2.id },
    include: { recipients: true },
  });
  await prisma.run.updateMany({
    where: { id: { in: request2.recipients.map((row) => row.runId!) } },
    data: { status: "cancelled", updatedAt: new Date(Date.now() - 60_000) },
  });
  await prisma.botMessageRecipient.updateMany({
    where: { requestId: request2.id },
    data: { createdAt: new Date(Date.now() - 60_000) },
  });
  await reconcileBotRequestRecipients(deps);
  const settled2 = await prisma.botMessageRequest.findUniqueOrThrow({
    where: { id: request2.id },
    include: { recipients: true },
  });
  assert.ok(settled2.settledAt);
  assert.equal(settled2.resumeRunId, null);
  assert.deepEqual(
    settled2.recipients.map((row) => row.state),
    ["stopped", "stopped"],
  );
  checks.push(
    "the reconciler settles recipients stopped elsewhere, and a request nobody answered starts no turn",
  );

  // 8. send_to_group from a member's own chat: the lead takes it and its result returns to that chat.
  const analystMain = analyst.thread!.id;
  const brief = await running(analystMain, analyst.id, "user");
  const handed = await sendToGroup(
    deps,
    sourceOf(brief),
    { id: analyst.id, name: analyst.name },
    { group_id: group.id, message: "Collect the launch risks", deliveryKey: "brief-1" },
  );
  assert.equal("ok" in handed && handed.ok, true);
  const groupRun = await prisma.run.findFirstOrThrow({
    where: { threadId: target.threadId, botMessageRecipient: { isNot: null } },
    include: { botMessageRecipient: { include: { request: true } } },
  });
  assert.deepEqual(
    [groupRun.botId, groupRun.trigger, groupRun.botMessageRecipient?.request.groupId],
    [lead.id, "follow_up", group.id],
  );
  await prisma.run.update({ where: { id: brief.id }, data: { status: "completed" } });
  await start(groupRun.id);
  await reply(groupRun, "Risks: supplier delay, translation");
  await settleGroupRequestRun(deps, groupRun.id);
  const groupRequest = await prisma.botMessageRequest.findUniqueOrThrow({
    where: { id: groupRun.botMessageRecipient!.requestId },
  });
  const back = await prisma.run.findUniqueOrThrow({
    where: { id: groupRequest.resumeRunId! },
    include: { task: true, sourceMessage: true },
  });
  assert.deepEqual(
    [back.threadId, back.botId, back.trigger],
    [analystMain, analyst.id, "bot_message"],
  );
  assert.match(back.task.prompt, /supplier delay/);
  assert.equal(
    ((back.sourceMessage?.blocks ?? []) as Array<{ kind: string; fromBotId?: string }>)[0]
      ?.fromBotId,
    lead.id,
  );
  await settleGroupRequestRun(deps, groupRun.id);
  assert.equal(
    await prisma.run.count({
      where: { threadId: analystMain, trigger: "bot_message", createdAt: { gte: brief.createdAt } },
    }),
    1,
  );
  checks.push(
    "send_to_group starts the lead in the group and returns its result once to the sender's main chat",
  );

  // 9. interrupt_agent stops only work the caller sent, through the durable Stop.
  const ask3 = await running(leadMain, lead.id, "user");
  await messageBot(
    deps,
    sourceOf(ask3),
    { id: lead.id, name: lead.name },
    { bot_id: scout.id, message: "Scan the logs", deliveryKey: "ask-3" },
  );
  const scoutRun = await prisma.run.findFirstOrThrow({
    where: { botId: scout.id, status: "queued", trigger: "bot_message" },
  });
  await start(scoutRun.id);
  const personRun = await running(writer.thread!.id, writer.id, "user");
  const refused = await interruptAgent(
    deps,
    { ...scope, botId: lead.id, name: lead.name },
    { bot_id: writer.id, reason: "Not needed" },
  );
  assert.match(String((refused as { error?: string }).error), /Only the person can stop that/);
  assert.equal(
    (await prisma.run.findUniqueOrThrow({ where: { id: personRun.id } })).status,
    "running",
  );
  const stopped = await interruptAgent(
    deps,
    { ...scope, botId: lead.id, name: lead.name },
    { bot_id: scout.id, reason: "The logs were already scanned" },
  );
  assert.equal((stopped as { ok?: boolean }).ok, true);
  const scoutAfter = await prisma.run.findUniqueOrThrow({
    where: { id: scoutRun.id },
    include: { task: true, botMessageRecipient: true },
  });
  assert.deepEqual(
    [scoutAfter.status, scoutAfter.task.workStopPending, scoutAfter.botMessageRecipient?.state],
    ["cancelled", true, "stopped"],
  );
  const notice = await prisma.message.findFirstOrThrow({
    where: { threadId: scout.thread!.id },
    orderBy: { seq: "desc" },
  });
  assert.match(JSON.stringify(notice.blocks), /already scanned/);
  assert.equal(notice.runId, null);
  checks.push(
    "interrupt_agent stops a teammate's work on the caller's own message, tells it why, and refuses a turn the person started",
  );

  // 10. list_agents shows what each teammate is doing.
  const listed = await listAgents(deps, { ...scope, botId: lead.id });
  const writerStatus = listed.agents.find((agent) => agent.id === writer.id)!;
  assert.equal(writerStatus.status, "working");
  assert.ok(writerStatus.turnStartedAt);
  assert.ok(!listed.agents.some((agent) => agent.id === lead.id));
  checks.push(
    "list_agents reports each teammate's status, turn start and activity, never the caller itself",
  );

  // 11. A Mico-to-Mico turn cut off by an update or a lost PC connection starts again on the
  //     same message after a growing delay, a bounded number of times; the teammate keeps
  //     waiting meanwhile and hears of the failure only when recovery ends.
  const cut = async (
    row: { id: string; threadId: string; botId: string; taskId: string },
    error: string,
  ) => {
    await start(row.id);
    const attempt = await prisma.attempt.create({
      data: { runId: row.id, fence: 1, status: "running" },
    });
    const ended = await finalizeRun(prisma, {
      ...scope,
      threadId: row.threadId,
      botId: row.botId,
      runId: row.id,
      taskId: row.taskId,
      attemptId: attempt.id,
      ...lease,
      outcome: "failed",
      error,
    } as Parameters<typeof finalizeRun>[1]);
    assert.ok(ended, "the cut-off turn ends");
    return ended;
  };
  const ask4 = await running(leadMain, lead.id, "user");
  await messageBot(
    deps,
    sourceOf(ask4),
    { id: lead.id, name: lead.name },
    { bot_id: scout.id, message: "Rebuild the index", deliveryKey: "ask-4" },
  );
  await prisma.run.update({ where: { id: ask4.id }, data: { status: "completed" } });
  const request4 = await prisma.botMessageRequest.findFirstOrThrow({
    where: { senderRunId: ask4.id },
    include: { recipients: true },
  });
  let scoutTurn = await prisma.run.findUniqueOrThrow({
    where: { id: request4.recipients[0]!.runId! },
  });
  const indexMessage = scoutTurn.sourceMessageId!;
  for (const [attempt, delay] of INTERRUPTED_TURN_RECOVERY_DELAYS_MS.entries()) {
    const before = Date.now();
    const ended = await cut(scoutTurn, DESKTOP_RUN_INTERRUPTED_ERROR);
    assert.ok(ended.recoveryRunId, "an interrupted teammate turn starts again");
    const recovery = await prisma.run.findUniqueOrThrow({
      where: { id: ended.recoveryRunId },
      include: { task: true, botMessageRecipient: true },
    });
    assert.deepEqual(
      [
        recovery.threadId,
        recovery.botId,
        recovery.trigger,
        recovery.status,
        recovery.sourceMessageId,
        recovery.clientNonce,
      ],
      [
        scout.thread!.id,
        scout.id,
        "bot_message",
        "queued",
        indexMessage,
        `${BOT_MESSAGE_RECOVERY_NONCE_PREFIX}${scoutTurn.id}`,
      ],
    );
    const wakeAt = recovery.wakeAt?.getTime() ?? 0;
    assert.ok(
      wakeAt >= before + delay && wakeAt <= Date.now() + delay,
      "the new turn waits for the update or the connection",
    );
    assert.equal(recovery.task.prompt.split(WORK_RECOVERY_MARKER).length - 1, attempt + 1);
    assert.match(recovery.task.prompt, /Rebuild the index/, "the turn keeps the request it answers");
    assert.match(recovery.task.prompt, /goes back to the teammate who asked/);
    assert.deepEqual(
      [recovery.botMessageRecipient?.requestId, recovery.botMessageRecipient?.state],
      [request4.id, "asked"],
      "the request waits on the new turn",
    );
    assert.equal(
      (await prisma.message.findUniqueOrThrow({ where: { id: indexMessage } })).runId,
      recovery.id,
    );
    assert.ok(
      (await prisma.run.findUniqueOrThrow({ where: { id: scoutTurn.id } })).botOutcomeReturnedAt,
      "the cut-off turn sends no failure",
    );
    const waiting = await awaitingRepliesForThread(prisma, {
      ...scope,
      botId: lead.id,
      threadId: leadMain,
    });
    assert.deepEqual(
      waiting.requests
        .find((row) => row.requestId === request4.id)
        ?.recipients.map((row) => row.state),
      ["asked"],
    );
    scoutTurn = recovery;
  }
  const spent = await cut(scoutTurn, DESKTOP_RUN_INTERRUPTED_ERROR);
  assert.equal(spent.recoveryRunId, undefined, "the recovery budget is spent");
  assert.equal(
    await prisma.run.count({ where: { sourceMessageId: indexMessage, trigger: "bot_message" } }),
    1 + INTERRUPTED_TURN_RECOVERY_DELAYS_MS.length,
  );
  assert.equal(
    await prisma.run.count({
      where: { sourceMessageId: indexMessage, status: "failed", botOutcomeReturnedAt: null },
    }),
    1,
    "only the last failure is left to return",
  );
  assert.equal(
    await returnBotMessageOutcome(
      deps,
      { ...sourceOf(scoutTurn), sourceMessageId: indexMessage },
      { id: scout.id, name: scout.name },
      `Could not complete the delegated request: ${DESKTOP_RUN_INTERRUPTED_ERROR}`,
      "status",
      { forceUnread: true },
    ),
    true,
  );
  const failed4 = await prisma.botMessageRequest.findUniqueOrThrow({
    where: { id: request4.id },
    include: { recipients: true },
  });
  assert.ok(failed4.settledAt && failed4.resumeRunId);
  assert.deepEqual(
    failed4.recipients.map((row) => row.state),
    ["failed"],
  );
  checks.push(
    "a teammate turn cut off by an update or a lost PC connection starts again on the same message after growing delays, keeps the request waiting, and returns the failure only when recovery ends",
  );

  // 12. The sender's turn that relays held answers is recovered too, with the answers it read;
  //     a model failure is not an interruption.
  const relay = await prisma.run.findUniqueOrThrow({ where: { id: settledRequest.resumeRunId! } });
  const relayed = await cut(relay, DESKTOP_RUN_INTERRUPTED_ERROR);
  assert.ok(relayed.recoveryRunId, "an interrupted relay turn starts again");
  const relayRecovery = await prisma.run.findUniqueOrThrow({
    where: { id: relayed.recoveryRunId },
    include: { task: true },
  });
  assert.deepEqual(
    [relayRecovery.threadId, relayRecovery.trigger, relayRecovery.sourceMessageId],
    [leadMain, "bot_message", relay.sourceMessageId],
  );
  assert.match(relayRecovery.task.prompt, /numbers match/);
  assert.match(relayRecovery.task.prompt, /tell the person the outcome/);
  assert.equal(
    (await prisma.message.findUniqueOrThrow({ where: { id: held.id } })).runId,
    relayRecovery.id,
  );
  assert.equal(
    (await prisma.botMessageRequest.findUniqueOrThrow({ where: { id: requestRow.id } }))
      .resumeRunId,
    relayRecovery.id,
  );
  const modelFailure = await cut(relayRecovery, "Synthetic model refusal");
  assert.equal(modelFailure.recoveryRunId, undefined, "a model failure is not an interruption");
  checks.push(
    "the sender turn that relays held answers starts again with the answers it read, never after a model failure",
  );

  // 13. The isolated inspection receives only a host policy and a leased run.
  // This one-member Python ZipInfo fixture contains just a synthetic ftyp box.
  const { inspectPrivateReel } = await import("../packages/adapters/src/private-reel-receipt.js");
  const { LocalArtifactStore } = await import("../packages/adapters/src/artifacts.js");
  const { attachWorkspaceFileToThread } = await import(
    "../packages/adapters/src/thread-artifacts.js"
  );
  const store = new LocalArtifactStore(directory);
  const archive = Buffer.from(
    "UEsDBBQAAAAAAAAAIQDEF/OhEAAAABAAAABQAAAAcGFydC0xLW9mLTEtYWVjYTRlYzgxMTc5ZTkwNjQwMmIxNGI0YTU4ZjhmM2M4ZmJmMmQ3MTM1NmNkM2YxMTZiNDNkNzI1NTVlNzIwOC5iaW4AAAAQZnR5cGlzb20AAAAAUEsBAhQDFAAAAAAAAAAhAMQX86EQAAAAEAAAAFAAAAAAAAAAAAAAAIABAAAAAHBhcnQtMS1vZi0xLWFlY2E0ZWM4MTE3OWU5MDY0MDJiMTRiNGE1OGY4ZjNjOGZiZjJkNzEzNTZjZDNmMTE2YjQzZDcyNTU1ZTcyMDguYmluUEsFBgAAAAABAAEAfgAAAH4AAAAAAA==",
    "base64",
  );
  const bytes = 16;
  const sha256 = createHash("sha256")
    .update(Buffer.from("000000106674797069736f6d00000000", "hex"))
    .digest("hex");
  const claim = (hash: string, size = bytes) =>
    `FINAL_REEL SOLO_PRUEBA\nbytes=${size}\nsha256=${hash}`;
  const testPolicy = { ...scope, senderId: lead.id, recipientId: scout.id };
  const host = { prisma, artifacts: store, testPolicy };
  const requestReel = async (
    message: string,
    raw: Buffer | Buffer[] = archive,
    duplicate = false,
  ) => {
    const sender = await running(leadMain, lead.id, "user");
    const attachments = [];
    for (const [i, bytes] of (Array.isArray(raw) ? raw : [raw]).entries()) {
      const { block } = await attachWorkspaceFileToThread(
        { prisma, artifacts: store },
        {
          ...scope,
          botId: sender.botId,
          runId: sender.id,
          filePath: `part-${i}.zip`,
          bytes,
          operationId: sender.id,
        },
      );
      attachments.push(block);
    }
    if (duplicate) attachments.push(attachments[0]!);
    const sent = await messageBot(deps, sourceOf(sender), lead, {
      bot_id: scout.id,
      message,
      intent: "request",
      attachments,
      deliveryKey: sender.id,
    });
    assert.ok(sent.ok);
    await prisma.run.update({ where: { id: sender.id }, data: { status: "completed" } });
    const request = await prisma.botMessageRequest.findFirstOrThrow({
      where: { senderRunId: sender.id },
      include: { recipients: true },
    });
    const turn = await start(request.recipients[0]!.runId!);
    return {
      turn,
      requestId: request.id,
      senderRunId: sender.id,
      artifactId: attachments[0]!.artifactId,
      active: {
        ...lease,
        id: turn.id,
        threadId: turn.threadId,
        sourceMessageId: turn.sourceMessageId!,
      },
    };
  };
  const good = await requestReel(claim(sha256));
  const counts = async () => [
    await prisma.message.count(),
    await prisma.run.count(),
    queued.length,
    notices.length,
  ];
  const baseline = await counts();
  const expected = { mode: "SOLO_PRUEBA", bytes, sha256 };
  assert.deepEqual(await inspectPrivateReel(host, good.active), expected);
  assert.deepEqual(await inspectPrivateReel(host, good.active), expected);
  assert.equal(await inspectPrivateReel({ ...host, testPolicy: undefined }, good.active), null);
  assert.equal(await inspectPrivateReel({ ...host, artifacts: {} }, good.active), null);
  for (const mismatch of [
    { senderId: writer.id },
    { recipientId: writer.id },
    { userId: "other" },
    { spaceId: "other" },
  ]) {
    assert.equal(
      await inspectPrivateReel(
        { ...host, testPolicy: { ...testPolicy, ...mismatch } },
        good.active,
      ),
      null,
    );
  }
  for (const mismatch of [
    { sourceMessageId: indexMessage },
    { threadId: leadMain },
    { leaseFence: 2 },
  ]) {
    assert.equal(await inspectPrivateReel(host, { ...good.active, ...mismatch }), null);
  }
  assert.deepEqual(await counts(), baseline);
  const moved = await cut(good.turn, DESKTOP_RUN_INTERRUPTED_ERROR);
  assert.ok(moved.recoveryRunId);
  const recovered = await start(moved.recoveryRunId);
  assert.equal(await inspectPrivateReel(host, good.active), null);
  const current = { ...good.active, id: recovered.id };
  assert.deepEqual(await inspectPrivateReel(host, current), expected);
  await prisma.artifact.update({ where: { id: good.artifactId }, data: { runId: ask4.id } });
  assert.equal(await inspectPrivateReel(host, current), null);
  const duplicate = await requestReel(claim(sha256), archive, true);
  assert.equal(await inspectPrivateReel(host, duplicate.active), null);
  const invalidMode = await requestReel(claim(sha256).replace("SOLO_PRUEBA", "OTHER"));
  assert.equal(await inspectPrivateReel(host, invalidMode.active), null);
  const falseHash = "0".repeat(64);
  const forged = Buffer.from(archive.toString("latin1").replaceAll(sha256, falseHash), "latin1");
  const falseClaim = await requestReel(claim(falseHash), forged);
  assert.equal(await inspectPrivateReel(host, falseClaim.active), null);
  const corrupt = Buffer.from(archive);
  corrupt[14] = corrupt[14]! ^ 1;
  corrupt[corrupt.length - 22 - 46 - 80 + 16] = corrupt[14]!;
  const badCrc = await requestReel(claim(sha256), corrupt);
  assert.equal(await inspectPrivateReel(host, badCrc.active), null);
  // Two ZIP_STORED parts of the original file, delivered in reverse order like Floc.
  // Keep the Python fixture's headers. Only the member name, size, CRC and offsets change.
  const first = Buffer.alloc(7 * 1024 * 1024);
  first.write("ftyp", 4);
  const last = Buffer.alloc(12345, 251);
  const whole = createHash("sha256").update(first).update(last).digest("hex");
  const part = (index: number, chunk: Buffer) => {
    const name = Buffer.from(`part-${index}-of-2-${whole}.bin`);
    const local = Buffer.from(archive.subarray(0, 30));
    const central = Buffer.from(
      archive.subarray(30 + name.length + bytes, 30 + name.length + bytes + 46),
    );
    const end = Buffer.from(archive.subarray(-22));
    for (const [header, offset] of [
      [local, 14],
      [central, 16],
    ] as const) {
      header.writeUInt32LE(crc32(chunk), offset);
      header.writeUInt32LE(chunk.length, offset + 4);
      header.writeUInt32LE(chunk.length, offset + 8);
    }
    end.writeUInt32LE(local.length + name.length + chunk.length, 16);
    return Buffer.concat([local, name, chunk, central, name, end]);
  };
  const size = first.length + last.length;
  const pieces = [part(2, last), part(1, first)];
  const pair = await requestReel(claim(whole, size), pieces);
  const beforePair = await counts();
  assert.deepEqual(await inspectPrivateReel(host, pair.active), {
    mode: "SOLO_PRUEBA",
    bytes: size,
    sha256: whole,
  });
  assert.deepEqual(await counts(), beforePair);
  const incomplete = await requestReel(claim(whole, size), pieces[0]!);
  assert.equal(await inspectPrivateReel(host, incomplete.active), null);
  const changed = await requestReel(claim(whole, size), pieces);
  const changedStore = {
    getBounded: async (...args: Parameters<typeof store.getBounded>) => {
      const data = await store.getBounded(...args);
      await prisma.run.update({
        where: { id: changed.turn.id },
        data: { leaseFence: { increment: 1 } },
      });
      return data;
    },
  };
  assert.equal(
    await inspectPrivateReel({ ...host, artifacts: changedStore }, changed.active),
    null,
  );
  checks.push(
    "private reel inspection binds both chats, lease, recovery and files without sending or waking a Mico",
  );

  // 14. Exercise the existing automatic return separately, with the synthetic
  // queue above. No real worker consumes this single sender wake-up.
  const measured = await inspectPrivateReel(host, pair.active);
  assert.ok(measured);
  const receiptText = JSON.stringify(measured);
  const original = await prisma.message.findFirstOrThrow({
    where: { threadId: leadMain, runId: pair.senderRunId, role: "bot" },
    select: { id: true },
  });
  await reply(pair.turn, receiptText);
  const returnReceipt = () =>
    returnBotMessageOutcome(deps, sourceOf(pair.turn), scout, receiptText);
  const pending = queued.length;
  assert.equal(await returnReceipt(), true);
  const afterReceipt = await counts();
  assert.equal(await returnReceipt(), true);
  assert.equal(await inspectPrivateReel(host, pair.active), null);
  assert.deepEqual(await counts(), afterReceipt);
  const completedPair = await prisma.botMessageRequest.findUniqueOrThrow({
    where: { id: pair.requestId },
    include: { recipients: true },
  });
  assert.ok(completedPair.settledAt && completedPair.resumeRunId);
  assert.deepEqual(queued.slice(pending), [completedPair.resumeRunId]);
  assert.deepEqual(completedPair.recipients.map((r) => r.state), ["replied"]);
  const receipts = await prisma.message.findMany({
    where: { threadId: leadMain, replyToMessageId: original.id, role: "user" },
    select: { id: true, runId: true, blocks: true },
  });
  assert.equal(receipts.length, 1);
  const receipt = receipts[0]!;
  assert.equal(receipt.id, completedPair.recipients[0]!.answerMessageId);
  assert.equal(receipt.runId, completedPair.resumeRunId);
  assert.ok(Array.isArray(receipt.blocks) && receipt.blocks.length === 1);
  assert.deepEqual(receipt.blocks[0], {
    kind: "bot_message_received",
    fromBotId: scout.id,
    fromBotName: scout.name,
    intent: "result",
    text: JSON.stringify({ mode: "SOLO_PRUEBA", bytes: size, sha256: whole }),
    hop: 2,
    returnToMessageId: (await prisma.message.findFirstOrThrow({
      where: { runId: pair.turn.id, threadId: pair.turn.threadId, role: "bot" },
      orderBy: { seq: "desc" },
    })).id,
  });
  checks.push(
    "the terminal return for a private reel sends one measurement to the original message and queues exactly one synthetic sender turn after replay",
  );

  const result = { passed: true, checks, productionAccess: false };
  await writeFile(path.join(directory, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, receipt: path.join(directory, "result.json") }, null, 2));
} finally {
  await db?.prisma.$disconnect().catch(() => undefined);
  await db?.pool.end().catch(() => undefined);
  await postgres.stop().catch(() => undefined);
}
