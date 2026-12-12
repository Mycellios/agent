import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { tsImport } from "tsx/esm/api";

// One real offer and synthetic pricing states. The answer stays in the browser. It starts no app,
// calls no model and touches no account. Usage: node scripts/verify-app-launch-card-ui.mjs [--output=<dir>]
const outArg = process.argv.find((arg) => arg.startsWith("--output="));
const output = path.resolve(outArg ? outArg.slice("--output=".length) : "runtime/app-launch-card");
await mkdir(output, { recursive: true });
const { resolveAppLaunchOffer, DEMO_VIDEO_APP_ID, DEMO_VIDEO_STYLES } =
  await tsImport("../packages/adapters/src/app-launch-offers.ts", import.meta.url);
const { resolveAppLaunchAnswer, APP_LAUNCH_DECLINED } =
  await tsImport("../packages/contracts/src/app-launch-ask.ts", import.meta.url);
const studio = (suggestions, local = true) => resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, suggestions, {
  MYCELLIOS_APP_LAUNCH_CARDS: "true",
  ...(local ? { MYCELLIOS_ANIMATION_ENGINE_DIR: path.resolve("../../../../scripts/animation-video") } : {}),
});
const root = path.resolve("apps/web");
const fontPackage = await realpath("node_modules/@fontsource-variable/geist");
process.chdir(root);
const server = await createServer({
  root,
  configFile: path.join(root, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0, fs: { allow: [path.resolve(root, "../.."), fontPackage] } },
});
let browser;
try {
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}/e2e/fixtures/app-launch-card.html`;
  browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : { channel: "msedge" });
  const errors = [];
  const open = async (viewport, query, offer, settings = {}) => {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, ...settings });
    if (offer) await page.addInitScript((data) => { window.__launchOffer = data; }, offer);
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${base}?${query}`);
    await page.getByTestId("app-launch-card").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.locator("img").evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
    return page;
  };
  const noOverflow = async (page, label) => {
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    assert(fits, `${label}: the card must not cause horizontal scrolling`);
    const clipped = await page.getByTestId("app-launch-card").evaluate((card) => {
      const { left, right } = card.getBoundingClientRect();
      return Array.from(card.querySelectorAll("button, textarea, input, [data-slot=toggle-group]")).filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 1 && (rect.left < left - 1 || rect.right > right + 1 || node.scrollWidth > node.clientWidth + 2);
      }).map((node) => node.getAttribute("data-testid") ?? node.getAttribute("aria-label") ?? node.textContent);
    });
    assert.deepEqual(clipped, [], `${label}: controls must fit inside the card`);
  };

  const proposed = { topic: "El misterio del faro que se apagó en plena tormenta", style: "Galaxy" };
  const offer = studio(proposed);
  assert.equal(offer.engine, "local-animation");
  const wide = { width: 1440, height: 900 };
  const phone = { width: 390, height: 844 };
  const snapshot = async (page, name) => {
    await noOverflow(page, name);
    await page.getByTestId("app-launch-card").screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
  };
  // Real chat component and offer. Play every shipped sample, but only once the person asks.
  const gallery = await open(wide, "lang=es", offer);
  const style = (page, label) => page.getByTestId(`launch-option-style-${label}`);
  const selected = async (page, label) => {
    assert.equal(await style(page, label).getAttribute("aria-pressed"), "true", label);
    assert.equal(await page.locator("[data-testid^='launch-option-style-'][aria-pressed=true]").count(), 1);
  };
  const answers = (page) => page.evaluate(() => window.__answers ?? []);
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const waitForSample = async (page, id, format = "9:16") => {
    await page.waitForFunction((file) => {
      const video = document.querySelector("dialog video, [role=dialog] video");
      return video?.currentSrc.endsWith(file) && video.readyState >= 2;
    }, `/style-${id}-${format.replace(":", "x")}.webm`);
    const clip = await page.locator("video").evaluate((v) => [v.muted, v.duration, v.videoWidth, v.videoHeight]);
    const size = { "1:1": [480, 480], "9:16": [360, 640], "16:9": [640, 360] }[format];
    assert.deepEqual(clip, [true, 3, ...size], `${id} ${format}`);
  };
  const samples = gallery.getByTestId("launch-sample");
  const dialog = gallery.getByRole("dialog");
  assert.equal(await gallery.locator("[data-testid^='launch-option-style-']").count(), DEMO_VIDEO_STYLES.length + 1);
  await selected(gallery, "Galaxy");
  assert.equal(await gallery.evaluate(() => performance.getEntriesByType("resource").some(({ name }) => name.endsWith(".webm"))), false);
  await snapshot(gallery, "desktop-es-gallery");
  await samples.click();
  await waitForSample(gallery, "galaxy");
  await dialog.screenshot({ path: path.join(output, "sample-es.png"), animations: "disabled" });
  assert.equal(await gallery.locator("video").evaluate((video) => video.autoplay), true);
  await button(gallery, "Estilo siguiente").click();
  await waitForSample(gallery, "glass");
  await gallery.keyboard.press("ArrowLeft");
  await waitForSample(gallery, "galaxy");
  await button(gallery, "Estilo anterior").click();
  await waitForSample(gallery, "synthwave");
  await gallery.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await selected(gallery, "Galaxy");
  assert.equal(await samples.evaluate((element) => element === document.activeElement), true);
  assert.equal(await gallery.locator("video").count(), 0);
  await style(gallery, "Galaxy").focus();
  await gallery.keyboard.press("ArrowDown");
  assert.equal(await style(gallery, "VHS").evaluate((element) => element === document.activeElement), true);
  await gallery.keyboard.press("Enter");
  await selected(gallery, "VHS");
  await gallery.keyboard.press("ArrowUp");
  await gallery.keyboard.press("ArrowRight");
  await gallery.keyboard.press("Space");
  await selected(gallery, "Glass");
  await style(gallery, "auto").click();
  await selected(gallery, "auto");
  await samples.click();
  for (const { id } of DEMO_VIDEO_STYLES) {
    await waitForSample(gallery, id);
    await button(gallery, "Estilo siguiente").click();
  }
  await waitForSample(gallery, "2d");
  await button(gallery, "Estilo anterior").click();
  await button(gallery, "Usar Red noir").click();
  await dialog.waitFor({ state: "hidden" });
  await selected(gallery, "Red noir");
  await gallery.getByTestId("launch-recommendation").click();
  await selected(gallery, "Galaxy");
  assert.deepEqual(await answers(gallery), []);

  // Typed seconds and the five-second controls must match the engine. Only the owner can answer.
  const seconds = gallery.getByRole("spinbutton", { name: "Duración máxima" });
  const submit = button(gallery, "Crear vídeo");
  for (const value of ["", "9", "12.5", "91"]) {
    await seconds.fill(value);
    assert.equal(await submit.isDisabled(), true, value);
    await gallery.getByRole("alert").filter({ hasText: "10" }).waitFor();
  }
  await seconds.fill("10");
  assert.equal(await button(gallery, "Restar 5 segundos").isDisabled(), true);
  await seconds.fill("90");
  assert.equal(await button(gallery, "Sumar 5 segundos").isDisabled(), true);
  await seconds.fill("15");
  await button(gallery, "Sumar 5 segundos").click();
  for (const format of ["1:1", "16:9"]) {
    await gallery.getByTestId(`launch-option-format-${format}`).click();
    await samples.click();
    const start = DEMO_VIDEO_STYLES.findIndex(({ label }) => label === proposed.style);
    for (const { id } of [...DEMO_VIDEO_STYLES.slice(start), ...DEMO_VIDEO_STYLES.slice(0, start)]) {
      await waitForSample(gallery, id, format);
      if (id === "galaxy") {
        await dialog.screenshot({ path: path.join(output, `sample-${format.replace(":", "x")}.png`), animations: "disabled" });
      }
      await button(gallery, "Estilo siguiente").click();
    }
    await gallery.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  await gallery.getByText("Más ajustes", { exact: true }).click();
  assert.equal(await gallery.evaluate(() => performance.getEntriesByType("resource").some(({ name }) => name.endsWith(".mp3"))), false);
  const listen = gallery.getByTestId("launch-voice-sample");
  for (const voice of ["Natural", "Suave", "Grave"]) {
    await gallery.getByTestId(`launch-option-voice-${voice}`).click();
    assert.equal(await gallery.locator("audio").evaluate((audio) => audio.paused), true);
    await listen.click();
    await button(gallery, "Detener muestra").waitFor();
    assert(await gallery.locator("audio").evaluate((audio, id) => audio.currentSrc.endsWith(`voice-${id}.mp3`) &&
      !audio.paused && audio.duration > 1 && audio.duration < 5, voice.toLowerCase()));
  }
  await listen.click();
  await button(gallery, "Escuchar voz").waitFor();
  await gallery.getByRole("switch", { name: "Música de fondo" }).click();
  await snapshot(gallery, "desktop-es-settings");
  await gallery.getByText("Más ajustes", { exact: true }).click();
  assert.equal(await gallery.locator("audio").count(), 0);
  await gallery.getByTestId("launch-section-more").getByText(/Voz grave/).waitFor();
  await gallery.getByTestId("app-launch-price").filter({ hasText: "Gratis" }).waitFor();
  await submit.click();
  await gallery.getByTestId("app-launch-outcome").filter({ hasText: "Galaxy · 16:9 · Máx. 20 s" }).waitFor();
  const sent = await answers(gallery);
  assert.equal(sent.length, 1);
  const approval = resolveAppLaunchAnswer(offer, sent[0]);
  assert.deepEqual(approval, {
    maximumMicrounits: 0,
    values: { ...proposed, format: "16:9", seconds: 20, voice: "Grave", music: false, subtitles: true, finish: true },
  });
  await writeFile(path.join(output, "local-approval.json"), JSON.stringify(approval));
  await snapshot(gallery, "desktop-es-approved");
  await gallery.close();

  // A second card, never the free local approval, authorizes the provider.
  const managed = resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, proposed, {}, { id: "test-host", creditVideo: true });
  const prices = await open(phone, "lang=es", managed, { isMobile: true, hasTouch: true });
  await prices.getByText("Más ajustes", { exact: true }).tap();
  await snapshot(prices, "mobile-es-price-request");
  await button(prices, "Ver precio con IA").tap();
  await prices.getByTestId("app-launch-outcome").filter({ hasText: "Precio solicitado" }).waitFor();
  const [request] = await answers(prices);
  assert.equal(resolveAppLaunchAnswer(managed, request).requestVideoQuote, true);
  assert.equal(resolveAppLaunchAnswer(managed, request).maximumMicrounits, 0);
  assert.equal(resolveAppLaunchAnswer(offer, request), null);
  await prices.close();

  const galleryMobile = await open(phone, "lang=es&dark=1", offer, { isMobile: true, hasTouch: true });
  await snapshot(galleryMobile, "mobile-es-gallery");
  assert((await button(galleryMobile, "Crear vídeo").boundingBox()).y + 44 < phone.height);
  await galleryMobile.getByTestId("launch-sample").tap();
  await waitForSample(galleryMobile, "galaxy");
  const mobileDialog = galleryMobile.getByRole("dialog");
  assert(await mobileDialog.evaluate((node) => node.scrollHeight <= node.clientHeight + 1));
  await mobileDialog.screenshot({ path: path.join(output, "mobile-es-sample.png"), animations: "disabled" });
  const touch = await galleryMobile.context().newCDPSession(galleryMobile);
  const swipe = async (dx, dy = 0, controls = false) => {
    const rect = await mobileDialog.locator("video").boundingBox();
    const x = rect.x + rect.width / 2 - dx / 2;
    const y = rect.y + (controls ? rect.height - 24 : rect.height / 2);
    const send = (type, touchPoints) => touch.send("Input.dispatchTouchEvent", { type, touchPoints });
    await send("touchStart", [{ x, y }]);
    await send("touchMove", [{ x: x + dx / 2, y: y + dy / 2 }]);
    await send("touchMove", [{ x: x + dx, y: y + dy }]);
    await send("touchEnd", []);
  };
  await swipe(-110);
  await waitForSample(galleryMobile, "glass");
  await swipe(110);
  await waitForSample(galleryMobile, "galaxy");
  await swipe(-110, 0, true);
  await swipe(55, -100);
  await waitForSample(galleryMobile, "galaxy");
  await touch.detach();
  await selected(galleryMobile, "Galaxy");
  assert.deepEqual(await answers(galleryMobile), []);
  await button(galleryMobile, "Estilo siguiente").tap();
  await button(galleryMobile, "Usar Glass").tap();
  await selected(galleryMobile, "Glass");
  await galleryMobile.getByText("Más ajustes", { exact: true }).tap();
  await snapshot(galleryMobile, "mobile-es-settings");
  await galleryMobile.close();

  // Still usable with motion reduced, in a narrow side panel, or if the video codec fails.
  const auto = await open(wide, "lang=en&dark=1", studio({ topic: "A lighthouse under the stars" }), { reducedMotion: "reduce" });
  await snapshot(auto, "desktop-en-automatic");
  await auto.getByTestId("launch-sample").click();
  await waitForSample(auto, "2d");
  assert.equal(await auto.locator("video").evaluate((video) => !video.autoplay && video.paused), true);
  await auto.route("**/style-3d-9x16.webm", (route) => route.abort());
  await button(auto, "Next style").click();
  await auto.getByRole("dialog").getByText("Only the still image is available.").waitFor();
  assert.equal(await auto.getByRole("dialog").locator("img").evaluate((img) => img.naturalWidth), 448);
  await button(auto, "Use 3D").click();
  await selected(auto, "3D");
  await button(auto, "Dismiss").click();
  await auto.getByTestId("app-launch-outcome").waitFor();
  assert.deepEqual(await answers(auto), [APP_LAUNCH_DECLINED]);
  await auto.close();

  const other = await open(wide, "lang=en&state=other-user&narrow=1", offer);
  await snapshot(other, "side-panel-en-readonly");
  assert.equal(await button(other, "Create video").isDisabled(), true);
  assert.equal(await button(other, "Dismiss").isDisabled(), true);
  assert.equal(await style(other, "2D").isDisabled(), true);
  await other.getByTestId("launch-sample").click();
  await button(other, "Next style").click();
  await button(other, "Done").click();
  await selected(other, "Galaxy");
  assert.deepEqual(await answers(other), []);
  await other.close();

  const demoOffer = studio({ topic: proposed.topic, style: "Synthwave" }, false);
  const retry = await open({ width: 320, height: 640 }, "lang=es&state=retry", demoOffer);
  await retry.getByRole("spinbutton").fill("32");
  await retry.getByTestId("app-launch-price").filter({ hasText: "Precio de ejemplo · 0,1664 Créditos" }).waitFor();
  await snapshot(retry, "small-es-demo");
  await button(retry, "Probar demo").click();
  await retry.getByRole("alert").waitFor();
  await selected(retry, "Synthwave");
  assert.equal(await retry.getByRole("spinbutton").inputValue(), "32");
  await button(retry, "Probar demo").click();
  await retry.getByTestId("app-launch-outcome").filter({ hasText: "No se ha creado ningún vídeo" }).waitFor();
  const retried = await answers(retry);
  assert.equal(retried.length, 2);
  assert.equal(retried[0], retried[1]);
  assert.equal(resolveAppLaunchAnswer(demoOffer, retried[1])?.maximumMicrounits, 166_400);
  await retry.close();

  // Desktop, Spanish, light: prefilled prompt, Automatic chosen, collapsed settings, ready price.
  const desktop = await open({ width: 900, height: 900 }, "lang=es");
  await desktop.getByTestId("app-launch-price").filter({ hasText: "Hasta 0,156 Créditos" }).waitFor();
  assert.equal(await desktop.getByRole("button", { name: "Crear vídeo", exact: true }).isEnabled(), true);
  assert.equal(await desktop.getByTestId("launch-option-style-auto").getAttribute("data-pressed") !== null, true);
  await noOverflow(desktop, "desktop");
  await desktop.screenshot({ path: path.join(output, "desktop-es-light.png"), animations: "disabled" });
  await desktop.getByTestId("launch-section-more").getByText("Más ajustes").click();
  await desktop.getByLabel("Duración").waitFor();
  await desktop.getByTestId("launch-option-style-3D").click();
  await desktop.getByTestId("app-launch-price").filter({ hasText: "Hasta 0,156 Créditos" }).waitFor();
  await desktop.getByLabel("Duración").fill("60");
  await desktop.getByTestId("app-launch-price").filter({ hasText: "Hasta 0,312 Créditos" }).waitFor();
  await desktop.screenshot({ path: path.join(output, "desktop-es-open.png"), animations: "disabled" });
  await desktop.getByRole("button", { name: "Crear vídeo", exact: true }).click();
  await desktop.getByTestId("app-launch-outcome").waitFor();
  const launched = await desktop.evaluate(() => window.__launched);
  assert.equal(launched.maximum, 312_000);
  assert.equal(launched.values.style, "3D");
  assert.equal(launched.values.seconds, 60);
  await desktop.screenshot({ path: path.join(output, "desktop-es-launched.png"), animations: "disabled" });
  await desktop.close();

  // Mobile, English, dark, settings open.
  const mobile = await open({ width: 390, height: 900 }, "lang=en&dark=1&open=1");
  await mobile.getByTestId("app-launch-price").filter({ hasText: "Up to 0.156 Credits" }).waitFor();
  await noOverflow(mobile, "mobile");
  await mobile.screenshot({ path: path.join(output, "mobile-en-dark.png"), animations: "disabled", fullPage: true });
  await mobile.close();

  // Empty prompt: nothing to launch yet. Short balance and unavailable price both block it.
  const empty = await open({ width: 900, height: 900 }, "lang=en&state=empty");
  assert.equal(await empty.getByRole("button", { name: "Create video", exact: true }).isDisabled(), true);
  await empty.getByTestId("app-launch-price").filter({ hasText: "Complete the required fields to see the price." }).waitFor();
  await empty.close();
  const short = await open({ width: 900, height: 900 }, "lang=en&state=short");
  await short.getByTestId("app-launch-short").waitFor();
  assert.equal(await short.getByRole("button", { name: "Create video", exact: true }).isDisabled(), true);
  await short.screenshot({ path: path.join(output, "desktop-en-short.png"), animations: "disabled" });
  await short.close();
  const unavailable = await open({ width: 900, height: 900 }, "lang=en&state=unavailable");
  await unavailable.getByTestId("app-launch-price").filter({ hasText: "Price unavailable right now." }).waitFor();
  assert.equal(await unavailable.getByRole("button", { name: "Create video", exact: true }).isDisabled(), true);
  await unavailable.close();

  // Demo card: a visible note before approving and an outcome that says nothing was launched.
  const demo = await open({ width: 900, height: 900 }, "lang=es&demo=1");
  await demo.getByTestId("app-launch-demo").filter({ hasText: "Demo: no se lanza ni se cobra nada." }).waitFor();
  await demo.screenshot({ path: path.join(output, "desktop-es-demo.png"), animations: "disabled" });
  await demo.getByTestId("app-launch-price").filter({ hasText: "Hasta 0,156 Créditos" }).waitFor();
  await demo.getByRole("button", { name: "Crear vídeo", exact: true }).click();
  await demo.getByTestId("app-launch-outcome").filter({ hasText: "no se lanzó ni se cobró nada" }).waitFor();
  await demo.screenshot({ path: path.join(output, "desktop-es-demo-approved.png"), animations: "disabled" });
  await demo.close();
  const demoEn = await open({ width: 390, height: 900 }, "lang=en&demo=1&state=outcome");
  await demoEn.getByTestId("app-launch-outcome").filter({ hasText: "Demo: nothing was launched or charged." }).waitFor();
  await demoEn.close();

  assert.deepEqual(errors, [], "The card must not raise page errors");
  console.log(`App launch card verified in a real browser. Screenshots: ${output}`);
} finally {
  await browser?.close();
  await server.close();
}
