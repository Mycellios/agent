import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
process.env.RAKAZO_PROJECT_LOCAL = "1";
const root = path.resolve("apps/web"); process.chdir(root);
const preview = process.argv.includes("--serve");
const output = await mkdtemp(path.join(tmpdir(), "mycellios-projects-ui-"));
const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"), server: { host: "127.0.0.1", port: 0 }, plugins: [{
  name: "isolated-projects-ui", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== "/__projects_fixture") return next();
      const html = await server.transformIndexHtml(req.url, '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/projects-preview.tsx"></script></body></html>');
      res.setHeader("content-type", "text/html"); res.end(html);
    });
  },
}] });
let browser;
try {
  await server.listen();
  if (preview) {
    console.log(`Local UI fixture only: http://127.0.0.1:${server.httpServer.address().port}/__projects_fixture?demo=1`);
    await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
    process.exitCode = 0;
  } else {
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
    : existsSync(chromium.executablePath()) ? {} : { channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__projects_fixture`);
  assert.equal(await page.getByRole("region", { name: "Chat folders" }).count(), 0);
  await page.getByRole("button", { name: "New chat folder", exact: true }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Example app");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  for (const title of ["Improve login", "Test payments"]) {
    await page.getByRole("button", { name: "New conversation in Example app" }).click();
    await page.getByRole("textbox", { name: "Conversation title" }).fill(title);
    await page.getByRole("button", { name: "Create conversation", exact: true }).click();
    await page.getByTestId("active-conversation").filter({ hasText: title }).waitFor();
    await page.locator("textarea").fill(`Draft for ${title}`);
  }
  await page.getByRole("button", { name: "Improve login", exact: true }).click();
  assert.equal(await page.locator("textarea").inputValue(), "Draft for Improve login");
  await page.getByRole("button", { name: "Test payments", exact: true }).click();
  assert.equal(await page.locator("textarea").inputValue(), "Draft for Test payments");
  for (const [name, width, height, theme] of [["desktop", 1280, 800, "light"], ["mobile", 390, 844, "light"], ["mobile-dark", 390, 844, "dark"]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
    // The composer recalculates its controls on ResizeObserver after the viewport changes.
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, undefined, { timeout: 3000 })
      .catch(async error => {
        console.error(await page.evaluate(() => Array.from(document.querySelectorAll("body *"))
          .filter(node => node.getBoundingClientRect().right > innerWidth)
          .slice(0, 8).map(node => [node.tagName, node.className, node.getBoundingClientRect().right])));
        throw error;
      });
    await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
    if (width < 600) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      await page.screenshot({ path: path.join(output, `${name}-navigation.png`), animations: "disabled" });
      await page.getByRole("button", { name: "Test payments", exact: true }).click();
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Personal assistant", exact: true }).click();
  assert.equal(await page.locator("textarea").inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "Add folder" }).count(), 0);
  await page.addInitScript(() => {
    let folder = null;
    window.mycelliosDesktop = { computer: {
      projectAvailable: async () => true, requestAccess: async () => true, project: async () => folder,
      chooseProject: async () => folder = sessionStorage.getItem("repository")
        ? { name: "Example app", path: "C:\\Example app", repositoryId: "11111111-1111-4111-8111-111111111111" }
        : { name: "Documents", path: "C:\\Documents" },
    } };
  });
  await page.reload();
  await page.locator('button[title="Add folder"]').click();
  await page.getByRole("button", { name: "Add folder", exact: true }).last().click();
  await page.getByText("Documents", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "New task in a branch" }).count(), 0);
  await page.screenshot({ path: path.join(output, "mico-local-folder.png"), animations: "disabled" });
  await page.evaluate(() => sessionStorage.setItem("repository", "1"));
  await page.reload();
  await page.locator('button[title="Add folder"]').click();
  await page.getByRole("button", { name: "Add folder", exact: true }).last().click();
  await page.getByRole("button", { name: "New task in a branch" }).click();
  await page.getByRole("textbox", { name: "New task in a branch" }).fill("Fix checkout");
  await page.screenshot({ path: path.join(output, "mico-branch-task.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await page.getByTestId("active-conversation").filter({ hasText: "Fix checkout" }).waitFor();
  assert.deepEqual(errors, []);
  const result = { passed: true, fixtureOnly: true, productionAccess: false, screenshots: output,
    checks: ["projects hidden before creation", "create project", "two conversations on one existing Mico", "switch conversations", "draft separation", "return to ordinary chat", "desktop/mobile overflow", "light/dark", "native-only folder action", "plain folder", "branch task from attached repository", "no browser errors"] };
  await writeFile(path.join(output, "result.json"), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
  }
} finally { await browser?.close(); await server.close(); }
