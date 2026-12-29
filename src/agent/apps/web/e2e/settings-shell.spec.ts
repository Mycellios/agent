import { expect, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  connectSettingsTestModel,
  openUserSettings,
  rpc,
  signup,
} from "./helpers";

test("changing language keeps the phone section list readable", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `settings-language-${stamp}@mycellios.test`, "password12", "Settings");
  await completeOnboarding(page);
  const settings = await openUserSettings(page);
  // Below the desktop breakpoint the panel shows either the section list or one section.
  await page.setViewportSize({ width: 767, height: 700 });
  const nav = settings.getByTestId("settings-nav");
  const back = settings.getByTestId("settings-header").getByRole("button", { name: "Back", exact: true });
  await expect(nav).toBeVisible();
  await settings.getByTestId("settings-nav-general").click();
  await expect(nav).toBeHidden();

  const language = settings.getByTestId("ui-locale-select");
  await language.click();
  await page.getByRole("option", { name: "Deutsch", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Allgemein", exact: true })).toBeVisible();
  await settings.getByTestId("settings-header").getByRole("button").first().click();
  // Longer German labels wrap inside their rows instead of scrolling sideways.
  await expect(nav).toBeVisible();
  expect(await nav.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await captureScreenshot(page, testInfo, "settings-list-language");

  await settings.getByTestId("settings-nav-general").click();
  await language.click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "General", exact: true })).toBeVisible();
  await expect(back).toBeVisible();
});

test("narrow settings show the section list, one section and a way back", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `settings-narrow-${stamp}@mycellios.test`, "password12", "Settings");
  await completeOnboarding(page);
  const settings = await openUserSettings(page);
  const nav = settings.getByTestId("settings-nav");
  const notifications = settings.getByTestId("settings-nav-notifications");
  const header = settings.getByTestId("settings-header");
  const back = header.getByRole("button", { name: "Back", exact: true });

  for (const width of [640, 390]) {
    await page.setViewportSize({ width, height: 700 });
    if (!(await nav.isVisible())) await back.click();
    await expect(nav).toBeVisible();
    await expect(settings.getByRole("button", { name: "Close user settings" })).toBeVisible();
    expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await captureScreenshot(page, testInfo, `settings-list-${width}`);
    await notifications.press("Enter");
    await expect(settings).toHaveAttribute("data-settings-section", "notifications");
    await expect(nav).toBeHidden();
    await expect(back).toBeVisible();
    await expect(header.getByRole("heading", { name: "Notifications", exact: true })).toBeFocused();
    const before = await header.boundingBox();
    await settings.getByTestId("settings-scroll").evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
    await expect
      .poll(() => settings.getByTestId("settings-scroll").evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    expect(await header.boundingBox()).toEqual(before);
    expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(settings.getByRole("button", { name: "Close user settings" })).toBeVisible();
    await captureScreenshot(page, testInfo, `settings-section-${width}`);
    await back.press("Enter");
    await expect(nav).toBeVisible();
    await expect(notifications).toBeFocused();
    await expect(notifications).toHaveAttribute("aria-current", "page");
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(back).toBeHidden();
  await expect(nav).toBeVisible();
  await expect(notifications).toHaveAttribute("aria-current", "page");
});

