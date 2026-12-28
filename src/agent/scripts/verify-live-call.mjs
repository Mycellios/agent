// From src/agent: node --conditions=development --import tsx scripts/verify-live-call.mjs
// No external services, real microphone, paid inference or stored recordings.
import assert from "node:assert/strict";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { startRelay } from "./live-call-fixture.mjs";

const output = process.argv.find((arg) => arg.startsWith("--output="))?.slice(9);
const capture = output ? path.resolve(output) : undefined;
if (capture) await mkdir(capture, { recursive: true });
const root = path.resolve("apps/web");
const font = await realpath("node_modules/@fontsource-variable/geist");
const relay = await startRelay();
process.env.MYCELLIOS_PROJECT_LOCAL = "1";
process.env.API_PROXY_TARGET = relay.url;
process.env.APP_BASE_PATH = "/";
process.chdir(root);
let server, browser;
const errors = [];
let origin;
const check = async (read, value, timeout = 6000) => expect.poll(read, { timeout }).toEqual(value);
const screen = async (page, name) => {
  if (capture) await page.screenshot({ path: path.join(capture, name + ".png") });
};

async function placeCall(width, height, options = "") {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
    hasTouch: width < 1000,
    serviceWorkers: "block",
    locale: "es-ES",
  });
  page.setDefaultTimeout(6500);
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text().slice(0, 320));
  });
  await page.addInitScript(() => {
    window.offlineCallTest = true;
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.pathname.startsWith("/mobile/")) return route.continue();
    errors.push("Nonlocal request blocked: " + url.origin);
    return route.abort();
  });
  await page.goto(origin + "/e2e/fixtures/live-call.html?" + options, { timeout: 60000 });
  await page.getByTestId("place-call").click({ timeout: 60000 });
  const live = page.locator(".mico-live");
  await expect(live).toHaveAttribute("data-phase", "listening", { timeout: 18000 });
  const session = relay.sessions.at(-1);
  await check(() => session?.played, 1);
  await check(() => session.frames > 5, true);
  return { page, live, session };
}

async function layout(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".mico-orb [data-mico-avatar]")).toBeVisible({ timeout: 15000 });
  const size = await page.locator(".mico-live").evaluate((dialog) => {
    const footer = dialog.querySelector("footer").getBoundingClientRect();
    const header = dialog.querySelector("header").getBoundingClientRect();
    const title = dialog.querySelector(".mico-live-title").getBoundingClientRect();
    const controls = [...dialog.querySelectorAll("footer button span")].map((n) =>
      n.getBoundingClientRect(),
    );
    const center = controls.map((r) => r.left + r.width / 2);
    const labelsFit = [...dialog.querySelectorAll("footer button")].every((button) => {
      const text = button.lastChild;
      if (!text || text.nodeType !== Node.TEXT_NODE || text.textContent.trim().includes(" "))
        return true;
      const range = document.createRange();
      range.selectNodeContents(text);
      return range.getClientRects().length <= 1;
    });
    return {
      labelsFit,
      overflow: dialog.scrollWidth - innerWidth,
      fits: title.bottom <= header.bottom && title.top >= header.top,
      header: header.height,
      visible: footer.bottom <= innerHeight + 1 && footer.top >= header.bottom,
      aligned:
        Math.max(...controls.map((r) => r.top)) - Math.min(...controls.map((r) => r.top)) < 1,
      symmetry: Math.abs((center[0] + center[2]) / 2 - center[1]),
      hit: controls.every(
        (r) =>
          r.width >= 44 &&
          r.height >= 44 &&
          r.bottom <= innerHeight &&
          r.left >= 0 &&
          r.right <= innerWidth,
      ),
    };
  });
  await screen(page, name);
  assert.ok(
    size.overflow <= 1 &&
      size.visible &&
      size.fits &&
      size.labelsFit &&
      size.hit &&
      size.aligned &&
      size.symmetry <= 1,
    JSON.stringify({ name, size }),
  );
  console.log(name, size);
}

async function hangUp(page) {
  await page.locator(".mico-live footer button").nth(1).click();
  await expect(page.locator("[data-continuous-voice]")).toHaveCount(0);
  await check(
    () => page.evaluate(() => window.callTest.tracks().every((state) => state === "ended")),
    true,
  );
  await page.close();
}

