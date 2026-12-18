#!/usr/bin/env node
// Automatic updates for the Mycellios headless Linux server (specs/headless-server-auto-update/spec.md).
//
//   stage    runs as the service user: finds the newest signed release, downloads it, verifies the
//            signature, size and SHA-256, extracts it and records it as staged. Never touches the
//            running server.
//   install  runs as root: when the staged version is newer and the server has been idle long enough,
//            swaps `lib/`, restarts the service and rolls back if the new one does not come online.
//
// No dependencies beyond Node and tar. Output is content-free: versions, digests and outcome codes.
import { createHash, createPublicKey, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RELEASES_API = "https://api.github.com/repos/Mycellios/mycellios/releases?per_page=30";
export const DOWNLOAD_PREFIX = "https://github.com/Mycellios/mycellios/releases/download/";
export const MAX_TARBALL_BYTES = 200 * 1024 * 1024;
export const IDLE_GRACE_MS = 120_000;
export const STATUS_FRESH_MS = 60_000;
export const HEALTH_TIMEOUT_MS = 90_000;
/** Transient fetch failures are retried inside one run; a unit failure needs this many runs in a row. */
export const FETCH_ATTEMPTS = 3;
export const FETCH_RETRY_DELAYS_MS = [2_000, 10_000];
export const FAILURES_BEFORE_ALERT = 3;
/** A verified release that stays uninstalled this long is reported once as a failure of the unit. */
export const STUCK_AFTER_MS = 48 * 60 * 60 * 1000;

const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[a-f0-9]{64}$/;

export function isSemver(value) {
  return typeof value === "string" && SEMVER.test(value);
}

/** True only when `candidate` is strictly newer than `current`. Anything malformed is never newer. */
export function isNewer(candidate, current) {
  if (!isSemver(candidate)) return false;
  if (!isSemver(current)) return true;
  const a = candidate.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** Ed25519 signature check over the exact bytes of the release document. */
export function verifySignature(documentBytes, signatureBase64, publicKeyPem) {
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    const signature = Buffer.from(String(signatureBase64).trim(), "base64");
    if (signature.length !== 64) return false;
    return verify(null, documentBytes, key, signature);
  } catch {
    return false;
  }
}

/** Validates the signed document and returns it, or throws a content-free code. */
export function parseReleaseDocument(documentBytes) {
  let doc;
  try {
    doc = JSON.parse(Buffer.from(documentBytes).toString("utf8"));
  } catch {
    throw new Error("release_document_invalid");
  }
  const expectedName = isSemver(doc?.version) ? `mycellios-server-${doc.version}-linux-x64.tar.gz` : null;
  if (
    doc?.schema !== "mycellios-server-release/1" ||
    !expectedName ||
    doc.tarball?.name !== expectedName ||
    !SHA256.test(doc.tarball?.sha256 ?? "") ||
    !Number.isSafeInteger(doc.tarball?.bytes) ||
    doc.tarball.bytes < 1 ||
    doc.tarball.bytes > MAX_TARBALL_BYTES
  ) {
    throw new Error("release_document_invalid");
  }
  return doc;
}

export async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyTarball(file, doc) {
  const stat = await fsp.stat(file);
  if (!stat.isFile() || stat.size !== doc.tarball.bytes) throw new Error("tarball_size_mismatch");
  if ((await sha256File(file)) !== doc.tarball.sha256) throw new Error("tarball_digest_mismatch");
}

/**
 * Accepts only regular files and directories under bin/, lib/ and systemd/. Rejects absolute paths,
 * parent segments, links, devices and anything else, as `tar -tv` lists them.
 */
export function checkArchiveListing(listing) {
  const lines = listing.split("\n").filter(Boolean);
  if (lines.length === 0) throw new Error("archive_empty");
  for (const line of lines) {
    const match = /^([-dlhcbps])\S{9}\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+)$/.exec(line);
    if (!match) throw new Error("archive_entry_unreadable");
    const [, type, rawName] = match;
    if (type !== "-" && type !== "d") throw new Error("archive_entry_type");
    const name = rawName.replace(/^\.\//, "");
    const segments = name.split("/").filter(Boolean);
    if (type === "d" && segments.length === 0) continue; // the archive root, "./"
    if (name.startsWith("/") || segments.includes("..") || !["bin", "lib", "systemd"].includes(segments[0])) {
      throw new Error("archive_entry_path");
    }
  }
}

export function parseConfig(text) {
  const config = { auto: true, pin: null };
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split("=");
    const value = rest.join("=").trim();
    if (key.trim() === "auto") config.auto = !["off", "false", "0", "no"].includes(value.toLowerCase());
    if (key.trim() === "pin") config.pin = isSemver(value) ? value : null;
  }
  return config;
}

