import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { Hono } from "hono";
import pg from "pg";
import { mountMicoRoutinesHttp } from "../apps/api/src/mico-routines-http.js";
import { mountMicoScriptsHttp } from "../apps/api/src/mico-scripts-http.js";

// specs/scoped-api-keys: isolated PostgreSQL check of the migration, one key with permissions for one
// Mico, the separation between permissions and Micos, expiry, revocation, the per-key pause, the
// one list, and that the older mycs_ and mycr_ tokens keep working beside the new keys.
process.env.NODE_ENV = "test";
const {
  asSystem,
  createDb,
  createThreadEvents,
  accountMicoGrants,
  runAsTenant,
  issueAccountMicoGrants,
  issueGlobalMicoGrant,
  findMicoApiKeyScriptCredential,
  stopAccountMicoGrants,
  issueMicoApiKey,
  issueMicoRoutineToken,
  issueMicoScriptToken,
  listMicoApiKeys,
  pauseMicoApiKeyRoutines,
  readMicoScriptsSettings,
  revokeMicoApiKey,
  setMicoScriptsEnabled,
} = await import("@mycellios/db");
const socket = createServer();
await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
const port = (socket.address() as { port: number }).port;
await new Promise<void>((done) => socket.close(() => done()));
const directory = await mkdtemp(join(tmpdir(), "mycellios-api-keys-"));
const password = randomBytes(24).toString("hex");
const postgres = new EmbeddedPostgres({
  databaseDir: join(directory, "pg"),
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
let db: ReturnType<typeof createDb> | undefined;
try {
  await postgres.initialise();
  await postgres.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(
    process.execPath,
    [
      resolve("node_modules/prisma/build/index.js"),
      "db",
      "push",
      "--config",
      "packages/db/prisma.config.ts",
    ],
    { env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url }, windowsHide: true },
  );
  const sql = new pg.Client({ connectionString: url });
  await sql.connect();
  try {
    // Replay the real migration over the schema-derived table, so its SQL is what is verified.
    await sql.query('DROP TABLE "mico_api_keys"');
    await sql.query(
      await readFile(
        "packages/db/prisma/migrations/20261213120000_mico_api_keys/migration.sql",
        "utf8",
      ),
    );
    await sql.query('DROP TABLE "account_mico_grants"');
    await sql.query(await readFile(
      "packages/db/prisma/migrations/20261224100000_account_mico_grants/migration.sql", "utf8",
    ));
    const policies = await sql.query(
      "SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'mico_api_keys'",
    );
    assert.equal(policies.rows[0].n, 2);
    const insert = (permissions: string, extra = "") =>
      sql.query(`INSERT INTO "mico_api_keys"
      ("id","botId","spaceId","userId","name","digest","hint","permissions","expiresAt" ${extra ? `,${extra.split("=")[0]}` : ""})
      VALUES ('x','none','s','u','n','d','h',${permissions},now() ${extra ? `,${extra.split("=")[1]}` : ""})`);
    await assert.rejects(insert("ARRAY['admin']::text[]"));
    await assert.rejects(insert("ARRAY[]::text[]"));
    await assert.rejects(insert("ARRAY['micos.routines']::text[]")); // routines need their limits
  } finally {
    await sql.end();
  }
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-api-keys" });
  const prisma = asSystem(db.prisma, "isolated API key fixtures");
  const org = await prisma.organization.create({
    data: { id: "keys-org", name: "Synthetic", slug: "keys-check", createdAt: new Date() },
  });
  const space = await prisma.space.create({
    data: { id: "keys-space", name: "Synthetic", organizationId: org.id },
  });
  const user = await prisma.user.create({
    data: { id: "keys-owner", name: "Owner", email: "owner@example.invalid" },
  });
  const bot = await prisma.bot.create({
    data: { spaceId: space.id, userId: user.id, name: "Synthetic", color: "#10B981" },
  });
  const second = await prisma.bot.create({
    data: { spaceId: space.id, userId: user.id, name: "Second", color: "#3B82F6" },
  });
  const owner = { spaceId: space.id, userId: user.id };
  const scope = { botId: bot.id, ...owner };
  await prisma.thread.create({ data: scope });
  await prisma.thread.create({ data: { ...owner, botId: second.id } });

  const issue = (input: object) =>
    issueMicoApiKey(prisma, owner, {
      botId: bot.id,
      name: "key",
      permissions: ["micos.routines"],
      expiresInDays: 90,
      ...input,
    } as never);
  assert.equal(
    (
      await issueMicoApiKey(
        prisma,
        { ...owner, userId: "other" },
        {
          botId: bot.id,
          name: "stolen",
          permissions: ["micos.message"],
          expiresInDays: 90,
        },
      )
    ).status,
    "unavailable",
  );
  assert.equal((await readMicoScriptsSettings(prisma, scope))?.enabled, false);

  // One key per permission set, with the owner's limits, and messages enable the Mico's scripts.
  const routinesKey = await issue({
    name: "ops",
    routines: { maxRoutines: 2, namePrefix: "ops-", minIntervalMinutes: 60, allowWatch: false },
  });
  const messageKey = await issue({
    name: "chat",
    permissions: ["micos.message"],
    requestsPerHour: 120,
  });
  const bothKey = await issue({
    name: "both",
    permissions: ["micos.message", "micos.routines"],
    routines: {},
  });
  if (
    routinesKey.status !== "issued" ||
    messageKey.status !== "issued" ||
    bothKey.status !== "issued"
  ) {
    throw new Error("keys were not issued");
  }
  assert.match(routinesKey.token, /^myck_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(routinesKey.key.permissions, ["micos.routines"]);
  assert.equal(routinesKey.key.maxRoutines, 2);
  assert.equal(bothKey.key.maxRoutines, 5);
  const stored = await prisma.micoApiKey.findUniqueOrThrow({ where: { id: routinesKey.key.id } });
  assert.notEqual(stored.digest, routinesKey.token);
  assert.equal(stored.hint, routinesKey.token.slice(0, 13));
  assert.equal(JSON.stringify(routinesKey.key).includes(routinesKey.token), false);
  const settings = await readMicoScriptsSettings(prisma, scope);
  assert.equal(settings?.enabled, true);
  assert.equal(settings?.requestsPerHour, 120);

  const app = new Hono();
  let wakeups = 0;
  const jobs = {
    enqueue: async () => {
      wakeups++;
    },
    cancel: async () => {},
  } as never;
  const events = createThreadEvents(db.prisma);
  mountMicoRoutinesHttp(app, { prisma: db.prisma, events, jobs });
  mountMicoScriptsHttp(app, { prisma: db.prisma, events, jobs });
  const base = `/api/v1/micos/${bot.id}`;
  const auth = (token: string) => ({
    Authorization: `Bearer ${token}`,
    "content-type": "application/json",
  });
  const put = (token: string, name: string, botId = bot.id) =>
    app.request(`/api/v1/micos/${botId}/routines/by-name/${name}`, {
      method: "PUT",
      headers: auth(token),
      body: JSON.stringify({ prompt: "Review the nightly diff", schedule: { cron: "30 4 * * *" } }),
    });
  const message = (token: string, botId = bot.id) =>
    app.request(`/api/v1/micos/${botId}/messages`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ text: "Summarize notes", conversation: "new" }),
    });

  // Permissions are separate: a routines key cannot message, a message key cannot write routines.
  assert.equal((await put(routinesKey.token, "ops-nightly-review")).status, 201);
  const routine = await prisma.routine.findFirstOrThrow({ where: { name: "ops-nightly-review" } });
  assert.equal(routine.createdByTokenId, routinesKey.key.id);
  assert.equal(routine.createdByTokenName, "ops");
  assert.equal((await app.request(base, { headers: auth(routinesKey.token) })).status, 404);
  assert.equal((await message(routinesKey.token)).status, 404);
  assert.equal((await put(messageKey.token, "ops-chat")).status, 404);
  assert.equal(
    (await app.request(`${base}/routines`, { headers: auth(messageKey.token) })).status,
    404,
  );
  assert.equal((await message(messageKey.token)).status, 202);
  assert.equal((await app.request(base, { headers: auth(messageKey.token) })).status, 200);
  assert.equal((await put(bothKey.token, "any-name")).status, 201);
  assert.equal((await message(bothKey.token)).status, 202);
  const delivery = await prisma.micoScriptDelivery.findFirstOrThrow({
    where: { tokenId: messageKey.key.id },
  });
  assert.equal(delivery.botId, bot.id);
  assert.ok(
    (await prisma.micoApiKey.findUniqueOrThrow({ where: { id: messageKey.key.id } })).lastUsedAt,
  );

  // The owner's limits still hold, and a key reaches only its own Mico.
  assert.equal((await put(routinesKey.token, "other-name")).status, 422);
  assert.equal((await put(routinesKey.token, "ops-second")).status, 201);
  assert.equal((await put(routinesKey.token, "ops-third")).status, 422);
  assert.equal((await put(routinesKey.token, "ops-nightly-review", second.id)).status, 404);
  assert.equal((await message(bothKey.token, second.id)).status, 404);
  assert.equal((await app.request(base, { headers: auth(`myck_${"a".repeat(43)}`) })).status, 404);

  // The older tokens keep working next to the new keys.
  assert.ok(await setMicoScriptsEnabled(prisma, scope, true, 120));
  const legacyScript = await issueMicoScriptToken(prisma, scope);
  const legacyRoutine = await issueMicoRoutineToken(prisma, scope, {
    name: "legacy",
    maxRoutines: 1,
    namePrefix: null,
    minIntervalMinutes: 60,
    allowWatch: false,
    expiresInDays: 30,
  });
  if (legacyScript.status !== "issued" || legacyRoutine.status !== "issued")
    throw new Error("legacy tokens were not issued");
  assert.equal((await message(legacyScript.token)).status, 202);
  assert.equal((await put(legacyRoutine.token, "legacy-routine")).status, 201);
  assert.equal((await put(legacyScript.token, "legacy-wrong")).status, 404);

  // One list: new keys and both older kinds, newest first, with routine counts.
  const listed = await listMicoApiKeys(prisma, owner);
  assert.deepEqual(listed.map((item) => item.kind).sort(), [
    "key",
    "key",
    "key",
    "legacy-routine",
    "legacy-script",
  ]);
  assert.equal(listed.find((item) => item.id === routinesKey.key.id)?.routines, 2);
  assert.equal(listed.find((item) => item.kind === "legacy-script")?.expiresAt, null);
  assert.deepEqual(await listMicoApiKeys(prisma, { ...owner, userId: "other" }), []);
  assert.ok(
    listed.every((item, index) => index === 0 || listed[index - 1]!.createdAt >= item.createdAt),
  );

  // Pausing one key's routines leaves the others running; a foreign owner cannot pause or revoke.
  const target = { kind: "key" as const, botId: bot.id, keyId: routinesKey.key.id };
  assert.equal(await pauseMicoApiKeyRoutines(prisma, { ...owner, userId: "other" }, target), null);
  const paused = await pauseMicoApiKeyRoutines(prisma, owner, target);
  assert.equal(paused?.routineIds.length, 2);
  assert.equal(
    (await prisma.routine.findFirstOrThrow({ where: { name: "any-name" } })).active,
    true,
  );
  assert.equal(await revokeMicoApiKey(prisma, { ...owner, userId: "other" }, target), null);

  // Expiry ends a key on both routes, with no other change.
  await prisma.micoApiKey.update({
    where: { id: bothKey.key.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await put(bothKey.token, "any-name")).status, 404);
  assert.equal((await message(bothKey.token)).status, 404);

  // Revocation ends the key and pauses what it created; the same call revokes the older kinds.
  await prisma.routine.updateMany({
    where: { createdByTokenId: routinesKey.key.id },
    data: { active: true },
  });
  const revoked = await revokeMicoApiKey(prisma, owner, target);
  assert.equal(revoked?.routineIds.length, 2);
  assert.equal(
    await prisma.routine.count({ where: { createdByTokenId: routinesKey.key.id, active: true } }),
    0,
  );
  assert.equal((await put(routinesKey.token, "ops-nightly-review")).status, 404);
  assert.equal(await revokeMicoApiKey(prisma, owner, target), null);
  assert.ok(
    await revokeMicoApiKey(prisma, owner, {
      kind: "legacy-script",
      botId: bot.id,
      keyId: legacyScript.record.id,
    }),
  );
  assert.ok(
    await revokeMicoApiKey(prisma, owner, {
      kind: "legacy-routine",
      botId: bot.id,
      keyId: legacyRoutine.record.id,
    }),
  );
  assert.equal((await message(legacyScript.token)).status, 404);
  assert.equal((await put(legacyRoutine.token, "legacy-routine")).status, 404);

  // A single newly issued model secret, two native ledgers. No request reaches
  // a real authority or a real Mico in this isolated verification.
  const prefix = "myc_live_sample1234";
  const accountKey = { id: "account-1", name: "shared", prefix, secret: `${prefix}_${"t".repeat(43)}` };
  const realFetch = globalThis.fetch;
  let probes = 0;
  let active = true;
  globalThis.fetch = async (url, init) => {
    probes++;
    assert.equal(String(url), "https://www.mycellios.com/v1/account");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${accountKey.secret}`);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal);
    return active ? Response.json({ object: "account", user_id: "account-owner" }) : new Response(null, { status: 401 });
  };
  try {
    assert.equal((await message(accountKey.secret)).status, 404);
    assert.equal(probes, 0);
    const granted = await issueAccountMicoGrants(prisma, owner, accountKey);
    assert.equal(granted.status, "issued");
    assert.deepEqual(granted.micos, [bot, second].map(({ id, name }) => ({ id, name })).sort((a, b) => a.id < b.id ? -1 : 1));
    assert.deepEqual([...(await accountMicoGrants(prisma, owner.userId, ["other", accountKey.id])).keys()], [accountKey.id]);
    assert.equal((await accountMicoGrants(prisma, "other", [accountKey.id])).size, 0);
    assert.equal((await listMicoApiKeys(prisma, owner)).some((key) => key.hint === prefix), false);
    assert.equal((await readMicoScriptsSettings(prisma, scope))?.requestsPerHour, 120);
    const late = await prisma.bot.create({ data: { ...owner, name: "Later", color: "#3B82F6" } });
    assert.equal((await message(accountKey.secret, late.id)).status, 404);
    assert.equal(probes, 0);
    for (const id of [bot.id, second.id]) {
      assert.equal((await message(accountKey.secret, id)).status, 202);
      assert.equal((await put(accountKey.secret, "account-review", id)).status, 201);
    }
    assert.equal(probes, 4);
    const managed = await prisma.routine.findMany({ where: { ...owner, name: "account-review" } });
    assert.equal(new Set(managed.map((row) => row.createdByTokenId)).size, 2);
    active = false;
    assert.equal((await message(accountKey.secret)).status, 404);
    assert.equal((await put(accountKey.secret, "account-review")).status, 404);
    active = true;
    const sibling = await prisma.space.create({ data: { id: "keys-sibling-space", name: "Other", organizationId: org.id } });
    const client = db.prisma;
    await runAsTenant({ userId: owner.userId, spaceId: sibling.id }, async () => {
      const found = await accountMicoGrants(client, owner.userId, [accountKey.id], true);
      assert.equal(found.get(accountKey.id)?.routines, 2);
      assert.deepEqual(found.get(accountKey.id)?.spaces, new Set([owner.spaceId]));
      assert.equal(await stopAccountMicoGrants(client, "other", accountKey.id, "revoke"), null);
      assert.equal(await stopAccountMicoGrants(client, owner.userId, "other", "revoke"), null);
      assert.equal((await stopAccountMicoGrants(client, owner.userId, accountKey.id, "pause"))?.length, 2);
      assert.equal((await accountMicoGrants(client, owner.userId, [accountKey.id])).get(accountKey.id)?.active, true);
      await prisma.routine.updateMany({ where: { id: { in: managed.map((row) => row.id) } }, data: { active: true } });
      assert.equal((await stopAccountMicoGrants(client, owner.userId, accountKey.id, "revoke"))?.length, 2);
    });
    assert.equal(await prisma.routine.count({ where: { ...owner, name: "account-review", active: true } }), 0);
    assert.equal((await message(accountKey.secret, second.id)).status, 404);
    assert.equal((await put(accountKey.secret, "account-review")).status, 404);
    assert.equal(probes, 6);
  } finally {
    globalThis.fetch = realFetch;
  }

  // Expired network grants must remain revocable without consuming live slots.
  assert.equal((await issueAccountMicoGrants(prisma, owner, accountKey)).status, "issued");
  await prisma.micoApiKey.updateMany({
    where: { ...owner, hint: prefix }, data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await accountMicoGrants(prisma, owner.userId, [accountKey.id])).get(accountKey.id)?.active, false);
  // At most ten keys per Mico.
  const results = [];
  for (let index = 0; index < 9; index++)
    results.push((await issue({ name: `bulk-${index}`, permissions: ["micos.message"] })).status);
  assert.deepEqual(results, [...Array(8).fill("issued"), "limit"]);
  assert.equal((await issue({ name: "overflow", permissions: ["micos.message"] })).status, "limit");
  assert.deepEqual(await issueAccountMicoGrants(prisma, owner, accountKey), {
    status: "limit", mico: { id: bot.id, name: bot.name },
  });
  // Global consent can precede the first accessible Mico. A full Mico must
  // never prevent a different Mico from using its own available slots.
  const wide = { ...accountKey, id: "global", secret: prefix + "_" + "w".repeat(43) };
  const globalOwner = owner.userId;
  assert.deepEqual(await issueGlobalMicoGrant(prisma, globalOwner, "remote", wide), []);
  const root = await prisma.accountMicoGrant.findFirstOrThrow();
  assert.ok(!JSON.stringify(root).includes(wide.secret));
  const member = { organizationId: org.id, userId: globalOwner, createdAt: new Date() };
  await prisma.member.create({ data: { ...member, role: "owner", id: "member" } });
  const otherSpace = "keys-sibling-space";
  await prisma.spaceMember.createMany({
    data: [space.id, otherSpace].map((spaceId) => ({ ...member, role: "owner", spaceId, id: "member-" + spaceId })),
  });
  const future = await prisma.bot.create({
    data: { ...owner, spaceId: otherSpace, name: "Future", color: "#3B82F6" },
  });
  const foreign = await prisma.bot.create({
    data: { ...owner, userId: "someone-else", name: "Foreign", color: "#3B82F6" },
  });
  const futureScope = { userId: globalOwner, spaceId: otherSpace, botId: future.id };
  await prisma.thread.create({ data: futureScope });
  await setMicoScriptsEnabled(prisma, futureScope, false, 120);
  let remote = "wrong";
  let checks = 0;
  globalThis.fetch = async (_url, init) => {
    checks++;
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + wide.secret);
    return Response.json({ object: "account", user_id: remote });
  };
  try {
    assert.equal((await message(wide.secret, foreign.id)).status, 404);
    assert.equal(checks, 0);
    assert.equal((await message(wide.secret, second.id)).status, 404);
    assert.equal(checks, 1);
    remote = "remote";
    assert.equal((await message(wide.secret, bot.id)).status, 404);
    const simultaneous = await Promise.all([1, 2].map(() =>
      findMicoApiKeyScriptCredential(prisma, second.id, wide.secret, async () => true),
    ));
    assert.ok(simultaneous[0] && simultaneous[0].id === simultaneous[1]?.id);
    assert.equal((await message(wide.secret, future.id)).status, 404);
    assert.equal((await readMicoScriptsSettings(prisma, futureScope))?.requestsPerHour, 120);
    await setMicoScriptsEnabled(prisma, futureScope, true, 120);
    for (const id of [second.id, future.id]) {
      assert.equal((await message(wide.secret, id)).status, 202);
      assert.equal((await put(wide.secret, "global-review", id)).status, 201);
    }
    const grants = await accountMicoGrants(prisma, globalOwner, [wide.id], true);
    assert.deepEqual(grants.get(wide.id)?.spaces, new Set([space.id, otherSpace]));
    assert.equal(grants.get(wide.id)?.routines, 2);
    const children = await prisma.micoApiKey.findMany({ where: { hint: prefix, expiresAt: root.expiresAt } });
    assert.equal(children.length, 2);
    await prisma.spaceMember.delete({ where: { id: "member-" + otherSpace } });
    assert.equal((await message(wide.secret, future.id)).status, 404);
    assert.equal((await stopAccountMicoGrants(prisma, globalOwner, wide.id, "pause"))?.length, 2);
    await prisma.routine.updateMany({ where: { name: "global-review" }, data: { active: true } });
    await prisma.accountMicoGrant.updateMany({ data: { expiresAt: new Date(0) } });
    assert.equal((await message(wide.secret, second.id)).status, 404);
    assert.equal((await stopAccountMicoGrants(prisma, globalOwner, wide.id, "revoke"))?.length, 2);
    assert.equal(await prisma.accountMicoGrant.count(), 0);
    const racing = { ...wide, id: "race", secret: prefix + "_" + "r".repeat(43) };
    await issueGlobalMicoGrant(prisma, globalOwner, "remote", racing);
    let revokedDuringCheck = false;
    assert.equal(await findMicoApiKeyScriptCredential(prisma, second.id, racing.secret, async () => {
      await stopAccountMicoGrants(prisma, globalOwner, racing.id, "revoke");
      revokedDuringCheck = true;
      return true;
    }), null);
    assert.ok(revokedDuringCheck);
    assert.equal((await message(wide.secret, second.id)).status, 404);
    assert.equal(await prisma.routine.count({ where: { name: "global-review", active: true } }), 0);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(wakeups >= 1);
  console.log("Mico API keys verified");
} finally {
  await db?.prisma.$disconnect().catch(() => undefined);
  await postgres.stop();
  await rm(directory, { recursive: true, force: true });
}