test("settings shell is two-pane and deep-links Models Memory Voice Usage", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  const userName = `Settings shell ${stamp}`;
  await signup(page, `settings-shell-${stamp}@mycellios.test`, "password12", userName);
  await completeOnboarding(page);

  // Desktop has no account menu: Settings sits in the rail footer, as in the reference app.
  const rail = page.getByTestId("workspace-rail");
  await expect(page.getByTestId("user-menu-trigger")).toHaveCount(0);
  const order = await rail.locator("button[aria-label]").evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("aria-label")),
  );
  expect(order.indexOf("Hifa Store")).toBeLessThan(order.indexOf("Settings"));
  await captureScreenshot(page, testInfo, "settings-rail-footer");

  const settings = await openUserSettings(page);
  await expect(settings.getByTestId("settings-nav")).toBeVisible();
  await expect(settings.getByTestId("settings-nav-general")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(settings.getByRole("heading", { name: "General", exact: true })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  await expect(settings.getByTestId("advanced-settings").getByRole("heading", { name: "Advanced" })).toBeVisible();
  const streamReplies = settings.getByTestId("response-streaming-toggle");
  await expect(streamReplies).toBeVisible();
  await expect(streamReplies).toBeChecked();
  await streamReplies.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "settings-shell-general");
  const scroller = settings.getByTestId("settings-scroll");
  await scroller.evaluate((node) => {
    node.scrollTop = Math.max(0, (node.scrollHeight - node.clientHeight) / 2);
  });
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  // Keep the title visible while the explanation scrolls with the form.
  const headerEdge = await settings.getByTestId("settings-header").evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      border: Number.parseFloat(style.borderBottomWidth),
      titleX: node.querySelector("h2")!.getBoundingClientRect().x,
    };
  });
  expect(headerEdge.border).toBe(0);
  await expect(settings.locator(".rk-settings-intro")).not.toBeEmpty();
  const intro = scroller.locator(".rk-settings-intro");
  expect((await intro.boundingBox())!.x).toBeCloseTo(headerEdge.titleX, 0);
  await captureScreenshot(page, testInfo, "settings-shell-scrolled");
  await streamReplies.click();
  await expect(streamReplies).not.toBeChecked();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("mycellios.responseStreaming")))
    .toBe("off");
  await streamReplies.click();
  await expect(streamReplies).toBeChecked();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("mycellios.responseStreaming")))
    .toBe("on");
  await settings.getByTestId("settings-profile-shortcut").click();
  await expect(settings).toHaveAttribute("data-settings-section", "profile");
  const deleteAccount = settings.getByRole("button", { name: "Delete account", exact: true });
  await deleteAccount.scrollIntoViewIfNeeded();
  await expect(deleteAccount).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-profile-delete-account");

  await settings.getByTestId("settings-nav-models").click();
  await expect(settings).toHaveAttribute("data-settings-section", "models");
  await expect(settings.getByTestId("model-settings")).toBeVisible();
  await expect(settings.getByTestId("model-providers")).toBeVisible();
  await expect(settings.getByTestId("model-role-main")).toHaveCount(0);
  await expect(settings.getByTestId("model-role-approval")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "settings-shell-models");

  await openUserSettings(page, "memory");
  await expect(settings).toHaveAttribute("data-settings-section", "memory");
  await expect(settings.getByTestId("memory-settings")).toBeVisible();
  const memory = settings.getByTestId("memory-settings");
  await memory.getByRole("button", { name: "Connect memory provider", exact: true }).click();
  await expect(memory.getByRole("combobox", { name: "Memory provider" })).toBeVisible();
  await memory.getByRole("combobox", { name: "Memory provider" }).click();
  await page.getByRole("option", { name: "Serenity", exact: true }).click();
  await expect(memory.getByLabel("MCP endpoint")).toBeVisible();
  await expect(memory.getByLabel("Bearer token")).toBeVisible();
  await expect(memory.getByRole("button", { name: "Recall only" })).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-shell-memory-serenity");

  await openUserSettings(page, "voice");
  await expect(settings).toHaveAttribute("data-settings-section", "voice");
  await expect(settings.getByRole("combobox", { name: "Voice source" })).toBeVisible();
  await settings.getByRole("button", { name: "Connected voice services", exact: true }).click();
  await expect(settings.getByTestId("voice-settings")).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-shell-voice");

  await page.getByRole("button", { name: "Close voice settings" }).click();
  await expect(page.getByTestId("user-settings")).toHaveCount(0);

  await page.goto("/app?settings=usage");
  await expect(page.getByTestId("user-settings")).toHaveAttribute("data-settings-section", "profile");
  await expect(page.getByTestId("usage-settings")).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-shell-usage");
});

