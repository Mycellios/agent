import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { legacyEnvName } from "../packages/core/src/legacy-env.ts";

process.env[legacyEnvName("PROJECT_LOCAL")] = "1";
process.env.APP_BASE_PATH = "/";
process.env.SCREEN_PROXY_SECRET = randomBytes(32).toString("hex");
const root = path.resolve("apps/web");
process.chdir(root);
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [
    {
      name: "proactive-notices-fixture",
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url?.split("?")[0] !== "/__notices") return next();
          res.setHeader("content-type", "text/html");
          res.end(
            await vite.transformIndexHtml(
              req.url,
              '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/proactive-notices-preview.tsx"></script></body></html>',
            ),
          );
        });
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.argv[3] });
  const url = `${server.resolvedUrls.local[0]}__notices`;
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 880 },
      hasTouch: width < 768,
      locale: "es-ES",
    });
    page.setDefaultTimeout(40000);
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    for (const mode of ["list", "settings", "empty"]) {
      await page.goto(`${url}?${mode}`);
      await page
        .locator(
          mode === "empty"
            ? "[data-testid=needs-you-overview-empty]"
            : mode === "settings"
              ? "[role=switch][aria-label=Gmail]"
              : "[data-needs-you-level=today]",
        )
        .waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.argv[2])
        await page.screenshot({
          path: path.join(process.argv[2], `${mode + width}.png`),
          fullPage: true,
        });
      if (mode === "settings") {
        const gmail = page.getByRole("switch", { name: "Gmail" });
        const jarvis = page.getByRole("group", { name: "Jarvis" });
        const jmail = jarvis.getByRole("switch", { name: "JMail" });
        const jchat = jarvis.getByRole("switch", { name: "JChat" });
        const lookUpdate = () => page.locator("body").getAttribute("data-look-update");
        assert.equal(await lookUpdate(), null);
        await expect(jmail).not.toBeChecked();
        await expect(jchat).toBeChecked();
        await page.getByRole("switch", { name: "Calendario" }).focus();
        await page.keyboard.press("Tab");
        await expect(jmail).toBeFocused();
        await page.keyboard.press("Space");
        await expect(jmail).toBeChecked();
        await expect(jchat).toBeChecked();
        await expect(gmail).toBeChecked();
        assert.deepEqual(JSON.parse(await lookUpdate()), {
          botId: "b1",
          jarvisSources: ["jchat", "jmail"],
        });
        await gmail.focus();
        await page.keyboard.press("Space");
        await expect(gmail).not.toBeChecked();
        await expect(jmail).toBeChecked();
        await page.getByRole("button", { name: "Últimas comprobaciones" }).click();
        await expect(page.getByText("JMail · Cambio detectado", { exact: true })).toBeVisible();
        await expect(page.getByText(/^JChat · /)).toBeVisible();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

        await page.goto(`${url}?settings&revoked`);
        await expect(jchat).toBeChecked();
        await expect(jchat).toHaveAccessibleDescription(/\S/);
        if (width < 768) await jchat.tap();
        else await jchat.click();
        await expect(jchat).not.toBeChecked();
        await expect(jchat).toBeDisabled();
        assert.deepEqual(JSON.parse(await lookUpdate()), { botId: "b1", jarvisSources: [] });
      } else if (mode === "list") {
        const urgent = page.locator("[data-needs-you-level=now] [data-needs-you-item]");
        const today = page.locator("[data-needs-you-level=today] [data-needs-you-item]");
        await expect(urgent.filter({ hasText: "Luna · JMail" })).toBeVisible();
        await expect(today.filter({ hasText: "Luna · JChat" })).toBeVisible();
        await expect(
          today.filter({ hasText: /Luna · (Multiple sources|Varias fuentes|Múltiples fuentes)/ }),
        ).toBeVisible();
        await urgent.focus();
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => document.body.dataset.chat), "/app/b1?look=urgent");
        const feedback = page.locator("[data-needs-you-actions] button[aria-pressed]").first();
        if (width < 768) await feedback.tap();
        else await feedback.click();
        assert.equal(await page.evaluate(() => document.body.dataset.action), "useful");
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Proactive notifications OK", width);
  }
} finally {
  await browser?.close();
  await server.close();
}
