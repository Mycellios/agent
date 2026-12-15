import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  FAILURES_BEFORE_ALERT,
  STUCK_AFTER_MS,
  checkArchiveListing,
  chooseStageTarget,
  fetchWithRetry,
  decideInstall,
  hashTree,
  install,
  isNewer,
  normalizeModes,
  parseConfig,
  parseReleaseDocument,
  rollbackLib,
  DOWNLOAD_PREFIX,
  stage,
  swapLib,
  verifySignature,
} from "./mycellios-server-update.mjs";

const keys = generateKeyPairSync("ed25519");
const publicPem = keys.publicKey.export({ type: "spki", format: "pem" });
const sig = (bytes, key = keys.privateKey) => sign(null, bytes, key).toString("base64");
const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), "mcs-update-"));

test("isNewer is strict and rejects malformed versions", () => {
  assert.equal(isNewer("0.104.6", "0.104.5"), true);
  assert.equal(isNewer("0.104.5", "0.104.5"), false);
  assert.equal(isNewer("0.104.4", "0.104.5"), false);
  assert.equal(isNewer("0.105.0", "0.104.9"), true);
  assert.equal(isNewer("1.0.0-beta", "0.9.0"), false);
  assert.equal(isNewer("0.104.5", null), true);
});

test("signature check accepts the signer and rejects tampering, other keys and bad input", () => {
  const doc = Buffer.from('{"a":1}');
  assert.equal(verifySignature(doc, sig(doc), publicPem), true);
  assert.equal(verifySignature(Buffer.from('{"a":2}'), sig(doc), publicPem), false);
  assert.equal(verifySignature(doc, sig(doc, generateKeyPairSync("ed25519").privateKey), publicPem), false);
  assert.equal(verifySignature(doc, "not-a-signature", publicPem), false);
  assert.equal(verifySignature(doc, sig(doc), "not a key"), false);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" });
  assert.equal(verifySignature(doc, sig(doc), rsa), false);
});

const goodDoc = (version = "0.104.6", extra = {}) => ({
  schema: "mycellios-server-release/1",
  version,
  revision: "a".repeat(40),
  tarball: { name: `mycellios-server-${version}-linux-x64.tar.gz`, sha256: "b".repeat(64), bytes: 1234 },
  ...extra,
});

test("release document validation", () => {
  assert.equal(parseReleaseDocument(Buffer.from(JSON.stringify(goodDoc()))).version, "0.104.6");
  for (const bad of [
    { ...goodDoc(), schema: "other" },
    { ...goodDoc(), version: "0.104" },
    goodDoc("0.104.6", { tarball: { name: "../evil.tar.gz", sha256: "b".repeat(64), bytes: 10 } }),
    goodDoc("0.104.6", { tarball: { name: "mycellios-server-0.104.6-linux-x64.tar.gz", sha256: "xyz", bytes: 10 } }),
    goodDoc("0.104.6", { tarball: { name: "mycellios-server-0.104.6-linux-x64.tar.gz", sha256: "b".repeat(64), bytes: 10 ** 10 } }),
  ]) {
    assert.throws(() => parseReleaseDocument(Buffer.from(JSON.stringify(bad))), /release_document_invalid/);
  }
  assert.throws(() => parseReleaseDocument(Buffer.from("{")), /release_document_invalid/);
});

test("archive listing allows only plain files and directories under bin, lib and systemd", () => {
  const ok = [
    "drwxr-xr-x user/user 0 2026-12-14 19:00 ./",
    "drwxr-xr-x user/user 0 2026-12-14 19:00 ./lib/",
    "-rwxr-xr-x user/user 100 2026-12-14 19:00 lib/mycellios-server.mjs",
    "-rw-r--r-- user/user 10 2026-12-14 19:00 systemd/mycellios-server.service",
  ].join("\n");
  assert.doesNotThrow(() => checkArchiveListing(ok));
  assert.throws(() => checkArchiveListing("lrwxrwxrwx u/u 0 2026-12-14 19:00 lib/x -> /etc/passwd"), /archive_entry_type/);
  assert.throws(() => checkArchiveListing("-rw-r--r-- u/u 1 2026-12-14 19:00 ../etc/x"), /archive_entry_path/);
  assert.throws(() => checkArchiveListing("-rw-r--r-- u/u 1 2026-12-14 19:00 /etc/x"), /archive_entry_path/);
  assert.throws(() => checkArchiveListing("-rw-r--r-- u/u 1 2026-12-14 19:00 etc/x"), /archive_entry_path/);
  assert.throws(() => checkArchiveListing("-rw-r--r-- u/u 1 2026-12-14 19:00 lib/../../x"), /archive_entry_path/);
  assert.throws(() => checkArchiveListing("hrw-r--r-- u/u 0 2026-12-14 19:00 lib/h link to lib/a"), /archive_entry_type/);
  assert.throws(() => checkArchiveListing(""), /archive_empty/);
});

