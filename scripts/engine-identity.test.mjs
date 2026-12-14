import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareInputs } from "./engine-files.mjs";
import { verifySnapshot } from "./prepare-engine.mjs";
import { buildNativeSourceProvenance, NATIVE_BUILD_PROVENANCE_FILE } from "./native-build-provenance.mjs";

test("web binds the approved Engine and rejects missing, stale or altered evidence", t => {
  const root = mkdtempSync(join(tmpdir(), "engine-pin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pin = JSON.parse(readFileSync("engine-inputs.json", "utf8"));
  const save = (name, data) => writeFileSync(join(root, name), JSON.stringify(data));
  const load = () => buildNativeSourceProvenance(root);
  save("engine-inputs.json", pin);
  assert.throws(load, /ENOENT/);
  const manifest = buildNativeSourceProvenance(".");
  save(NATIVE_BUILD_PROVENANCE_FILE, manifest);
  assert.equal(load().sourceId, pin.sourceId);
  save("engine-inputs.json", { ...pin, sourceId: "sha256:" + "0".repeat(64) });
  assert.throws(load, /Unexpected Engine/);
  save("engine-inputs.json", pin);
  manifest.files[0].bytes++;
  save(NATIVE_BUILD_PROVENANCE_FILE, manifest);
  assert.throws(load, /sourceId/);
});

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
function save(cwd) {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "snapshot", "--no-gpg-sign");
  return git(cwd, "rev-parse", "HEAD");
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "engine-snapshot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = join(root, "engine");
  const agent = join(root, "agent");
  for (const repo of [engine, agent]) {
    mkdirSync(join(repo, "src/agent/apps/desktop"), { recursive: true });
    git(repo, "init", "-q");
    git(repo, "config", "core.autocrlf", "false");
    git(repo, "config", "core.filemode", "false");
    writeFileSync(join(repo, "LICENSE"), "license\n");
    writeFileSync(join(repo, "THIRD_PARTY.md"), "attribution\n");
    writeFileSync(join(repo, "src/agent/app.js"), "v1\n");
    writeFileSync(join(repo, "src/agent/apps/desktop/package.json"), '{"version":"1.0.0"}\n');
    writeFileSync(join(repo, "src/agent/package-lock.json"), '{"packages":{"apps/desktop":{"version":"1.0.0"}}}\n');
  }
  mkdirSync(join(engine, "src/contracts"));
  writeFileSync(join(engine, "src/contracts/api.ts"), "contract\n");
  writeFileSync(join(engine, "workflow.yml"), "pinned workflow\n");
  writeFileSync(join(agent, ".gitignore"), "/src/contracts/\n/scripts/engine-inputs/\n");
  const pin = { engine: save(engine), paths: ["LICENSE", "THIRD_PARTY.md", "src/contracts", "workflow.yml"],
    renamed: { "workflow.yml": "scripts/engine-inputs/workflow.yml" } };
  save(agent);
  return { root, engine, agent, pin };
}

test("legacy releases compare the complete tree and both repositories retain attribution", t => {
  const { agent, engine, pin } = fixture(t);
  verifySnapshot(engine, agent, pin, true);
  writeFileSync(join(agent, "src/agent/extra.js"), "v2\n");
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /Uncommitted/);
  save(agent);
  verifySnapshot(engine, agent, pin);
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /snapshot mismatch: src\/agent/);
  git(agent, "update-index", "--chmod=+x", "LICENSE");
  save(agent);
  assert.throws(() => verifySnapshot(engine, agent, pin), /snapshot mismatch: LICENSE/);
});

test("split releases require the sealed application tree and exact Desktop version", t => {
  const { agent, engine, pin } = fixture(t);
  const tree = git(agent, "rev-parse", "HEAD:src/agent");
  git(engine, "rm", "-qr", "src/agent");
  mkdirSync(join(engine, "config"));
  const seal = (version, hash = tree) => {
    writeFileSync(join(engine, "config/agent-release.json"), JSON.stringify({ version, tree: hash }));
    pin.engine = save(engine);
  };
  seal("1.0.0");
  verifySnapshot(engine, agent, pin, true);
  assert.throws(() => verifySnapshot(engine, agent, { ...pin, engine: "0".repeat(40) }, true), /exact Engine/);
  seal("2.0.0");
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /sealed release version/);
  seal("1.0.0", "a".repeat(40));
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /snapshot mismatch/);
});

test("preparation refreshes only unchanged generated files and leaves Agent Git clean", t => {
  const { engine, agent, pin } = fixture(t);
  const prepare = () => prepareInputs(engine, agent, pin);
  const contract = join(agent, "src/contracts/api.ts");
  assert.equal(prepare(), 2);
  assert.equal(prepare(), 2);
  assert.equal(readFileSync(contract, "utf8"), "contract\n");
  assert.equal(readFileSync(join(agent, "scripts/engine-inputs/workflow.yml"), "utf8"), "pinned workflow\n");
  assert.equal(git(agent, "status", "--porcelain"), "");
  assert.equal(git(agent, "ls-files", "src/contracts", "scripts/engine-inputs"), "");
  writeFileSync(join(engine, "src/contracts/api.ts"), "updated\n");
  writeFileSync(join(engine, "workflow.yml"), "updated workflow\n");
  git(engine, "update-index", "--chmod=+x", "src/contracts/api.ts");
  pin.engine = save(engine);
  writeFileSync(contract, "my changes\n");
  assert.throws(prepare, /Preserve local/);
  assert.equal(readFileSync(contract, "utf8"), "my changes\n");
  assert.equal(readFileSync(join(agent, "scripts/engine-inputs/workflow.yml"), "utf8"), "pinned workflow\n");
  writeFileSync(contract, "contract\n");
  prepare();
  assert.equal(readFileSync(contract, "utf8"), "updated\n");
  if (process.platform !== "win32") assert.ok(statSync(contract).mode & 0o111);
  writeFileSync(join(agent, "src/contracts/foreign.ts"), "my code");
  assert.throws(prepare, /Unrecognized file/);
});

test("preparation refuses active workflows, paths outside the checkout and links", t => {
  const { root, engine, agent, pin } = fixture(t);
  const prepare = target => prepareInputs(engine, agent, { ...pin, renamed: { "workflow.yml": target } });
  for (const file of ["../elsewhere", ".github/workflows/active.yml", "src/agent/ignored", "scripts/../config"])
    assert.throws(() => prepare(file), /Invalid Engine/);
  if (process.platform !== "win32") {
    symlinkSync(root, join(agent, "src/contracts"));
    assert.throws(() => prepare("scripts/engine-inputs/workflow.yml"), /Unsafe Engine parent/);
    rmSync(join(agent, "src/contracts"));
    symlinkSync("workflow.yml", join(engine, "src/contracts/link"));
    pin.engine = save(engine);
    assert.throws(() => prepare("scripts/engine-inputs/workflow.yml"), /regular file/);
  }
});