// This optional check uses the real browser audio clock and the real server
// deadline. Do not accelerate the worklet or infer provider quality from it.
async function soak() {
  const { page, live, session } = await placeCall(390, 844, "dark");
  const elapsed = () => Date.now() - session.startedAt;
  let jobs = 0;
  const at = async (ms) => {
    await delay(Math.max(0, ms - elapsed()));
    assert.equal(session.finished.length, 0, "Unexpected hang-up at " + elapsed());
    assert.equal(relay.sessions.length, 1);
    assert.equal(errors.length, 0);
  };
  const ask = async () => {
    session.speak("Consulta mis tareas pendientes.");
    const count = ++jobs;
    session.reply(null);
    await check(
      () => session.receipts.filter((text) => text.startsWith("STILL WORKING")).length,
      count,
    );
  };
  const complete = async () => {
    await page.evaluate(() => window.callTest.finish());
    await check(() => session.spoken.filter((text) => text.startsWith("Quedan dos")).length, jobs);
  };
  await ask();
  // A slow task spans many spoken turns, navigation and a connection change.
  for (let i = 1; i < 60; i++) {
    await at(i * 30000);
    if (i === 4) {
      await live.locator(".mico-live-header button").first().tap();
      await page.getByTestId("other-chat").tap();
      await expect(page.getByTestId("chat")).toHaveAttribute("data-chat", "other");
    }
    if (i === 6) await page.locator(".mico-live-compact button").first().tap();
    if (i === 11 || i === 31 || i === 52) {
      // Also exercise a connection that still accepts PCM but no longer
      // returns heartbeats. Only retire the old socket, never the new one.
      // Simulate the browser seeing a disconnect while the relay still
      // believes the original peer is alive until its idle deadline.
      if (i === 11) session.lostClose = session.peer;
      if (i === 31) session.unresponsivePeer = session.peer;
      else session.peer.terminate();
      await check(() => session.resumes, i === 11 ? 1 : i === 31 ? 2 : 3, i === 52 ? 6000 : 20_000);
      if (i === 11) assert.ok(session.busyResumes >= 6);
      if (i === 31) assert.equal(session.droppedProbes, 4);
    }
    session.speak("Continuemos con el punto " + i);
    // Give the touch driver a sustained reply to interrupt even on a busy host.
    session.reply("Revisemos el punto " + i + ".", i % 5 ? 360 : 6000);
    if (i % 5 === 0) {
      await expect(live).toHaveAttribute("data-phase", "speaking");
      const bar =
        i === 5
          ? page.locator(".mico-live-compact button").nth(2)
          : live.locator(".mico-interrupt");
      await bar.tap();
      await expect(live).toHaveAttribute("data-phase", "listening");
    }
    if (i === 24) await complete();
    if (i >= 26 && i % 4 === 2) {
      await at(i * 30000 + 3000);
      await ask();
      await complete();
    }
    if (i % 10 === 0) {
      const mute = live.locator("footer button").first();
      await mute.click();
      const silent = session.silent;
      await check(() => session.silent >= silent + 12, true);
      await mute.click();
      console.log("minutes", i / 2, {
        frames: session.frames,
        jobs,
        resumes: session.resumes,
        maxFrameGap: session.maxFrameGap,
      });
    }
  }
  await at(1790000);
  await expect(live.locator(".mico-live-title")).toContainText("Quedan");
  await screen(page, "last-minute");
  await check(() => session.finished.length, 1, 20000);
  await expect(live.getByRole("alert")).toContainText("límite de tiempo");
  const writes = await page.evaluate(() => window.callTest.writes);
  assert.equal(new Set(writes).size, jobs);
  assert.equal(writes.length, jobs);
  assert.equal(session.finished[0].reports, session.responses);
  assert.equal(relay.sessions.length, 1);
  assert.equal(session.resumes, 3);
  assert.ok(session.probes > 500, "Expected heartbeats throughout the call");
  assert.ok(
    session.frames >= 44550 && session.frames <= 45040,
    "Unexpected frame count: " + session.frames,
  );
  console.log("30 minutes", {
    elapsed: elapsed(),
    frames: session.frames,
    maxFrameGap: session.maxFrameGap,
    jobs,
    resumes: session.resumes,
    probes: session.probes,
    busyResumes: session.busyResumes,
    responses: session.responses,
    reports: session.finished[0].reports,
  });
  await screen(page, "time-limit");
  await hangUp(page);
}