test("Honcho memory settings empty and filled", async ({ page }, testInfo) => {
  // These screenshots never submit credentials or contact Honcho.
  const stamp = Date.now();
  await page.setViewportSize({ width: 1280, height: 900 });
  await signup(page, `memory-honcho-${stamp}@mycellios.test`, "password12", "Memory settings");
  await completeOnboarding(page);
  const settings = await openUserSettings(page, "memory");
  const memory = settings.getByTestId("memory-settings");
  await expect(memory.getByRole("combobox", { name: "Memory provider" })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "memory-default");
  await memory.getByRole("button", { name: "Connect memory provider", exact: true }).click();
  await memory.getByRole("combobox", { name: "Memory provider" }).click();
  await page.getByRole("option", { name: "Honcho", exact: true }).click();
  await expect(memory.getByLabel("API key", { exact: true })).toBeVisible();
  await expect(memory.getByLabel("Workspace", { exact: true })).toBeVisible();
  await expect(memory.getByLabel("User peer", { exact: true })).toHaveCount(0);
  await expect(memory.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await captureScreenshot(page, testInfo, "memory-honcho-empty");
  await memory.getByLabel("Workspace", { exact: true }).pressSequentially("team-notes");
  const userPeer = memory.getByLabel("User peer", { exact: true });
  const apiKey = memory.getByLabel("API key", { exact: true });
  await apiKey.pressSequentially("hch-test-key");
  await expect(apiKey).toHaveValue("hch-test-key");
  await userPeer.fill("bot-123");
  await expect(userPeer).toHaveAttribute("aria-invalid", "true");
  await expect(
    memory.getByText("The shared peer and IDs starting with bot- are reserved for the agent."),
  ).toBeVisible();
  await expect(memory.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await captureScreenshot(page, testInfo, "memory-honcho-user-peer-reserved");
  await userPeer.fill("user-alex");
  await expect(memory.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  await captureScreenshot(page, testInfo, "memory-honcho-filled");
  await memory.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await expect(memory.getByLabel("Base URL", { exact: true })).toHaveValue("");
  await memory
    .getByLabel("Base URL", { exact: true })
    .fill("http://honcho-api.railway.internal:8000");
  await expect(memory.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  await memory.getByLabel("Base URL", { exact: true }).fill("");
  await expect(memory.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await memory
    .getByLabel("Base URL", { exact: true })
    .fill("http://honcho-api.railway.internal:8000");
  await captureScreenshot(page, testInfo, "memory-honcho-local");
  const documents = memory.getByTestId("space-memory-documents");
  await documents.scrollIntoViewIfNeeded();
  await expect(documents).toBeVisible();
  await captureScreenshot(page, testInfo, "memory-honcho-local-bottom");

  const scrollToTop = () =>
    settings.getByTestId("settings-scroll").evaluate((element) => {
      element.scrollTop = 0;
    });
  await memory.getByRole("combobox", { name: "Memory provider" }).click();
  await page.getByRole("option", { name: "Supermemory", exact: true }).click();
  await scrollToTop();
  await expect(memory.getByLabel("Organization API key", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "memory-supermemory-cloud");
  await memory.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await expect(memory.getByLabel("Base URL", { exact: true })).toHaveValue("");
  await expect(memory.getByLabel("Instance API key", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "memory-supermemory-local");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await memory.getByRole("combobox", { name: "Memory provider" }).click();
  await page.getByRole("option", { name: "Honcho", exact: true }).click();
  await scrollToTop();
  await expect(memory.getByRole("button", { name: "Cloud", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(memory.getByLabel("API key", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "memory-honcho-cloud-dark");
  await documents.scrollIntoViewIfNeeded();
  await expect(documents).toBeVisible();
  await captureScreenshot(page, testInfo, "memory-dark-bottom");
});

test("shell overlays open from the URL and keep it in sync", async ({ page }, testInfo) => {
  await signup(page, `settings-url-${Date.now()}@mycellios.test`, "password12", "Settings");
  await completeOnboarding(page);
  const botPath = new URL(page.url()).pathname;

  await page.goto("/app?settings=usage");
  const settings = page.getByTestId("user-settings");
  await expect(settings).toHaveAttribute("data-settings-section", "profile");
  await expect(settings.getByTestId("usage-settings")).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === botPath);
  await settings.getByTestId("settings-nav-general").click();
  await expect(page).toHaveURL((url) => url.searchParams.get("settings") === "general");
  await captureScreenshot(page, testInfo, "settings-from-url");
  await settings.getByTestId("settings-nav-appearance").click();
  await expect(page).toHaveURL((url) => url.searchParams.get("settings") === "appearance");
  await page.setViewportSize({ width: 390, height: 700 });
  await settings.getByRole("combobox", { name: "Interface size", exact: true }).click();
  await page.getByRole("option", { name: "110 %", exact: true }).click();
  await expect.poll(() => settings.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 700 });
  // Phones show one section at a time; Back returns to the section list.
  await settings.getByTestId("settings-header").getByRole("button", { name: "Back", exact: true }).click();
  await settings.getByTestId("settings-nav-notifications").click();
  await expect(page).toHaveURL((url) => url.searchParams.get("settings") === "notifications");
  await page.reload();
  await expect(settings).toHaveAttribute("data-settings-section", "notifications");
  await settings.getByTestId("settings-header").getByRole("button", { name: "Back", exact: true }).click();
  await settings.getByTestId("settings-nav-profile").click();
  await expect(settings.getByRole("heading", { name: "Account sessions", exact: true })).toHaveCount(1);
  await expect(settings.getByRole("button", { name: "This session", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.pathname === botPath && url.search === "");

  await page.setViewportSize({ width: 1280, height: 900 });
  // Integrations open inside Hifa Store, whose section lives in the URL.
  await page.getByTestId("workspace-rail").getByRole("button", { name: "Hifa Store", exact: true }).press("Enter");
  await page.getByRole("navigation", { name: "Marketplace sections" })
    .getByRole("button", { name: "Integrations", exact: true }).press("Enter");
  await expect(page.getByTestId("marketplace-workspace")).toBeVisible();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("view") === "marketplace" && url.searchParams.get("market") === "apps",
  );
});

test("profile reports the main model and token usage by Mico", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `usage-models-${stamp}@mycellios.test`, "password12", "Usage");
  await completeOnboarding(page);
  await connectSettingsTestModel(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  await rpc(page, "threads/send", { botId: activeBotId(page), text: "Plan my week" });
  await expect
    .poll(async () => (await rpc<{ modelCalls?: number }>(page, "usage/summary", {})).modelCalls, {
      timeout: 60_000,
    })
    .toBeGreaterThan(0);

  await page.goto("/app?settings=usage");
  const usage = page.getByTestId("usage-settings");
  await expect(page.getByTestId("user-settings").getByRole("definition").filter({ hasText: /^settings-preview$/ })).toBeVisible();
  const coordinator = usage.getByTestId("agent-usage-row").filter({ hasText: "Coordinator" });
  await expect(coordinator.getByText("Total tokens", { exact: true })).toBeVisible();
  await expect(coordinator.locator("dd").first()).toHaveText(/^[1-9]/);
  await expect(coordinator.getByRole("term").filter({ hasText: "AI cost" })).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-usage-models");
});

test("unified API key offers model and Mico access without exposing a secret", async ({ page }, testInfo) => {
  await signup(page, `keys-${Date.now()}@mycellios.test`, "password12", "Settings");
  await completeOnboarding(page);
  await page.route("**/rpc/mycelliosApiKeys/list", (route) =>
    route.fulfill({ json: { json: { apiBaseUrl: "https://www.mycellios.com/v1", accountWideAvailable: true, keys: [] } } }));
  await page.route("**/rpc/micoApiKeys/list", (route) =>
    route.fulfill({ json: { json: { available: ["micos.message", "micos.routines"], keys: [] } } }));
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-api-keys").click();
  const panel = settings.getByTestId("api-keys-settings");
  await panel.getByLabel("Key name").fill("Automation");
  const all = panel.getByRole("checkbox", { name: /Models and all my Micos/ });
  await all.click();
  await expect(all).toBeChecked();
  await expect(panel.getByRole("button", { name: "Create key" })).toBeEnabled();
  await expect(panel.getByRole("combobox", { name: "Mico" })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "settings-unified-api-key");
});