test("config parsing", () => {
  assert.deepEqual(parseConfig(""), { auto: true, pin: null });
  assert.deepEqual(parseConfig("# c\nauto=off\npin=0.104.5\n"), { auto: false, pin: "0.104.5" });
  assert.deepEqual(parseConfig("pin=latest"), { auto: true, pin: null });
});

test("stage target choice", () => {
  const releases = [{ version: "0.104.5" }, { version: "0.104.7" }, { version: "0.104.6" }];
  const base = { config: { auto: true, pin: null }, installed: "0.104.5", staged: null, releases };
  assert.equal(chooseStageTarget(base).release.version, "0.104.7");
  assert.equal(chooseStageTarget({ ...base, installed: "0.104.7" }).reason, "up_to_date");
  assert.equal(chooseStageTarget({ ...base, staged: { version: "0.104.7" } }).reason, "already_staged");
  assert.equal(chooseStageTarget({ ...base, config: { auto: false, pin: null } }).reason, "auto_off");
  assert.equal(chooseStageTarget({ ...base, config: { auto: true, pin: "0.104.6" } }).release.version, "0.104.6");
  assert.equal(chooseStageTarget({ ...base, config: { auto: true, pin: "0.104.9" } }).reason, "pin_not_published");
  assert.equal(chooseStageTarget({ ...base, releases: [] }).reason, "no_release");
  assert.equal(chooseStageTarget({ ...base, rejected: { version: "0.104.7" } }).reason, "rejected_version");
  assert.equal(chooseStageTarget({ ...base, rejected: { version: "0.104.6" } }).release.version, "0.104.7");
});

test("install decision waits for a fresh, idle status and never downgrades", () => {
  const now = Date.parse("2026-12-14T20:00:00Z");
  const status = (over = {}) => ({
    updatedAt: new Date(now - 5_000).toISOString(),
    safeToRestart: true,
    activeRuns: 0,
    idleSince: new Date(now - 300_000).toISOString(),
    ...over,
  });
  const base = { staged: { version: "0.104.6" }, installed: "0.104.5", status: status(), serviceActive: true, now, config: { auto: true, pin: null } };
  assert.equal(decideInstall(base).action, "install");
  assert.equal(decideInstall({ ...base, staged: null }).reason, "nothing_staged");
  assert.equal(decideInstall({ ...base, installed: "0.104.6" }).reason, "staged_not_newer");
  assert.equal(decideInstall({ ...base, installed: "0.105.0" }).reason, "staged_not_newer");
  assert.equal(decideInstall({ ...base, config: { auto: false, pin: null } }).reason, "auto_off");
  assert.equal(decideInstall({ ...base, config: { auto: true, pin: "0.104.9" } }).reason, "pin_mismatch");
  assert.equal(decideInstall({ ...base, status: status({ activeRuns: 1, safeToRestart: false }) }).reason, "busy");
  assert.equal(decideInstall({ ...base, status: status({ idleSince: new Date(now - 10_000).toISOString() }) }).reason, "idle_grace");
  assert.equal(decideInstall({ ...base, status: status({ idleSince: null }) }).reason, "idle_grace");
  assert.equal(decideInstall({ ...base, status: status({ updatedAt: new Date(now - 600_000).toISOString() }) }).reason, "status_stale");
  assert.equal(decideInstall({ ...base, status: null }).reason, "status_stale");
  assert.equal(decideInstall({ ...base, status: null, serviceActive: false }).action, "install");
});

test("swap keeps the old lib and rollback restores it", async () => {
  const dir = await tmp();
  await fsp.mkdir(path.join(dir, "lib"));
  await fsp.writeFile(path.join(dir, "lib", "v"), "old");
  await fsp.mkdir(path.join(dir, "new"));
  await fsp.writeFile(path.join(dir, "new", "v"), "new");
  await swapLib(dir, path.join(dir, "new"));
  assert.equal(await fsp.readFile(path.join(dir, "lib", "v"), "utf8"), "new");
  assert.equal(await fsp.readFile(path.join(dir, "lib.previous", "v"), "utf8"), "old");
  await rollbackLib(dir);
  assert.equal(await fsp.readFile(path.join(dir, "lib", "v"), "utf8"), "old");
  assert.equal(await fsp.readFile(path.join(dir, "lib.failed", "v"), "utf8"), "new");
});

