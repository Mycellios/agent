import { once } from "node:events";
import { createServer } from "node:http";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { productBrand } from "@mycellios/contracts";
import { signupRequiresEmailVerification } from "@mycellios/core";

async function setEnglishLocale(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("mycellios.uiLocale", "en");
    localStorage.setItem("mycellios.uiLocaleConfirmed", "en");
  });
}

export { setEnglishLocale as useEnglishLocale };

export async function prepareSignedOutEntry(page: Page) {
  await setEnglishLocale(page);
  await page.route("**/mobile/v1/guest/config", route => route.fulfill({ json: { enabled: false } }));
  await page.route("**/api/auth/get-session**", route => route.fulfill({ contentType: "application/json", body: "null" }));
  await page.route("**/api/auth/capabilities", route =>
    route.fulfill({ json: { passwordAuth: true, sso: null, passwordReset: false, resetUrl: null } }),
  );
}

export function isRealSandboxProvider(provider = process.env.SANDBOX_PROVIDER) {
  return provider === "e2b" || provider === "daytona" || provider === "boat";
}

export function realSandboxTimeout(real: number, emulated: number) {
  if (process.env.SANDBOX_PROVIDER === "boat") return Math.max(real, 300_000);
  return isRealSandboxProvider() ? real : emulated;
}

export function activeBotId(page: Page) {
  const id = new URL(page.url()).pathname.split("/").filter(Boolean).at(-1);
  if (!id || id === "app") throw new Error(`missing bot id in ${page.url()}`);
  return id;
}

export async function rpc<T>(page: Page, procedure: string, body: unknown): Promise<T> {
  const response = await page.request.post(`/rpc/${procedure}`, { data: { json: body }, headers: { origin: new URL(test.info().project.use.baseURL!).origin } });
  const parsed = (await response.json()) as { json?: T; error?: { message?: string } };
  if (!response.ok() || parsed.error) {
    throw new Error(`${procedure} ${response.status()}: ${parsed.error?.message ?? "failed"}`);
  }
  return parsed.json as T;
}

export async function showFocusCard(page: Page) {
  await rpc(page, "onboarding/promptFocus", { botId: activeBotId(page) });
}

