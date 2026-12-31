import { expect, test } from "@playwright/test";
import { captureScreenshot, createNamedBot, rpc, signup } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test("mobile navigation retains the roster, dismisses the keyboard and respects reduced motion", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("mycellios.uiLocale", "en");
    localStorage.setItem("mycellios.uiLocaleConfirmed", "en");
  });
  // Account setup is outside this scenario; switch to touch layout after it.
  await page.setViewportSize({ width: 1024, height: 844 });
  await signup(page, `mobile-motion-${Date.now()}@mycellios.test`, "password12", "Mobile navigation");
  await createNamedBot(page, "Mico");
  await page.setViewportSize({ width: 390, height: 844 });
  const composer = page.getByRole("combobox", { name: /Message/, includeHidden: true });
  await composer.tap();
  await composer.fill("Keep this draft");
  await expect(composer).toBeFocused();
  await page.getByRole("button", { name: "Open navigation", exact: true }).tap();
  await expect(composer).not.toBeFocused();
  const roster = page.getByTestId("bots-sidebar");
  await roster.getByRole("button", { name: "Workspace navigation", exact: true }).tap();
  const drawer = page.getByRole("dialog", { name: "Mycellios", exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Tasks", exact: true })).toBeVisible();
  await expect.poll(async () => (await roster.boundingBox())?.x ?? 0).toBeGreaterThan(300);
  const bounds = await drawer.boundingBox();
  expect(bounds!.width).toBeLessThan(350);
  await captureScreenshot(page, testInfo, "mobile-workspace-navigation");
  // The visible strip dismisses the sheet, retaining the list and the draft.
  await page.touchscreen.tap(375, 400);
  await expect(drawer).not.toBeVisible();
  await roster.getByRole("button", { name: "Close navigation", exact: true }).tap();
  await expect(composer).toHaveValue("Keep this draft");
  await expect(composer).not.toBeFocused();
  await composer.evaluate(element => (element as HTMLElement).focus());
  await expect(composer).not.toBeFocused();
  await composer.tap();
  await expect(composer).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Open navigation", exact: true }).tap();
  await roster.getByRole("button", { name: "Workspace navigation", exact: true }).tap();
  await expect(drawer).toBeVisible();
  expect(await drawer.evaluate(element => getComputedStyle(element).transitionDuration)).toBe("0s");
  await page.keyboard.press("Escape");
  await expect(drawer).not.toBeVisible();
});

test("tapping Rename in mobile history opens an editor that can save once", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("mycellios.uiLocale", "en");
    localStorage.setItem("mycellios.uiLocaleConfirmed", "en");
  });
  await page.setViewportSize({ width: 1024, height: 844 });
  await signup(page, `touch-title-${Date.now()}@mycellios.test`, "password12", "Mobile history");
  const botId = await createNamedBot(page, "Mico");
  const { threadId } = await rpc<{ threadId: string }>(page, "development/open", {
    botId,
    projectKey: `mico:${botId}`,
    taskKey: `mico-task:${botId}:touch-title`,
    title: "Campaign draft",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/rpc/development/rename")) {
      saves.push(request.postDataJSON().json.taskThreadId);
    }
  });
  await page.getByRole("button", { name: "Chat tools", exact: true }).tap();
  const panel = page.getByTestId("chat-tools-panel");
  await panel.locator("[data-mobile-chat-action]").filter({ hasText: "Conversations" }).tap();
  const row = page.locator(`[data-mobile-conversation="${threadId}"]`);
  await row.getByRole("button", { name: /^Actions for/ }).tap();
  await page.getByRole("menuitem", { name: "Rename conversation", exact: true }).tap();
  const title = row.getByRole("textbox", { name: "Conversation title" });
  // Allow the 400 ms focus guard on a closing menu to expire before typing.
  await page.waitForTimeout(500);
  await captureScreenshot(page, testInfo, "touch-thread-title");
  await expect(title).toBeFocused({ timeout: 2000 });
  await title.fill("Campaign ready");
  await title.press("Enter");
  await expect(row).toContainText("Campaign ready");
  expect(saves).toEqual([threadId]);
});

test("chat tools can open message search and pins on a narrow touch screen", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("mycellios.uiLocale", "en");
    localStorage.setItem("mycellios.uiLocaleConfirmed", "en");
  });
  await page.setViewportSize({ width: 1024, height: 844 });
  await signup(page, `mobile-message-tools-${Date.now()}@mycellios.test`, "password12", "Mobile tools");
  await createNamedBot(page, "Mico");
  await page.setViewportSize({ width: 390, height: 844 });

  const tools = page.getByRole("button", { name: "Chat tools", exact: true });
  const panel = page.getByTestId("chat-tools-panel");
  await tools.tap();
  await panel.getByRole("button", { name: "Search messages", exact: true }).tap();
  await expect(panel).not.toBeVisible();
  const search = page.getByRole("textbox", { name: "Search messages" });
  await expect(search).toBeVisible();
  // A touch opens the search panel without raising the keyboard until the field is tapped.
  await expect(search).not.toBeFocused();
  await search.tap();
  await expect(search).toBeFocused();
  await search.fill("missing mobile search result");
  await expect(page.getByText("No messages match.", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tools).toBeFocused();

  await tools.tap();
  await panel.getByRole("button", { name: "Pinned messages", exact: true }).tap();
  await expect(panel).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Pinned messages" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tools).toBeFocused();
});
