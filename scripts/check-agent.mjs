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
run("--test", "scripts/production-preview.test.mjs", "scripts/production-preview-pair.test.mjs");
run("node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1",
  "apps/web/src/pages/DevPair.test.tsx", "apps/web/src/lib/sign-in-next.test.ts",
  "apps/web/src/hosted-login/passkey.test.ts", "packages/auth/src/oidc.test.ts",
  "packages/auth/src/session-read-limit.test.ts",
  "apps/web/src/components/HelpMenu.test.tsx", "apps/web/src/lib/github-star-prompt.test.ts",
  "apps/web/src/lib/client-update.test.ts", "apps/desktop/src/release-workflow.test.ts",
  "apps/desktop/src/windows-update-policy.test.ts", "apps/desktop/src/update-preferences.test.ts",
  "apps/desktop/src/manual-update.test.ts", "apps/desktop/src/published-desktop-release.test.ts",
  "apps/desktop/src/headless/headless-server.test.ts",
  "apps/mobile/lib/ios-testflight.test.ts", "infra/updater/src/compose-images.test.ts",
  "packages/contracts/src/self-host-images.test.ts",
  "packages/contracts/src/auth.test.ts", "packages/contracts/src/credit-units.test.ts",
  "apps/web/src/lib/direct-channel.test.ts", "apps/desktop/src/private-micos/credits.test.ts",
  "apps/web/src/hosted-login/first-party.test.ts", "apps/web/src/lib/release-notes.test.ts",
  "packages/adapters/src/password-manager.test.ts", "packages/adapters/src/password-manager-host.test.ts",
  "packages/adapters/src/bot-secrets.test.ts", "packages/adapters/src/bot-secrets-command.test.ts",
  "packages/adapters/src/executor-secret-origin.test.ts", "packages/adapters/src/executor-readonly-approval.test.ts",
  "packages/adapters/src/run-secret.test.ts",
  "packages/adapters/src/model-credit-pricing.test.ts", "packages/adapters/src/model-credit-observer.test.ts");
run("--test", ...["desktop-release", "linux-installer", "prepare-desktop-version", "release-continuity",
  "release-notes", "windows-signing", "windows-signed-helpers"].map(name => "apps/desktop/scripts/" + name + ".test.mjs"));
run("--import", "tsx", "--test", "scripts/rrhh/card.test.mjs", "scripts/rrhh/postgres.test.mjs",
  "scripts/rrhh/recibo.test.mjs", "scripts/rrhh/review.test.mjs", "scripts/rrhh/team.test.mjs");
run("--import", "tsx", "--test", "scripts/coworkers/cost.test.ts", "scripts/coworkers/pilot.test.ts");
run("node_modules/typescript/bin/tsc", "--noEmit", "-p", "scripts/coworkers");