/** Which release the stage step should fetch, if any. */
export function chooseStageTarget({ config, installed, staged, releases, rejected = null }) {
  if (!config.auto) return { action: "skip", reason: "auto_off" };
  const candidates = releases.filter((release) => (config.pin ? release.version === config.pin : true));
  const newest = candidates.reduce((best, release) => (!best || isNewer(release.version, best.version) ? release : best), null);
  if (!newest) return { action: "skip", reason: config.pin ? "pin_not_published" : "no_release" };
  if (!isNewer(newest.version, installed)) return { action: "skip", reason: "up_to_date" };
  if (staged && staged.version === newest.version) return { action: "skip", reason: "already_staged" };
  // A release that failed its health gate here is not retried every hour; a newer one is.
  if (rejected && rejected.version === newest.version) return { action: "skip", reason: "rejected_version" };
  return { action: "stage", release: newest };
}

/** Whether the install step may restart the service now. Every branch answers with a reason code. */
export function decideInstall({ staged, installed, status, serviceActive, now, graceMs = IDLE_GRACE_MS, config }) {
  if (!config.auto) return { action: "wait", reason: "auto_off" };
  if (!staged) return { action: "wait", reason: "nothing_staged" };
  if (!isNewer(staged.version, installed)) return { action: "wait", reason: "staged_not_newer" };
  if (config.pin && staged.version !== config.pin) return { action: "wait", reason: "pin_mismatch" };
  // A stopped or failing service has nothing to protect: install straight away.
  if (!serviceActive) return { action: "install", reason: "service_not_running" };
  const updatedAt = Date.parse(status?.updatedAt ?? "");
  if (!Number.isFinite(updatedAt) || now - updatedAt > STATUS_FRESH_MS) return { action: "wait", reason: "status_stale" };
  if (status.safeToRestart !== true || status.activeRuns !== 0) return { action: "wait", reason: "busy" };
  const idleSince = Date.parse(status.idleSince ?? "");
  if (!Number.isFinite(idleSince) || now - idleSince < graceMs) return { action: "wait", reason: "idle_grace" };
  return { action: "install", reason: "idle" };
}

/** Deterministic digest of a directory tree: relative paths and file contents, sorted. */
export async function hashTree(root) {
  const hash = createHash("sha256");
  const walk = async (dir) => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        hash.update(`d:${rel}\n`);
        await walk(full);
      } else if (entry.isFile()) {
        hash.update(`f:${rel}:${await sha256File(full)}\n`);
      } else {
        throw new Error("tree_entry_type");
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}

/** Gives a root-owned copy the modes a service user needs: readable everywhere, executable where it was. */
export async function normalizeModes(root) {
  const walk = async (dir) => {
    await fsp.chmod(dir, 0o755);
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) await fsp.chmod(full, (await fsp.stat(full)).mode & 0o100 ? 0o755 : 0o644);
    }
  };
  await walk(root);
}

/** Replaces `lib/` atomically, keeping the old one as `lib.previous`. */
export async function swapLib(installDir, stagedLib) {
  const lib = path.join(installDir, "lib");
  const previous = path.join(installDir, "lib.previous");
  await fsp.rm(previous, { recursive: true, force: true });
  await fsp.rename(lib, previous);
  try {
    await fsp.rename(stagedLib, lib);
  } catch (error) {
    await fsp.rename(previous, lib);
    throw error;
  }
}

