import sharp from "sharp";
import { hostedWebAssetObjects } from "../apps/api/src/hosted-webs/asset-objects.js";
import { hostedWebAssetService } from "../apps/api/src/hosted-webs/assets.js";
import { executeHostedAppTool } from "../packages/adapters/src/hosted-app-tools.js";
import { executeHostedAppDbTool } from "../packages/adapters/src/hosted-app-db-tools.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Script } from "node:vm";
import type { Actor } from "@mycellios/contracts";
import {
  asSystem,
  createDb,
  LocalKeyProvider,
  listHostedWebs,
  runAsTenant,
} from "@mycellios/db";
import EmbeddedPostgres from "embedded-postgres";
import { ANTSEED_RADAR_HTML } from "../apps/api/src/hosted-webs/antseed-template.js";
import { hostedWebHttp } from "../apps/api/src/hosted-webs/http.js";
import { createWebPreview } from "../apps/api/src/hosted-webs/preview.js";
import { hostedWebDataService } from "../apps/api/src/hosted-webs/data.js";
import { hostedWebDbService } from "../apps/api/src/hosted-webs/db.js";
import {
  hostedWebFilesConfig,
  hostedWebFilesService,
  sweepHostedWebFiles,
} from "../apps/api/src/hosted-webs/files.js";
import { hostedWebRoomService } from "../apps/api/src/hosted-webs/room.js";
import { hostedWebService } from "../apps/api/src/hosted-webs/service.js";
import { hostedWebPersonKey } from "../apps/api/src/hosted-webs/view-token.js";