export async function completeOnboarding(page: Page, testInfo?: TestInfo) {
  await page.waitForURL(/\/(onboarding|app)/, { timeout: 20_000 });
  const integrations = page.getByRole("heading", { name: "Server integrations", exact: true });
  const firstMico = page.getByTestId("first-mico-setup");
  const team = page.getByTestId("onboarding-team");
  const companion = page.getByRole("combobox", { name: new RegExp(`^Message (Coordinator|${productBrand.companionName})$`) });
  const entry = integrations.or(firstMico).or(companion).or(team);
  const language = page.getByRole("heading", { name: "Choose your language", exact: true });
  await entry.or(language).waitFor({ timeout: 20_000 });
  if (await language.isVisible()) {
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await entry.waitFor({ timeout: 20_000 });
  }
  if (await integrations.isVisible().catch(() => false)) {
    if (testInfo) await captureScreenshot(page, testInfo, "02-connect-apps");
    await page.getByRole("button", { name: "Skip", exact: true }).click();
  }
  await firstMico.or(companion).or(team).waitFor({ timeout: 20_000 });
  if (await team.isVisible()) {
    if (testInfo) await captureScreenshot(page, testInfo, "02-team-builder");
    await team.getByRole("button", { name: "Start with one Mico", exact: true }).click();
  }
  await firstMico.or(companion).waitFor({ timeout: 20_000 });
  if (await firstMico.isVisible()) {
    if (testInfo) await captureScreenshot(page, testInfo, "03-create-first-bot");
    await firstMico.getByRole("button", { name: "Create Mico", exact: true }).click();
  }
  await page.waitForURL(/\/app\//, { timeout: 20_000 });
  await expect(companion).toBeVisible();
  if (testInfo) await captureScreenshot(page, testInfo, "06-onboarding-complete");
}

/**
 * Creates the account through the auth API, as the sign-up form does, and opens
 * the page the form would land on. Passing testInfo goes through the form to
 * capture it; tests of the form itself use signupThroughForm.
 */
export async function signup(
  page: Page,
  email: string,
  password: string,
  name: string,
  testInfo?: TestInfo,
) {
  if (testInfo) return signupThroughForm(page, email, password, name, testInfo);
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("signup needs a baseURL");
  const response = await page.request.post("/api/auth/sign-up/email", {
    data: { email, password, name },
    // Better Auth checks the origin of credential requests that carry cookies.
    headers: { origin: new URL(baseURL).origin },
  });
  if (!response.ok()) throw new Error(`sign-up ${response.status()}: ${await response.text()}`);
  const verify = signupRequiresEmailVerification(await response.json());
  await page.goto(verify ? "/sign-up?verify=email" : "/onboarding");
}

export async function signupThroughForm(
  page: Page,
  email: string,
  password: string,
  name: string,
  testInfo?: TestInfo,
) {
  await page.goto("/sign-up");
  await expect(
    page.getByRole("heading", { name: `Create your ${productBrand.shortName}` }),
  ).toBeVisible();
  if (testInfo) await captureScreenshot(page, testInfo, "01-sign-up");
  await page.getByPlaceholder("Your name").fill(name);
  await page.getByPlaceholder("Your email address").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

/** Open Advanced through its trigger, preserving an already-expanded section. */
export async function expandAdvancedSection(section: Locator) {
  const trigger = section.getByRole("button", { name: "Advanced", exact: true });
  if ((await trigger.getAttribute("aria-expanded")) === "false") await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await waitForTransitions(section);
}

/** Waits for fold-outs to settle before clicking or dragging their contents. */
async function waitForTransitions(element: Locator) {
  // Base UI starts a fold a frame after the toggle.
  await element.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
      ),
  );
  await expect
    .poll(() =>
      element.evaluate(
        (node) =>
          node
            .getAnimations({ subtree: true })
            .filter((animation) => animation instanceof CSSTransition).length,
      ),
    )
    .toBe(0);
}

export async function waitForSidebarTransitions(page: Page) {
  await waitForTransitions(page.locator("aside").first());
}

/**
 * A card inside the fit-content bubble frame fills its fixed width and shrinks only to the
 * frame's cap. A percentage width would resolve against the card's own content instead.
 */
export async function expectCardWidth(card: Locator, width: number) {
  const measured = await card.evaluate((element) => ({
    card: element.getBoundingClientRect().width,
    frame:
      element.closest('[data-testid="message-bubble-frame"]')?.getBoundingClientRect().width ??
      Number.NaN,
  }));
  expect(Math.abs(measured.card - Math.min(width, measured.frame))).toBeLessThan(1);
}

export async function captureScreenshot(page: Page, testInfo: TestInfo, name: string) {
  const screenshotPath = testInfo.outputPath(`${name}.png`);
  await page.screenshot({
    animations: "disabled",
    caret: "hide",
    fullPage: true,
    path: screenshotPath,
  });
  await testInfo.attach(name, { contentType: "image/png", path: screenshotPath });
}

export async function openNewBot(page: Page) {
  await page.getByTestId("create-menu-trigger").click();
  await page.getByTestId("create-new-bot").click();
  await expect(page.getByTestId("create-bot-dialog")).toBeVisible();
}

export async function openNewGroup(page: Page) {
  await page.getByTestId("create-menu-trigger").click();
  await page.getByTestId("create-new-group").click();
}

/** Open the create dialog from the + picker, name the bot, and wait for the new chat. */
export async function createBotFromPicker(
  page: Page,
  { name = "New Bot" }: { name?: string } = {},
) {
  await openNewBot(page);
  const dialog = page.getByTestId("create-bot-dialog");
  await dialog.getByPlaceholder("Name your Bot").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/app\/[^/]+$/);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("side-panel")).toHaveAttribute("data-panel", "closed");
}