export async function rollbackLib(installDir) {
  const lib = path.join(installDir, "lib");
  const failed = path.join(installDir, "lib.failed");
  await fsp.rm(failed, { recursive: true, force: true });
  await fsp.rename(lib, failed);
  await fsp.rename(path.join(installDir, "lib.previous"), lib);
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

function paths(env = process.env) {
  const installDir = env.MYCELLIOS_SERVER_INSTALL_DIR || "/opt/mycellios-server";
  const stateDir = env.MYCELLIOS_SERVER_STATE_DIR || "/var/lib/mycellios-server";
  const confDir = env.MYCELLIOS_SERVER_CONF_DIR || "/etc/mycellios-server";
  return {
    installDir,
    stateDir,
    stagingDir: path.join(stateDir, "update"),
    keyFile: path.join(confDir, "update-key.pub"),
    configFile: path.join(confDir, "update.conf"),
    unit: env.MYCELLIOS_SERVER_UNIT || "mycellios-server.service",
  };
}

async function installedVersion(p) {
  const file = await readJson(path.join(p.installDir, "lib", "server-version.json"));
  return isSemver(file?.version) ? file.version : null;
}

class TransientError extends Error {
  transient = true;
}

const TRANSIENT_STATUSES = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

/** Network errors and rate-limit or server statuses are retried; anything else is final. */
export async function fetchWithRetry(fetchImpl, url, options, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), label = "fetch" } = {}) {
  let last;
  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(FETCH_RETRY_DELAYS_MS[attempt - 1] ?? 10_000);
    try {
      const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(options.timeoutMs) });
      if (response.ok || !TRANSIENT_STATUSES.has(response.status)) return response;
      last = new TransientError(`${label}_http_${response.status}`);
    } catch {
      last = new TransientError(`${label}_network`);
    }
  }
  throw last;
}

async function listReleases(fetchImpl, sleep) {
  const response = await fetchWithRetry(
    fetchImpl,
    RELEASES_API,
    { headers: { accept: "application/vnd.github+json", "user-agent": "mycellios-server-updater" }, timeoutMs: 20_000 },
    { sleep, label: "release_list" },
  );
  if (!response.ok) throw new Error(`release_list_http_${response.status}`);
  const releases = await response.json();
  const found = [];
  for (const release of Array.isArray(releases) ? releases : []) {
    const match = /^server-v(\d+\.\d+\.\d+)$/.exec(release?.tag_name ?? "");
    if (!match || release.draft || release.prerelease) continue;
    found.push({ version: match[1], tag: release.tag_name, assets: release.assets ?? [] });
  }
  return found;
}

function assetUrl(release, name) {
  const asset = release.assets.find((candidate) => candidate?.name === name);
  const url = asset?.browser_download_url;
  if (typeof url !== "string" || !url.startsWith(`${DOWNLOAD_PREFIX}${release.tag}/`)) throw new Error("asset_url_rejected");
  return url;
}

async function download(fetchImpl, url, limit, sleep) {
  const response = await fetchWithRetry(fetchImpl, url, { timeoutMs: 300_000, redirect: "follow" }, { sleep, label: "download" });
  if (!response.ok) throw new Error(`download_http_${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error("download_too_large");
  return bytes;
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${path.basename(command)}_failed`);
  return result.stdout;
}

/**
 * One stage run. A transient failure (network, rate limit) is only a unit failure after
 * FAILURES_BEFORE_ALERT runs in a row; a bad signature or package fails at once.
 */
export async function stage(options = {}) {
  const log = options.log ?? console.log;
  const env = options.env ?? process.env;
  const counter = path.join(paths(env).stagingDir, "stage-failures.json");
  try {
    await stageOnce(options);
    await fsp.rm(counter, { force: true });
  } catch (error) {
    if (!error?.transient) throw error;
    const count = ((await readJson(counter))?.count ?? 0) + 1;
    await fsp.mkdir(path.dirname(counter), { recursive: true, mode: 0o700 });
    await fsp.writeFile(counter, `${JSON.stringify({ count, error: error.message })}\n`, { mode: 0o600 });
    if (count >= FAILURES_BEFORE_ALERT) throw error;
    log(`update-stage: transient failure ${count}/${FAILURES_BEFORE_ALERT} (${error.message}), will retry next run`);
  }
}