async function exercise() {
  const { page, live, session } = await placeCall(1440, 900);
  await layout(page, "desktop");
  const controls = live.locator("footer button");
  const header = live.locator(".mico-live-header button");
  await header.first().focus();
  await page.keyboard.press("Shift+Tab");
  await expect(controls.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(header.first()).toBeFocused();
  await controls.first().click();
  await expect(live).toHaveAttribute("data-muted", "true");
  const silent = session.silent;
  await check(() => session.silent >= silent + 6, true);
  await controls.first().click();
  const audio = session.frames - session.silent;
  await check(() => session.frames - session.silent > audio + 2, true);

  session.speak("¿Qué tareas tengo pendientes?");
  session.reply(null);
  await expect(live.locator(".mico-work")).toBeVisible();
  await check(() => session.receipts.some((text) => text.startsWith("STILL WORKING:")), true);
  await check(() => session.played, 2);
  session.speak("¿Cuándo tengo la reunión?");
  session.reply(null);
  await check(() => session.played, 3);
  assert.equal(session.receipts.filter((text) => text.startsWith("STILL WORKING:")).length, 2);
  session.speak("Mientras tanto, ¿qué es un equinoccio?");
  session.reply("El día y la noche duran aproximadamente lo mismo.", 1800);
  await expect(live).toHaveAttribute("data-phase", "speaking");
  await page.evaluate(() => window.callTest.finish(true));
  await check(() => session.played, 5);
  assert.equal(session.spoken.at(-1), "La reunión es mañana.");
  await page.evaluate(() => window.callTest.finish());
  await check(() => session.played, 6);
  assert.deepEqual(
    session.receipts
      .filter((text) => text.startsWith("NOTICE:"))
      .map((text) => text.split("REPLY: ")[1]),
    ["La reunión es mañana.", "Quedan dos tareas pendientes."],
  );
  assert.equal(await page.evaluate(() => new Set(window.callTest.writes).size), 2);
  assert.equal(session.spoken.at(-1), "Quedan dos tareas pendientes.");
  await layout(page, "completed");
  await header.last().click();
  await page.getByRole("menuitem").first().click();
  await expect(live.locator(".mico-transcript")).toContainText("equinoccio");
  await expect(page.getByRole("menu")).toBeHidden();
  await screen(page, "transcript");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(live).toBeHidden();
  await page.getByTestId("other-chat").click();
  await screen(page, "after-switch");
  await page.locator(".mico-live-compact button").first().click();
  await live.locator(".mico-work button").click();
  await expect(page.getByTestId("chat")).toHaveAttribute("data-chat", "planning");
  await expect(live).toBeHidden();
  await page.getByTestId("place-call").click();
  await expect(live).toBeVisible();
  assert.equal(relay.sessions.length, 1);
  const before = session.frames;
  session.peer.terminate();
  await check(() => session.resumes, 1);
  await check(() => session.frames > before + 6, true);
  assert.equal(await page.evaluate(() => window.callTest.writes.length), 2);
  session.speak("Cuéntame algo.");
  session.reply("Podemos empezar por el primer punto.", 2000);
  await expect(live).toHaveAttribute("data-phase", "speaking");
  await live.locator(".mico-interrupt").click();
  await expect(live).toHaveAttribute("data-phase", "listening");
  const spend = (id) =>
    session.event("response.done", {
      response: {
        id,
        status: "completed",
        usage: {
          input_tokens_details: { audio_tokens: 170000, text_tokens: 0 },
          input_tokens: 170000,
          output_tokens_details: { text_tokens: 1 },
          output_tokens: 1,
          total_tokens: 170001,
        },
      },
    });
  spend("near-limit");
  await expect(live.getByRole("alert")).toContainText("80");
  await screen(page, "near-limit");
  spend("limit");
  await expect(live.getByRole("alert")).toContainText("límite de gasto");
  await screen(page, "limit");
  assert.equal(relay.sessions.length, 1);
  await live.locator(".mico-live-context > button").click();
  await check(() => relay.sessions.at(-1).played, 1);
  assert.equal(relay.sessions.length, 2);
  await hangUp(page);
  assert.equal(session.finished.length, 1);

  for (const [w, h, flags] of [
    [320, 568, "long"],
    [360, 800, "lang=de&long"],
    [390, 844, "dark"],
    [844, 390, "long"],
    [768, 1024, "lang=he&dark"],
  ]) {
    const { page, live, session } = await placeCall(w, h, flags);
    session.speak("¿Puedes darme más información?");
    session.reply("Vamos a revisar los detalles de la reunión de mañana. ".repeat(6));
    await check(() => session.played, 2);
    await layout(page, "call-" + w);
    if (w === 360) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await layout(page, "large-text");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
    await live.locator(".mico-live-header button").first().tap();
    await expect(live).toBeHidden();
    await screen(page, "compact-" + w);
    await page.locator(".mico-live-compact button").first().tap();
    await expect(live).toBeVisible();
    await hangUp(page);
  }
}

try {
  server = await createServer({
    root,
    configFile: path.join(root, "vite.config.ts"),
    optimizeDeps: { entries: ["e2e/fixtures/live-call.html"] },
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      fs: { allow: [path.resolve(root, "../.."), font] },
    },
  });
  await server.listen();
  origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  if (process.argv.includes("--soak")) await soak();
  else await exercise();
  assert.deepEqual(errors, []);
  console.log("Offline calls passed", { sessions: relay.sessions.length });
} catch (error) {
  for (const page of browser?.contexts().flatMap((context) => context.pages()) ?? [])
    await screen(page, "failure").catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await relay.close();
}
