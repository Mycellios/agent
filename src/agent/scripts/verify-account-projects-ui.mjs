// Local component fixture. No account, network connector or project is changed.
import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const root = path.resolve("apps/web");
const fontPackage = await realpath("node_modules/@fontsource-variable/geist");
const output = process.argv[2];
process.chdir(root);
const server = await createServer({
  root, configFile: path.join(root, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0, fs: { allow: [path.resolve(root, "../.."), fontPackage] } },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 1440 ? 900 : 844 },
      reducedMotion: theme === "dark" ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/e2e/fixtures/account-projects.html?${theme}`);
    const button = name => page.getByRole("button", { name, exact: true });
    const nav = page.getByRole("navigation", { name: "Cuenta y proyectos" });
    await nav.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await nav.evaluate(node => node.scrollWidth <= node.clientWidth));
    if (output) await nav.screenshot({ path: path.join(output, `${width}-${theme}.png`) });
    await button("Proyectos").click();
    assert.equal(await page.getByText("Finanzas", { exact: true }).isVisible(), true);
    assert.equal(await page.getByText(/Ventas y/).count(), 0);
    await button("Proyectos").click();
    await page.getByText("Cuenta", { exact: true }).click();
    await page.locator('[aria-current="page"]').filter({ hasText: "Cuenta" }).waitFor();
    await button("Ajustes de Finanzas").click();
    assert.equal(await page.locator("output").textContent(), "finance");
    await button("Archivos").click();
    assert.equal(await page.locator("output").textContent(), "files");
    await button("Memoria").click();
    assert.equal(await page.locator("output").textContent(), "memory");
    await button("Nuevo proyecto").click();
    await page.getByRole("textbox").fill("Diseño");
    if (output) await page.getByRole("dialog").screenshot({ path: path.join(output, `form-${width}-${theme}.png`) });
    await page.keyboard.press("Enter");
    await page.getByText("Diseño", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.close();
    console.log(width, theme, "OK");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
