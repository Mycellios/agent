import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareInputs } from "./engine-files.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();

export function verifySnapshot(engine, agent, pin, release = false) {
  // Licensing and attribution ship in both repositories, even before setup.
  const entry = (cwd, name) => git(cwd, "ls-tree", "HEAD", "--", name).split("\t")[0];
  const clean = name => {
    if (git(agent, "status", "--porcelain", "--untracked-files=all", "--", name))
      throw Error("Uncommitted files in release input: " + name);
  };
  for (const path of ["LICENSE", "THIRD_PARTY.md"]) {
    const expected = entry(engine, path);
    if (!expected || entry(agent, path) !== expected) throw Error("Engine snapshot mismatch: " + path);
    clean(path);
  }
  if (git(engine, "rev-parse", "HEAD") !== pin.engine) throw Error("Expected the exact Engine commit");
  if (!release) return;
  clean("src/agent");
  const releaseFile = "config/agent-release.json";
  const legacy = !entry(engine, releaseFile);
  const expected = legacy ? { tree: git(engine, "rev-parse", "HEAD:src/agent") }
    : JSON.parse(git(engine, "show", "HEAD:" + releaseFile));
  if (git(agent, "rev-parse", "HEAD:src/agent") !== expected.tree)
    throw Error("Engine snapshot mismatch: src/agent");
  if (!legacy) {
    const desktop = JSON.parse(git(agent, "show", "HEAD:src/agent/apps/desktop/package.json"));
    const lock = JSON.parse(git(agent, "show", "HEAD:src/agent/package-lock.json"));
    if (!/^\d+\.\d+\.\d+$/.test(expected.version) || expected.version !== desktop.version ||
        expected.version !== lock.packages["apps/desktop"].version)
      throw Error("Desktop and lockfile must match the sealed release version");
  }
}

async function prepare(args) {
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
    const module = await import(pathToFileURL(join(scratch, "scripts/native-build-provenance.mjs")).href);
    const document = module.buildNativeSourceProvenance(scratch);
    if (document.sourceId !== pin.sourceId) throw Error("Engine source identity mismatch");
    const count = prepareInputs(scratch, root, pin);
    const receipt = join(root, "mycellios-native-build-provenance.json");
    const next = receipt + "." + process.pid + ".tmp";
    writeFileSync(next, JSON.stringify(document), { flag: "wx" });
    renameSync(next, receipt);
    console.log("Prepared", count, "verified Engine files outside Agent Git");
    if (release) console.log("Verified release tree", git(root, "rev-parse", "HEAD:src/agent"));
    console.log("Verified Engine", pin.engine, document.sourceId);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepare(process.argv.slice(2));
