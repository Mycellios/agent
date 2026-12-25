import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openNewSpace, openUserSettings, rpc, signup } from "./helpers";

test("Account is available in the profile menu and chat creation requires approval", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `spaces-${stamp}@mycellios.test`, "password12", "Space Owner");
  await completeOnboarding(page);

  const sidebar = page.getByTestId("bots-sidebar");
  await expect(sidebar.locator("[data-destination]").getByText("Account", { exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /^(Coordinator|Mico)$/ })).toHaveCount(1);
  await page.getByTestId("profile-menu-trigger").click();
  await page.getByTestId("personal-space-settings").click();
  const onlySpaceSettings = page.getByTestId("user-settings");
  await expect(onlySpaceSettings).toHaveAttribute("data-settings-section", "space");
  await expect(onlySpaceSettings.getByRole("button", { name: "Rename project" })).toHaveCount(0);
  // The default space is never deletable, so the action is absent.
  await expect(onlySpaceSettings.getByRole("button", { name: "Delete project" })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "space-settings-only-space");
  await page.keyboard.press("Escape");
  await expect(onlySpaceSettings).toHaveCount(0);
  await captureScreenshot(page, testInfo, "single-space-sidebar");

  await openNewSpace(page);
  const dialog = page.getByRole("dialog", { name: "New project" });
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await dialog.getByLabel("Name").fill("Customer support");
  await captureScreenshot(page, testInfo, "new-space-dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const composer = page.getByRole("combobox", { name: /^Message (Coordinator|Mico)$/ });
  await composer.fill("Create a project named Customer support");
  await composer.press("Enter");
  await expect(page.getByRole("button", { name: "Create project", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Always allow this tool" })).toHaveCount(0);
  await expect(sidebar.getByText("Customer support", { exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "create-space-chat-approval");
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page.getByText("Created", { exact: true })).toBeVisible();

  await expect(sidebar.locator("[data-destination]").getByText("Account", { exact: true })).toHaveCount(0);
  await expect(sidebar.getByText("Customer support", { exact: true })).toBeVisible({
    timeout: 15_000,
  });

  const destination = (name: string) => sidebar.locator("[data-destination]").filter({
    has: page.getByText(name, { exact: true }),
  });
  const supportSpaceId = await destination("Customer support").getAttribute("data-destination");
  expect(supportSpaceId).toBeTruthy();
  await destination("Customer support").getByText("Customer support", { exact: true }).click();
  await page.waitForURL(/\/(onboarding|app)/);
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("mycellios:space-id")))
    .toBe(supportSpaceId);
  await completeOnboarding(page);

  await expect(sidebar.locator("[data-destination]").getByText("Account", { exact: true })).toHaveCount(0);
  await expect(sidebar.getByText("Customer support", { exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: /^Mico(?!s)/ })).toHaveCount(1);
  await captureScreenshot(page, testInfo, "spaces-sidebar");

  await page.getByTestId("profile-menu-trigger").click();
  const personalSpaceId = await page.getByTestId("return-to-account").getAttribute("data-destination");
  expect(personalSpaceId).toBeTruthy();
  await page.getByTestId("return-to-account").click();
  await page.waitForURL(/\/app\/[^/]+$/);
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("mycellios:space-id")))
    .toBe(personalSpaceId);
  await expect(sidebar.getByText("Customer support", { exact: true })).toBeVisible();
});

