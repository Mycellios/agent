import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

process.env.RAKAZO_PROJECT_LOCAL = "1";
const configured = process.argv.find(arg => arg.startsWith("--output="))?.slice(9);
const output = path.resolve(configured ?? "build/chat-flow-proof");
await mkdir(output, { recursive: true });
const root = path.resolve("apps/web");
process.chdir(root);
const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "isolated-chat-fluidity", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith("/__chat_flow")) return next();
      const html = await server.transformIndexHtml(req.url, '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/chat-fluidity.tsx"></script></body></html>');
      res.setHeader("content-type", "text/html"); res.end(html);
    });
  } }] });
let browser;
const proof = { kind: "real-components-synthetic-events", scenarios: [], benchmarks: {}, limitations: ["No live model or OAuth provider", "No installed Desktop acceptance", "Development browser timings are not production/model latency"] };
try {
  await server.listen();
  const executablePath = process.env.WORKSPACE_UI_CHROMIUM ?? (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  browser = await chromium.launch(executablePath ? { executablePath } : existsSync(chromium.executablePath()) ? {} : { channel: "chrome" });
  const base = `http://127.0.0.1:${server.httpServer.address().port}/__chat_flow`;
  const errors = [];
  const consoleErrors = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    window.__messageEntrances = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      if (timing?.duration === 500 && this.matches("[data-message-id]")) {
        window.__messageEntrances.push({
          id: this.getAttribute("data-message-id"),
          transform: frames[0].transform,
        });
      }
      return animate.call(this, frames, timing);
    };
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await page.route("**/rpc/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ json: [] }) }));
  const open = async (query = "") => {
    await page.goto(base + query);
    await expect(page.locator("textarea")).toBeVisible();
    await page.waitForFunction(() => !!window.__chatFlow);
  };
  const send = async text => {
    await page.locator("textarea").fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByTestId("pending-message")).toContainText(text);
    await expect(page.locator("textarea")).toHaveValue("");
  };
  await open();
  await send("A message shown before the server acknowledges it");
  assert.equal(await page.evaluate(() => window.__chatFlow.metrics().sends), 1);
  await page.screenshot({ path: path.join(output, "pending-desktop.png") });
  await page.evaluate(() => window.__chatFlow.acknowledge(true));
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  await expect(page.getByText("A message shown before the server acknowledges it", { exact: true })).toHaveCount(1);
  proof.scenarios.push("immediate pending row with delayed HTTP; SSE-before-HTTP has one bubble");
  await send("Acknowledged before its event");
  await page.evaluate(() => window.__chatFlow.acknowledge(false));
  await expect(page.getByText("Acknowledged before its event", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  proof.scenarios.push("HTTP-before-SSE preserves one message and exact durable ID");
  await send("Keep this draft on failure");
  await page.evaluate(() => window.__chatFlow.reject());
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  await expect(page.locator("textarea")).toHaveValue("Keep this draft on failure");
  proof.scenarios.push("rejected send removes local row and restores its draft");
  await open();
  await send("Pending in the first conversation only");
  await page.evaluate(() => window.__chatFlow.changeThread());
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  await page.evaluate(() => window.__chatFlow.acknowledge(true));
  await expect(page.getByText("Pending in the first conversation only", { exact: true })).toHaveCount(0);
  proof.scenarios.push("navigation and late acknowledgement do not leak into another chat");
  await open();
  await send("Private account draft");
  await page.evaluate(() => window.__chatFlow.changeScope());
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  proof.scenarios.push("account/Space change hides another scope's pending send");

  for (const [mode, query] of [["immediate", "?immediate"], ["frame", ""]]) {
    await open(query);
    proof.benchmarks[mode] = await page.evaluate(() => window.__chatFlow.burst());
    await expect(page.getByText(proof.benchmarks[mode].finalText.trim(), { exact: true })).toHaveCount(1);
  }
  assert.equal(proof.benchmarks.immediate.events, proof.benchmarks.frame.events);
  assert.ok(proof.benchmarks.frame.paints < proof.benchmarks.immediate.paints, "presentation must coalesce actual progress events");
  proof.scenarios.push("every event reduced; identical complete reply with fewer presentation commits");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const reply = 'La respuesta aparece mientras llega.\n\n- Mensaje visible al enviar.\n- El historial mantiene su posición.\n\n```ts\nconst state = "streaming";\n```';
  await page.evaluate(text => {
    window.__chatFlow.emit({ type: "run.started", runId: "visual-run", payload: { trigger: "user" } });
    window.__chatFlow.emit({ type: "thread.progress", runId: "visual-run", payload: { text, streaming: true } });
  }, reply);
  await expect(page.locator(".rk-chat-markdown-streaming")).toHaveCount(1);
  await page.screenshot({ path: path.join(output, "streaming-mobile.png"), animations: "disabled" });
  const liveHeight = await page.locator('[data-message-id="progress:visual-run"]').evaluate(el => el.getBoundingClientRect().height);
  await page.evaluate(text => {
    window.__chatFlow.emit({ type: "thread.message.created", runId: "visual-run", payload: { messageId: "visual-final", role: "bot", blocks: [{ kind: "text", text }] } });
    window.__chatFlow.emit({ type: "run.completed", runId: "visual-run", payload: {} });
  }, reply);
  await expect(page.locator(".rk-chat-markdown-streaming")).toHaveCount(0);
  const settled = await page.locator('[data-message-id="visual-final"]').evaluate(el => ({
    height: el.getBoundingClientRect().height,
    animations: el.getAnimations().map(animation => animation.effect.getTiming().delay),
  }));
  assert.ok(settled.animations.every(delay => delay < 0), "streamed text must not replay its entry animation");
  assert.ok(Math.abs(settled.height - liveHeight) <= 2, `stream completion changed height: ${liveHeight} -> ${settled.height}`);
  proof.streamCompletion = { liveHeight, finalHeight: settled.height, entryAnimations: settled.animations.length };
  await page.screenshot({ path: path.join(output, "completed-mobile.png"), animations: "disabled" });
  proof.scenarios.push("formatted reply completion preserves height and does not replay motion");

  const quote = "La respuesta aparece mientras llega.\n\n> Una cita conserva su posición.";
  await page.evaluate(text => {
    window.__chatFlow.emit({ type: "run.started", runId: "quote-run", payload: { trigger: "user" } });
    window.__chatFlow.emit({ type: "thread.progress", runId: "quote-run", payload: { text, streaming: true } });
  }, quote);
  await expect(page.locator(".rk-chat-markdown-streaming")).toHaveCount(1);
  const quoteHeight = await page.locator('[data-message-id="progress:quote-run"]').evaluate(el => el.getBoundingClientRect().height);
  await page.evaluate(text => {
    window.__chatFlow.emit({ type: "thread.message.created", runId: "quote-run", payload: { messageId: "quote-final", role: "bot", blocks: [{ kind: "text", text }] } });
    window.__chatFlow.emit({ type: "run.completed", runId: "quote-run", payload: {} });
  }, quote);
  await expect(page.locator(".rk-chat-markdown-streaming")).toHaveCount(0);
  const quoteSettled = await page.locator('[data-message-id="quote-final"]').evaluate(el => el.getBoundingClientRect().height);
  assert.ok(Math.abs(quoteHeight - quoteSettled) <= 2, "nested final-block spacing must not change at completion");
  proof.quotedCompletion = { liveHeight: quoteHeight, finalHeight: quoteSettled };
  proof.scenarios.push("quoted reply completion preserves nested final-block spacing");

  await open("?natural");
  await page.evaluate(() => {
    window.__chatFlow.emit({
      type: "thread.message.created", payload: {
        messageId: "symbol-reply", role: "bot", blocks: [
          { kind: "steps", steps: [{ label: "Check", count: 1 }] },
          { kind: "text", text: "✅" },
        ],
      },
    });
    for (const [index, status] of ["reported", "failed"].entries()) {
      window.__chatFlow.emit({
        type: "thread.message.created", payload: {
          messageId: `routine-${index}`, role: "bot", blocks: [{
            kind: "routine_run", routineId: "routine-qa", fromBotId: "bot-1",
            routineName: "Revisión de disponibilidad, documentación y seguimiento del proyecto",
            taskId: "routine-task", runId: `test-run-${index}`, status,
          }],
        },
      });
    }
  });
  await expect(page.locator('[data-message-id="symbol-reply"]')).toContainText("✅");
  assert.ok(await page.evaluate(() => window.__messageEntrances.some(entry =>
    entry.id === "symbol-reply" && entry.transform === "translateY(8px)")),
  "a reply that first appears complete must also enter over 500 ms");
  const routineToggle = page.getByTestId("background-activity").getByRole("button");
  await expect(routineToggle).toHaveText(/1 failure/);
  await expect(routineToggle).toHaveAttribute("aria-expanded", "false");
  await page.evaluate(() => window.__chatFlow.jump("routine-1"));
  await expect(routineToggle).toHaveAttribute("aria-expanded", "true");
  const failedRun = page.locator('[data-message-id="routine-1"]');
  await expect(failedRun).toBeInViewport();
  await expect(failedRun.locator('[data-outcome="failed"]')).toBeVisible();
  assert.equal(await failedRun.evaluate(row => row.scrollWidth > row.clientWidth), false);
  await page.screenshot({ path: path.join(output, "routine-jump-mobile.png"), animations: "disabled" });
  proof.scenarios.push("natural replies keep emoji and a mobile routine jump reveals the exact failed run");

  await open("?empty-failure");
  await expect(page.getByRole("heading", { name: "The last run failed before saving a message." })).toBeVisible();
  await expect(page.getByText("What shall we work on?")).toHaveCount(0);
  await expect(page.getByTestId("composer-error")).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, "empty-failed-run-mobile.png"), animations: "disabled" });
  proof.scenarios.push("a failed run with no messages shows its state and recovery controls on mobile");

  for (const [name, width, height, theme, reducedMotion] of [
    ["desktop-light", 1280, 900, "light", "no-preference"],
    ["mobile-light", 390, 844, "light", "no-preference"],
    ["mobile-dark-reduced", 390, 844, "dark", "reduce"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion });
    await open();
    await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
    assert.deepEqual(await page.evaluate(() => window.__messageEntrances), []);
    const text = "This moves to the right";
    const composer = page.locator("textarea");
    if (reducedMotion === "reduce") {
      await send(text);
      await expect(page.locator("[data-chat-flight]")).toHaveCount(0);
      await page.evaluate(() => window.__chatFlow.acknowledge(true));
    } else {
      await page.evaluate(() => {
        window.__sentFlight = null;
        const input = document.querySelector("textarea").getBoundingClientRect();
        const observer = new MutationObserver((records) => {
          const flight = records.flatMap(record => [...record.addedNodes]).find(node =>
            node instanceof HTMLElement && node.hasAttribute("data-chat-flight"));
          if (!flight) return;
          observer.disconnect();
          const points = [];
          let reachedConfirmed = false;
          let animatedTransform = false;
          let direct = true;
          let animatedDestination;
          const sample = () => {
            if (!flight.isConnected) {
              const target = document.querySelector('[data-message-id^="sent-"] [data-testid="message-user-bubble"]');
              window.__sentFlight = {
                points, reachedConfirmed, animatedTransform, direct, animatedDestination,
                destination: target?.getBoundingClientRect().left, inputLeft: input.left, inputTop: input.top,
              };
              return;
            }
            const {left, top} = flight.getBoundingClientRect();
            points.push({left, top});
            reachedConfirmed ||= Boolean(document.querySelector('[data-message-id^="sent-"] [data-chat-flight-target]'));
            for (const animation of flight.getAnimations()) {
              const finalTransform = animation.effect.getKeyframes().at(-1)?.transform;
              if (!finalTransform) continue;
              animatedTransform = true;
              direct &&= animation.effect.getTiming().easing === "linear";
              animatedDestination = new DOMMatrixReadOnly(finalTransform).m41;
            }
            if (points.length === 3) window.__chatFlow.acknowledge(true);
            requestAnimationFrame(sample);
          };
          sample();
        });
        observer.observe(document.body, {childList: true});
      });
      await composer.fill(text);
      await composer.press("Enter");
      await page.waitForFunction(() => window.__sentFlight !== null);
      const flight = await page.evaluate(() => window.__sentFlight);
      assert.ok(Math.abs(flight.points[0].left - flight.inputLeft) < 25);
      assert.ok(Math.abs(flight.points[0].top - flight.inputTop) < 25);
      assert.ok(flight.reachedConfirmed, "the same moving bubble must adopt the confirmed row");
      assert.ok(flight.animatedTransform, "the browser must animate the bubble transform");
      assert.ok(flight.direct, "the outgoing transform must keep linear motion after confirmation");
      assert.ok(flight.destination > flight.inputLeft + 12, "the bubble must travel to the right");
      assert.ok(Math.abs(flight.animatedDestination - flight.destination) <= 1, "the moving bubble must land at its destination");
      await expect(page.locator("[data-chat-flight]")).toHaveCount(0);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const confirmed = page.locator('[data-message-id^="sent-"]').getByTestId("message-user-bubble");
    await expect(confirmed).toHaveText(text);
    await page.evaluate(() => {
      window.__chatFlow.emit({ type: "thread.progress", payload: { text: "First reply text", streaming: true } });
    });
    await expect(page.locator(".rk-chat-markdown-streaming")).toHaveText("First reply text");
    await page.evaluate(() => window.__chatFlow.emit({
      type: "thread.progress", payload: { text: "First reply text keeps growing", streaming: true },
    }));
    await expect(page.locator(".rk-chat-markdown-streaming")).toHaveText("First reply text keeps growing");
    const motion = await page.evaluate(() => window.__messageEntrances);
    if (reducedMotion === "reduce") {
      assert.deepEqual(motion, []);
    } else {
      assert.deepEqual(motion.map(entry => [entry.id, entry.transform]),
        [["progress:run-1", "translateY(8px)"]]);
    }
    await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
    const chat = page.getByTestId("transcript");
    await expect.poll(() => chat.evaluate(el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBe(0);
    await chat.evaluate(el => { el.scrollTop = 500; });
    await page.getByRole("button", { name: "Jump to latest" }).waitFor({ state: "visible" });
    await page.evaluate(() => window.__chatFlow.emit({ type: "thread.progress", payload: { text: "Streaming while reading history", streaming: true } }));
    await expect.poll(() => chat.evaluate(el => el.scrollTop)).toBe(500);
    proof.scenarios.push(`${name}: send moves from the input to the confirmed bubble; reply enters once; reduced motion and history position respected`);
  }
  await page.setViewportSize({width:1280,height:900});
  await page.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:new URL(base).origin});
  await open("?diagnostic");
  const diagnostic = page.getByTestId("composer-error");
  await expect(diagnostic).toContainText("Mycellios could not confirm what your PC completed.");
  await expect(diagnostic.getByRole("button", { name: "View original message", exact: true })).toHaveCount(0);
  await page.locator("textarea").fill("Keep this unsent draft");
  await diagnostic.locator("summary").click();
  await expect(page.getByTestId("composer-error-retry")).toHaveCount(0);
  await diagnostic.getByRole("button",{name:"Copy diagnostics",exact:true}).click();
  await expect(diagnostic.getByRole("button",{name:"Copied",exact:true})).toBeVisible();
  const copied=JSON.parse(await page.evaluate(()=>navigator.clipboard.readText()));
  assert.equal(copied.schema,"mycellios-run-diagnostics/1");
  assert.equal(copied.runId,"cm00000000000000000000002");
  assert.equal(copied.operationId,"12345678-1234-4321-8765-123456789abc");
  assert.equal(copied.code,"desktop_disconnected");
  assert.equal(copied.outcome,"unconfirmed");
  assert.equal(JSON.stringify(copied).includes("Keep this unsent draft"),false);
  await expect(page.locator("textarea")).toHaveValue("Keep this unsent draft");
  assert.equal(await page.evaluate(()=>window.__chatFlow.metrics().sends),0);
  await page.screenshot({path:path.join(output,"desktop-interruption-diagnostics.png"),animations:"disabled"});
  proof.scenarios.push("safe diagnostic copied from the real composer without sending, retrying or clearing its draft");
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  proof.passed = true;
  await writeFile(path.join(output, "verification.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ ...proof, benchmarks: Object.fromEntries(Object.entries(proof.benchmarks).map(([key, { finalText, ...metrics }]) => [key, metrics])) }, null, 2));
} finally {
  await browser?.close(); await server.close();
}