/** Open Settings, optionally selecting a section. */
export async function openUserSettings(
  page: Page,
  section?:
    | "general"
    | "appearance"
    | "models"
    | "memory"
    | "voice"
    | "usage"
    | "computer"
    | "billing"
    | "updates"
    | "archived-chats",
) {
  // A reload keeps settings open because the URL holds them; closing clears the URL at once.
  if (!new URL(page.url()).searchParams.has("settings"))
    await page.getByTestId("workspace-rail").getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByTestId("user-settings");
  await expect(settings).toBeVisible();
  if (section && section !== "general") {
    await settings.getByTestId(`settings-nav-${section}`).click();
  }
  return settings;
}

/** Desktop reaches Integrations through Hifa Store; the rail has no Connect apps pill. */
export async function openIntegrations(page: Page) {
  await page.getByTestId("workspace-rail").getByRole("button", { name: "Hifa Store", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Marketplace sections" })
    .getByRole("button", { name: "Integrations", exact: true })
    .click();
  await expect(page.getByTestId("marketplace-workspace")).toBeVisible();
}

/** The first connection starts in Add custom. Existing servers have a direct link. */
export async function openMcpServers(page: Page, state: "first" | "registered") {
  await openIntegrations(page);
  if (state === "first") {
    await page.getByRole("button", { name: "Add custom", exact: true }).click();
  }
  const source =
    state === "first"
      ? page.getByRole("dialog", { name: "Add custom", exact: true })
      : page.getByTestId("registered-mcp-servers");
  await source.getByRole("button", { name: "Manage MCP servers", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "MCP servers", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Add custom" })).toHaveCount(0);
  return dialog;
}

/** Narrow screens keep the account footer in the navigation's More menu. */
export async function openMobileFooter(page: Page) {
  const footer = page.getByTestId("sidebar-footer");
  if (await footer.isVisible()) return footer;
  // The closed navigation is aria-hidden, so its More button only resolves once it is open.
  const more = page.getByTestId("bots-sidebar").getByRole("button", { name: "More", exact: true }).and(page.locator('[aria-haspopup="dialog"]'));
  if (!(await more.isVisible())) {
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  }
  await more.click();
  await expect(footer).toBeVisible();
  return footer;
}

/** The connection page for a provider, titled "Connect X" until it is connected and "X" after. */
export function modelConnectionDialog(page: Page, provider: string) {
  const name = provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page
    .getByTestId("model-connection")
    .filter({ has: page.getByRole("heading", { name: new RegExp(`^(Connect )?${name}$`) }) });
}

/** A picker option that connects a provider, listed after the connected models with a "Connect" shortcut. */
export function modelConnectOption(page: Page, provider: string) {
  return page
    .locator('[role="option"][data-value^="connect:"]')
    .filter({ has: page.getByText(provider, { exact: true }) });
}

/**
 * Opens a model list's picker on the Models settings page and chooses a provider that still
 * needs connecting. The "main" slot is the list's first row, so connecting there sets the
 * role's primary model; "fallback" appends through "Add fallback".
 */
export async function openModelConnection(
  page: Page,
  provider: string,
  {
    slot = "main",
    role = "main",
    search = provider,
  }: { slot?: "main" | "fallback"; role?: "main" | "approval"; search?: string } = {},
) {
  const section = page.getByTestId(`model-role-${role}`);
  await (slot === "main"
    ? section.getByRole("button", { name: /^Change / }).first()
    : section.getByRole("button", { name: "Add fallback", exact: true })
  ).click();
  await page.getByRole("combobox", { name: "Search models" }).fill(search);
  await modelConnectOption(page, provider).click();
  const dialog = modelConnectionDialog(page, provider);
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * After a connection the slot's picker reopens on that provider's models. Picks `model`
 * there, or closes the picker when the test keeps whatever the connection placed.
 */
export async function pickReopenedModel(page: Page, model?: string) {
  const search = page.getByRole("combobox", { name: "Search models" });
  await expect(search).toBeVisible();
  if (model === undefined) await search.press("Escape");
  else
    await page
      .getByRole("listbox", { name: "Model options" })
      .getByRole("option", { name: model, exact: true })
      .first()
      .click();
  await expect(search).toBeHidden();
}

/** Opens "Manage X" from a model row's options menu and returns the connection dialog. */
export async function manageModelConnection(
  page: Page,
  provider: string,
  { role = "main", row = 1 }: { role?: "main" | "approval"; row?: number } = {},
) {
  await page
    .getByTestId(`model-role-${role}`)
    .getByTestId(`model-role-row-${row}`)
    .getByRole("button", { name: / options$/ })
    .click();
  await page.getByRole("menuitem", { name: `Manage ${provider}`, exact: true }).click();
  const dialog = modelConnectionDialog(page, provider);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Create a named bot via RPC for test setup (skips the + picker). */
export async function createNamedBot(
  page: Page,
  name: string,
  options: { computerMode?: "team" | "dedicated" } = {},
) {
  const bot = await rpc<{ id: string; name: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: options.computerMode ?? "team",
  });
  await page.goto(`/app/${bot.id}`);
  await expect(page.getByPlaceholder(`Message ${name}`)).toBeVisible();
  return bot.id;
}

/**
 * Picks an option from one of the kit's dropdowns. They open a menu of options rather than a
 * native select, so selectOption() does not apply; options are matched by their visible name.
 */
export async function chooseOption(trigger: Locator, option: string | { index: number }) {
  await trigger.click();
  const options = trigger.page().getByRole("option");
  await (typeof option === "string"
    ? trigger.page().getByRole("option", { name: option, exact: true })
    : options.nth(option.index)
  ).click();
}

/**
 * Clicks a button and waits for the RPC it sends to succeed, so what the test reads next
 * reflects it. The wait starts before the click, so a fast reply is never missed.
 */
export async function clickAndWaitForRpc(page: Page, button: Locator, path: string) {
  const [reply] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/rpc/${path}` &&
        response.request().method() === "POST",
    ),
    button.click(),
  ]);
  expect(reply.status()).toBe(200);
  // The whole reply has arrived, not just its headers.
  const failure = await reply.finished();
  if (failure) throw new Error(`/rpc/${path} reply did not finish: ${failure.message}`);
}

/** Presents a deployment default the offline E2E server cannot run, as host credentials would. */
export async function presentMainDeploymentDefault(page: Page, provider: string, modelId: string) {
  await page.route("**/rpc/models/role", async (route) => {
    const { json } = route.request().postDataJSON() as { json: { role: string } };
    if (json.role !== "main") return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { json: Record<string, unknown> };
    body.json.deploymentPrimary = { provider, modelId };
    await route.fulfill({ response, json: body });
  });
}

/** Folder gestures are available in manual order, independent of the device default. */
export async function useManualRoster({ page }: { page: Page }) {
  await page.addInitScript(() => {
    const key = "mycellios.general.v1";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), sidebarChatOrder: "manual" }));
  });
}

export async function openRunHistory(page: Page) {
  const rail = page.getByTestId("workspace-rail");
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Run history", exact: true }).click();
  await expect(page.getByTestId("activity-list")).toBeVisible();
}

/** Local-only reply for appearance and usage assertions. No hosted model or credits. */
export async function connectSettingsTestModel(page: Page) {
  if (new URL(page.url()).hostname !== "127.0.0.1") throw new Error("Local test server required");
  const id = "settings-preview";
  const model = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id, object: "model" }] }));
      return;
    }
    for await (const _chunk of req) {
      // Drain the request without retaining conversation data.
    }
    const content = "done. i handled: `shared/PROJECT_CHECKPOINT_WRAPUP.md`";
    const reply = {
      id: "preview",
      model: id,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n`);
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  page.once("close", () => {
    model.closeAllConnections();
    model.close();
  });
  const address = model.address();
  if (!address || typeof address === "string") throw new Error("Missing local model");
  await rpc(page, "models/connect", {
    provider: "openai-compatible",
    scope: "account",
    modelId: id,
    apiKey: "fixture-only",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    enabledModelIds: [id],
    makeDefault: true,
    maxTokens: 2048,
    contextWindow: 32768,
  });
  await page.reload();
}
