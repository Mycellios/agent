import { execFileSync } from "node:child_process";
import { chmod, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { workspaceAliases } from "./workspace-aliases.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agentRoot = path.resolve(desktopRoot, "../..");
const outfile = path.join(desktopRoot, "dist/mycellios-server.mjs");

// Plain-Node bundle: zero Electron externals are allowed.
await build({
  entryPoints: [path.join(desktopRoot, "src/headless/cli.ts")],
  outfile,
  bundle: true,
  alias: await workspaceAliases(agentRoot),
  nodePaths: [path.join(agentRoot, "node_modules")],
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: true,
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __headlessCreateRequire } from "node:module"; const require = __headlessCreateRequire(import.meta.url);',
  },
  // Optional heavy native image resizing used only by worker-side desktop-agent-runtime; never needed here.
  external: ["sharp"],
});

await chmod(outfile, 0o755);
execFileSync(process.execPath, ["--check", outfile], { stdio: "inherit" });

const built = await readFile(outfile, "utf8");
if (/\bfrom\s*["']electron["']|require\(["']electron["']\)/.test(built)) {
  throw new Error("Headless server bundle must not import electron.");
}
console.log(`Built headless server bundle: ${outfile}`);
