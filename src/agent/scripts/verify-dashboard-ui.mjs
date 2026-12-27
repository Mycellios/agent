// Real workspace and snapshot encoder with synthetic transport. No session, model, or public links.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { createServer } from "vite";

const { dashboardSnapshot } = await tsImport(
  "../packages/adapters/src/dashboard.ts",
  import.meta.url,
);
const files = [
  [
    "Lecturas de la semana",
    {
      kind: "chart",
      style: "bars",
      points: ["L", "M", "X", "J", "V", "S", "D"].map((label, i) => ({
        label,
        value: [12, 22, 16, 27, 35, 22, 40][i],
      })),
    },
  ],
  ["Artículos revisados", { kind: "number", value: 87, unit: "artículos" }],
  [
    "Próximos pasos",
    {
      kind: "note",
      body: "Revisar las entrevistas de diciembre y preparar la primera edición de enero.\n\nFecha de entrega · 29 de diciembre",
    },
  ],
  [
    "Tiempo de lectura",
    {
      kind: "chart",
      style: "line",
      points: [10, 16, 22, 19, 31, 29, 37].map((value, i) => ({
        label: String(i + 1) + " dic",
        value,
      })),
    },
  ],
  ["Conversación", { kind: "live", source: "messages" }],
  [
    "Informe semanal",
    {
      kind: "markdown",
      body: "## Lecturas del equipo\n\nEl domingo fue el día con **más lecturas**.\n\n- Actualizar el índice\n- Preparar la edición de enero",
      choices: ["Revisar el índice", "Preparar la edición"],
    },
  ],
  [
    "Edición de enero",
    {
      kind: "html",
      body: "<h2>Calendario</h2><p>Primera edición · 8 de enero</p><script>document.body.remove()</script>",
    },
  ],
].map(([title, content], i) =>
  dashboardSnapshot({ key: "item-" + i, title, content }).toString("base64"),
);
const output = path.resolve(
  process.argv.find((arg) => arg.startsWith("--output="))?.slice(9) ?? "runtime/dashboard",
);
await mkdir(output, { recursive: true });
const root = path.resolve("apps/web");
const font = await realpath("node_modules/@fontsource-variable/geist");
process.chdir(root);
const server = await createServer({
  root,
  configFile: path.join(root, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0, fs: { allow: [path.resolve(root, "../.."), font] } },
});
let browser;
try {
  await server.listen();
  const base =
    "http://127.0.0.1:" + server.httpServer.address().port + "/e2e/fixtures/dashboard.html";
  const executablePath =
    [chromium.executablePath(), "/usr/bin/chromium", "/usr/bin/google-chrome"].find((p) =>
      existsSync(p),
    );
  browser = await chromium.launch({ executablePath });
  const errors = [];
  for (const width of [1366, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 850 },
      hasTouch: width === 390,
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.on("pageerror", (error) => { console.error(error.message); errors.push(error.message); });
    await page.addInitScript((value) => {
      window.panelFiles = value;
    }, files);
    const capture = async (label) => {
      await page.evaluate(() => document.fonts.ready);
      assert(
        await page.evaluate(() =>
          [document.documentElement, document.querySelector(".panel-scroll")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
        label,
      );
      await page.screenshot({
        path: path.join(output, width + "-" + label + ".png"),
        animations: "disabled",
      });
    };
    await page.goto(base);
    await page.locator("[data-panel-id]").first().waitFor({ timeout: 90000 });
    await page.getByRole("tab", { name: "Informe semanal" }).waitFor();
    assert.equal(
      await page
        .locator(".panel-grid")
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length),
      width === 390 ? 1 : 3,
    );
    await capture("cards");
    const first = page.locator("[data-panel-id]").first();
    if (width === 1366) {
      await first.locator(".panel-drag").dragTo(page.locator('[data-panel-id="1"]'));
      await page.locator('[data-panel-id="1"]:first-child').waitFor({ timeout: 5000 });
      await first.locator(".panel-drag").press("ArrowRight");
      await page.locator('[data-panel-id="0"]:first-child').waitFor({ timeout: 5000 });
    }
    const more = first.getByRole("button", { name: "Más opciones" });
    if (width === 390) await more.tap();
    else await more.click();
    await page.getByRole("menuitem", { name: "Mover después" }).click();
    await page.locator('[data-panel-id="1"]:first-child').waitFor();
    await first.getByRole("button", { name: "Cambiar tamaño" }).press("Enter");
    await page.locator('[data-panel-id="1"][data-size="large"]').waitFor();
    await page.getByRole("tab", { name: "Informe semanal" }).click();
    await page.getByRole("button", { name: "Revisar el índice" }).click();
    await page.getByRole("textbox").fill("Antes del viernes");
    await page.reload();
    await page.getByRole("textbox").waitFor();
    assert.equal(await page.getByRole("textbox").inputValue(), "Antes del viernes");
    await page.getByRole("button", { name: "Compartir", exact: true }).waitFor();
    await capture("report");
    await page.getByRole("button", { name: "Enviar comentarios" }).click();
    await page.getByText("Comentarios enviados", { exact: true }).waitFor();
    const sent = await page.evaluate(() => window.panelReply);
    assert.equal(sent.taskThreadId, "original");
    assert.equal(sent.botId, "mico");
    assert.match(sent.text, /Revisar el índice\nAntes del viernes/);
    await page.getByRole("tab", { name: "Edición de enero" }).click();
    await page.frameLocator("iframe").getByText("Calendario").waitFor();
    assert.equal(await page.locator("iframe").getAttribute("sandbox"), "");
    await page.goto(base + "?empty&lang=en");
    await page.getByRole("button", { name: "Ask Mico" }).waitFor();
    await capture("empty");
    await page.goto(base + "?error");
    await page.getByRole("alert").waitFor();
    await capture("error");
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Dashboard OK · 1366 / 390", output);
} finally {
  await browser?.close();
  await server.close();
}
