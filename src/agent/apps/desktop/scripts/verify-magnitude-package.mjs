// Run from src/agent on the target OS against a verified Desktop executable.
// This downloads the pinned engine and 350M model into a disposable profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";

const [executablePath, version] = process.argv.slice(2);
if (!executablePath || !isAbsolute(executablePath) || !version) {
  throw Error("Usage: node apps/desktop/scripts/verify-magnitude-package.mjs <absolute executable> <version>");
}
const profile = await mkdtemp(join(tmpdir(), "mycellios-magnitude-"));
const model = "magnitude-lfm2.5-350m";
try {
  const app = await _electron.launch({
    executablePath, chromiumSandbox: true, timeout: 90_000,
    env: {
      ...process.env, RAKAZO_PERFORMANCE_USER_DATA: profile,
      RAKAZO_WEB_URL: "https://www.mycellios.com/agent/", RAKAZO_DISABLE_AUTO_UPDATE: "1",
    },
  });
  try {
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    await app.firstWindow({ timeout: 90_000 });
    let page;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      page = app.windows().find(window => window.url().startsWith("https://www.mycellios.com/agent/"));
      if (page) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert(page, "Missing first-party Agent window");
    await page.waitForFunction(() => !!window.mycelliosDesktop?.localModels);
    await page.evaluate(id => window.mycelliosDesktop.localModels.install(id), model);
    const status = await page.evaluate(() => window.mycelliosDesktop.localModels.status());
    const installed = status.models.find(entry => entry.id === model);
    assert(installed?.installed && installed.speed.measured && status.loaded === model);
    console.log("Packaged chat benchmark", process.platform, version, model, installed.speed);
    const reloaded = await page.evaluate(async () => {
      const models = window.mycelliosDesktop.localModels;
      await models.unload();
      await models.warm("magnitude-auto");
      const state = await models.status();
      await models.unload();
      return state.loaded;
    });
    assert.equal(reloaded, model);
  } finally {
    await app.close();
  }

  // Run Agent's synthetic Pi turns on exactly the files installed by Desktop.
  // This is separate from a signed-in graphical chat.
  execFileSync(process.execPath, [
    "--import", "tsx", fileURLToPath(new URL("./verify-local-model-turn.ts", import.meta.url)),
    join(profile, "local-models"), "magnitude-auto",
  ], { stdio: "inherit", timeout: 600_000 });
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
