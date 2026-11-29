// Mico/Space transfer against a disposable, loopback-only PostgreSQL cluster (never a shared or
// production database). Two clients with different master keys play the source and target
// servers: export decrypts under the source Space's key, import re-seals under the target's.
// Run from src/agent: node --import tsx scripts/verify-mico-transfer-db.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

process.env.MYCELLIOS_ISOLATED_DATABASE = "1";
const { createDb, asSystem, runAsTenant, createRepos, LocalKeyProvider } = await import(
  "@mycellios/db"
);
const { EncryptedSecretStore } = await import("@mycellios/adapters");
const { createTransferService } = await import("../apps/api/src/transfer/service.js");

const socket = createServer();
await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = (socket.address() as { port: number }).port;
await new Promise<void>((resolve) => socket.close(() => resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-transfer-"));
const password = randomBytes(24).toString("hex");
const postgres = new EmbeddedPostgres({
  databaseDir: path.join(directory, "pg"),
  port,
  user: "postgres",
  password,
  persistent: false,
  createPostgresUser: false,
  autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  onLog: () => {},
  onError: () => {},
});
const clients: Array<ReturnType<typeof createDb>> = [];
try {
  await postgres.initialise();
  await postgres.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(
    process.execPath,
    [
      path.resolve("node_modules/prisma/build/index.js"),
      "migrate",
      "deploy",
      "--config",
      "packages/db/prisma.config.ts",
    ],
    {
      windowsHide: true,
      env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url },
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const server = (id: string) => {
    const db = createDb(url, {
      keyProvider: new LocalKeyProvider([{ id, key: randomBytes(32) }]),
      encryptContent: true,
      applicationName: `transfer-${id}`,
    });
    clients.push(db);
    return db;
  };
  const source = server("source-master");
  const target = server("target-master");
  const secrets = new EncryptedSecretStore(randomBytes(32).toString("hex"));

  async function account(prisma: typeof source.prisma, name: string) {
    const system = asSystem(prisma, "synthetic transfer fixtures");
    const userId = `user-${name}`;
    const organizationId = `org-${name}`;
    const spaceId = `space-${name}`;
    await system.user.create({ data: { id: userId, name, email: `${name}@example.invalid` } });
    await system.organization.create({
      data: { id: organizationId, name, slug: organizationId, createdAt: new Date() },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: `${name} space` } });
    await system.member.create({
      data: { id: `member-${name}`, organizationId, userId, role: "owner", createdAt: new Date() },
    });
    await system.spaceMember.create({
      data: {
        id: `space-member-${name}`,
        organizationId,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { spaceId, userId, email: `${name}@example.invalid`, isDeploymentOwner: false };
  }
  const owner = await account(source.prisma, "owner");
  const receiver = await account(target.prisma, "receiver");
  const stranger = await account(source.prisma, "stranger");

  function service(db: typeof source) {
    const repos = createRepos(db.prisma);
    return createTransferService({
      prisma: db.prisma,
      secrets,
      createBot: (actor, input) =>
        repos.createBot(actor, { ...input, computerMode: "dedicated" } as never),
      modelUsable: async (_actor, provider) => provider === "openai",
      serverOrigin: "https://source.example.invalid",
    });
  }
  const from = service(source);
  const to = service(target);
  const asOwner = <T>(actor: typeof owner, run: () => Promise<T>) => runAsTenant(actor, run);

  // Source content: a Mico with a main chat, a side conversation, memory, a pinned skill, a
  // file record and two credentials, of which the owner exports only one.
  const sourceRepos = createRepos(source.prisma);
  const bot = await asOwner(owner, () =>
    sourceRepos.createBot(owner, {
      name: "Researcher",
      title: "Lead",
      description: "Finds sources",
      instructions: "Cite every claim.",
      notifyOnFinish: true,
      modelProvider: "openai",
      modelId: "gpt-test",
      computerMode: "dedicated",
    } as never),
  );
  await asOwner(owner, async () => {
    const thread = await source.prisma.thread.findFirstOrThrow({
      where: { botId: bot.id },
      select: { id: true, spaceId: true, userId: true },
    });
    await source.prisma.message.createMany({
      data: [
        {
          threadId: thread.id,
          seq: 0,
          role: "user",
          blocks: [{ kind: "text", text: "Busca fuentes sobre micelio" }],
        },
        {
          threadId: thread.id,
          seq: 1,
          role: "bot",
          blocks: [
            { kind: "text", text: "Encontré tres fuentes." },
            {
              kind: "file",
              artifactId: "art-x",
              mimeType: "text/plain",
              name: "fuentes.txt",
              size: 3,
            },
          ],
        },
        {
          threadId: thread.id,
          seq: 2,
          role: "bot",
          blocks: [{ kind: "tool_call", id: "t1", name: "web", args: {} }] as never,
        },
      ],
    });
    await source.prisma.thread.update({ where: { id: thread.id }, data: { nextMessageSeq: 3 } });
    const task = await source.prisma.thread.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        taskBotId: bot.id,
        projectKey: `mico:${bot.id}`,
        taskKey: `mico-task:${bot.id}:fixture`,
        title: "Side research",
        nextMessageSeq: 1,
      },
      select: { id: true, spaceId: true, userId: true },
    });
    await source.prisma.message.create({
      data: {
        threadId: task.id,
        seq: 0,
        role: "user",
        blocks: [{ kind: "text", text: "Tarea secundaria" }],
      },
    });
    const starter = await source.prisma.memoryDocument.findFirstOrThrow({
      where: { scope: "bot", botId: bot.id, path: "MEMORY.md" },
      select: { id: true },
    });
    await source.prisma.memoryDocument.update({
      where: { id: starter.id },
      data: { content: "# Researcher\nPrefers primary sources." },
    });
    await source.prisma.memoryDocument.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        scope: "bot",
        botId: bot.id,
        path: "topics.md",
        content: "mycelium",
      },
    });
    await source.prisma.memoryDocument.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        scope: "user",
        botId: null,
        path: "about-me.md",
        content: "Lives near a forest.",
      },
    });
    const skill = await source.prisma.agentSkill.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "cite",
        description: "Cite sources",
        content: "---\nname: cite\ndescription: Cite sources\n---\nAlways cite.",
      },
    });
    await source.prisma.botSkillPin.create({
      data: {
        botId: bot.id,
        skillId: skill.id,
        revision: 1,
        spaceId: owner.spaceId,
        userId: owner.userId,
      },
    });
    await source.prisma.artifact.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        botId: bot.id,
        name: "fuentes.txt",
        mimeType: "text/plain",
        size: 3,
        hash: "abc",
        storageKey: "k1",
      },
    });
  });
  const { storeBotSecret } = await import("@mycellios/adapters");
  for (const name of ["shared_token", "kept_token"]) {
    await asOwner(owner, () =>
      storeBotSecret({
        prisma: source.prisma,
        secretStore: secrets,
        scope: { ...owner, botId: bot.id },
        destination: { name, origin: "", auth: { type: "command" } },
        plaintext: `value-${name}`,
      }),
    );
  }

  // Owner only: another account cannot export this Mico.
  await assert.rejects(
    runAsTenant(stranger, () =>
      from.exportTransfer(stranger, {
        scope: "mico",
        botId: bot.id,
        passphrase: "a long passphrase",
        includeConversations: true,
        includeSecrets: [],
      }),
    ),
    /not yours/,
  );

  const passphrase = "a long and private passphrase";
  const exported = await asOwner(owner, () =>
    from.exportTransfer(owner, {
      scope: "space",
      passphrase,
      includeConversations: true,
      includeSecrets: [{ botId: bot.id, name: "shared_token" }],
    }),
  );
  assert.equal(exported.summary.micos.length, 1);
  assert.equal(exported.summary.conversations, 2);
  assert.equal(exported.summary.messages, 3, "the tool-call-only message is not portable");
  assert.equal(exported.summary.secrets, 1, "only the opted-in credential travels");
  assert.ok(!exported.envelope.includes("micelio"), "the file is sealed");
  assert.ok(!exported.envelope.includes("value-shared_token"));

  await assert.rejects(
    runAsTenant(receiver, () =>
      to.previewTransfer(receiver, {
        envelope: exported.envelope,
        passphrase: "the wrong passphrase",
      }),
    ),
    (error: Error & { reason?: string }) => error.reason === "wrong_passphrase",
  );
  const preview = await runAsTenant(receiver, () =>
    to.previewTransfer(receiver, { envelope: exported.envelope, passphrase }),
  );
  assert.deepEqual(preview.alreadyImported, []);
  assert.deepEqual(preview.modelsToChoose, []);
  await assert.rejects(
    runAsTenant(receiver, () =>
      to.importTransfer(receiver, {
        envelope: exported.envelope,
        passphrase,
        confirmation: "0".repeat(64),
      }),
    ),
    (error: Error & { reason?: string }) => error.reason === "confirmation_mismatch",
  );

  const first = await runAsTenant(receiver, () =>
    to.importTransfer(receiver, {
      envelope: exported.envelope,
      passphrase,
      confirmation: preview.confirmation,
    }),
  );
  assert.equal(first.imported.length, 1);
  assert.equal(first.imported[0]!.replayed, false);
  assert.notEqual(first.imported[0]!.botId, bot.id, "ids are remapped, never reused");
  assert.equal(first.skills.created, 1);
  assert.equal(first.spaceMemory, 1);
  assert.deepEqual(first.secretsSkipped, []);

  // Idempotent: the same file again changes nothing.
  const again = await runAsTenant(receiver, () =>
    to.importTransfer(receiver, {
      envelope: exported.envelope,
      passphrase,
      confirmation: preview.confirmation,
    }),
  );
  assert.equal(again.imported[0]!.botId, first.imported[0]!.botId);
  assert.equal(again.imported[0]!.replayed, true);
  assert.equal(again.skills.created, 0);
  assert.equal(again.skills.reused, 1);
  assert.equal(again.spaceMemory, 0);
  const replayPreview = await runAsTenant(receiver, () =>
    to.previewTransfer(receiver, { envelope: exported.envelope, passphrase }),
  );
  assert.deepEqual(replayPreview.alreadyImported, [
    { ref: bot.id, botId: first.imported[0]!.botId },
  ]);

  const newBotId = first.imported[0]!.botId;
  await runAsTenant(receiver, async () => {
    const imported = await target.prisma.bot.findFirstOrThrow({
      where: { id: newBotId },
      include: { thread: true },
    });
    assert.equal(imported.spaceId, receiver.spaceId);
    assert.equal(imported.instructions, "Cite every claim.");
    assert.equal(imported.modelProvider, "openai");
    const main = await target.prisma.message.findMany({
      where: { threadId: imported.thread!.id },
      orderBy: { seq: "asc" },
    });
    assert.equal(main.length, 2);
    assert.deepEqual(main[0]!.blocks, [{ kind: "text", text: "Busca fuentes sobre micelio" }]);
    assert.ok(
      !JSON.stringify(main[1]!.blocks).includes("art-x"),
      "file links are not carried over",
    );
    assert.equal(
      (await target.prisma.thread.findFirstOrThrow({ where: { id: imported.thread!.id } }))
        .nextMessageSeq,
      2,
    );
    const tasks = await target.prisma.thread.findMany({ where: { taskBotId: newBotId } });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.title, "Side research");
    const memory = await target.prisma.memoryDocument.findMany({
      where: { botId: newBotId },
      orderBy: { path: "asc" },
    });
    assert.deepEqual(
      memory.map((note) => note.path),
      ["MEMORY.md", "topics.md", "transfer/files.md"],
    );
    assert.equal(memory[0]!.content, "# Researcher\nPrefers primary sources.");
    assert.ok(memory[2]!.content.includes("fuentes.txt"));
    const pins = await target.prisma.botSkillPin.findMany({ where: { botId: newBotId } });
    assert.equal(pins.length, 1);
    const kept = await target.prisma.botSecret.findMany({ where: { botId: newBotId } });
    assert.deepEqual(
      kept.map((row) => row.name),
      ["shared_token"],
    );
    assert.equal(
      await secrets.load(kept[0]!.ciphertext, { recordId: kept[0]!.id }),
      "value-shared_token",
    );
  });

  // Space encryption: the imported rows are sealed with the target Space's key, and the source
  // server's master key cannot open them.
  const raw = await target.pool.query<{ blocks: unknown }>(
    `SELECT m.blocks FROM messages m JOIN threads t ON t.id = m."threadId" WHERE t."spaceId" = $1`,
    [receiver.spaceId],
  );
  assert.ok(raw.rows.length >= 3);
  for (const row of raw.rows)
    assert.ok(
      !JSON.stringify(row.blocks).includes("micelio") &&
        !JSON.stringify(row.blocks).includes("Tarea"),
      "messages are encrypted at rest",
    );
  await assert.rejects(
    runAsTenant(receiver, () =>
      source.prisma.message.findMany({ where: { thread: { spaceId: receiver.spaceId } } }),
    ),
    "another server's master key cannot read the target Space",
  );

  // A Mico export of the other account's Mico is refused; a Mico export carries no Space memory.
  const micoOnly = await asOwner(owner, () =>
    from.exportTransfer(owner, {
      scope: "mico",
      botId: bot.id,
      passphrase,
      includeConversations: false,
      includeSecrets: [],
    }),
  );
  assert.equal(micoOnly.summary.conversations, 0);
  assert.equal(micoOnly.summary.secrets, 0);
  const micoPreview = await runAsTenant(receiver, () =>
    to.previewTransfer(receiver, { envelope: micoOnly.envelope, passphrase }),
  );
  assert.equal(micoPreview.summary.memoryNotes, 2, "two notes and no Space memory");
  console.log("mico transfer: isolated PostgreSQL checks passed");
} finally {
  for (const client of clients) {
    await client.prisma.$disconnect().catch(() => undefined);
    await client.pool.end().catch(() => undefined);
  }
  await postgres.stop().catch(() => undefined);
  await rm(directory, { recursive: true, force: true }).catch(() => undefined);
}