test("swap restores the old lib when the new tree cannot be moved in", async () => {
  const dir = await tmp();
  await fsp.mkdir(path.join(dir, "lib"));
  await fsp.writeFile(path.join(dir, "lib", "v"), "old");
  await assert.rejects(() => swapLib(dir, path.join(dir, "missing")));
  assert.equal(await fsp.readFile(path.join(dir, "lib", "v"), "utf8"), "old");
});

test("tree digest changes with content and layout; modes are normalized", async () => {
  const dir = await tmp();
  await fsp.mkdir(path.join(dir, "a"));
  await fsp.writeFile(path.join(dir, "a", "x"), "1", { mode: 0o600 });
  await fsp.writeFile(path.join(dir, "run"), "#!/bin/sh", { mode: 0o700 });
  const one = await hashTree(dir);
  assert.equal(one, await hashTree(dir));
  await fsp.writeFile(path.join(dir, "a", "x"), "2");
  assert.notEqual(one, await hashTree(dir));
  await normalizeModes(dir);
  assert.equal((await fsp.stat(path.join(dir, "a", "x"))).mode & 0o777, 0o644);
  assert.equal((await fsp.stat(path.join(dir, "run"))).mode & 0o777, 0o755);
  await fsp.symlink("/etc/passwd", path.join(dir, "link"));
  await assert.rejects(() => hashTree(dir), /tree_entry_type/);
});

/** Builds a signed release in memory and a fake GitHub for it. */
async function fakeRelease(version, { tamper = false, wrongKey = false, linkInside = false } = {}) {
  const src = await tmp();
  await fsp.mkdir(path.join(src, "lib"));
  await fsp.writeFile(path.join(src, "lib", "mycellios-server.mjs"), "export {};\n");
  await fsp.writeFile(path.join(src, "lib", "server-version.json"), JSON.stringify({ version }));
  if (linkInside) await fsp.symlink("/etc/passwd", path.join(src, "lib", "evil"));
  const name = `mycellios-server-${version}-linux-x64.tar.gz`;
  const tarball = path.join(src, name);
  assert.equal(spawnSync("tar", ["-czf", tarball, "-C", src, "lib"]).status, 0);
  let bytes = await fsp.readFile(tarball);
  const doc = {
    schema: "mycellios-server-release/1",
    version,
    revision: "c".repeat(40),
    tarball: { name, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length },
  };
  const docBytes = Buffer.from(JSON.stringify(doc));
  const signature = sig(docBytes, wrongKey ? generateKeyPairSync("ed25519").privateKey : keys.privateKey);
  if (tamper) bytes = Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from([bytes.at(-1) ^ 1])]);
  const tag = `server-v${version}`;
  const url = (n) => `${DOWNLOAD_PREFIX}${tag}/${n}`;
  const files = new Map([[url("server-release.json"), docBytes], [url("server-release.json.sig"), Buffer.from(signature)], [url(name), bytes]]);
  const fetchImpl = async (u) => {
    if (u.startsWith("https://api.github.com/")) {
      return Response.json([{ tag_name: tag, draft: false, prerelease: false, assets: [...files.keys()].map((k) => ({ name: path.basename(k), browser_download_url: k })) }]);
    }
    const body = files.get(u);
    return body ? new Response(body) : new Response("no", { status: 404 });
  };
  return fetchImpl;
}

async function host({ installed = "0.104.5" } = {}) {
  const root = await tmp();
  const env = {
    MYCELLIOS_SERVER_INSTALL_DIR: path.join(root, "opt"),
    MYCELLIOS_SERVER_STATE_DIR: path.join(root, "state"),
    MYCELLIOS_SERVER_CONF_DIR: path.join(root, "etc"),
  };
  await fsp.mkdir(path.join(root, "opt", "lib"), { recursive: true });
  await fsp.writeFile(path.join(root, "opt", "lib", "server-version.json"), JSON.stringify({ version: installed }));
  await fsp.mkdir(path.join(root, "state", "update"), { recursive: true });
  await fsp.mkdir(path.join(root, "etc"));
  await fsp.writeFile(path.join(root, "etc", "update-key.pub"), publicPem);
  return { root, env };
}

