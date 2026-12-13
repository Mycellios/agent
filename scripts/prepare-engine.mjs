import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeSourceProvenance, NATIVE_BUILD_PROVENANCE_FILE } from "./engine-provenance.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

export function verifySnapshot(engine, agent, pin, release = false) {
  // Compare both the mode and object ID, including complete directory trees.
  const entry = (cwd, name) => git(cwd, "ls-tree", "HEAD", "--", name).split("\t")[0];
  const verify = (path, target) => {
    const expected = entry(engine, path);
    if (!expected || entry(agent, target) !== expected) throw Error("Engine snapshot mismatch: " + path);
    if (git(agent, "status", "--porcelain", "--untracked-files=all", "--", target))
      throw Error("Uncommitted files in Engine input: " + target);
  };
  for (const path of pin.paths) verify(path, pin.renamed[path] ?? path);
  // Feature branches normally differ from the last release. Only a release
  // mirror must match the entire published application.
  if (release) verify("src/agent", "src/agent");
}

function prepare(args) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const pin = JSON.parse(readFileSync(join(root, "engine-inputs.json"), "utf8"));
  const release = args[0] === "--release";
  if (release) args.shift();
  if (args.length > 1 || args[0]?.startsWith("-"))
    throw Error("Usage: node scripts/prepare-engine.mjs [--release] [local-engine-repository]");
  const source = args[0] ? resolve(args[0]) : "https://github.com/Mycellios/mycellios.git";
  if (!/^[a-f0-9]{40}$/.test(pin.engine)) throw Error("Expected an immutable Engine revision");
  const scratch = mkdtempSync(join(tmpdir(), "mycellios-engine-"));
  try {
    git(scratch, "init", "--quiet");
    git(scratch, "config", "core.autocrlf", "false");
    // Engine provenance excludes the app. Its tree ID is enough to compare a release.
    git(scratch, "sparse-checkout", "set", "--no-cone", "/*", "!/src/agent/");
    const filter = args[0] ? [] : ["--filter=blob:none"];
    git(scratch, "fetch", "--quiet", "--no-tags", "--depth=1", ...filter, source, pin.engine);
    git(scratch, "checkout", "--quiet", "--detach", pin.engine);
    verifySnapshot(scratch, root, pin, release);
    const document = buildNativeSourceProvenance(scratch);
    if (document.sourceId !== pin.sourceId) throw Error("Engine source identity mismatch");
    writeFileSync(join(root, NATIVE_BUILD_PROVENANCE_FILE), JSON.stringify(document));
    if (release) console.log("Verified release tree", git(root, "rev-parse", "HEAD:src/agent"));
    console.log("Verified Engine", pin.engine, document.sourceId);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepare(process.argv.slice(2));
