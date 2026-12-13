import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../src/agent/", import.meta.url));
const run = (...args) => execFileSync(process.execPath, args, { cwd, stdio: "inherit" });

// Check one project at a time, including the shared packages it consumes.
for (const app of ["api", "worker", "web", "desktop"]) {
  console.log("Checking", app);
  run("node_modules/typescript/bin/tsc", "--noEmit", "--incremental", "-p", "apps/" + app,
    "--tsBuildInfoFile", "apps/" + app + "/dist/agent-ci.tsbuildinfo");
}
run("node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1",
  "packages/contracts/src/auth.test.ts", "packages/contracts/src/credit-units.test.ts",
  "apps/web/src/lib/direct-channel.test.ts", "apps/desktop/src/private-micos/credits.test.ts",
  "apps/web/src/hosted-login/first-party.test.ts", "apps/web/src/lib/release-notes.test.ts",
  "packages/adapters/src/model-credit-pricing.test.ts", "packages/adapters/src/model-credit-observer.test.ts");
run("--test", ...["desktop-release", "linux-installer", "prepare-desktop-version", "release-continuity",
  "release-notes", "windows-signing"].map(name => "apps/desktop/scripts/" + name + ".test.mjs"));