async function stageOnce({ env = process.env, fetchImpl = fetch, log = console.log, sleep } = {}) {
  const p = paths(env);
  const config = parseConfig(await fsp.readFile(p.configFile, "utf8").catch(() => ""));
  const publicKey = await fsp.readFile(p.keyFile, "utf8").catch(() => null);
  if (!publicKey) return log("update-stage: skipped (no_trust_key)");
  const installed = await installedVersion(p);
  const staged = await readJson(path.join(p.stagingDir, "staged.json"));
  const rejected = await readJson(path.join(p.stagingDir, "rejected.json"));
  const decision = chooseStageTarget({ config, installed, staged, rejected, releases: await listReleases(fetchImpl, sleep) });
  if (decision.action === "skip") return log(`update-stage: skipped (${decision.reason})`);

  const release = decision.release;
  const workDir = path.join(p.stagingDir, `work-${release.version}`);
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true, mode: 0o700 });
  const documentBytes = await download(fetchImpl, assetUrl(release, "server-release.json"), 64 * 1024, sleep);
  const signature = (await download(fetchImpl, assetUrl(release, "server-release.json.sig"), 4 * 1024, sleep)).toString("utf8");
  if (!verifySignature(documentBytes, signature, publicKey)) throw new Error("signature_invalid");
  const doc = parseReleaseDocument(documentBytes);
  if (doc.version !== release.version) throw new Error("release_version_mismatch");
  if (!isNewer(doc.version, installed)) throw new Error("release_not_newer");

  const tarball = path.join(workDir, doc.tarball.name);
  await fsp.writeFile(tarball, await download(fetchImpl, assetUrl(release, doc.tarball.name), doc.tarball.bytes, sleep), { mode: 0o600 });
  await verifyTarball(tarball, doc);
  checkArchiveListing(run("tar", ["--list", "--verbose", "--gzip", "--file", tarball]));
  const extracted = path.join(workDir, "tree");
  await fsp.mkdir(extracted, { mode: 0o700 });
  run("tar", ["--extract", "--gzip", "--no-same-owner", "--no-same-permissions", "--file", tarball, "--directory", extracted]);

  const builtVersion = await readJson(path.join(extracted, "lib", "server-version.json"));
  if (builtVersion?.version !== doc.version) throw new Error("package_version_mismatch");
  const node = path.join(p.installDir, "node", "bin", "node");
  run(fs.existsSync(node) ? node : process.execPath, ["--check", path.join(extracted, "lib", "mycellios-server.mjs")]);

  const target = path.join(p.stagingDir, "lib");
  await fsp.rm(target, { recursive: true, force: true });
  await fsp.rename(path.join(extracted, "lib"), target);
  await fsp.writeFile(
    path.join(p.stagingDir, "staged.json"),
    `${JSON.stringify({ version: doc.version, revision: doc.revision ?? null, sha256: doc.tarball.sha256, treeSha256: await hashTree(target), stagedAt: new Date().toISOString() })}\n`,
    { mode: 0o600 },
  );
  await fsp.rm(workDir, { recursive: true, force: true });
  log(`update-stage: staged ${doc.version} (${doc.tarball.sha256.slice(0, 12)})`);
}

function defaultSystemctl(p, ...args) {
  return spawnSync("systemctl", args.concat(p.unit), { encoding: "utf8" });
}

const STUCK_REASONS = new Set(["busy", "idle_grace", "status_stale"]);

