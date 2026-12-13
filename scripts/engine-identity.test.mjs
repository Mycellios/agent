import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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

test("only a release mirror needs identical app code, and shared inputs always include modes", t => {
  const root = mkdtempSync(join(tmpdir(), "engine-snapshot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args]);
  const save = cwd => git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit", "-qm", "snapshot", "--no-gpg-sign");
  const pin = { paths: ["build.sh"], renamed: { "build.sh": "snapshot.sh" } };
  const engine = join(root, "engine");
  const agent = join(root, "agent");
  for (const repo of [engine, agent]) {
    mkdirSync(join(repo, "src/agent"), { recursive: true });
    git(repo, "init", "-q");
    git(repo, "config", "core.autocrlf", "false");
    git(repo, "config", "core.filemode", "false");
    writeFileSync(join(repo, "src/agent/app.js"), "v1\n");
    writeFileSync(join(repo, repo === engine ? "build.sh" : "snapshot.sh"), "#!/bin/sh\n");
    git(repo, "add", ".");
    save(repo);
  }
  verifySnapshot(engine, agent, pin, true);
  writeFileSync(join(agent, "src/agent/extra.js"), "v2\n");
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /Uncommitted/);
  git(agent, "add", ".");
  save(agent);
  verifySnapshot(engine, agent, pin);
  assert.throws(() => verifySnapshot(engine, agent, pin, true), /snapshot mismatch: src\/agent/);
  git(agent, "update-index", "--chmod=+x", "snapshot.sh");
  save(agent);
  assert.throws(() => verifySnapshot(engine, agent, pin), /snapshot mismatch: build.sh/);
});
