import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { activeBotId, completeOnboarding, openUserSettings, rpc, signup } from "./helpers";

test("unified settings persist real local changes, guard drafts and keep every supported section reachable", async ({
  page,
}, info) => {
  if (info.project.use.baseURL !== "http://127.0.0.1:5192")
    throw new Error("Isolated local API only");
  const failures: unknown[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400 && response.url().startsWith("http://127.0.0.1:5192/"))
      failures.push({ status: response.status(), path: new URL(response.url()).pathname });
  });
  page.on("requestfailed", (request) => {
    if (request.url().startsWith("http://127.0.0.1:5192/"))
      failures.push({
        network: request.failure()?.errorText,
        path: new URL(request.url()).pathname,
      });
  });
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Object.defineProperty(window, "__settingsNotifications", { value: calls });
    class FixtureNotification extends EventTarget {
      static permission = "granted";
      static async requestPermission() {
        return "granted";
      }
      constructor(title: string, options: unknown) {
        super();
        calls.push({ title, options });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", {
      value: FixtureNotification,
      configurable: true,
    });
  });
  const fixture = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "settings-fixture", object: "model" }] }));
      return;
    }
    for await (const _chunk of req) {
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Ready." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\ndata: [DONE]\n\n`,
    );
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture");
  try {
    await signup(
      page,
      `settings-${Date.now()}@example.test`,
      "local-fixture-password12",
      "Settings qualification",
    );
    await expect(page.locator('[data-qa="onboarding"]')).toBeVisible({ timeout: 90_000 });
    await rpc(page, "models/connect", {
      provider: "openai-compatible",
      scope: "account",
      modelId: "settings-fixture",
      apiKey: "fixture-only",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      enabledModelIds: ["settings-fixture"],
      makeDefault: true,
      maxTokens: 2048,
      contextWindow: 32768,
    });
    await page.goto("/onboarding");
    await completeOnboarding(page);
    const botId = activeBotId(page);
    await page.reload();
    await expect(page.getByRole("combobox", { name: /^Message/ })).toBeVisible();
    const composer = page.getByRole("combobox", { name: /^Message/ });
    await composer.fill("Preserve settings draft.");
    await page
      .getByTestId("workspace-rail")
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    const settings = page.getByTestId("user-settings");
    const nav = page.getByTestId("settings-nav");
    const desktopViewport = page.viewportSize()!;
    for (const viewport of [
      desktopViewport,
      { width: 1920, height: 1080 },
      { width: 390, height: 700 },
    ]) {
      await page.setViewportSize(viewport);
      const width = viewport.width < 768 ? viewport.width : Math.min(1440, viewport.width - 32);
      const height = viewport.width < 768 ? viewport.height : Math.min(1000, viewport.height - 32);
      await expect
        .poll(() => settings.boundingBox())
        .toEqual({
          x: (viewport.width - width) / 2,
          y: (viewport.height - height) / 2,
          width,
          height,
        });
      await expect(settings.getByRole("button", { name: "Close user settings" })).toBeInViewport();
    }
    await page.setViewportSize(desktopViewport);
    for (const section of [
      "general",
      "appearance",
      "profile",
      "agents",
      "models",
      "notifications",
      "voice",
      "confirmations",
      "proactivity",
      "space-mcp",
      "api-keys",
      "api-plan",
      "api-usage",
      "transfer",
      "app-behavior",
      "dynamic-island",
      "agent-dock",
      "computer",
      "mobile",
      "updates",
    ]) {
      await page.getByTestId(`settings-nav-${section}`).click();
      await expect(settings).toHaveAttribute("data-settings-section", section);
      await expect(page.getByTestId("settings-scroll")).not.toBeEmpty();
      await expect(settings.locator(".rk-settings-intro")).not.toBeEmpty();
    }
    await page.getByTestId("settings-search").fill("costes uso");
    await expect(nav.locator("button[data-testid^='settings-nav-']")).toHaveCount(1);
    await page.getByTestId("settings-search").press("Enter");
    await expect(settings).toHaveAttribute("data-settings-section", "profile");
    await expect(settings.getByTestId("usage-settings")).toBeVisible();
    await page.getByTestId("settings-search").press("Escape");
    await page.getByTestId("settings-nav-models").click();
    await expect(page.getByTestId("model-settings").locator('[data-slot="spinner"]')).toHaveCount(
      0,
    );
    const providers = settings.getByTestId("model-providers");
    await providers
      .locator('[data-testid^="model-provider-"] button')
      .filter({ hasText: "Connected" })
      .click();
    const connection = page.getByTestId("model-connection");
    await expect(
      connection.getByRole("heading", { name: "Advanced settings", exact: true }),
    ).toBeVisible();
    await connection.getByLabel("Maximum output tokens", { exact: true }).fill("4096");
    await page.getByTestId("settings-nav-general").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Keep editing", exact: true })
      .click();
    await connection.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => {
        const rows = await rpc<Array<{ maxTokens?: number }>>(page, "models/credentials", {});
        return rows[0]?.maxTokens;
      })
      .toBe(4096);
    await openUserSettings(page, "memory");
    await settings.getByRole("button", { name: "Connect memory provider", exact: true }).click();
    await page
      .getByTestId("memory-settings")
      .getByRole("textbox")
      .first()
      .fill("pending-memory-draft");
    await page.getByTestId("settings-nav-profile").click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Discard changes", exact: true })
      .click();
    await openUserSettings(page, "voice");
    await settings.getByRole("button", { name: "Connected voice services", exact: true }).click();
    await settings.getByLabel("API key", { exact: true }).fill("pending-voice-key-not-submitted");
    await page.getByTestId("settings-nav-general").click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Discard changes", exact: true })
      .click();
    await page.getByTestId("settings-nav-profile").click();
    await settings.getByRole("button", { name: "Edit profile", exact: true }).click();
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Unsent profile edit");
    await page.getByTestId("settings-nav-updates").click();
    const discard = page.getByRole("alertdialog");
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
      "Unsent profile edit",
    );
    await page.getByTestId("settings-nav-updates").click();
    await discard.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(settings).toHaveAttribute("data-settings-section", "updates");
    await page.getByTestId("settings-nav-profile").click();
    await settings.getByRole("button", { name: "Edit profile", exact: true }).click();
    await settings
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Settings saved locally");
    await settings
      .getByTestId("account-card")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(settings.getByRole("heading", { name: "Settings saved locally" })).toBeVisible();
    await page.getByTestId("settings-nav-appearance").click();
    await page.getByTestId("ui-appearance-dark").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByTestId("settings-nav-general").click();
    await page.getByTestId("bots-sidebar-density-compact").click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId("bots-sidebar-density-compact")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("settings-nav-appearance").click();
    await page.getByTestId("ui-appearance-light").click();
    await page.getByTestId("settings-nav-profile").click();
    await expect(settings.getByRole("heading", { name: "Settings saved locally" })).toBeVisible();
    await page.getByTestId("settings-nav-notifications").click();
    await page.getByTestId("notification-preview").click();
    await page.getByTestId("notification-enabled").click();
    await page.reload();
    await expect(page.getByTestId("notification-enabled")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("notification-preview")).toHaveAttribute("aria-checked", "false");
    await page.getByTestId("notification-enabled").click();
    // A roster may arrive in a different order on reload. Follow the same Mico
    // and check the stored value independently of the state shown by the switch.
    const readActiveMico = async () => {
      const { bots } = await rpc<{ bots: { id: string; name: string; notifyOnFinish: boolean }[] }>(
        page,
        "bootstrap",
        {},
      );
      const selected = bots.find((bot) => bot.id === botId);
      if (!selected) throw new Error("The active Mico is missing from the current Space");
      return selected;
    };
    const activeMico = await readActiveMico();
    expect(activeMico.notifyOnFinish).toBe(true);
    const micoNotice = settings.getByRole("switch", {
      name: `Task alerts: ${activeMico.name}`,
      exact: true,
    });
    await expect(micoNotice).toHaveAttribute("aria-checked", "true");
    await micoNotice.click();
    await expect(micoNotice).toHaveAttribute("aria-checked", "false");
    expect((await readActiveMico()).notifyOnFinish).toBe(false);
    await page.reload();
    await expect(micoNotice).toHaveAttribute("aria-checked", "false");
    await settings.getByRole("button", { name: "Send test", exact: true }).click();
    await expect(settings.getByRole("status").filter({ hasText: "Test requested." })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __settingsNotifications: unknown[] }).__settingsNotifications
            .length,
      ),
    ).toBe(1);
    await page.getByTestId("settings-nav-mobile").click();
    await settings.getByRole("button", { name: /Permanent link/ }).click();
    await page.getByRole("button", { name: "How to install", exact: true }).click();
    const guide = page.getByRole("dialog").last();
    await expect(
      guide.getByText("First give this server an HTTPS address your phone can reach.", {
        exact: false,
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("settings-nav-updates").click();
    await settings.getByRole("button", { name: "What's new in Mycellios", exact: true }).click();
    await expect(page.getByTestId("release-notes-dialog")).toBeVisible();
    await page.getByRole("button", { name: "Got it", exact: true }).click();
    await expect(composer).toHaveValue("Preserve settings draft.");
    await page
      .getByTestId("workspace-rail")
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page.getByTestId("settings-nav-agents").click();
    await settings
      .locator('[data-slot="settings-section"]')
      .filter({ has: page.getByRole("heading", { name: "Customize by Mico", exact: true }) })
      .getByRole("button", { name: "Manage", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("user-settings")).not.toBeVisible();
    await expect(page.getByTestId("bot-settings")).toBeVisible();
    await page.goto(`/app/${botId}?settings=general`);
    await expect(settings).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("ui-locale-select").click();
    await page.getByRole("option", { name: "Español", exact: true }).click();
    await expect(page.getByTestId("settings-nav-profile")).toHaveText("Perfil");
    const search = settings.getByTestId("settings-search");
    await search.fill("Fondo del chat");
    await search.press("Enter");
    await expect(settings.locator("[data-settings-match]")).toContainText("Fondo del chat");
    await expect(settings).toHaveAttribute("data-settings-section", "appearance");
    await search.press("Escape");
    await page.getByTestId("settings-nav-general").click();
    await settings.getByTestId("settings-jump").click();
    await page.getByRole("menuitem", { name: "Privacidad" }).click();
    await expect(settings.getByRole("heading", { name: "Privacidad" })).toBeFocused();
    await page.getByTestId("settings-nav-updates").click();
    await page.screenshot({
      path: info.outputPath("settings-updates-es.png"),
      animations: "disabled",
    });
    await page.getByTestId("settings-search").fill("zzzz-unavailable");
    await expect(
      settings.getByRole("status").filter({ hasText: "No se han encontrado ajustes." }),
    ).toBeVisible();
    await page.getByTestId("settings-search").press("Escape");
    await expect(page.getByTestId("settings-search")).toHaveValue("");
    await expect(settings).toBeVisible();
    await page.getByTestId("settings-nav-notifications").click();
    await page.screenshot({
      path: info.outputPath("settings-notifications-es.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: info.outputPath("settings-notifications-mobile-es.png"),
      animations: "disabled",
    });
    // Phones show one section at a time; the section list holds the search.
    const back = settings
      .getByTestId("settings-header")
      .getByRole("button", { name: "Atrás", exact: true });
    await back.click();
    await page.getByTestId("settings-search").fill("modelo");
    await page.getByTestId("settings-search").press("Enter");
    await expect(settings).toHaveAttribute("data-settings-section", "models");
    await back.click();
    await page.getByTestId("settings-search").press("Escape");
    await expect(page.getByTestId("settings-search")).toHaveValue("");
    await page.getByTestId("settings-nav-models").click();
    await expect(page.getByTestId("model-settings").locator('[data-slot="spinner"]')).toHaveCount(
      0,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("settings-mobile-es.png"),
      animations: "disabled",
    });
  } finally {
    await info.attach("local-page-state", {
      body: JSON.stringify({
        url: page.url(),
        body: await page
          .locator("body")
          .innerText()
          .catch(() => "unavailable"),
      }),
      contentType: "application/json",
    });
    await info.attach("redacted-local-network", {
      body: JSON.stringify(failures, null, 2),
      contentType: "application/json",
    });
    fixture.closeAllConnections();
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
  }
});

test("Appearance previews and persists device colors and fonts", async ({ page }, info) => {
  await signup(
    page,
    `appearance-${Date.now()}@example.test`,
    "local-fixture-password12",
    "Appearance",
  );
  await expect(page.locator('[data-qa="onboarding"]')).toBeVisible({ timeout: 90_000 });
  const models = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "settings-fixture", object: "model" }] }));
  });
  models.listen(0, "127.0.0.1");
  await once(models, "listening");
  try {
    const address = models.address();
    if (!address || typeof address === "string") throw new Error("Missing local model fixture");
    await rpc(page, "models/connect", {
      provider: "openai-compatible",
      scope: "account",
      modelId: "settings-fixture",
      apiKey: "fixture-only",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      enabledModelIds: ["settings-fixture"],
      makeDefault: true,
      maxTokens: 2048,
      contextWindow: 32768,
    });
    await page.goto("/onboarding");
    await completeOnboarding(page);
  } finally {
    models.close();
  }
  await page.goto(`/app/${activeBotId(page)}?settings=appearance`);
  const settings = await openUserSettings(page);
  const preview = settings.locator(".rk-appearance-preview");
  await expect(preview).toBeVisible();

  const choose = async (label: string, option: string) => {
    const trigger = settings.getByRole("combobox", { name: label, exact: true });
    const item = page.getByRole("option", { name: option, exact: true });
    // Vite can reload after discovering an optional settings dependency.
    await expect(async () => {
      if ((await trigger.innerText({ timeout: 5_000 })).trim() === option) return;
      if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
      await item.click({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
  };
  await settings.getByTestId("ui-appearance-light").click();
  const originalBackground = await preview.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  await choose("Chat background", "Blue");
  await expect(preview).not.toHaveCSS("background-color", originalBackground);
  await choose("Chat color", "Rose");
  await expect(preview.locator(".rk-appearance-preview-bubble")).toHaveCSS(
    "background-color",
    "rgb(211, 147, 155)",
  );
  await choose("Interface font", "Georgia");
  await expect(preview).toHaveCSS("font-family", /Georgia/);
  await choose("Code font", "Courier New");
  await expect(preview.locator("code")).toHaveCSS("font-family", /Courier New/);
  await settings
    .getByRole("group", { name: "Logo color" })
    .getByRole("button", { name: "Green" })
    .click();
  await expect(preview.locator(".rk-personal-logo")).toHaveCSS("background-image", /^url\(/);

  await settings.getByTestId("ui-appearance-dark").click();
  await choose("Chat background", "Purple");
  await settings.getByTestId("ui-appearance-light").click();
  await expect(settings.getByRole("combobox", { name: "Chat background" })).toHaveText("Blue");
  await page.reload();
  const reopened = await openUserSettings(page);
  await expect(reopened.getByRole("combobox", { name: "Code font" })).toHaveText("Courier New");
  await expect(reopened.getByRole("combobox", { name: "Chat color" })).toHaveText("Rose");

  await choose("Code font", "System default");
  await reopened.getByTestId("settings-nav-general").click();
  await choose("Language", "Español");
  await reopened.getByTestId("settings-nav-appearance").click();
  const codeFont = reopened.getByRole("combobox", { name: "Fuente del código" });
  await expect(codeFont).toHaveText("Predeterminado del sistema");
  const selectedFont = codeFont.locator('[data-slot="select-value"]');
  expect(await selectedFont.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("appearance-desktop.png") });

  await page.setViewportSize({ width: 390, height: 750 });
  await expect(preview).toBeVisible();
  expect(await selectedFont.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("appearance-mobile.png") });
  expect(await reopened.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});
