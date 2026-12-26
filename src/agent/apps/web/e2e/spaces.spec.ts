import { expect, test } from "@playwright/test";
import { legacyHeaderName } from "@mycellios/core/legacy-env";
import { captureScreenshot, completeOnboarding, openUserSettings, rpc, signup } from "./helpers";

test("links and saved selections of a project open the personal Micos instead", async ({ page }, testInfo) => {
  await signup(page, `spaces-${Date.now()}@mycellios.test`, "password12", "Space Owner");
  await completeOnboarding(page);
  const personal = await rpc<Array<{ id: string }>>(page, "bots/list", {});
  const project = await rpc<{ id: string }>(page, "spaces/create", { name: "Customer support" });
  const created = await page.request.post("/rpc/bots/create", {
    headers: { [legacyHeaderName("space-id")]: project.id },
    data: { json: { name: "Scout", title: "", description: "", notifyOnFinish: true, computerMode: "team" } },
  });
  expect(created.ok()).toBe(true);
  const { json: scout } = (await created.json()) as { json: { id: string } };

  const sidebar = page.getByTestId("bots-sidebar");
  // An earlier version left the project selected and open.
  await page.evaluate((id) => localStorage.setItem("mycellios:space-id", id), project.id);
  for (const path of [`/app/${scout.id}`, `/app/${scout.id}?settings=space-members&space=${project.id}`, "/app"]) {
    await page.goto(path);
    await expect(page).toHaveURL((url) => personal.some((bot) => url.pathname === `/app/${bot.id}`));
    await expect(sidebar.locator("[data-roster-bot-id]")).toHaveCount(personal.length);
    await expect(sidebar.getByText(/Scout|Customer support|Projects/)).toHaveCount(0);
    const settings = page.getByTestId("user-settings");
    if (path.includes("settings")) {
      await expect(settings).toHaveAttribute("data-settings-section", "general");
      await captureScreenshot(page, testInfo, "project-link-opens-account-settings");
      await page.keyboard.press("Escape");
    }
    await expect(settings).toHaveCount(0);
  }
  expect(await page.evaluate(() => localStorage.getItem("mycellios:space-id"))).toBeNull();
  // No loop: the page settles on one document.
  await page.evaluate(() => { document.documentElement.dataset.settled = "yes"; });
  await page.waitForTimeout(1_000);
  await expect(page.locator("html")).toHaveAttribute("data-settled", "yes");

  await page.goto("/join#fake_token_0123456789abcdefghijklmnopqrstuv");
  await expect(page).toHaveURL((url) => personal.some((bot) => url.pathname === `/app/${bot.id}`));
});

test("archived chats are restored and deleted from Settings, which also exports the account", async ({ page }, testInfo) => {
  await signup(page, `archived-${Date.now()}@mycellios.test`, "password12", "Archive Owner");
  await completeOnboarding(page);
  const sidebar = page.getByTestId("bots-sidebar");
  for (const name of ["Keeper", "Leaver"]) {
    const { id } = await rpc<{ id: string }>(page, "bots/create", {
      name, title: "", description: "", notifyOnFinish: true, computerMode: "team",
    });
    await rpc(page, "bots/archive", { botId: id });
  }
  await page.reload();
  const settings = await openUserSettings(page, "archived-chats");
  const archived = settings.getByTestId("archived-chats");
  await captureScreenshot(page, testInfo, "settings-archived-chats");
  await archived.getByRole("button", { name: "Restore Keeper", exact: true }).click();
  await expect(archived.getByText("Keeper", { exact: true })).toHaveCount(0);

  await archived.getByRole("button", { name: "Delete Leaver", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: /Delete Leaver/ });
  await expect(dialog).toBeVisible();
  await captureScreenshot(page, testInfo, "settings-archived-chats-delete");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(archived.getByText("Leaver", { exact: true })).toBeVisible();
  await archived.getByRole("button", { name: "Delete Leaver", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(archived.getByText("No archived chats.", { exact: true })).toBeVisible();
  await expect(settings).toHaveAttribute("data-settings-section", "archived-chats");

  await settings.getByTestId("settings-nav-profile").click();
  const download = page.waitForEvent("download");
  await settings.getByRole("button", { name: "Export account Micos", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^mycellios-account-\d{4}-\d{2}-\d{2}\.json$/);

  await page.keyboard.press("Escape");
  await expect(sidebar.getByText("Keeper", { exact: true })).toBeVisible();
  await page.reload();
  await expect(sidebar.getByText("Keeper", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("Leaver", { exact: true })).toHaveCount(0);
});

test("Settings opens memory and Micos saves chat folders across reloads", async ({ page }) => {
  await signup(page, `personal-folders-${Date.now()}@mycellios.test`, "password12", "Folder Owner");
  await completeOnboarding(page);
  const settings = await openUserSettings(page, "memory");
  await expect(settings).toHaveAttribute("data-settings-section", "memory");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const sidebar = page.getByTestId("bots-sidebar");
  await sidebar.getByRole("button", { name: "Actions for Micos", exact: true }).click();
  await page.getByTestId("create-new-chat-folder").click();
  const input = sidebar.getByRole("textbox", { name: "Folder name" });
  await input.fill("Personal notes");
  await input.press("Enter");
  const folder = sidebar.locator("[data-sidebar-group]").getByText("Personal notes", { exact: true });
  await expect(folder).toBeVisible();
  await page.reload();
  await expect(folder).toBeVisible();
});