/** Fails the unit once per staged version when an installable release has waited too long. */
async function reportIfStuck({ p, staged, decision, now, log }) {
  if (!staged || !STUCK_REASONS.has(decision.reason)) return;
  const stagedAt = Date.parse(staged.stagedAt ?? "");
  if (!Number.isFinite(stagedAt) || now - stagedAt < STUCK_AFTER_MS) return;
  const marker = path.join(p.stagingDir, "stuck-reported.json");
  if ((await readJson(marker))?.version === staged.version) return;
  await fsp.writeFile(marker, `${JSON.stringify({ version: staged.version, at: new Date(now).toISOString() })}\n`, { mode: 0o600 });
  log(`update-install: stuck (${staged.version} staged since ${staged.stagedAt}, ${decision.reason})`);
  process.exitCode = 1;
}

export async function install({
  env = process.env,
  log = console.log,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  systemctl = defaultSystemctl,
} = {}) {
  const p = paths(env);
  const config = parseConfig(await fsp.readFile(p.configFile, "utf8").catch(() => ""));
  const staged = await readJson(path.join(p.stagingDir, "staged.json"));
  const installed = await installedVersion(p);
  const readStatus = () => readJson(path.join(p.stateDir, "status.json"));
  const serviceActive = () => systemctl(p, "is-active", "--quiet").status === 0;

  const first = await readStatus();
  const decision = decideInstall({ staged, installed, status: first, serviceActive: serviceActive(), now: now(), config });
  if (decision.action === "wait") {
    log(`update-install: waiting (${decision.reason})`);
    return reportIfStuck({ p, staged, decision, now: now(), log });
  }

  // Recheck right before the stop: any run that started since the first read changes the generation.
  const second = await readStatus();
  if (decision.reason === "idle" && second?.activityGeneration !== first?.activityGeneration) {
    return log("update-install: waiting (activity_changed)");
  }
  const stagedLib = path.join(p.stagingDir, "lib");
  if (!fs.existsSync(path.join(stagedLib, "server-version.json"))) return log("update-install: waiting (staged_tree_missing)");

  // The staging area belongs to the service user: prove the tree is still the verified one before
  // root copies it, then copy onto the install filesystem so the swap is a rename.
  if ((await hashTree(stagedLib).catch(() => null)) !== staged.treeSha256) {
    await fsp.rm(path.join(p.stagingDir, "staged.json"), { force: true });
    return log("update-install: discarded (staged_tree_changed)");
  }
  log(`update-install: installing ${staged.version} over ${installed ?? "unknown"}`);
  const incoming = path.join(p.installDir, "lib.new");
  await fsp.rm(incoming, { recursive: true, force: true });
  await fsp.cp(stagedLib, incoming, { recursive: true });
  await normalizeModes(incoming);
  await swapLib(p.installDir, incoming);
  const startedAt = now();
  systemctl(p, "restart");
  let healthy = false;
  while (now() - startedAt < HEALTH_TIMEOUT_MS) {
    await sleep(3_000);
    const status = await readStatus();
    if (
      status?.state === "online" &&
      status.appVersion === staged.version &&
      Date.parse(status.updatedAt ?? "") >= startedAt
    ) {
      healthy = true;
      break;
    }
  }
  if (healthy) {
    await fsp.rm(path.join(p.stagingDir, "staged.json"), { force: true });
    return log(`update-install: installed ${staged.version}`);
  }
  await rollbackLib(p.installDir);
  systemctl(p, "restart");
  await fsp.rm(path.join(p.stagingDir, "staged.json"), { force: true });
  await fsp.writeFile(
    path.join(p.stagingDir, "rejected.json"),
    `${JSON.stringify({ version: staged.version, reason: "health_gate_failed", at: new Date(now()).toISOString() })}\n`,
    { mode: 0o600 },
  );
  log(`update-install: rolled back (health_gate_failed) ${staged.version}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  const task = command === "stage" ? stage() : command === "install" ? install() : null;
  if (!task) {
    console.error("usage: mycellios-server-update.mjs stage|install");
    process.exit(2);
  }
  task.catch((error) => {
    console.error(`update-${command}: failed (${error instanceof Error ? error.message : "unknown"})`);
    process.exit(1);
  });
}