test("stage downloads, verifies and records a newer signed release", async () => {
  const { root, env } = await host();
  const lines = [];
  await stage({ env, fetchImpl: await fakeRelease("0.104.6"), log: (l) => lines.push(l) });
  const staged = JSON.parse(await fsp.readFile(path.join(root, "state", "update", "staged.json"), "utf8"));
  assert.equal(staged.version, "0.104.6");
  assert.match(staged.treeSha256, /^[a-f0-9]{64}$/);
  assert.match(lines.join("\n"), /staged 0\.104\.6/);
  // Nothing in the install directory changed.
  assert.equal(JSON.parse(await fsp.readFile(path.join(root, "opt", "lib", "server-version.json"), "utf8")).version, "0.104.5");
});

test("fetch retries rate limits and network errors, but not a missing release", async () => {
  const sleep = async () => {};
  let calls = 0;
  const flaky = async () => (++calls < 3 ? new Response("limit", { status: 403 }) : new Response("ok"));
  assert.equal((await fetchWithRetry(flaky, "https://x", { timeoutMs: 1000 }, { sleep })).status, 200);
  assert.equal(calls, 3);
  calls = 0;
  const down = async () => {
    calls += 1;
    throw new TypeError("fetch failed");
  };
  await assert.rejects(() => fetchWithRetry(down, "https://x", { timeoutMs: 1000 }, { sleep, label: "t" }), (e) => e.transient && e.message === "t_network");
  assert.equal(calls, 3);
  calls = 0;
  const missing = async () => (calls++, new Response("no", { status: 404 }));
  assert.equal((await fetchWithRetry(missing, "https://x", { timeoutMs: 1000 }, { sleep })).status, 404);
  assert.equal(calls, 1);
});

test("stage only fails the unit after repeated transient failures and resets on success", async () => {
  const { root, env } = await host();
  const limited = async () => new Response("limit", { status: 403 });
  const sleep = async () => {};
  const counter = path.join(root, "state", "update", "stage-failures.json");
  const lines = [];
  for (let run = 1; run < FAILURES_BEFORE_ALERT; run += 1) {
    await stage({ env, fetchImpl: limited, sleep, log: (l) => lines.push(l) });
  }
  assert.match(lines.join("\n"), /transient failure 2\/3/);
  await assert.rejects(() => stage({ env, fetchImpl: limited, sleep, log: () => {} }), /release_list_http_403/);
  await stage({ env, fetchImpl: await fakeRelease("0.104.6"), sleep, log: () => {} });
  await assert.rejects(() => fsp.stat(counter));
  // A bad signature is not transient: it fails at once.
  const bad = await host();
  const wrongKey = await fakeRelease("0.104.6", { wrongKey: true });
  await assert.rejects(() => stage({ env: bad.env, fetchImpl: wrongKey, sleep, log: () => {} }), /signature_invalid/);
});

test("stage refuses a bad signature, a tampered tarball and an archive with links", async () => {
  for (const [options, code] of [
    [{ wrongKey: true }, /signature_invalid/],
    [{ tamper: true }, /tarball_(digest|size)_mismatch|gzip|tar/],
    [{ linkInside: true }, /archive_entry_type/],
  ]) {
    const { root, env } = await host();
    const fetchImpl = await fakeRelease("0.104.6", options);
    await assert.rejects(() => stage({ env, fetchImpl, log: () => {} }), code);
    await assert.rejects(() => fsp.stat(path.join(root, "state", "update", "staged.json")));
  }
});

test("stage skips without a trust key and when auto is off", async () => {
  const { root, env } = await host();
  await fsp.rm(path.join(root, "etc", "update-key.pub"));
  const lines = [];
  await stage({ env, fetchImpl: await fakeRelease("0.104.6"), log: (l) => lines.push(l) });
  assert.match(lines[0], /no_trust_key/);
  await fsp.writeFile(path.join(root, "etc", "update-key.pub"), publicPem);
  await fsp.writeFile(path.join(root, "etc", "update.conf"), "auto=off\n");
  await stage({ env, fetchImpl: await fakeRelease("0.104.6"), log: (l) => lines.push(l) });
  assert.match(lines[1], /auto_off/);
});

async function stagedHost() {
  const h = await host();
  await stage({ env: h.env, fetchImpl: await fakeRelease("0.104.6"), log: () => {} });
  return h;
}

function fakeSystem(h, { becomesHealthy }) {
  const calls = [];
  let restarted = null;
  const statusFile = path.join(h.root, "state", "status.json");
  const writeStatus = (over) =>
    fsp.writeFile(statusFile, JSON.stringify({ state: "online", updatedAt: new Date().toISOString(), safeToRestart: true, activeRuns: 0, idleSince: new Date(Date.now() - 600_000).toISOString(), activityGeneration: 4, ...over }));
  return {
    calls,
    writeStatus,
    systemctl: (p, ...args) => {
      calls.push(args[0]);
      if (args[0] === "restart") restarted = Date.now();
      return { status: 0 };
    },
    sleep: async () => {
      if (restarted && becomesHealthy) {
        const version = JSON.parse(await fsp.readFile(path.join(h.root, "opt", "lib", "server-version.json"), "utf8")).version;
        await writeStatus({ appVersion: version, idleSince: null });
      }
    },
  };
}

