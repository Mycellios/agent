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
          const entry = req.url?.includes("?hub") ? "proactivity-settings" : "proactive-notices";
          res.setHeader("content-type", "text/html");
          res.end(
            await vite.transformIndexHtml(
              req.url,
              `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/${entry}-preview.tsx"></script></body></html>`,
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
    await page.route("**/*", (route) => {
      const request = new URL(route.request().url());
      if (request.origin !== new URL(url).origin) return route.abort();
      if (request.pathname.includes("/rpc/")) {
        if (!/\/rpc\/(mcp\/servers|bots|agentSkills)\/list$/.test(request.pathname)) {
          errors.push("Unexpected RPC " + request.pathname);
          return route.abort();
        }
        return route.fulfill({ json: { json: [] } });
      }
      return route.continue();
    });
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    for (const mode of process.argv.includes("--hub") ? [] : ["list", "settings", "empty"]) {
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
        await page.getByRole("switch", { name: "Google Calendar" }).focus();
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
        await expect(today.filter({ hasText: "Luna · Outlook · Calendario" })).toBeVisible();
        await expect(today.filter({ hasText: "Luna · Gmail" })).toBeVisible();
        await urgent.focus();
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => document.body.dataset.chat), "/app/b1?look=urgent");
        const feedback = page.locator("[data-needs-you-actions] button[aria-pressed]").first();
        if (width < 768) await feedback.tap();
        else await feedback.click();
        assert.equal(await page.evaluate(() => document.body.dataset.action), "useful");
      }
    }
    // The settings overlay imports the complete dialog on a cold Vite cache.
    await page.goto(`${url}?hub`, { waitUntil: "domcontentloaded", timeout: 150000 });
    const hub = page.getByTestId("proactivity-settings");
    const check = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      const layout = await hub.evaluate((root) => ({
        width: root.clientWidth,
        content: root.scrollWidth,
        overflowing: [...root.querySelectorAll('[data-slot="settings-group-content"]')]
          .map((element, index) => ({ index, excess: element.scrollWidth - element.clientWidth }))
          .filter(({ excess }) => excess > 1),
      }));
      if (process.argv[2])
        await page.screenshot({
          path: path.join(process.argv[2], `${name}${width}.png`),
          animations: "disabled",
        });
      assert(
        layout.width > 0 && layout.content <= layout.width + 1 && !layout.overflowing.length,
        name + " " + JSON.stringify(layout),
      );
    };
    const master = hub.getByRole("switch", { name: "Seguimiento automático" });
    const connections = hub.getByRole("button", { name: "Conexiones", exact: true });
    const alerts = hub.getByRole("button", { name: /^Avisos/ });
    const list = hub.getByRole("button", { name: /^Pendientes/ });
    const suggestions = hub.getByRole("switch", { name: "Enviarme sugerencias" });
    const calendar = hub.getByRole("button", { name: "Calendario", exact: true });
    const press = async (element) => (width < 768 ? element.tap() : element.click());
    await master.waitFor();
    await check("automatic");
    assert.equal(await hub.getByRole("tab").count(), 0);
    assert.equal(await hub.getByRole("switch").count(), 1);
    assert.equal(await hub.getByRole("combobox").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), []);
    await connections.focus();
    await page.keyboard.press("Enter");
    const gmail = hub.getByRole("switch", { name: "Gmail · Personal", exact: true });
    const work = hub.getByRole("switch", { name: "Gmail · Trabajo", exact: true });
    await gmail.waitFor();
    assert(await connections.evaluate((button) => document.activeElement === button));
    await check("connections");
    const replies = hub.getByRole("button", { name: "Respuestas, borradores y GitHub" });
    await press(replies);
    const privateDrafts = hub.getByRole("switch", { name: "Borradores privados con IA" });
    await expect(privateDrafts).toBeVisible();
    await expect(privateDrafts).not.toBeChecked();
    await privateDrafts.scrollIntoViewIfNeeded();
    await check("private-sources");
    await press(replies);
    await press(calendar);
    assert.equal(await page.evaluate(() => document.body.dataset.destination), "b0/calendar");
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), []);
    await press(alerts);
    await suggestions.waitFor();
    await check("alerts");
    const clipped = await hub
      .locator('[data-slot="select-value"]:visible')
      .evaluateAll((all) =>
        all
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent),
      );
    assert.deepEqual(clipped, [], "Hours and time zone must be legible");
    await press(list);
    const first = hub.getByRole("button", { name: /Se solapan dos reuniones/ });
    await first.waitFor();
    await check("follow-ups");
    assert.equal(await hub.locator("textarea:visible").count(), 0);
    await first.click();
    await hub.locator("textarea:visible").fill("Borrador local");
    await first.click();
    await first.click();
    assert.equal(await hub.locator("textarea:visible").inputValue(), "Borrador local");
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), []);
    await press(connections);
    await work.waitFor();
    assert.equal(await gmail.isChecked(), true);
    assert.equal(await work.isChecked(), false);
    assert.equal(await hub.getByRole("switch", { name: "Gmail", exact: true }).count(), 0);
    await work.focus();
    assert(await work.evaluate((button) => document.activeElement === button));
    await page.keyboard.press("Space");
    await hub.locator('[aria-label="Gmail · Trabajo"][aria-checked=true]').waitFor();
    assert.equal(await gmail.isChecked(), true);
    await check("two-gmail");
    await press(work);
    await hub.locator('[aria-label="Gmail · Trabajo"][aria-checked=false]').waitFor();
    assert.equal(await gmail.isChecked(), true);
    await press(hub.getByRole("switch", { name: "Outlook · Correo · Equipo" }));
    await hub.locator('[aria-label="Outlook · Correo · Equipo"][aria-checked=true]').waitFor();
    await press(hub.getByRole("switch", { name: "Outlook · Calendario · Equipo" }));
    await hub.locator('[aria-label="Outlook · Calendario · Equipo"][aria-checked=true]').waitFor();
    assert.equal(await gmail.isChecked(), true);
    await check("four-sources");
    const accountCalls = [
      "source:b0:gmail:" + "b".repeat(128),
      "source:b0:gmail:" + "b".repeat(128),
      "source:b0:outlook_mail:" + "c".repeat(128),
      "source:b0:outlook_calendar:" + "c".repeat(128),
    ];
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), accountCalls);
    const jarvis = hub.getByRole("group", { name: "Mi Jarvis" });
    const jmail = jarvis.getByRole("switch", { name: "JMail" });
    const jchat = jarvis.getByRole("switch", { name: "JChat" });
    await expect(jmail).not.toBeChecked();
    await expect(jchat).not.toBeChecked();
    await press(jmail);
    await expect(jmail).toBeChecked();
    await jmail.focus();
    await page.keyboard.press("Tab");
    await expect(jchat).toBeFocused();
    await page.keyboard.press("Space");
    await expect(jchat).toBeChecked();
    await expect(gmail).toBeChecked();
    await expect(work).not.toBeChecked();
    await expect(hub.getByRole("switch", { name: "Outlook · Correo · Equipo" })).toBeChecked();
    await check("jarvis-accounts");
    accountCalls.push("jarvis:b0:jmail", "jarvis:b0:jmail:jchat");
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), accountCalls);
    const chooser = hub.getByRole("combobox", { name: "Elige un Mico" });
    await press(chooser);
    await page.getByRole("option", { name: "Atlas" }).click();
    const outlook = hub.getByRole("switch", { name: "Outlook · Correo", exact: true });
    await outlook.waitFor();
    assert.equal(await gmail.count(), 0);
    await expect(jarvis).toHaveCount(0);
    assert.equal(await hub.getByText("Respuestas, borradores y GitHub").count(), 0);
    await press(alerts);
    await press(suggestions);
    await hub.locator('[aria-label="Enviarme sugerencias"][aria-checked=false]').waitFor();
    assert.equal(await hub.getByRole("combobox").count(), 0);
    await press(suggestions);
    await hub.locator('[aria-label="Enviarme sugerencias"][aria-checked=true]').waitFor();
    await press(connections);
    await press(calendar);
    assert.equal(await page.evaluate(() => document.body.dataset.destination), "b1/calendar");
    await press(outlook);
    await hub.locator('[aria-label="Outlook · Correo"][aria-checked=true]').waitFor();
    assert.equal(await hub.getByText("Revisiones programadas").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), [
      ...accountCalls,
      "alerts",
      "alerts",
      "source:b1:outlook_mail",
    ]);
    await page.goto(`${url}?hub&fresh`);
    await master.waitFor();
    assert.equal(await list.count(), 0);
    await check("fresh");
    await master.focus();
    await page.keyboard.press("Space");
    await hub.locator('[aria-label="Seguimiento automático"][aria-checked=false]').waitFor();
    await check("paused");
    await press(master);
    await hub.locator('[aria-label="Seguimiento automático"][aria-checked=true]').waitFor();
    await press(connections);
    await calendar.waitFor();
    await check("connect");
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), ["topics", "topics"]);
    await press(hub.getByRole("button", { name: "Respuestas, borradores y GitHub" }));
    const allow = hub.getByRole("button", { name: "Permitir", exact: true });
    await press(allow);
    const drafts = hub.getByRole("switch", { name: "Borradores privados con IA" });
    await drafts.waitFor();
    assert.equal(await drafts.isChecked(), false);
    await check("consent");
    const disconnect = hub.getByRole("button", { name: "Desconectar", exact: true });
    await press(disconnect);
    await press(hub.getByRole("button", { name: "Cancelar", exact: true }));
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), [
      "topics",
      "topics",
      "connectChat",
    ]);
    await press(disconnect);
    await press(disconnect);
    await allow.waitFor();
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), [
      "topics",
      "topics",
      "connectChat",
      "select",
    ]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${url}?hub&dark&long`);
    await master.waitFor();
    await check("long-dark");
    await press(connections);
    await gmail.waitFor();
    await check("connections-dark");
    // Enter from the grouped settings search must reveal the matching controls,
    // without granting access or acknowledging a pending suggestion.
    await page.goto(`${url}?hub`);
    await master.waitFor();
    if (width < 768) {
      await press(
        page.getByTestId("settings-header").locator(".rk-settings-title-row button").first(),
      );
    }
    const search = page.getByTestId("settings-search");
    await search.fill("JMail");
    await expect(page.getByTestId("settings-nav-proactivity")).toBeEnabled();
    await search.press("Enter");
    await expect(jmail).toBeVisible();
    await expect(jmail).not.toBeChecked();
    await expect(gmail).toBeChecked();
    assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), []);
    await check("search-jarvis");
    for (const target of ["mail", "calendar", "skills"]) {
      await page.goto(`${url}?hub&market=${target}`);
      const workspace = page.getByTestId("marketplace-workspace");
      if (target === "skills") {
        await workspace.getByText("Preparar reuniones", { exact: true }).waitFor();
        await workspace.getByText("Revisar respuestas", { exact: true }).waitFor();
        assert.equal(await workspace.locator("strong").count(), 2);
      } else {
        const apps = workspace.getByTestId("composio-app-row");
        await apps.first().waitFor();
        const names = await apps.allTextContents();
        assert(names[0].includes(target === "mail" ? "Gmail" : "Google Calendar"));
        assert(names.some((label) => label.includes("Outlook")));
        assert(!names.some((label) => label.includes("Procore")));
      }
      await page.evaluate(() => document.fonts.ready);
      if (process.argv[2])
        await page.screenshot({
          path: path.join(process.argv[2], `market-${target}${width}.png`),
          animations: "disabled",
        });
      assert(
        await workspace.evaluate(
          (node) =>
            node.scrollWidth <= node.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      const item = workspace.getByRole("button", {
        name: target === "skills" ? /Preparar reuniones/ : /Outlook/,
      });
      if (width < 768) await item.tap();
      else {
        await item.focus();
        await page.keyboard.press("Enter");
      }
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      if (target === "skills") {
        assert.match(await dialog.getByLabel("SKILL.md").inputValue(), /No envíes invitaciones/);
      } else {
        assert.match(await dialog.innerText(), /Composio/);
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await page.evaluate(() => window.__proactivityCalls), []);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Proactive notifications OK", width);
  }
} finally {
  await browser?.close();
  await server.close();
}