test("a new space offers first Mico creation, is renamed in its settings, and is deleted with its bots", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `spaces-delete-${stamp}@mycellios.test`, "password12", "Space Owner");
  await completeOnboarding(page);

  const sidebar = page.getByTestId("bots-sidebar");
  await openNewSpace(page);
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Typo space");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();

  // Model is already connected; create the first Mico in the new space.
  await completeOnboarding(page);
  await expect(page).toHaveURL(/\/app\//);
  await expect(sidebar.getByText("Typo space", { exact: true })).toBeVisible();
  await expect(sidebar.locator("[data-destination]").filter({ hasText: "Typo space" })
    .locator('[aria-current="page"]')).toBeVisible();
  await expect(sidebar.getByRole("button", { name: /^Mico(?!s)/ })).toHaveCount(1);
  await captureScreenshot(page, testInfo, "new-space-after-onboarding");

  await sidebar.getByRole("button", { name: "Settings for Typo space" }).click();
  const settings = page.getByTestId("user-settings");
  await expect(settings).toHaveAttribute("data-settings-section", "space");
  await settings.getByRole("button", { name: "Rename project" }).click();
  await expect(settings.getByLabel("Name")).toHaveValue("Typo space");
  await settings.getByLabel("Name").fill("Temporary");
  await captureScreenshot(page, testInfo, "space-settings-rename");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(
    settings.getByTestId("space-settings").getByText("Temporary", { exact: true }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toHaveCount(0);
  await expect(sidebar.getByText("Temporary", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("Typo space", { exact: true })).toHaveCount(0);

  // Reopen from the renamed project to confirm the new title survives a settings switch.
  await sidebar.getByRole("button", { name: "Settings for Temporary" }).click();
  await settings.getByRole("button", { name: "Delete project" }).click();
  const deleteSpaceDialog = page.getByRole("alertdialog", {
    name: "Delete Temporary and its 1 Mico?",
  });
  await expect(deleteSpaceDialog).toBeVisible();
  await captureScreenshot(page, testInfo, "delete-space-dialog");
  await deleteSpaceDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByText("Temporary", { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/onboarding/);
  await expect(sidebar.getByRole("button", { name: /^(Coordinator|Mico)$/ })).toHaveCount(1);
  await page.reload();
  await expect(sidebar.getByText("Temporary", { exact: true })).toHaveCount(0);

  // A stale onboarding URL recovers without duplicating the bot.
  await page.goto("/onboarding");
  await page.waitForURL(/\/app/);
  await expect(page).not.toHaveURL(/\/onboarding/);
  await expect(sidebar.getByRole("button", { name: /^(Coordinator|Mico)$/ })).toHaveCount(1);
});

test("deleting the last bot in a space stays in the app after first use", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `spaces-empty-${stamp}@mycellios.test`, "password12", "Space Owner");
  await completeOnboarding(page);
  const [chief] = await rpc<Array<{ id: string; name: string }>>(page, "bots/list", {});
  expect(chief).toBeTruthy();
  await rpc(page, "bots/archive", { botId: chief!.id });
  await page.reload();
  await expect(page).not.toHaveURL(/\/onboarding/);

  const sidebar = page.getByTestId("bots-sidebar");
  await openNewSpace(page);
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Side");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await page.waitForURL(/\/(onboarding|app)/);
  await completeOnboarding(page);
  await expect(sidebar.getByText("Side", { exact: true })).toBeVisible();

  // Delete the only bot in the new space: the app must stay put instead of
  // forcing onboarding again.
  const sideBot = sidebar.getByRole("button", { name: /^Mico(?!s)/ });
  await sideBot.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const deleteDialog = page.getByRole("alertdialog", { name: /Delete Mico/ });
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(sideBot).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/onboarding/);
  await page.reload();
  await expect(page).not.toHaveURL(/\/onboarding/);
  await expect(sidebar.getByRole("button", { name: "Settings for Side" })).toBeVisible();
  await expect(
    page.getByTestId("first-mico-setup"),
  ).toBeVisible();

  await sidebar.getByRole("button", { name: "Settings for Side" }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
  await page
    .getByRole("alertdialog", { name: "Delete Side?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(sidebar.getByText("Side", { exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /^Archived/ })).toHaveCount(0);
  await page.getByTestId("profile-menu-trigger").click();
  await page.getByRole("button", { name: /^Archived/ }).click();
  await expect(page.getByText(chief!.name, { exact: true })).toBeVisible();
});

test("a space's menu opens its settings in place, and settings can switch space", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `spaces-settings-${stamp}@mycellios.test`, "password12", "Space Owner");
  await completeOnboarding(page);

  const sidebar = page.getByTestId("bots-sidebar");
  await openNewSpace(page);
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Support");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await completeOnboarding(page);
  await expect(sidebar.getByText("Support", { exact: true })).toBeVisible();
  const chatPath = new URL(page.url()).pathname;
  // Settings stay on the chat's route; only the overlay params change.
  const onChat = () => {
    const url = new URL(page.url());
    expect(url.pathname).toBe(chatPath);
    expect(url.searchParams.get("settings")).toBe("space");
  };
  const selected = await page.evaluate(() => localStorage.getItem("mycellios:space-id"));
  await page.evaluate(() => {
    document.documentElement.dataset.settingsTest = "same-document";
  });

  // Inspect Account without leaving the project chat.
  await page.getByTestId("profile-menu-trigger").click();
  await page.getByTestId("personal-space-settings").click();
  const settings = page.getByTestId("user-settings");
  await expect(settings).toHaveAttribute("data-settings-section", "space");
  const picker = settings.getByTestId("settings-space");
  await expect(picker).toHaveText("Account");
  onChat();
  expect(await page.evaluate(() => localStorage.getItem("mycellios:space-id"))).toBe(selected);
  await expect(page.locator("html")).toHaveAttribute("data-settings-test", "same-document");
  await captureScreenshot(page, testInfo, "space-settings-from-menu");

  await picker.click();
  await expect(page.getByRole("option", { name: "Support", exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "space-settings-switcher");
  await page.getByRole("option", { name: "Support", exact: true }).click();
  await expect(picker).toHaveText("Support");
  await expect(settings).toHaveAttribute("data-settings-section", "space");
  onChat();
  expect(await page.evaluate(() => localStorage.getItem("mycellios:space-id"))).toBe(selected);
  await expect(page.locator("html")).toHaveAttribute("data-settings-test", "same-document");

  // Models, voice, and approvals follow the account until this space customizes them.
  const overrides = settings.getByTestId("space-setting-overrides");
  for (const [section, name] of [
    ["space-providers", "Models"],
    ["space-voice", "Voice"],
    ["space-approvals", "Approvals"],
  ]) {
    await settings.getByTestId(`settings-nav-${section}`).click();
    await expect(overrides.getByRole("button", { name: `Customize ${name}` })).toBeVisible();
    await expect(overrides.getByText("Your defaults", { exact: true })).toHaveCount(1);
  }
  await captureScreenshot(page, testInfo, "space-settings-uses-defaults");

  await overrides.getByRole("button", { name: "Customize Approvals" }).click();
  const approvals = overrides.getByTestId("space-setting-confirmations");
  const spaceNeverAsk = approvals.getByRole("button", { name: "Never ask", exact: true });
  await expect(spaceNeverAsk).toHaveAttribute("aria-pressed", "false");
  await spaceNeverAsk.click();
  await expect(spaceNeverAsk).toHaveAttribute("aria-pressed", "true");
  await expect(overrides.getByText("Your defaults", { exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "space-settings-customized-confirmations");

  // The account's own approvals stay as they were.
  await openUserSettings(page);
  await settings.getByTestId("settings-nav-confirmations").click();
  await expect(settings.getByTestId("settings-space")).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Never ask", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await settings.getByRole("button", { name: "Close user settings" }).click();
  await sidebar.getByRole("button", { name: "Settings for Support" }).click();
  await settings.getByTestId("settings-nav-space-approvals").click();
  await expect(picker).toHaveText("Support");
  await overrides.getByRole("button", { name: "Use defaults for Approvals" }).click();
  await expect(approvals.getByTestId("approval-mode")).toHaveCount(0);
  await expect(overrides.getByRole("button", { name: "Customize Approvals" })).toBeVisible();

  // Sections that are not per space show no picker.
  await openUserSettings(page);
  await settings.getByTestId("settings-nav-general").click();
  await expect(settings.getByTestId("settings-space")).toHaveCount(0);
  await settings.getByTestId("settings-nav-models").click();
  await expect(settings.getByTestId("settings-space")).toHaveCount(0);
});

test("personal profile opens memory and Micos saves chat folders across reloads", async ({ page }) => {
  await signup(page, `personal-folders-${Date.now()}@mycellios.test`, "password12", "Folder Owner");
  await completeOnboarding(page);
  const settings = await openUserSettings(page, "memory");
  await expect(settings).toHaveAttribute("data-settings-section", "memory");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const sidebar = page.getByTestId("bots-sidebar");
  await sidebar.getByRole("button", { name: /^Actions for (Account|Micos)$/ }).click();
  await page.getByTestId("create-new-chat-folder").click();
  const input = sidebar.getByRole("textbox", { name: "Folder name" });
  await input.fill("Personal notes");
  await input.press("Enter");
  const folder = sidebar.locator("[data-sidebar-group]").getByText("Personal notes", { exact: true });
  await expect(folder).toBeVisible();
  await page.reload();
  await expect(folder).toBeVisible();
  await expect(sidebar.locator("[data-destination]")).toHaveCount(0);
});