test("install swaps lib, restarts and confirms the new version is online", async () => {
  const h = await stagedHost();
  const sys = fakeSystem(h, { becomesHealthy: true });
  await sys.writeStatus({});
  const lines = [];
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, sleep: sys.sleep });
  assert.match(lines.join("\n"), /installed 0\.104\.6/);
  assert.equal(JSON.parse(await fsp.readFile(path.join(h.root, "opt", "lib", "server-version.json"), "utf8")).version, "0.104.6");
  assert.equal((await fsp.stat(path.join(h.root, "opt", "lib"))).mode & 0o777, 0o755);
  assert.ok(sys.calls.includes("restart"));
  await assert.rejects(() => fsp.stat(path.join(h.root, "state", "update", "staged.json")));
});

test("install rolls back when the new version never comes online", async () => {
  const h = await stagedHost();
  const sys = fakeSystem(h, { becomesHealthy: false });
  await sys.writeStatus({});
  let clock = Date.now();
  const lines = [];
  const previousExitCode = process.exitCode;
  await install({
    env: h.env,
    log: (l) => lines.push(l),
    systemctl: sys.systemctl,
    now: () => (clock += 20_000),
    sleep: async () => {},
  });
  process.exitCode = previousExitCode;
  assert.match(lines.join("\n"), /rolled back/);
  assert.equal(JSON.parse(await fsp.readFile(path.join(h.root, "opt", "lib", "server-version.json"), "utf8")).version, "0.104.5");
  assert.equal(sys.calls.filter((c) => c === "restart").length, 2);
  const rejected = JSON.parse(await fsp.readFile(path.join(h.root, "state", "update", "rejected.json"), "utf8"));
  assert.equal(rejected.version, "0.104.6");
});

test("install reports a release that waited too long once, and stays quiet before that", async () => {
  const h = await stagedHost();
  const sys = fakeSystem(h, { becomesHealthy: true });
  await sys.writeStatus({ activeRuns: 1, safeToRestart: false });
  const previousExitCode = process.exitCode;
  const stagedFile = path.join(h.root, "state", "update", "staged.json");
  const staged = JSON.parse(await fsp.readFile(stagedFile, "utf8"));
  const lines = [];
  process.exitCode = 0;
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, now: () => Date.parse(staged.stagedAt) + 60_000 });
  assert.equal(process.exitCode, 0);
  const late = () => Date.parse(staged.stagedAt) + STUCK_AFTER_MS + 1000;
  // The status must look fresh at the later clock for the busy branch to be the one reached.
  await sys.writeStatus({ activeRuns: 1, safeToRestart: false, updatedAt: new Date(late()).toISOString() });
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, now: late });
  assert.equal(process.exitCode, 1);
  assert.match(lines.join("\n"), /stuck/);
  process.exitCode = 0;
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, now: late });
  assert.equal(process.exitCode, 0);
  process.exitCode = previousExitCode;
});

test("install does nothing while a run is active or activity changed", async () => {
  const h = await stagedHost();
  const sys = fakeSystem(h, { becomesHealthy: true });
  await sys.writeStatus({ activeRuns: 1, safeToRestart: false });
  const lines = [];
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, sleep: sys.sleep });
  assert.match(lines[0], /busy/);
  assert.ok(!sys.calls.includes("restart"));
  assert.equal(JSON.parse(await fsp.readFile(path.join(h.root, "opt", "lib", "server-version.json"), "utf8")).version, "0.104.5");
});

test("install discards a staged tree that changed after verification", async () => {
  const h = await stagedHost();
  await fsp.writeFile(path.join(h.root, "state", "update", "lib", "mycellios-server.mjs"), "evil();\n");
  const sys = fakeSystem(h, { becomesHealthy: true });
  await sys.writeStatus({});
  const lines = [];
  await install({ env: h.env, log: (l) => lines.push(l), systemctl: sys.systemctl, sleep: sys.sleep });
  assert.match(lines.join("\n"), /staged_tree_changed/);
  assert.ok(!sys.calls.includes("restart"));
  assert.equal(JSON.parse(await fsp.readFile(path.join(h.root, "opt", "lib", "server-version.json"), "utf8")).version, "0.104.5");
});
