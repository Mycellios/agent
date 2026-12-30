import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

process.env.RAKAZO_PROJECT_LOCAL = "1";
const output = path.resolve(process.argv.find(arg => arg.startsWith("--output="))?.slice(9) ?? "onboarding-team-proof");
await mkdir(output, { recursive: true });
const root = path.resolve("apps/web");
process.chdir(root);
const server = await createServer({ root, envFile: false, configFile: path.join(root, "vite.config.ts"),
  optimizeDeps: { entries: [path.join(root, "e2e/fixtures/onboarding-team.tsx")] },
  server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "isolated-team-onboarding", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith("/__onboarding_team")) return next();
      const html = await server.transformIndexHtml(req.url, '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/onboarding-team.tsx"></script></body></html>');
      res.setHeader("content-type", "text/html"); res.end(html);
    });
  } }] });
let browser;
const proof = { passed: false, realPage: true, defaultProviderPreserved: false, profileOnly: false, oldServerFailsClosed: false, retryWithoutDuplicates: false, externalRequests: 0, paidInferenceCalls: 0, productionAccess: false };
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch(existsSync("/usr/bin/chromium") ? { executablePath: "/usr/bin/chromium" } : {});
  const errors = [], unexpected = [];
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  page.on("pageerror", error => errors.push(error.message));
  let freeAttempts = 0;
  const welcomes = [];
  let needsModel = false, unavailable = false, oldServer = false, interrupted = false;
  const codexOnly = [{ id: "codex", name: "Codex", available: true }];
  let engineList = codexOnly, installs = 0;
  let failAccountRead = false;
  let bots = [], connects = 0, creates = [], normalCreates = 0, mycelliosModels = [], enables = [], roles = [];
  const mycelliosConnection = { id: "fixture-mycellios", provider: "openai-compatible", label: "Mycellios", baseUrl: "https://www.mycellios.com/v1", modelId: "fixture-paid", enabledModelIds: ["fixture-paid"], hasKey: true };
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { unexpected.push(url.origin); return route.abort(); }
    if (url.pathname === "/api/auth/capabilities") return route.fulfill({ json: { mycelliosAccount: true, sso: null, passwordAuth: true } });
    const rpc = url.pathname.split("/rpc/")[1];
    if (!rpc) {
      if (/^\/(?:agent\/)?(?:api|v1|mobile|public)\//.test(url.pathname)) { unexpected.push(url.pathname); return route.abort(); }
      return route.continue();
    }
    const result = json => route.fulfill({ json: { json } });
    switch (rpc) {
      case "me":
        if (failAccountRead) return route.fulfill({ status: 503, json: { json: {
          code: "SERVICE_UNAVAILABLE", status: 503, message: "Synthetic outage",
        } } });
        return result({ userId: "fixture-owner", spaceId: "fixture-space", needsSignupSurvey: false, needsModel, billingEnabled: false, defaultProvider: needsModel ? null : "fixture-personal", defaultModel: needsModel ? null : "fixture-model" });
      case "models/list": return result([
        { provider: "openai-codex", providerName: "ChatGPT", id: "fixture-codex", label: "Fixture Codex", billing: "Subscription", auth: "oauth", subscription: true, signIn: "device-code", oauthLabel: "Sign in with ChatGPT" },
        { provider: "anthropic", providerName: "Anthropic", id: "fixture-claude", label: "Fixture Claude", billing: "Subscription", auth: "both", subscription: true, signIn: "auth-url", oauthLabel: "Sign in with Claude" },
      ]);
      case "models/mycelliosModels": return result(mycelliosModels);
      case "models/connect": { const input = request.postDataJSON().json; enables.push(input); return result({ ...mycelliosConnection, enabledModelIds: input.enabledModelIds }); }
      case "models/setRole": { const input = request.postDataJSON().json; roles.push(input); return result({ primary: input.primary, backups: [] }); }
      case "bots/welcome":
        if (needsModel) assert.equal(bots.find(bot => bot.id === request.postDataJSON().json.botId)?.modelProvider, "device");
        welcomes.push(request.postDataJSON().json.botId);
        return result({ queued: true });
      case "bots/setComputer":
        assert.deepEqual(request.postDataJSON().json, { botId: bots[0].id, mode: "dedicated" });
        bots[0].computerMode = "dedicated";
        return result(bots[0]);
      case "bots/update": {
        const { botId, ...patch } = request.postDataJSON().json;
        assert.equal(botId, bots[0].id);
        assert.equal(patch.modelProvider, "device");
        assert.equal(patch.modelId, "magnitude-lfm2.5-350m");
        assert.equal(bots[0].computerMode, "dedicated");
        return result(Object.assign(bots[0], patch));
      }
      case "bots/list": return result(bots);
      case "threads/queueState": return result({ messages: [] });
      case "engines/list": return result(engineList);
      case "engines/installOpenCode": installs++; engineList = engineList.map(engine => engine.id === "opencode" ? { ...engine, available: true, canInstall: false } : engine); return result({ installed: true });
      case "models/connectFreeMycellios":
        assert.equal(bots.length, 3);
        assert.deepEqual(request.postDataJSON().json, { expectedUserId: "fixture-owner", expectedSpaceId: "fixture-space" });
        freeAttempts++;
        if (!unavailable) { needsModel = false; return result({ ...mycelliosConnection, modelId: "mycellios/managed/free" }); }
        return route.fulfill({ status: 503, json: { json: { defined: false, code: "SERVICE_UNAVAILABLE", status: 503, message: "Synthetic unavailable account" } } });
      case "models/connectMycellios":
        connects++;
        if (!unavailable) { needsModel = false; return result(mycelliosConnection); }
        return route.fulfill({ status: 503, json: { json: { defined: false, code: "SERVICE_UNAVAILABLE", status: 503, message: "Synthetic unavailable account" } } });
      case "bots/create": normalCreates++; return route.abort();
      case "bots/createProfile": {
        assert.equal(request.headers()["x-rakazo-space-id"], "fixture-space");
        if (oldServer) return route.fulfill({ status: 404, json: { json: { defined: false, code: "NOT_FOUND", status: 404, message: "Synthetic older server" } } });
        const input = request.postDataJSON().json;
        creates.push(input);
        if (interrupted && bots.length === 1) { interrupted = false; return route.abort(); }
        const bot = bots.find(bot => bot.spawnKey === input.spawnKey) ?? { id: `fixture-mico-${bots.length + 1}`, spaceId: "fixture-space", ...input };
        if (!bots.includes(bot)) bots.push(bot);
        return result(bot);
      }
      default: unexpected.push(rpc); return route.abort();
    }
  });
  async function open(query = "") {
    await page.goto(origin + "/__onboarding_team?start=" + encodeURIComponent("/onboarding/team?builder=1") + query.replace("?", "&"));
    await expect(page.getByTestId("onboarding-team")).toBeVisible();
  }
  async function gallery() { await page.getByRole("button", { name: "Or start from a role", exact: true }).click(); }
  async function createSEO() { await gallery(); await page.getByRole("button", { name: "Create and open this team: SEO", exact: true }).click(); }
  // A failed read is not an empty account or an invitation to bypass first run.
  failAccountRead = true;
  await page.goto(origin + "/__onboarding_team?lang=es");
  await expect(page.getByRole("alert")).toContainText(
    "No se han podido cargar tu cuenta y tus Micos",
  );
  await expect(page.getByTestId("team-created")).toHaveCount(0);
  assert.deepEqual(creates, []);
  assert.equal(connects, 0);
  await page.screenshot({ path: path.join(output, "account-read-error.png") });
  failAccountRead = false;
  // Direct entry creates the entire team before trying the free-only connection.
  needsModel = true;
  unavailable = true;
  await page.getByRole("button", { name: "Reintentar", exact: true }).evaluate((button) => {
    button.click();
    button.click();
  });
  await expect(page.getByTestId("team-created")).toBeVisible();
  assert.equal(creates.length, 3);
  assert.equal(new Set(creates.map((input) => input.spawnKey)).size, 3);
  proof.accountReadRecovered = true;
  await expect(page.getByRole("status").first()).toContainText("La IA gratuita no está disponible");
  assert.deepEqual(welcomes, []);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole("status").first()).toContainText("La IA gratuita no está disponible");
  assert.equal(creates.length, 3);
  await page.locator("summary").first().click();
  await expect(page.getByRole("checkbox").first()).toBeVisible();
  await expect(page.locator('a[href="https://www.mycellios.com/terms"]')).toBeVisible();
  await expect(page.locator("details button").last()).toBeVisible();
  await page.locator("summary").first().click();
  const draft = page.locator("textarea").first();
  await draft.fill("Organiza mi semana");
  await draft.press("Enter");
  await expect(draft).toHaveValue("Organiza mi semana");
  await page.screenshot({ path: path.join(output, "free-unavailable-es.png") });
  assert.equal(freeAttempts, 2);
  assert.equal(connects, 0);
  assert.equal(installs, 0);
  assert.equal(roles.length, 0);
  assert.equal(enables.length, 0);
  assert.equal(creates.length, 3);
  assert(creates.every(input => !input.agentEngine && !input.model && input.expectedUserId === "fixture-owner"));
  unavailable = false;
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Usar mi suscripción de IA" })).toBeHidden();
  await expect(draft).toHaveValue("Organiza mi semana");
  await expect(page.getByTestId("team-created")).toHaveAttribute("data-sent", "false");
  assert.equal(freeAttempts, 3);
  await expect.poll(() => welcomes).toEqual([bots[0].id]);
  assert.equal(creates.length, 3);
  // Disconnecting an existing default team must not silently opt it back in.
  needsModel = true;
  await page.goto(origin + "/__onboarding_team");
  await expect(page.getByRole("button", { name: "Connect free AI" })).toBeVisible();
  assert.equal(freeAttempts, 3);
  proof.noReconnectAfterDisconnect = true;
  await page.addInitScript(() => {
    if (!location.search.includes("desktop=1")) return;
    let inspected = false, loaded, job, stop, first = true;
    const modelId = "magnitude-lfm2.5-350m";
    window.mycelliosDesktop = {
      localModels: {
        status: async () => ({
          supported: true, inspected, hardware: { tier: "weak", memoryMiB: 32102 },
          recommended: "qwen3.5-0.8b", loaded, job,
          magnitudeAuto: { modelId, downloadBytes: loaded ? 0 : 400000000 },
          models: [
            { id: "qwen3.5-0.8b", fit: "fast", installed: false, speed: { measured: false } },
            { id: modelId, engine: "magnitude", fit: "slower", installed: loaded === modelId,
              speed: { measured: loaded === modelId, generation: 17.4 } },
          ],
        }),
        inspect: async () => { inspected = true; },
        install: async id => {
          if (id !== modelId) throw new Error("Expected the concrete Magnitude recommendation");
          if (first) {
            first = false;
            job = { phase: "download", modelId: id, downloaded: 13000000, total: 1000000000 };
            await new Promise(resolve => { stop = resolve; });
            job = undefined;
            return;
          }
          loaded = id;
        },
        cancel: async () => stop(),
      },
      computer: { requestAccess: async () => true, connect: async id => ({ here: id === "fixture-mico-1" }) },
    };
  });
  await page.goto(origin + "/__onboarding_team?desktop=1&lang=es");
  await draft.fill("Keep my draft");
  const localStart = page.getByRole("button", { name: "Iniciar en este equipo", exact: true });
  await localStart.click({ timeout: 5000 });
  await expect(page.getByRole("status").first()).toContainText("13 MB / 1.0 GB");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(localStart).toBeVisible();
  await expect(draft).toHaveValue("Keep my draft");
  assert.equal(welcomes.length, 1);
  await localStart.click();
  await expect.poll(() => welcomes).toEqual([bots[0].id, bots[0].id]);
  await expect(draft).toHaveValue("Keep my draft");
  await expect(page.getByTestId("team-created")).toHaveAttribute("data-sent", "false");
  assert.equal(needsModel, true);
  assert.equal(freeAttempts, 3);
  proof.deviceWithoutDefault = true;
  proof.weakDesktopMagnitude = true;
  proof.directEntryDuringOutage = true;
  proof.manualFreeRecovery = true;
  proof.welcomeAfterRecovery = true;
  bots = []; creates = []; needsModel = true; interrupted = true;
  await page.goto(origin + "/__onboarding_team");
  await expect(page.getByRole("alert")).toContainText("Could not create your team");
  assert.equal(bots.length, 1);
  await page.reload();
  await expect(page.getByRole("button", { name: "Connect free AI" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use my AI subscription" })).toBeVisible();
  await draft.fill("Keep this draft");
  await draft.press("Enter");
  await expect(draft).toHaveValue("Keep this draft");
  assert.equal(bots.length, 1);
  assert.equal(freeAttempts, 3);
  proof.interruptedEntry = true;
  bots = []; creates = []; needsModel = false;
  // A configured personal model still reaches the team builder and is never replaced.
  await open();
  await expect(page.getByText("Creating your team uses no credits. You choose when to start.", { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(output, "team-first-run-en.png") });
  await page.getByRole("textbox").fill("Review customer requests");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  for (const answer of ["Support", "A small team", "Draft work for me to review"]) {
    await page.getByRole("button", { name: answer, exact: true }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  }
  await page.screenshot({ path: path.join(output, "team-proposal-en.png") });
  await page.getByRole("button", { name: "Create and open this team", exact: true }).click();
  await expect(page.getByTestId("team-created")).toBeVisible();
  assert.equal(connects, 0); assert.equal(bots.length, 3); assert.equal(normalCreates, 0);
  assert(creates.every(input => !input.model && !input.agentEngine && input.computerMode === "isolated" && input.expectedUserId === "fixture-owner"));
  proof.defaultProviderPreserved = true; proof.profileOnly = true;
  bots = []; creates = [];
  await open();
  await page.getByRole("button", { name: "Start with one Mico", exact: true }).click();
  await expect(page.getByTestId("team-created")).toBeVisible();
  assert.equal(creates.length, 0);
  // Account discovery failure never creates profiles or selects another payer.
  bots = []; creates = []; needsModel = true; unavailable = true;
  await open(); await createSEO();
  await expect(page.getByRole("alert")).toContainText("No credits were spent.");
  assert.equal(bots.length, 0); assert.equal(creates.length, 0); assert.equal(connects, 1);
  await page.screenshot({ path: path.join(output, "team-credit-recovery.png") });
  unavailable = false; needsModel = false; oldServer = true;
  await page.getByRole("button", { name: "Create and open this team: SEO", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not create the team.");
  assert.equal(bots.length, 0); assert.equal(normalCreates, 0); proof.oldServerFailsClosed = true;
  oldServer = false; interrupted = true;
  await page.getByRole("button", { name: "Create and open this team: SEO", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not create the team.");
  assert.equal(bots.length, 1);
  await page.getByRole("button", { name: "Create and open this team: SEO", exact: true }).click();
  await expect(page.getByTestId("team-created")).toBeVisible();
  assert.equal(bots.length, 3); assert.equal(new Set(bots.map(bot => bot.spawnKey)).size, 3);
  proof.retryWithoutDuplicates = true;
  // Installed-account selection after a proposal must retain every role.
  bots = []; creates = []; needsModel = true;
  const connectionsBeforeNativeChoice = connects;
  await open();
  await page.getByRole("textbox").fill("Review customer requests");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  for (const answer of ["Support", "A small team", "Draft work for me to review"]) {
    await page.getByRole("button", { name: answer, exact: true }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  }
  await page.getByRole("button", { name: "Use your own provider", exact: true }).click();
  await page.getByRole("button", { name: "Use my account", exact: true }).click();
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await expect(page.getByTestId("team-created")).toBeVisible();
  assert.equal(bots.length, 3); assert.equal(connects, connectionsBeforeNativeChoice);
  assert(creates.every(input => input.agentEngine === "codex" && input.computerMode === "team" && input.expectedUserId === "fixture-owner"));
  proof.installedAccountPreservesTeam = true;
  needsModel = false;
  bots = []; await page.setViewportSize({ width: 390, height: 844 });
  await open("?lang=es");
  await expect(page.getByRole("heading", { name: "¿Qué debe hacer tu equipo?", exact: true })).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(output, "team-first-run-es-mobile.png") });
  await page.evaluate(() => { document.documentElement.classList.add("dark"); document.documentElement.dataset.theme = "dark"; });
  await page.screenshot({ path: path.join(output, "team-first-run-es-mobile-dark.png") });
  // The connection step uses the same grouped rows and a single back link.
  await page.setViewportSize({ width: 1100, height: 840 });
  await page.getByRole("button", { name: "Usa tu propio proveedor", exact: true }).click();
  await expect(page.getByTestId("connection-path")).toBeVisible();
  await page.screenshot({ path: path.join(output, "connection-path-es-dark.png") });
  await page.getByRole("button", { name: "Poner una clave API", exact: true }).click();
  await page.screenshot({ path: path.join(output, "connection-key-es-dark.png") });
  assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
  proof.passed = true;
  await writeFile(path.join(output, "qualification.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(proof));
} finally { await browser?.close(); await server.close(); }