process.env.RAKAZO_PROJECT_LOCAL = "1";
const socket = createServer();
await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = (socket.address() as { port: number }).port;
await new Promise<void>((resolve) => socket.close(() => resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-hosted-webs-"));
const password = randomBytes(24).toString("hex");
const database = new EmbeddedPostgres({
  databaseDir: path.join(directory, "pg"),
  port,
  user: "postgres",
  password,
  persistent: true,
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
});
let db: ReturnType<typeof createDb> | undefined;
const checks: string[] = [];
try {
  const embedded = ANTSEED_RADAR_HTML.match(/<script>([\s\S]+)<\/script>/)![1]!;
  const result = new Script(
    `${embedded.split("const byId")[0]}\nparseSnapshot({peers:[]});`,
  ).runInNewContext();
  assert.equal(result.offers.length, 0);
  checks.push(
    "actual tsx/server emitted Antseed script runs without external compiler helpers",
  );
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
    // Recreate only this feature from its actual migration, not a db-push approximation.
    await sql.query(
      "DROP TABLE hosted_web_members,hosted_web_agents,hosted_web_pins,hosted_web_views,hosted_web_revisions,hosted_webs CASCADE",
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261111210000_hosted_webs/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261111213000_hosted_web_membership/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261111220000_hosted_web_agents/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      "DROP TABLE IF EXISTS hosted_web_data, hosted_web_snapshots, hosted_web_files, hosted_web_file_tombstones CASCADE",
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261118170000_hosted_web_data/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261118190000_hosted_web_snapshots/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261118210000_hosted_web_files/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261128120000_hosted_web_sharing/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261129100000_hosted_web_model_allowance/migration.sql",
        "utf8",
      ),
    );
    await sql.query(
      `CREATE ROLE hosted_web_test LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO hosted_web_test; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO hosted_web_test`,
    );
  } finally {
    await sql.end();
  }
  checks.push(
    "actual feature migration applied to fresh loopback PostgreSQL; runtime role has no superuser or RLS bypass",
  );
  const runtimeUrl = `postgresql://hosted_web_test:${password}@127.0.0.1:${port}/postgres`;
  db = createDb(runtimeUrl, {
    encryptContent: true,
    keyProvider: new LocalKeyProvider([
      { id: "synthetic", key: randomBytes(32) },
    ]),
    applicationName: "hosted-webs-qualification",
  });
  const prisma = db.prisma,
    system = asSystem(prisma, "synthetic hosted website fixtures");
  const org = randomUUID(),
    firstSpace = randomUUID(),
    secondSpace = randomUUID();
  await system.organization.create({
    data: { id: org, name: "Synthetic", slug: org, createdAt: new Date() },
  });
  for (const id of [firstSpace, secondSpace])
    await system.space.create({
      data: { id, organizationId: org, name: "Synthetic" },
    });
  const owner = { userId: randomUUID(), spaceId: firstSpace } as Actor;
  const foreign = { userId: randomUUID(), spaceId: firstSpace } as Actor;
  const crossSpace = { userId: owner.userId, spaceId: secondSpace } as Actor;
  for (const actor of [owner, foreign]) {
    await system.user.create({
      data: {
        id: actor.userId,
        name: "Synthetic",
        email: `${actor.userId}@example.invalid`,
      },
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
  }
  for (const actor of [owner, foreign, crossSpace])
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        ...actor,
        organizationId: org,
        role: "member",
        createdAt: new Date(),
      },
    });
  // Fixtures for the sharing migration's backfill, written with the previous release's schema.
  {
    const legacy = { published: randomUUID(), draft: randomUUID(), revision: randomUUID() };
    const sql = database.getPgClient();
    await sql.connect();
    try {
      // Undo the sharing migration, write two apps as the previous release would, apply it again.
      await sql.query(
        `DROP TABLE hosted_web_members; ALTER TABLE hosted_webs DROP COLUMN "sharedRevisionId"; DROP INDEX "hosted_webs_id_spaceId_key"; ALTER TABLE hosted_webs DROP COLUMN visibility, DROP COLUMN "spaceRole"`,
      );
      for (const [siteId, slug] of [
        [legacy.published, "legacy-published"],
        [legacy.draft, "legacy-draft"],
      ] as const)
        await sql.query(
          `INSERT INTO hosted_webs (id,"spaceId","userId",slug,title,summary,"draftBundle","updatedAt") VALUES ($1,$2,$3,$4,'Legacy','', '{}'::jsonb, now())`,
          [siteId, firstSpace, owner.userId, slug],
        );
      await sql.query(
        `BEGIN; INSERT INTO hosted_web_revisions (id,"siteId","spaceId","userId",number,digest,title,summary,bundle) VALUES ($1,$2,$3,$4,1,'d','Legacy','','{}'::jsonb); UPDATE hosted_webs SET "publishedRevisionId"=$1 WHERE id=$2; COMMIT`.replace(
          /\$(\d)/g,
          (_, n) => `'${[legacy.revision, legacy.published, firstSpace, owner.userId][Number(n) - 1]}'`,
        ),
      );
      await sql.query(
        await readFile(
          "packages/db/prisma/migrations/20261128120000_hosted_web_sharing/migration.sql",
          "utf8",
        ),
      );
      const { rows } = await sql.query<{ id: string; visibility: string; spaceRole: string; publishedRevisionId: string | null; sharedRevisionId: string | null }>(
        `SELECT id, visibility, "spaceRole", "publishedRevisionId", "sharedRevisionId" FROM hosted_webs WHERE id = ANY($1)`,
        [[legacy.published, legacy.draft]],
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      assert.equal(byId.get(legacy.published)?.visibility, "public");
      assert.equal(byId.get(legacy.draft)?.visibility, "private");
      assert.equal(byId.get(legacy.draft)?.spaceRole, "view");
      assert.equal(byId.get(legacy.published)?.publishedRevisionId, legacy.revision, "the backfill keeps the public pointer");
      assert.equal(byId.get(legacy.published)?.sharedRevisionId, null);
      await assert.rejects(
        sql.query(`UPDATE hosted_webs SET visibility='friends' WHERE id=$1`, [legacy.draft]),
      );
      const { rows: forced } = await sql.query<{ relforcerowsecurity: boolean }>(
        `SELECT relforcerowsecurity FROM pg_class WHERE relname='hosted_web_members'`,
      );
      assert.equal(forced[0]?.relforcerowsecurity, true);
      await sql.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON hosted_web_members TO hosted_web_test`);
      // The db documents table, from its actual migration (it needs the sharing index above).
      await sql.query(`DROP TABLE IF EXISTS hosted_web_docs CASCADE`);
      await sql.query(
        await readFile("packages/db/prisma/migrations/20261129100000_hosted_web_docs/migration.sql", "utf8"),
      );
      await sql.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON hosted_web_docs TO hosted_web_test`);
      const { rows: docsForced } = await sql.query<{ relforcerowsecurity: boolean }>(
        `SELECT relforcerowsecurity FROM pg_class WHERE relname='hosted_web_docs'`,
      );
      assert.equal(docsForced[0]?.relforcerowsecurity, true);
      await sql.query("DROP TABLE hosted_web_room_messages, hosted_web_room_presence");
      await sql.query(
        await readFile("packages/db/prisma/migrations/20261129120000_hosted_web_room/migration.sql", "utf8"),
      );
      await sql.query(
        "GRANT SELECT,INSERT,UPDATE,DELETE ON hosted_web_room_messages, hosted_web_room_presence TO hosted_web_test",
      );
      await sql.query("DROP TABLE hosted_web_assets");
      await sql.query(
        await readFile("packages/db/prisma/migrations/20261129160000_hosted_web_assets/migration.sql", "utf8"),
      );
      await sql.query("GRANT SELECT,INSERT,UPDATE,DELETE ON hosted_web_assets TO hosted_web_test");
      await sql.query(`DELETE FROM hosted_webs WHERE id = ANY($1)`, [[legacy.published, legacy.draft]]);
    } finally {
      await sql.end();
    }
    checks.push(
      "sharing migration backfill: published apps stay public, unpublished become private, unknown visibility is rejected and the members table forces RLS",
    );
  }

  const viewSecret = randomBytes(32).toString("hex");
  const personSecret = hostedWebPersonKey(randomBytes(32).toString("hex"));
  const service = hostedWebService(prisma, { secret: viewSecret, personSecret });
  /**
   * What the previous release treats as public (served at /api/published-webs, listed in the
   * Store, clonable): every app with publishedRevisionId. After an image rollback it must find
   * exactly the public apps.
   */
  const previousReleasePublic = async () =>
    (
      await asSystem(prisma, "the previous release's public-app query").$queryRaw<Array<{ id: string }>>`
        SELECT w.id FROM hosted_webs w JOIN hosted_web_revisions r ON r.id=w."publishedRevisionId" AND r."siteId"=w.id
        WHERE w."publishedRevisionId" IS NOT NULL`
    ).map((row) => row.id);
  /** Publication no longer implies public (phase 2): these fixtures choose public explicitly. */
  const makePublic = (siteId: string) =>
    service.setSharing(owner, { id: siteId, visibility: "public", spaceRole: "view", members: [] });
  const id = randomUUID();
  const coverPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64");
  const bundle = {
    files: [
      {path:"mycellios-cover.png",base64:coverPng.toString("base64")},
      {
        path: "index.html",
        base64: Buffer.from(
          "<!doctype html><title>Public utility</title><h1>public-v1</h1>",
        ).toString("base64"),
      },
      {
        path: "main.js",
        base64: Buffer.from("console.log('works')").toString("base64"),
      },
    ],
  };
  const saved = await service.save(owner, {
    id,
    version: 0,
    slug: "synthetic-utility",
    title: "Public utility",
    summary: "Synthetic public information",
    bundle,
  });
  assert.equal(saved.version, 1);
  const encrypted = await runAsTenant(
    owner,
    () =>
      prisma.$queryRaw<
        Array<{ draftBundle: unknown }>
      >`SELECT "draftBundle" FROM hosted_webs WHERE id=${id}`,
  );
  assert.ok(!JSON.stringify(encrypted).includes(bundle.files.find(file=>file.path==="index.html")!.base64));
  assert.equal(
    (await service.draft(owner, id)).bundle.files.find(file=>file.path==="index.html")!.base64,
    bundle.files.find(file=>file.path==="index.html")!.base64,
  );
  assert.equal((await listHostedWebs(prisma, null, "discover")).length, 0);
  assert.equal((await service.list(owner, "discover", "")).length, 0);
  assert.equal((await service.list(owner, "mine", "")).length, 1);
  // The run route reads published apps only, never the owner's unpublished draft.
  assert.equal(await service.card(owner, id), null);
  checks.push(
    "private draft source round-trips through Space encryption and is absent from public directory",
  );
  for (const actor of [foreign, crossSpace]) {
    await assert.rejects(service.draft(actor, id));
    await assert.rejects(
      service.save(actor, { ...saved, id, title: "tampered" }),
    );
    await assert.rejects(service.publish(actor, id, saved.version));
    await assert.rejects(service.unpublish(actor, id));
    assert.equal(
      await runAsTenant(actor, () => prisma.hostedWeb.count({ where: { id } })),
      0,
    );
  }
  assert.equal(await prisma.hostedWeb.count(), 0);
  await assert.rejects(service.publish(owner, id, 99));
  checks.push(
    "foreign account, same-user other Space and missing RLS context cannot read or mutate draft/publication; stale publish rejected",
  );
  await service.publish(owner, id, 1);
  assert.equal((await listHostedWebs(prisma, null, "discover")).length, 0, "publishing keeps a new app private");
  assert.equal(await service.card(foreign, id), null);
  await makePublic(id);
  const publicRows = await listHostedWebs(prisma, null, "discover");
  assert.equal(publicRows.length, 1);
  assert.ok(!JSON.stringify(publicRows).includes(owner.userId));
  assert.ok(!JSON.stringify(publicRows).includes(firstSpace));
  assert.equal(publicRows[0]!.views, 0);
  assert.equal(publicRows[0]!.revision, 1);
  assert.equal(publicRows[0]!.coverPath,"mycellios-cover.png");
  assert.ok(publicRows[0]!.coverRevisionId);
  assert.equal((await service.card(owner, id))?.id, id);
  assert.equal((await service.card(foreign, id))?.owned, false);
  assert.equal(await service.card(owner, randomUUID()), null);
  checks.push("webs.card returns one published app with the public projection, never a draft");
  const app = hostedWebHttp(
    prisma,
    viewSecret,
    () => "192.0.2.8",
  );
  const request = async (
    p: string,
    method = "GET",
    agent = "Synthetic browser",
  ) => {
    const url = `http://localhost${p}`,
      init = { method, headers: { "User-Agent": agent } };
    const response = await app.request(url, init);
    return response.status === 302
      ? app.request(
          new URL(response.headers.get("location")!, url).toString(),
          init,
        )
      : response;
  };
  const root = "/api/published-webs/synthetic-utility/";
  const publicCover=await request(`${root}_versions/${publicRows[0]!.coverRevisionId}/mycellios-cover.png`);
  assert.equal(publicCover.status,200);assert.equal(publicCover.headers.get("content-type"),"image/png");
  assert.deepEqual(Buffer.from(await publicCover.arrayBuffer()),coverPng);
  checks.push("creator-owned cover is served from the immutable published revision; foreign accounts cannot change its bundle and public DTO exposes no account identity");
  const firstRedirect = await app.request(`http://localhost${root}`);
  assert.equal(firstRedirect.status, 302);
  assert.match(
    (await app.request(`http://localhost${root}?mode=estimate`)).headers.get(
      "location",
    )!,
    /index.html\?mode=estimate$/,
  );
  const firstVersionPath = new URL(
    firstRedirect.headers.get("location")!,
    `http://localhost${root}`,
  ).pathname;
  assert.equal(
    (await request("/api/published-webs")).headers.get("location"),
    "./published-webs/",
  );
  assert.equal(
    (await request(root.slice(0, -1))).headers.get("location"),
    "./synthetic-utility/",
  );
  assert.match(
    await (await request("/api/published-webs/")).text(),
    /href="\.\/synthetic-utility\/"/,
  );
  const response = await request(root);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /public-v1/);
  assert.match(
    response.headers.get("content-security-policy")!,
    /sandbox allow-scripts;/,
  );
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
  assert.equal(response.headers.get("set-cookie"), null);
  await request(root);
  await request(root, "HEAD");
  await request(root + "main.js");
  await request(root, "GET", "Crawler Bot");
  assert.equal((await listHostedWebs(prisma, null, "trending"))[0]!.views, 1);
  assert.equal((await request(root + "missing.js")).status, 404);
  assert.equal((await request(root + ".env")).status, 404);
  assert.equal((await request(root, "POST")).status, 404);
  checks.push(
    "published document and assets served anonymously with mandatory sandbox/CORS; views deduplicate and ignore HEAD/assets/bots/errors",
  );
  const secondBundle = {
    files: [
      {
        path: "index.html",
        base64: Buffer.from("<h1>private-v2</h1>").toString("base64"),
      },
    ],
  };
  const edited = await service.save(owner, {
    ...saved,
    title: "Edited draft",
    bundle: secondBundle,
  });
  assert.equal(edited.version, 2);
  assert.equal((await listHostedWebs(prisma,null,"discover"))[0]!.coverPath,"mycellios-cover.png","unpublished cover removal must not alter the public card");
  const publishedText = await (await request(root)).text();
  assert.match(publishedText, /public-v1/);
  // The cursor locator is preview-only: published documents never carry it.
  assert.doesNotMatch(publishedText, /mycellios-preview-locator/);
  assert.equal(
    (await listHostedWebs(prisma, null, "discover"))[0]!.title,
    "Public utility",
  );
  await assert.rejects(
    service.save(owner, { ...saved, title: "stale overwrite" }),
  );
  const capability = createWebPreview(owner, id, edited.version, edited.bundle);
  const preview = await request(capability.path);
  assert.equal(preview.status, 200);
  const previewText = await preview.text();
  assert.match(previewText, /private-v2/);
  assert.match(previewText, /mycellios-preview-locator/);
  assert.equal((await listHostedWebs(prisma, null, "discover"))[0]!.views, 1);
  const clone = await service.clone(foreign, id, randomUUID());
  assert.equal(clone.published, false);
  assert.ok(
    Buffer.from(clone.bundle.files.find(file=>file.path==="index.html")!.base64, "base64")
      .toString()
      .includes("public-v1"),
  );
  await service.save(foreign, {
    ...clone,
    title: "Independent clone",
    bundle: secondBundle,
  });
  assert.match(await (await request(root)).text(), /public-v1/);
  await service.pin(foreign, id, true);
  assert.equal((await service.list(foreign, "pinned", "")).length, 1);
  assert.equal((await service.list(owner, "pinned", "")).length, 0);
  await service.publish(owner, id, edited.version);
  assert.equal((await listHostedWebs(prisma,null,"discover")).find(row=>row.id===id)!.coverPath,null,"explicit publication applies the creator's cover removal");
  await service.publish(owner, id, edited.version);
  assert.equal(
    (await listHostedWebs(prisma, null, "discover"))[0]!.revision,
    2,
  );
  assert.match(await (await request(root)).text(), /private-v2/);
  assert.match(await (await request(firstVersionPath)).text(), /public-v1/);
  assert.match(
    await (await request(firstVersionPath.replace("index.html", ""))).text(),
    /public-v1/,
  );
  assert.equal(
    (await request(firstVersionPath.replace("index.html", "main.js"))).status,
    200,
  );
  const revision = await system.hostedWebRevision.findFirstOrThrow({
    where: { siteId: id },
  });
  await assert.rejects(
    system.hostedWebRevision.update({
      where: { id: revision.id },
      data: { title: "mutated frozen revision" },
    }),
  );
  checks.push(
    "CAS saves, immutable reviewed publication, independent published-source cloning, scoped pins and idempotent unchanged publish verified",
  );
  await system.spaceMember.delete({
    where: { spaceId_userId: { spaceId: owner.spaceId, userId: owner.userId } },
  });
  await assert.rejects(service.draft(owner, id));
  assert.equal(
    await runAsTenant(owner, () => prisma.hostedWeb.count({ where: { id } })),
    0,
  );
  assert.equal((await request(capability.path)).status, 404);
  checks.push(
    "revoked membership blocks owner service and previously issued private preview capability",
  );
  await system.spaceMember.create({
    data: {
      id: randomUUID(),
      ...owner,
      organizationId: org,
      role: "member",
      createdAt: new Date(),
    },
  });
  // Real database, real assignment and real tool handlers. No model/provider impersonation.
  const botA = await system.bot.create({
    data: { ...owner, name: "App editor", color: "#398c69" },
  });
  const botB = await system.bot.create({
    data: { ...owner, name: "Unassigned editor", color: "#398c69" },
  });
  const foreignBot = await system.bot.create({
    data: { ...foreign, name: "Foreign editor", color: "#398c69" },
  });
  const appDraft = await service.save(owner, {
    id: randomUUID(),
    version: 0,
    slug: "agent-edit-test",
    title: "Agent test",
    summary: "Synthetic",
    bundle,
  });
  await assert.rejects(
    service.assignAgent(foreign, appDraft.id, foreignBot.id),
  );
  await assert.rejects(service.assignAgent(crossSpace, appDraft.id, botA.id));
  await assert.rejects(service.assignAgent(owner, appDraft.id, foreignBot.id));
  const binding = (await service.assignAgent(owner, appDraft.id, botA.id))!;
  assert.equal(
    (await service.agent(owner, appDraft.id))!.threadId,
    binding.threadId,
  );
  const task = await system.task.create({
    data: {
      ...owner,
      botId: botA.id,
      threadId: binding.threadId,
      prompt: "Synthetic tool qualification",
      status: "running",
    },
  });
  const run = await system.run.create({
    data: {
      ...owner,
      botId: botA.id,
      threadId: binding.threadId,
      taskId: task.id,
      status: "running",
      trigger: "user",
    },
  });
  const toolContext = { ...owner, botId: botA.id, runId: run.id };
  const read = await executeHostedAppTool(
    prisma,
    "app_read",
    { path: "index.html" },
    toolContext,
  );
  assert.equal(read.version, 1);
  assert.ok("content" in read && read.content!.includes("public-v1"));
  await service.publish(owner, appDraft.id, 1);
  await makePublic(appDraft.id);
  const editArgs = {
    path: "index.html",
    content: "<h1>Live agent draft</h1>",
    expectedVersion: 1,
  };
  const editedByAgent = await executeHostedAppTool(
    prisma,
    "app_write",
    editArgs,
    toolContext,
  );
  assert.equal(editedByAgent.version, 2);
  assert.equal(await service.revision(owner, appDraft.id), 2);
  const changedDraft = await service.draft(owner, appDraft.id);
  assert.ok(changedDraft.bundle.files.some((f) => f.path === "main.js"));
  const livePreview = createWebPreview(
    owner,
    changedDraft.id,
    changedDraft.version,
    changedDraft.bundle,
  );
  assert.match(
    await (await request(livePreview.path)).text(),
    /Live agent draft/,
  );
  assert.match(
    await (await request("/api/published-webs/agent-edit-test/")).text(),
    /public-v1/,
  );
  await assert.rejects(
    executeHostedAppTool(prisma, "app_write", editArgs, toolContext),
    /version conflict/,
  );
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_write",
      { ...editArgs, expectedVersion: 2, path: ".env", content: "secret" },
      toolContext,
    ),
  );
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_read",
      {},
      { ...toolContext, botId: botB.id },
    ),
  );
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_read",
      {},
      { ...toolContext, ...foreign },
    ),
  );
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_read",
      {},
      { ...toolContext, ...crossSpace },
    ),
  );
  await system.bot.update({
    where: { id: botA.id },
    data: { archivedAt: new Date() },
  });
  await assert.rejects(
    executeHostedAppTool(prisma, "app_read", {}, toolContext),
  );
  await system.bot.update({
    where: { id: botA.id },
    data: { archivedAt: null },
  });
  await system.run.update({
    where: { id: run.id },
    data: { status: "cancelled" },
  });
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_write",
      { ...editArgs, expectedVersion: 2 },
      toolContext,
    ),
  );
  await system.run.update({
    where: { id: run.id },
    data: { status: "running" },
  });
  await service.assignAgent(owner, appDraft.id, botB.id);
  await assert.rejects(
    executeHostedAppTool(prisma, "app_read", {}, toolContext),
  );
  await service.assignAgent(owner, appDraft.id, botA.id);
  await service.assignAgent(owner, appDraft.id, null);
  await assert.rejects(
    executeHostedAppTool(
      prisma,
      "app_write",
      { ...editArgs, expectedVersion: 2 },
      toolContext,
    ),
  );
  assert.ok(
    (await service.history(owner, appDraft.id)).some((row) => row.source === "mico"),
    "Mico edits are recorded in the draft history",
  );
  // Team work: a Mico delegated from the bound request edits the same draft; no one else does.
  await system.run.update({
    where: { id: run.id },
    data: { status: "completed" },
  });
  const team = (await service.assignAgent(owner, appDraft.id, botA.id))!;
  const leadTask = await system.task.create({
    data: {
      ...owner,
      botId: botA.id,
      threadId: team.threadId,
      prompt: "Synthetic team request",
      status: "running",
      delegationState: "waiting",
    },
  });
  const leadRun = await system.run.create({
    data: {
      ...owner,
      botId: botA.id,
      threadId: team.threadId,
      taskId: leadTask.id,
      status: "running",
      trigger: "user",
    },
  });
  const delegated = async (resources: string[]) => {
    const thread = await system.thread.create({
      data: {
        ...owner,
        taskBotId: botB.id,
        projectKey: `work:${leadTask.id}`,
        taskKey: `delegation:${randomUUID()}`,
        title: "Synthetic delegated part",
      },
    });
    const childTask = await system.task.create({
      data: {
        ...owner,
        botId: botB.id,
        threadId: thread.id,
        prompt: "Synthetic delegated part",
        status: "running",
        parentTaskId: leadTask.id,
        delegationRootId: leadTask.id,
        delegationKey: randomUUID(),
        delegationState: "running",
        expectedResult: "Synthetic result",
        resources,
      },
    });
    const childRun = await system.run.create({
      data: {
        ...owner,
        botId: botB.id,
        threadId: thread.id,
        taskId: childTask.id,
        status: "running",
        trigger: "delegated_task",
      },
    });
    await system.task.update({
      where: { id: childTask.id },
      data: { delegatedRunId: childRun.id },
    });
    return {
      task: childTask,
      context: { ...owner, botId: botB.id, runId: childRun.id },
    };
  };
  const styles = await delegated(["site:styles.css"]);
  const pageWork = await delegated(["site:index.html"]);
  const leadContext = { ...owner, botId: botA.id, runId: leadRun.id };
  // The team comes from real run states: the lead and both delegated teammates are running.
  assert.deepEqual(
    (await service.team(owner, appDraft.id)).members.map((m) => [m.botId, m.state]).sort(),
    [[botA.id, "running"], [botB.id, "running"]].sort(),
  );
  await assert.rejects(service.team(foreign, appDraft.id));
  const signals: unknown[] = [];
  const record = (presence: unknown) => {
    signals.push(presence);
  };
  const teamRead = await executeHostedAppTool(prisma, "app_read", { path: "index.html" }, pageWork.context, record);
  assert.deepEqual(signals.at(-1), {
    siteId: appDraft.id,
    path: "index.html",
    phase: "reading",
    target: { kind: "file", value: "index.html" },
  });
  const pageHash = "sha256" in teamRead ? teamRead.sha256 : undefined;
  assert.match(pageHash ?? "", /^[0-9a-f]{64}$/);
  assert.ok("files" in teamRead && teamRead.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));
  const teamVersion = teamRead.version;
  // Two teammates write different files from the same version: both are kept.
  await executeHostedAppTool(prisma, "app_write", {
    path: "styles.css", content: "h1{color:teal}", expectedVersion: teamVersion, expectedFileSha256: "absent",
  }, styles.context, record);
  assert.deepEqual(signals.at(-1), {
    siteId: appDraft.id,
    path: "styles.css",
    phase: "writing",
    target: { kind: "selector", value: "h1" },
  });
  const pageWrite = await executeHostedAppTool(prisma, "app_write", {
    path: "index.html", content: "<h1>Team draft</h1>", expectedVersion: teamVersion, expectedFileSha256: pageHash,
  }, pageWork.context, record);
  assert.equal((signals.at(-1) as { phase: string }).phase, "writing");
  const signalCount = signals.length;
  assert.equal(pageWrite.version, teamVersion + 2);
  const teamDraft = await service.draft(owner, appDraft.id);
  const text = (path: string) => Buffer.from(teamDraft.bundle.files.find((f) => f.path === path)!.base64, "base64").toString("utf8");
  assert.equal(text("styles.css"), "h1{color:teal}");
  assert.equal(text("index.html"), "<h1>Team draft</h1>");
  // A stale file hash, a repeated "absent" or a stale version without a hash never overwrite.
  await assert.rejects(executeHostedAppTool(prisma, "app_write", {
    path: "index.html", content: "<h1>Lost</h1>", expectedVersion: pageWrite.version, expectedFileSha256: pageHash,
  }, pageWork.context), /version conflict/);
  await assert.rejects(executeHostedAppTool(prisma, "app_write", {
    path: "styles.css", content: "h1{}", expectedVersion: pageWrite.version, expectedFileSha256: "absent",
  }, styles.context), /version conflict/);
  await assert.rejects(executeHostedAppTool(prisma, "app_write", {
    path: "styles.css", content: "h1{}", expectedVersion: teamVersion,
  }, leadContext), /version conflict/);
  assert.equal((await executeHostedAppTool(prisma, "app_read", {}, leadContext)).version, pageWrite.version);
  // A run that is not the started run of a live child of this request has no access.
  const strayTask = await system.task.create({
    data: { ...owner, botId: botB.id, threadId: pageWork.task.threadId, prompt: "Synthetic unrelated", status: "running" },
  });
  const strayRun = await system.run.create({
    data: { ...owner, botId: botB.id, threadId: pageWork.task.threadId, taskId: strayTask.id, status: "running", trigger: "user" },
  });
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, { ...owner, botId: botB.id, runId: strayRun.id }));
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, { ...styles.context, ...foreign }, record));
  // Refused or conflicting calls publish no presence.
  assert.equal(signals.length, signalCount);
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, { ...styles.context, ...crossSpace }));
  await system.task.update({ where: { id: styles.task.id }, data: { paused: true } });
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, styles.context));
  await system.task.update({ where: { id: styles.task.id }, data: { paused: false, workStopPending: true } });
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, styles.context));
  await system.task.update({ where: { id: leadTask.id }, data: { delegationState: "cancelled" } });
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, pageWork.context));
  await system.task.update({ where: { id: leadTask.id }, data: { delegationState: "waiting" } });
  await executeHostedAppTool(prisma, "app_read", {}, pageWork.context);
  await system.bot.update({ where: { id: botB.id }, data: { archivedAt: new Date() } });
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, pageWork.context));
  await system.bot.update({ where: { id: botB.id }, data: { archivedAt: null } });
  // Reassigning or removing the app's Mico revokes the whole delegated tree at once.
  await service.assignAgent(owner, appDraft.id, null);
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, pageWork.context));
  await assert.rejects(executeHostedAppTool(prisma, "app_read", {}, leadContext));
  checks.push(
    "team members come from real run states and only the owner reads them; presence is published only after authorized reads/writes, with the changed selector; the preview locator never reaches published documents",
    "delegated Micos of the bound request share its draft; different files from one version are both kept, stale file hashes and versions are rejected; unrelated, foreign, cross-Space, paused, stopping, cancelled, archived and revoked access denied",
  );

  // Two persisted accounts share a private room through the published revision.
  const roomId = randomUUID();
  const roomDraft = await service.save(owner, {
    id: roomId, version: 0, slug: "room-qualification", title: "Room qualification",
    summary: "", bundle: {
      capabilities: ["room", "assets"],
      files: [{ path: "index.html", base64: Buffer.from("<title>Room</title>").toString("base64") }],
    },
  });
  await service.setSharing(owner, {
    id: roomId, visibility: "people", spaceRole: "view",
    members: [{ userId: foreign.userId, role: "view" }],
  });
  await service.publish(owner, roomId, roomDraft.version);
  const room = hostedWebRoomService(prisma, { available: true });
  const ownerSession = randomBytes(16).toString("hex");
  const readerSession = randomBytes(16).toString("hex");
  await room.post(owner, { id: roomId, session: ownerSession, text: "Room qualification" });
  const observed = await room.poll(foreign, { id: roomId, session: readerSession });
  assert.equal(observed.present, 2);
  assert.equal(observed.messages[0]?.text, "Room qualification");
  await assert.rejects(
    room.post(foreign, { id: roomId, session: readerSession, text: "Denied" }),
    { code: "FORBIDDEN" },
  );
  await service.unpublish(owner, roomId);
  await assert.rejects(room.poll(foreign, { id: roomId, session: readerSession }));
  checks.push("two persisted accounts share room presence and messages; view cannot post");

  // Private sharing and roles (specs/hosted-web-platform/spec.md, phase 2).
  {
    const editor = { userId: randomUUID(), spaceId: firstSpace } as Actor;
    const outsider = { userId: randomUUID(), spaceId: secondSpace } as Actor;
    for (const [actor, name] of [
      [editor, "Synthetic editor"],
      [outsider, "Synthetic outsider"],
    ] as const) {
      await system.user.create({
        data: { id: actor.userId, name, email: `${actor.userId}@example.invalid` },
      });
      await system.member.create({
        data: { id: randomUUID(), organizationId: org, userId: actor.userId, role: "member", createdAt: new Date() },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), ...actor, organizationId: org, role: "member", createdAt: new Date() },
      });
    }
    const page = (text: string) => ({
      capabilities: ["storage", "user"] as Array<"storage" | "user">,
      files: [{ path: "index.html", base64: Buffer.from(`<!doctype html><h1>${text}</h1>`).toString("base64") }],
    });
    const sharedId = randomUUID();
    const first = await service.save(owner, {
      id: sharedId,
      version: 0,
      slug: "shared-utility",
      title: "Shared utility",
      summary: "Synthetic",
      bundle: page("shared-v1"),
    });
    await service.publish(owner, sharedId, first.version);
    const store = hostedWebDataService(prisma);
    const target = { id: sharedId, preview: false };
    assert.equal((await service.card(owner, sharedId))?.visibility, "private");
    assert.equal((await listHostedWebs(prisma, null, "discover")).some((row) => row.id === sharedId), false);
    assert.equal(await service.card(foreign, sharedId), null);
    assert.equal((await request("/api/published-webs/shared-utility/")).status, 404);
    await assert.rejects(service.open(foreign, sharedId));
    await assert.rejects(store.get(foreign, { ...target, key: "k" }));
    assert.equal((await previousReleasePublic()).includes(sharedId), false, "the previous release must not see a private app as public");
    const columns = async () =>
      (
        await asSystem(prisma, "inspect live revision columns").hostedWeb.findUniqueOrThrow({
          where: { id: sharedId },
          select: { publishedRevisionId: true, sharedRevisionId: true, visibility: true },
        })
      );
    assert.equal((await columns()).publishedRevisionId, null);
    assert.ok((await columns()).sharedRevisionId);
    checks.push("a new app stays private after publication: no directory row, public URL, card, document address or data for others");

    // Only members of the app's Space, never the owner, and only the owner shares.
    for (const members of [[{ userId: outsider.userId, role: "view" as const }], [{ userId: owner.userId, role: "edit" as const }]])
      await assert.rejects(service.setSharing(owner, { id: sharedId, visibility: "people", spaceRole: "view", members }), /Space/);
    await assert.rejects(service.setSharing(foreign, { id: sharedId, visibility: "public", spaceRole: "view", members: [] }));
    const shared = await service.setSharing(owner, {
      id: sharedId,
      visibility: "people",
      spaceRole: "view",
      members: [
        { userId: foreign.userId, role: "view" },
        { userId: editor.userId, role: "edit" },
      ],
    });
    assert.deepEqual(
      shared.people.map((person) => [person.userId, person.role]).sort(),
      [[editor.userId, "edit"], [foreign.userId, "view"]].sort(),
    );
    assert.ok(!shared.people.some((person) => person.userId === owner.userId));
    const seen = await service.card(foreign, sharedId);
    assert.equal(seen?.role, "view");
    assert.equal(seen?.visibility, undefined, "viewers do not learn who else may open it");
    assert.equal(seen?.coverPath, null);
    assert.equal(await service.card(outsider, sharedId), null);
    assert.equal(await service.card(crossSpace, sharedId), null);
    assert.equal((await request("/api/published-webs/shared-utility/")).status, 404);
    checks.push("sharing accepts only other members of the app's Space; listed people see the card with their role, nobody else does");

    // The viewer-bound document address serves the app without a session and rechecks access.
    const opened = await service.open(foreign, sharedId);
    const document = await app.request(`http://localhost${opened.path}`);
    assert.equal(document.status, 200);
    assert.match(await document.text(), /shared-v1/);
    assert.match(document.headers.get("content-security-policy")!, /sandbox allow-scripts/);
    assert.doesNotMatch(document.headers.get("content-security-policy")!, /allow-same-origin/);
    assert.equal(document.headers.get("set-cookie"), null);
    assert.equal((await app.request(`http://localhost${opened.path}_mycellios/runtime.js`)).status, 200);
    assert.equal((await app.request(`http://localhost${opened.path.replace(/\.[^.]+\/$/, ".AAAA/")}`)).status, 404);
    checks.push("shared apps load from a signed viewer address with the sandbox CSP and no cookie; a forged address is refused");

    // The user capability: opaque per-app ids, names only for people with access.
    const self = await service.viewer(foreign, target);
    const mine = await service.viewer(owner, target);
    assert.equal(self?.role, "view");
    assert.equal(self?.isOwner, false);
    assert.equal(mine?.isOwner, true);
    assert.match(self!.id, /^[0-9a-f]{32}$/);
    assert.ok(!self!.id.includes(foreign.userId) && self!.id !== mine!.id);
    const names = await service.profiles(foreign, { ...target, ids: [self!.id, mine!.id, "f".repeat(32)] });
    assert.deepEqual(names.profiles.map((row) => row.id).sort(), [self!.id, mine!.id].sort());
    assert.ok(names.profiles.every((row) => row.name === "Synthetic"));
    await assert.rejects(service.viewer(outsider, target));
    await store.set(foreign, { ...target, key: "k", value: "viewer data" });
    assert.equal((await store.get(foreign, { ...target, key: "k" })).value, "viewer data");
    checks.push("user answers role, owner flag and an opaque per-app id; profiles name only people with access; view may keep its own data");

    // view cannot edit; edit changes and publishes the owner's draft, nothing more.
    await assert.rejects(service.draft(foreign, sharedId));
    await assert.rejects(service.publish(foreign, sharedId, first.version));
    const draft = await service.draft(editor, sharedId);
    assert.equal(draft.role, "edit");
    await assert.rejects(
      service.save(editor, { ...draft, slug: "editor-moved-it" }),
      /Only the owner can change the app address/,
    );
    await assert.rejects(
      service.save(editor, { ...draft, bundle: { ...page("shared-v2"), capabilities: ["storage", "user", "downloads"] } }),
      /Only the owner can change the app permissions/,
    );
    await assert.rejects(
      service.save(editor, { ...draft, bundle: { ...page("shared-v2"), capabilities: ["storage"] } }),
      /Only the owner can change the app permissions/,
    );
    assert.equal((await service.draft(owner, sharedId)).version, first.version, "refused saves change nothing");
    checks.push("an editor cannot change the app address or grant or remove browser permissions; the owner can");
    const edited = await service.save(editor, { ...draft, title: "Shared utility", bundle: page("shared-v2") });
    assert.equal(edited.version, first.version + 1);
    await service.publish(editor, sharedId, edited.version);
    assert.equal((await service.card(owner, sharedId))?.revision, 2);
    assert.equal((await service.card(owner, sharedId))?.visibility, "people", "publishing keeps the sharing");
    assert.equal((await previousReleasePublic()).includes(sharedId), false, "an editor's publish stays out of the previous release's public set");
    const owners = await runAsTenant(owner, () =>
      prisma.hostedWebSnapshot.findMany({ where: { siteId: sharedId }, select: { userId: true } }),
    );
    assert.ok(owners.length >= 2 && owners.every((row) => row.userId === owner.userId));
    for (const attempt of [
      () => service.setSharing(editor, { id: sharedId, visibility: "public", spaceRole: "view", members: [] }),
      () => service.unpublish(editor, sharedId),
      () => service.history(editor, sharedId),
      () => service.assignAgent(editor, sharedId, null),
      () => service.save(editor, { ...edited, id: randomUUID(), version: 0, slug: "editor-new" }, null, "manual", { canCreate: false }),
    ])
      await assert.rejects(attempt);
    const preview = createWebPreview(editor, sharedId, edited.version, edited.bundle);
    assert.equal((await app.request(`http://localhost${preview.path}`)).status, 200);
    checks.push("edit saves and publishes the owner's draft (owner rows, new revision, sharing kept); view cannot; sharing, withdrawal, history and Mico stay with the owner");

    // Removal takes effect on the next call, documents included.
    await service.setSharing(owner, {
      id: sharedId,
      visibility: "people",
      spaceRole: "view",
      members: [{ userId: editor.userId, role: "edit" }],
    });
    assert.equal(await service.card(foreign, sharedId), null);
    assert.equal((await app.request(`http://localhost${opened.path}`)).status, 404);
    await assert.rejects(store.get(foreign, { ...target, key: "k" }));
    await assert.rejects(service.viewer(foreign, target));
    await assert.rejects(service.open(foreign, sharedId));
    checks.push("removing a person ends their card, document address, data and user answers at the next call");

    // Everyone in the Space at the Space role; a personal role can only raise it.
    await service.setSharing(owner, {
      id: sharedId,
      visibility: "space",
      spaceRole: "interact",
      members: [{ userId: editor.userId, role: "edit" }],
    });
    assert.equal((await service.card(foreign, sharedId))?.role, "interact");
    assert.equal((await service.card(editor, sharedId))?.role, "edit");
    assert.equal(await service.card(outsider, sharedId), null);
    checks.push("space visibility gives every Space member the Space role, listed people keep a higher one, other Spaces see nothing");

    // Public: anyone views, anonymously, unless listed.
    await service.setSharing(owner, {
      id: sharedId,
      visibility: "public",
      spaceRole: "view",
      members: [{ userId: editor.userId, role: "edit" }],
    });
    assert.ok((await listHostedWebs(prisma, null, "discover")).some((row) => row.id === sharedId));
    assert.equal((await request("/api/published-webs/shared-utility/")).status, 200);
    assert.equal(await service.viewer(outsider, target), null, "public visitors stay anonymous");
    assert.equal(await service.viewer(foreign, target), null);
    assert.equal((await service.viewer(editor, target))?.role, "edit");
    assert.ok((await previousReleasePublic()).includes(sharedId));
    assert.equal((await columns()).sharedRevisionId, null, "the revision moved to the public pointer");
    checks.push("public visibility serves the public URL and gives user null to visitors who are not listed");

    // RLS second fence on hosted_web_members.
    await service.setSharing(owner, {
      id: sharedId,
      visibility: "people",
      spaceRole: "view",
      members: [
        { userId: editor.userId, role: "edit" },
        { userId: foreign.userId, role: "view" },
      ],
    });
    assert.equal((await previousReleasePublic()).includes(sharedId), false, "leaving public moves the revision back");
    assert.equal((await service.card(foreign, sharedId))?.revision, 2, "the shared app stays live");
    assert.equal((await request("/api/published-webs/shared-utility/")).status, 404);
    checks.push("previous-release rollback: publishedRevisionId is set exactly for public apps, through publish, editor publish and every visibility change");
    assert.equal(await runAsTenant(owner, () => prisma.hostedWebMember.count({ where: { siteId: sharedId } })), 2);
    assert.equal(await runAsTenant(foreign, () => prisma.hostedWebMember.count({ where: { siteId: sharedId } })), 1);
    assert.equal(await runAsTenant(crossSpace, () => prisma.hostedWebMember.count({ where: { siteId: sharedId } })), 0);
    assert.equal(await runAsTenant(outsider, () => prisma.hostedWebMember.count()), 0);
    assert.equal(await prisma.hostedWebMember.count(), 0, "no context reads nothing");
    await assert.rejects(
      runAsTenant(foreign, () =>
        prisma.hostedWebMember.updateMany({ where: { siteId: sharedId, userId: foreign.userId }, data: { role: "edit" } }).then((result) => {
          if (result.count === 0) throw new Error("denied");
        }),
      ),
    );
    await assert.rejects(
      runAsTenant(outsider, () =>
        prisma.hostedWebMember.create({ data: { siteId: sharedId, spaceId: firstSpace, userId: outsider.userId, role: "edit" } }),
      ),
    );
    checks.push("hosted_web_members RLS: the owner manages rows, a person reads only their own and cannot raise it, other Spaces and no context see nothing");

    // Leaving the Space removes the person's shares.
    await system.spaceMember.deleteMany({ where: { spaceId: firstSpace, userId: editor.userId } });
    assert.equal(await asSystem(prisma, "verify cascade").hostedWebMember.count({ where: { userId: editor.userId } }), 0);
    await assert.rejects(service.draft(editor, sharedId));
    checks.push("leaving the Space deletes the person's app shares and ends their editing");

    // Deploy window: the previous release, already on the migrated schema, creates and publishes
    // an app (visibility keeps its default). It stays public for the new release too.
    const windowId = randomUUID();
    const windowRevision = randomUUID();
    const raw = asSystem(prisma, "write an app as the previous release would");
    await raw.$executeRaw`INSERT INTO hosted_webs (id,"spaceId","userId",slug,title,summary,"draftBundle","updatedAt")
      VALUES (${windowId},${firstSpace},${owner.userId},'window-published','Window','','{}'::jsonb,now())`;
    await raw.$executeRaw`INSERT INTO hosted_web_revisions (id,"siteId","spaceId","userId",number,digest,title,summary,bundle)
      VALUES (${windowRevision},${windowId},${firstSpace},${owner.userId},1,'d','Window','',${JSON.stringify(page("window"))}::jsonb)`;
    await raw.$executeRaw`UPDATE hosted_webs SET "publishedRevisionId"=${windowRevision} WHERE id=${windowId}`;
    assert.equal((await raw.hostedWeb.findUniqueOrThrow({ where: { id: windowId } })).visibility, "private");
    assert.ok((await listHostedWebs(prisma, null, "discover")).some((row) => row.id === windowId));
    assert.equal((await service.card(outsider, windowId))?.visibility, "public");
    assert.equal((await service.sharing(owner, windowId)).visibility, "public");
    assert.equal((await request("/api/published-webs/window-published/")).status, 200);
    await service.setSharing(owner, { id: windowId, visibility: "private", spaceRole: "view", members: [] });
    assert.equal((await previousReleasePublic()).includes(windowId), false);
    assert.equal(await service.card(outsider, windowId), null);
    assert.equal((await service.card(owner, windowId))?.published, true);
    await service.unpublish(owner, windowId);
    assert.equal((await service.list(owner, "mine", "")).find((row) => row.id === windowId)?.published, false);
    assert.deepEqual(
      await raw.hostedWeb.findUniqueOrThrow({ where: { id: windowId }, select: { publishedRevisionId: true, sharedRevisionId: true } }),
      { publishedRevisionId: null, sharedRevisionId: null },
    );
    await raw.hostedWeb.delete({ where: { id: windowId } });
    checks.push("deploy window: an app the previous release publishes on the migrated schema is public to the new release; making it private moves its revision off the public pointer; withdrawal clears both");
  }
  // Shared db documents (specs/hosted-web-platform/spec.md, phase 3).
  {
    const friend = { userId: randomUUID(), spaceId: firstSpace } as Actor;
    const bystander = { userId: randomUUID(), spaceId: firstSpace } as Actor;
    const visitor = { userId: randomUUID(), spaceId: secondSpace } as Actor;
    for (const [actor, name] of [
      [friend, "Synthetic friend"],
      [bystander, "Synthetic bystander"],
      [visitor, "Synthetic visitor"],
    ] as const) {
      await system.user.create({ data: { id: actor.userId, name, email: `${actor.userId}@example.invalid` } });
      await system.member.create({
        data: { id: randomUUID(), organizationId: org, userId: actor.userId, role: "member", createdAt: new Date() },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), ...actor, organizationId: org, role: "member", createdAt: new Date() },
      });
    }
    const docs = hostedWebDbService(prisma, { personSecret });
    const rules = [
      { path: "board", read: "view", write: "interact" },
      { path: "posts", read: "view", write: "interact", self: true },
      { path: "secret", read: "interact", write: "owner" },
      { path: "people/{self}", read: "view", write: "view" },
    ] as const;
    const dbPage = (text: string, dbRules: ReadonlyArray<(typeof rules)[number]> = rules) => ({
      capabilities: ["user", "db"] as Array<"user" | "db">,
      dbRules: dbRules.map((rule) => ({ ...rule })),
      files: [{ path: "index.html", base64: Buffer.from(`<!doctype html><h1>${text}</h1>`).toString("base64") }],
    });
    const dbId = randomUUID();
    const t = { id: dbId, preview: false };
    const all = (path: string) => ({ ...t, path, where: [], orderBy: [], limit: 50 });
    const v1 = await service.save(owner, { id: dbId, version: 0, slug: "shared-board", title: "Board", summary: "", bundle: dbPage("board") });
    await assert.rejects(docs.get(owner, { ...t, path: "board/b1" }), "unpublished apps have no live data");
    await service.publish(owner, dbId, v1.version);
    await assert.rejects(docs.get(friend, { ...t, path: "board/b1" }), "a private app answers nobody else");
    await service.setSharing(owner, {
      id: dbId,
      visibility: "people",
      spaceRole: "view",
      members: [
        { userId: friend.userId, role: "interact" },
        { userId: foreign.userId, role: "view" },
      ],
    });
    await docs.set(owner, { ...t, path: "board/b1", value: { text: "from owner" } });
    await docs.set(friend, { ...t, path: "board/b2", value: { text: "from friend" } });
    for (const person of [owner, friend, foreign])
      assert.deepEqual(
        (await docs.query(person, all("board"))).docs!.map((doc) => (doc.value as { text: string }).text),
        ["from owner", "from friend"],
      );
    const friendId = (await service.viewer(friend, t))!.id;
    assert.equal((await docs.get(owner, { ...t, path: "board/b2" })).doc?.author, friendId, "authors are the user capability's opaque ids");
    await assert.rejects(docs.set(foreign, { ...t, path: "board/b3", value: {} }), /role/);
    await assert.rejects(docs.query(bystander, all("board")), "a Space member it is not shared with reads nothing");
    await assert.rejects(docs.query(visitor, all("board")));
    checks.push("db: two people with access see each other's writes per the rules; view reads but cannot write; people without access get nothing");

    await docs.set(friend, { ...t, path: "posts/p1", value: { text: "mine" } });
    await assert.rejects(docs.update(owner, { ...t, path: "posts/p1", fields: { text: "taken" } }), /author/);
    await docs.set(owner, { ...t, path: "posts/p2", value: { text: "owner post" } });
    await assert.rejects(docs.delete(friend, { ...t, path: "posts/p2" }), /author/);
    await assert.rejects(docs.get(foreign, { ...t, path: "secret/s" }), /role/);
    await assert.rejects(docs.set(friend, { ...t, path: "secret/s", value: {} }), /role/);
    await docs.set(owner, { ...t, path: "secret/s", value: { text: "members only" } });
    await assert.rejects(docs.set(owner, { ...t, path: "elsewhere/x", value: {} }), /rule/);
    const stale = await docs.get(friend, { ...t, path: "board/b2" });
    await docs.update(owner, { ...t, path: "board/b2", fields: { seen: true }, ifVersion: stale.doc!.version });
    await assert.rejects(docs.update(friend, { ...t, path: "board/b2", fields: { text: "late" }, ifVersion: stale.doc!.version }), (error: { code?: string }) => error.code === "CONFLICT");
    await assert.rejects(docs.set(friend, { ...t, path: "board/big", value: { s: "x".repeat(1024 * 1024) } }), /1 MB/);
    checks.push("db rules: self keeps documents their author's, minimum roles per prefix, undeclared paths denied, stale versions conflict, 1 MB per document");

    await docs.set(friend, { ...t, path: "people/{self}/notes/n", value: { text: "friend private" } });
    await docs.set(owner, { ...t, path: "people/{self}/notes/n", value: { text: "owner private" } });
    assert.equal(((await docs.get(owner, { ...t, path: "people/{self}/notes/n" })).doc?.value as { text: string }).text, "owner private");
    assert.deepEqual(
      (await docs.query(friend, all("people/{self}/notes"))).docs!.map((doc) => (doc.value as { text: string }).text),
      ["friend private"],
    );
    const sealed = await asSystem(prisma, "inspect sealed db values").$queryRaw<Array<{ value: string }>>`
      SELECT value::text AS value FROM hosted_web_docs WHERE "siteId"=${dbId}`;
    assert.ok(sealed.length >= 6 && sealed.every((row) => !/from friend|owner private|members only/.test(row.value)));
    checks.push("db: people/{self} is private to each viewer; values are Space-encrypted at rest");

    // RLS second fence.
    const count = (actor: Actor | null, where: Record<string, unknown> = {}) =>
      actor
        ? runAsTenant(actor, () => prisma.hostedWebDoc.count({ where: { siteId: dbId, ...where } }))
        : prisma.hostedWebDoc.count({ where: { siteId: dbId, ...where } });
    const shared = await asSystem(prisma, "count shared db rows").hostedWebDoc.count({ where: { siteId: dbId, personUserId: null } });
    assert.equal(await count(owner), shared + 1, "the owner reads shared rows and only their own private one");
    assert.equal(await count(friend), shared + 1);
    assert.equal(await count(foreign), shared);
    assert.equal(await count(bystander), 0);
    assert.equal(await count(visitor), 0);
    assert.equal(await count(crossSpace), 0);
    assert.equal(await count(null), 0, "no context reads nothing");
    const rowBase = { siteId: dbId, spaceId: firstSpace, preview: false, value: { v: {} }, bytes: 2, collection: "board", docId: "rls" };
    await assert.rejects(
      runAsTenant(bystander, () => prisma.hostedWebDoc.create({ data: { ...rowBase, id: randomUUID(), path: "board/rls", personUserId: null } })),
    );
    await assert.rejects(
      runAsTenant(foreign, () =>
        prisma.hostedWebDoc.create({
          data: { ...rowBase, id: randomUUID(), path: "people/{self}/x/rls", collection: "people/{self}/x", personUserId: friend.userId },
        }),
      ),
    );
    assert.equal(
      await runAsTenant(foreign, () =>
        prisma.hostedWebDoc.deleteMany({ where: { siteId: dbId, personUserId: friend.userId } }).then((result) => result.count),
      ),
      0,
    );
    await docs.set(owner, { id: dbId, preview: true, path: "board/b1", value: { text: "draft data" } });
    assert.equal(await count(foreign, { preview: true }), 0, "viewers never reach the owner's preview namespace");
    assert.equal(((await docs.get(friend, { ...t, path: "board/b1" })).doc?.value as { text: string }).text, "from owner");
    await assert.rejects(docs.get(foreign, { id: dbId, preview: true, path: "board/b1" }));
    checks.push("hosted_web_docs RLS: shared rows only for people with access, private rows only for their person, preview only for owner and editors, no context or other Spaces see nothing");

    // Public visitors read only view paths, anonymously, and never write.
    await service.setSharing(owner, {
      id: dbId,
      visibility: "public",
      spaceRole: "view",
      members: [
        { userId: friend.userId, role: "interact" },
        { userId: foreign.userId, role: "view" },
      ],
    });
    const seenByVisitor = await docs.query(visitor, all("board"));
    assert.equal(seenByVisitor.docs!.length, 2);
    assert.ok(seenByVisitor.docs!.every((doc) => doc.author === null));
    await assert.rejects(docs.get(visitor, { ...t, path: "secret/s" }));
    await assert.rejects(docs.set(visitor, { ...t, path: "board/v", value: {} }));
    await assert.rejects(docs.get(visitor, { ...t, path: "people/{self}/notes/n" }));
    checks.push("db: public visitors read only view paths of public apps, without author ids, and never write or reach private documents");

    // Editors keep the owner's rules; the owner may change them.
    await service.setSharing(owner, {
      id: dbId,
      visibility: "people",
      spaceRole: "view",
      members: [
        { userId: friend.userId, role: "edit" },
        { userId: foreign.userId, role: "view" },
      ],
    });
    const forEditor = await service.draft(friend, dbId);
    const looser = rules.map((rule) => (rule.path === "secret" ? { ...rule, read: "view" as const } : rule));
    await assert.rejects(service.save(friend, { ...forEditor, bundle: dbPage("board", looser) }), /Only the owner can change the app permissions/);
    await assert.rejects(service.save(friend, { ...forEditor, bundle: { ...dbPage("board"), dbRules: undefined } }), /permissions/);
    const editorSave = await service.save(friend, { ...forEditor, title: "Board v2", bundle: dbPage("board v2") });
    const ownerSave = await service.save(owner, { ...editorSave, bundle: dbPage("board v3", looser) });
    assert.equal(ownerSave.bundle.dbRules?.find((rule) => rule.path === "secret")?.read, "view");
    await assert.rejects(docs.get(foreign, { ...t, path: "secret/s" }), "rules apply from the published revision, not the draft");
    await service.publish(owner, dbId, ownerSave.version);
    assert.equal(((await docs.get(foreign, { ...t, path: "secret/s" })).doc?.value as { text: string }).text, "members only");
    checks.push("db rules are frozen with the revision: editors cannot change them, the owner can, and they apply once published");

    // Mico tools act as the owner on the app bound to the conversation.
    const dataBot = await system.bot.create({ data: { ...owner, name: "Data editor", color: "#398c69" } });
    const bound = (await service.assignAgent(owner, dbId, dataBot.id))!;
    const micoTask = await system.task.create({
      data: { ...owner, botId: dataBot.id, threadId: bound.threadId, prompt: "Synthetic data change", status: "running" },
    });
    const micoRun = await system.run.create({
      data: { ...owner, botId: dataBot.id, threadId: bound.threadId, taskId: micoTask.id, status: "running", trigger: "user" },
    });
    const micoContext = { ...owner, botId: dataBot.id, runId: micoRun.id };
    const micoRead = (await executeHostedAppDbTool(prisma, "app_db_read", { op: "query", path: "board" }, micoContext)) as {
      docs: Array<{ id: string; author: string | null }>;
    };
    assert.deepEqual(micoRead.docs.map((doc) => doc.id), ["b1", "b2"]);
    assert.deepEqual(micoRead.docs.map((doc) => doc.author), ["owner", "another person"], "the Mico never sees ids");
    await executeHostedAppDbTool(prisma, "app_db_write", { op: "set", path: "board/b3", value: { text: "from mico" } }, micoContext);
    assert.equal(((await docs.get(foreign, { ...t, path: "board/b3" })).doc?.value as { text: string }).text, "from mico");
    await assert.rejects(
      executeHostedAppDbTool(prisma, "app_db_write", { op: "update", path: "posts/p1", fields: { text: "x" } }, micoContext),
      /author/,
    );
    const previewRead = (await executeHostedAppDbTool(prisma, "app_db_read", { op: "get", path: "board/b1", preview: true }, micoContext)) as {
      doc: { value: { text: string } };
    };
    assert.equal(previewRead.doc.value.text, "draft data");
    await assert.rejects(
      executeHostedAppDbTool(prisma, "app_db_read", { op: "get", path: "board/b1", siteId: randomUUID() }, micoContext),
      "the model cannot name another app",
    );
    await assert.rejects(executeHostedAppDbTool(prisma, "app_db_read", { op: "query", path: "board" }, { ...foreign, botId: dataBot.id, runId: micoRun.id }));
    await system.run.update({ where: { id: micoRun.id }, data: { status: "cancelled" } });
    await assert.rejects(executeHostedAppDbTool(prisma, "app_db_read", { op: "query", path: "board" }, micoContext), /denied/);
    checks.push("app_db_read/app_db_write act as the owner on the conversation's own app under its rules (self kept, preview separate); other runs, people and stopped runs are refused");

    // Leaving the Space removes the person's private documents; deleting the app removes the rest.
    await system.spaceMember.deleteMany({ where: { spaceId: firstSpace, userId: friend.userId } });
    const inspect = asSystem(prisma, "verify db cascades");
    assert.equal(await inspect.hostedWebDoc.count({ where: { siteId: dbId, personUserId: friend.userId } }), 0);
    assert.ok((await inspect.hostedWebDoc.count({ where: { siteId: dbId, authorUserId: friend.userId } })) > 0, "shared documents stay with the app");
    await assert.rejects(docs.get(friend, { ...t, path: "board/b1" }));
    await service.unpublish(owner, dbId);
    await inspect.hostedWeb.delete({ where: { id: dbId } });
    assert.equal(await inspect.hostedWebDoc.count({ where: { siteId: dbId } }), 0);
    checks.push("db documents are deleted with the app; private ones also when their person leaves the Space");
  }
  await service.unpublish(owner, appDraft.id);
  checks.push(
    "assigned Mico/run/thread edits encrypted draft and live preview; unassigned, foreign, cross-Space, archived, stopped and revoked access denied; CAS preserves manual edits; public revision unchanged",
  );
  await service.unpublish(owner, id);
  assert.equal((await request(root)).status, 404);
  assert.equal((await request(firstVersionPath)).status, 404);
  checks.push(
    "document and relative asset URLs retain the same revision across publication; withdrawal revokes historical version URLs",
  );
  // Per-user app data: capability-gated, caller-scoped, encrypted, quota-bound.
  const data = hostedWebDataService(prisma);
  const storageApp = await service.save(owner, {
    id: randomUUID(),
    version: 0,
    slug: "storage-test",
    title: "Storage test",
    summary: "Synthetic",
    bundle,
  });
  const live = { id: storageApp.id, preview: false };
  const draftTarget = { id: storageApp.id, preview: true };
  await assert.rejects(data.set(owner, { ...draftTarget, key: "p", value: 1 }), /permiso/);
  const granted = await service.save(owner, {
    ...storageApp,
    version: storageApp.version,
    bundle: { ...bundle, capabilities: ["storage"] },
  });
  await data.set(owner, { ...draftTarget, key: "p", value: { draft: true } });
  await assert.rejects(data.get(foreign, { ...draftTarget, key: "p" }));
  await assert.rejects(data.get(owner, { ...live, key: "p" }), "unpublished apps have no visitor data");
  await service.publish(owner, granted.id, granted.version);
  await makePublic(granted.id);
  const secret = "synthetic-project-secret-zoom-42";
  await data.set(foreign, { ...live, key: "projects/a", value: { secret, list: [1, 2] } });
  await data.set(owner, { ...live, key: "projects/a", value: "owner copy" });
  assert.deepEqual((await data.get(foreign, { ...live, key: "projects/a" })).value, {
    secret,
    list: [1, 2],
  });
  assert.equal((await data.get(owner, { ...live, key: "projects/a" })).value, "owner copy");
  assert.deepEqual((await data.get(owner, { ...draftTarget, key: "p" })).value, { draft: true });
  assert.equal((await data.get(owner, { ...live, key: "p" })).found, false);
  assert.equal((await data.get(crossSpace, { ...live, key: "projects/a" })).found, false);
  await data.set(foreign, { ...live, key: "projects/b_x", value: null });
  assert.deepEqual(
    (await data.list(foreign, { ...live, prefix: "projects/b_" })).entries.map((e) => e.key),
    ["projects/b_x"],
  );
  assert.deepEqual(await data.get(foreign, { ...live, key: "projects/b_x" }), {
    found: true,
    value: null,
  });
  const raw = await asSystem(prisma, "inspect sealed app data").$queryRaw<
    Array<{ value: unknown }>
  >`SELECT value FROM hosted_web_data`;
  assert.ok(raw.length >= 4 && !JSON.stringify(raw).includes(secret));
  assert.equal(
    await runAsTenant(owner, () =>
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM hosted_web_data WHERE "userId"=${foreign.userId}`,
    ).then((rows) => rows[0]!.n),
    0,
    "RLS hides other users' app data even from the app owner",
  );
  const big = "x".repeat(900 * 1024);
  for (let i = 0; i < 5; i++) await data.set(foreign, { ...live, key: `big/${i}`, value: big });
  await assert.rejects(data.set(foreign, { ...live, key: "big/5", value: big }), /5 MB/);
  await data.set(foreign, { ...live, key: "big/0", value: "small" });
  await assert.rejects(data.set(foreign, { ...live, key: "huge", value: "x".repeat(1024 * 1024 + 1) }), /1 MB/);
  const revoked = await service.save(owner, { ...granted, version: granted.version, bundle });
  await service.publish(owner, revoked.id, revoked.version);
  await assert.rejects(data.get(foreign, { ...live, key: "projects/a" }), /permiso/);
  await system.hostedWeb.delete({ where: { id: storageApp.id } });
  assert.equal(
    await system.hostedWebData.count({ where: { siteId: storageApp.id } }),
    0,
  );
  checks.push(
    "app data requires the storage capability on the exact draft/published revision, is scoped per user/Space and preview, sealed at rest, hidden by RLS, quota-bound and deleted with the app",
  );
  // Draft history: every saved version is kept, restorable, private and bounded.
  const historyId = randomUUID();
  const page = (text: string) => ({
    files: [{ path: "index.html", base64: Buffer.from(`<h1>${text}</h1>`).toString("base64") }],
  });
  let current = await service.save(owner, {
    id: historyId,
    version: 0,
    slug: "history-test",
    title: "History v1",
    summary: "",
    bundle: page("history-secret-v1"),
  });
  current = await service.save(owner, { ...current, title: "History v2", bundle: page("v2") });
  const unchanged = await service.save(owner, { ...current, bundle: page("v2") });
  let history = await service.history(owner, historyId);
  assert.deepEqual(
    history.map((row) => [row.version, row.title, row.current]),
    [[2, "History v2", false], [1, "History v1", false]],
    "an unchanged save adds no snapshot",
  );
  assert.equal(unchanged.version, 3);
  await assert.rejects(service.history(foreign, historyId));
  await assert.rejects(service.restore(foreign, historyId, history[1]!.id, unchanged.version));
  await assert.rejects(service.restore(owner, historyId, history[1]!.id, 1), /changed/);
  const restored = await service.restore(owner, historyId, history[1]!.id, unchanged.version);
  assert.equal(restored.title, "History v1");
  assert.match(Buffer.from(restored.bundle.files[0]!.base64, "base64").toString(), /history-secret-v1/);
  history = await service.history(owner, historyId);
  assert.deepEqual(history[0], { ...history[0]!, version: 4, source: "restore", current: true });
  const sealed = await asSystem(prisma, "inspect sealed draft history").$queryRaw<
    Array<{ bundle: unknown }>
  >`SELECT bundle FROM hosted_web_snapshots WHERE "siteId"=${historyId}`;
  assert.ok(sealed.length === 3 && !JSON.stringify(sealed).includes(page("history-secret-v1").files[0]!.base64));
  await assert.rejects(
    asSystem(prisma, "try to mutate a snapshot").hostedWebSnapshot.updateMany({
      where: { siteId: historyId },
      data: { title: "mutated" },
    }),
  );
  for (let i = 0; i < 52; i++) current = await service.save(owner, { ...(await service.draft(owner, historyId)), bundle: page(`bulk-${i}`) });
  history = await service.history(owner, historyId);
  assert.equal(history.length, 50, "history keeps the newest 50 snapshots");
  assert.equal(history[0]!.current, true);
  await system.hostedWeb.delete({ where: { id: historyId } });
  assert.equal(await system.hostedWebSnapshot.count({ where: { siteId: historyId } }), 0);
  checks.push(
    "each saved draft version (manual, Mico, restore) is snapshotted encrypted and immutable; unchanged saves are skipped; restore is CAS-guarded, owner-only and never publishes; history keeps the newest 50 and is deleted with the app",
  );
  // Large app files: off by default, never on local disk, scoped, bounded, cleaned up.
  const objects = new Map<string, { spaceId: string; bytes: Uint8Array }>();
  const objectStore = {
    describe: () => ({ id: "object-artifacts", contractVersion: "1", adapterVersion: "test", capabilities: { stream: true } }),
    put: async (artifact: { bytes: Uint8Array }, ctx: { spaceId: string }) => {
      const key = `object:${randomUUID()}`;
      objects.set(key, { spaceId: ctx.spaceId, bytes: artifact.bytes });
      return { id: key, hash: "" };
    },
    get: async (key: string, ctx: { spaceId: string }) => {
      const row = objects.get(key);
      if (!row || row.spaceId !== ctx.spaceId) throw new Error("missing object");
      return row.bytes;
    },
    remove: async (key: string) => {
      objects.delete(key);
    },
  };
  const localStore = { ...objectStore, describe: () => ({ ...objectStore.describe(), id: "local-artifacts" }) };
  assert.equal(hostedWebFilesConfig({}, objectStore).available, false, "off by default");
  assert.equal(
    hostedWebFilesConfig({ MYCELLIOS_HOSTED_WEB_FILES_ENABLED: "true" }, localStore).available,
    false,
    "never on the server's local disk",
  );
  const tight = {
    ...hostedWebFilesConfig({ MYCELLIOS_HOSTED_WEB_FILES_ENABLED: "true", MYCELLIOS_HOSTED_WEB_FILES_QUOTA_MB: "1", MYCELLIOS_HOSTED_WEB_FILE_MAX_MB: "9999" }, objectStore, 1024 * 1024),
    files: 3,
  };
  assert.ok(tight.available && tight.quotaBytes === 1024 * 1024 && tight.fileBytes === 1024 * 1024);
  const filesApp = await service.save(owner, {
    id: randomUUID(), version: 0, slug: "files-test", title: "Files test", summary: "", bundle,
  });
  await assert.rejects(
    service.save(owner, { ...filesApp, bundle: { ...bundle, capabilities: ["files"] } }),
    /no está disponible/,
    "a new files grant needs the operator switch",
  );
  const enabledService = hostedWebService(prisma, { filesAvailable: true });
  const filesDraft = await enabledService.save(owner, { ...filesApp, bundle: { ...bundle, capabilities: ["files"] } });
  await service.save(owner, { ...filesDraft, title: "Kept grant" });
  const fileTarget = { id: filesApp.id, preview: false };
  const off = hostedWebFilesService(prisma, objectStore as never, hostedWebFilesConfig({}, objectStore));
  const filesSvc = hostedWebFilesService(prisma, objectStore as never, tight);
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  await assert.rejects(
    off.put(foreign, { ...fileTarget, name: "a.txt", mimeType: "text/plain", contentBase64: b64("x") }),
    /no está disponible/,
  );
  assert.equal(objects.size, 0, "a refused upload stores nothing");
  await assert.rejects(
    filesSvc.put(foreign, { ...fileTarget, name: "a.txt", mimeType: "text/plain", contentBase64: b64("x") }),
    "unpublished apps accept no visitor files",
  );
  const pub = await service.draft(owner, filesApp.id);
  await service.publish(owner, filesApp.id, pub.version);
  await makePublic(filesApp.id);
  await filesSvc.put(foreign, { ...fileTarget, name: "clips/a.mp4", mimeType: "video/mp4", contentBase64: b64("visitor-video") });
  await filesSvc.put(owner, { ...fileTarget, name: "clips/a.mp4", mimeType: "video/mp4", contentBase64: b64("owner-video") });
  assert.equal(Buffer.from((await filesSvc.get(foreign, { ...fileTarget, name: "clips/a.mp4" })).contentBase64, "base64").toString(), "visitor-video");
  assert.equal(Buffer.from((await off.get(owner, { ...fileTarget, name: "clips/a.mp4" })).contentBase64, "base64").toString(), "owner-video", "existing files stay readable when switched off");
  await assert.rejects(filesSvc.get(crossSpace, { ...fileTarget, name: "clips/a.mp4" }));
  await assert.rejects(
    filesSvc.put(foreign, { ...fileTarget, name: "big.bin", mimeType: "application/octet-stream", contentBase64: Buffer.alloc(1024 * 1024 + 1).toString("base64") }),
    /supera/,
  );
  await filesSvc.put(foreign, { ...fileTarget, name: "half.bin", mimeType: "application/octet-stream", contentBase64: Buffer.alloc(700 * 1024).toString("base64") });
  await assert.rejects(
    filesSvc.put(foreign, { ...fileTarget, name: "half2.bin", mimeType: "application/octet-stream", contentBase64: Buffer.alloc(400 * 1024).toString("base64") }),
    /MB de archivos/,
  );
  await filesSvc.put(foreign, { ...fileTarget, name: "c.txt", mimeType: "text/plain", contentBase64: b64("c") });
  await assert.rejects(
    filesSvc.put(foreign, { ...fileTarget, name: "d.txt", mimeType: "text/plain", contentBase64: b64("d") }),
    /máximo de archivos/,
  );
  const before = objects.size;
  await filesSvc.put(foreign, { ...fileTarget, name: "c.txt", mimeType: "text/plain", contentBase64: b64("c2") });
  await sweepHostedWebFiles(prisma, objectStore);
  assert.equal(objects.size, before, "a replaced file's old object is removed");
  assert.deepEqual((await filesSvc.list(foreign, fileTarget)).entries.map((e) => e.name), ["c.txt", "clips/a.mp4", "half.bin"]);
  await filesSvc.delete(foreign, { ...fileTarget, name: "half.bin" });
  await sweepHostedWebFiles(prisma, objectStore);
  assert.equal(objects.size, before - 1);
  assert.equal(
    await runAsTenant(foreign, () => prisma.hostedWebFileTombstone.count()),
    0,
    "tombstones are not readable from a tenant context",
  );
  const fileRows = await asSystem(prisma, "inspect file rows").hostedWebFile.findMany({ where: { siteId: filesApp.id } });
  assert.ok(fileRows.every((row) => row.storageKey.startsWith("object:") && /^[0-9a-f]{64}$/.test(row.sha256)));
  await system.hostedWeb.delete({ where: { id: filesApp.id } });
  assert.equal(await system.hostedWebFileTombstone.count(), 3, "app deletion queues every visitor's objects");
  assert.equal(await sweepHostedWebFiles(prisma, objectStore), 3);
  assert.equal(objects.size, 0);
  assert.equal(await system.hostedWebFileTombstone.count(), 0);
  checks.push(
    "app files are off by default and never use local disk; new grants need the operator switch; scoped per user/Space, size/quota/count bounded, refused uploads store nothing, replaced/deleted/cascaded objects are removed from storage",
  );
  await service.publish(owner, roomId, roomDraft.version);
  const mediaRevision = await system.hostedWebRevision.findFirstOrThrow({
    where: { siteId: roomId },
  });
  const mediaEnv = { MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED: "true" };
  const media = hostedWebAssetService(prisma, objectStore, tight, mediaEnv, viewSecret);
  const png = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "green" },
  }).png().toBuffer();
  const upload = { id: roomId, revision: mediaRevision.number, contentBase64: png.toString("base64") };
  await assert.rejects(media.put(foreign, upload), { code: "FORBIDDEN" });
  assert.equal(objects.size, 0);
  const asset = await media.put(owner, upload);
  const assetHttp = hostedWebHttp(prisma, viewSecret, () => undefined,
    hostedWebAssetObjects(objectStore, tight, mediaEnv));
  const readerAddress = await media.open(foreign, { id: roomId, assetId: asset.id });
  const assetResponse = await assetHttp.request(readerAddress.path);
  assert.equal(assetResponse.status, 200);
  assert.equal(assetResponse.headers.get("content-type"), "image/webp");
  assert.equal((await sharp(Buffer.from(await assetResponse.arrayBuffer())).metadata()).width, 2);
  assert.equal(await runAsTenant(foreign, () => prisma.hostedWebAsset.count()), 0);
  await service.unpublish(owner, roomId);
  assert.equal((await assetHttp.request(asset.path)).status, 404);
  await system.hostedWeb.delete({ where: { id: roomId } });
  assert.equal(await sweepHostedWebFiles(prisma, objectStore), 1);
  assert.equal(objects.size, 0);
  checks.push("an editor uploads an image to object storage; a signed revision serves it and withdrawal revokes it");

  assert.equal((await listHostedWebs(prisma, null, "discover")).length, 0);
  await service.publish(owner, id, edited.version);
  await system.user.delete({ where: { id: owner.userId } });
  assert.equal((await request(root)).status, 404);
  assert.equal(
    (await service.draft(foreign, clone.id)).title,
    "Independent clone",
  );
  checks.push(
    "account deletion cascades through a published revision without breaking independently owned clones",
  );
  const receipt = { ok: true, checks, synthetic: true, production: false };
  await mkdir("outputs", { recursive: true });
  await writeFile(
    "outputs/hosted-webs-db-receipt.json",
    JSON.stringify(receipt, null, 2),
  );
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  try {
    await db?.prisma.$disconnect();
    await db?.pool.end();
  } finally {
    await database.stop();
  }
}
