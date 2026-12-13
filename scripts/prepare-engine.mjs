import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeSourceProvenance, NATIVE_BUILD_PROVENANCE_FILE } from "./engine-provenance.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const pin = JSON.parse(readFileSync(join(root, "engine-inputs.json"), "utf8"));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const source = process.argv[2] ? resolve(process.argv[2]) : "https://github.com/Mycellios/mycellios.git";
if (!/^[a-f0-9]{40}$/.test(pin.engine)) throw Error("Expected an immutable Engine revision");
const scratch = mkdtempSync(join(tmpdir(), "mycellios-engine-"));
try {
  git(scratch, "init", "--quiet");
  git(scratch, "config", "core.autocrlf", "false");
  // Engine provenance deliberately excludes the Agent application. Do not
  // download a second copy of the app to build this one.
  git(scratch, "sparse-checkout", "set", "--no-cone", "/*", "!/src/agent/");
  const filter = process.argv[2] ? [] : ["--filter=blob:none"];
  git(scratch, "fetch", "--quiet", "--no-tags", "--depth=1", ...filter, source, pin.engine);
  git(scratch, "checkout", "--quiet", "--detach", pin.engine);
  for (const path of pin.paths) {
    const target = pin.renamed[path] ?? path;
    const expected = git(scratch, "rev-parse", "HEAD:" + path);
    if (git(root, "rev-parse", "HEAD:" + target) !== expected)
      throw Error("Engine snapshot mismatch: " + path);
    git(root, "diff", "--exit-code", "--quiet", "HEAD", "--", target);
  }
  const document = buildNativeSourceProvenance(scratch);
  if (document.sourceId !== pin.sourceId) throw Error("Engine source identity mismatch");
  writeFileSync(join(root, NATIVE_BUILD_PROVENANCE_FILE), JSON.stringify(document));
  console.log("Verified Engine", pin.engine, document.sourceId);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
