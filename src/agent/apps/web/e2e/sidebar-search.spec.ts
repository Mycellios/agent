import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "./helpers";

test("desktop sidebar search opens the global search from the top bar, expanded or collapsed", async ({
  page,
}, testInfo) => {
  await signup(page, `sidebar-search-${Date.now()}@mycellios.test`, "password12", "Search Sample");
  await completeOnboarding(page);
  const sidebar = page.locator("aside").first();
  const header = sidebar.getByTestId("sidebar-topbar");
  const trigger = header.getByTestId("sidebar-search-trigger");
  const row = sidebar.getByTestId("sidebar-search-row");
  await expect(row.getByTestId("create-menu-trigger")).toBeVisible();
  await expect(sidebar.locator("[data-sidebar-new-chat]")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "sidebar-search-visible");

  const palette = page.getByTestId("command-palette-search");
  await row.getByTestId("sidebar-search").click();
  await expect(palette).toBeFocused();
  await palette.fill("Chief");
  await expect(page.getByTestId("search-section-micos")).toContainText("Chief");
  await palette.press("Escape");
  await expect(palette).toHaveCount(0);

  await page.getByTestId("bots-sidebar-edge").click();
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  await trigger.click();
  await expect(palette).toBeFocused();
  await expect(palette).toHaveValue("");
});

for (const width of [316, 240]) {
  test(`compact desktop header aligns search and chat at ${width}px sidebar width`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1200, height: 740 });
    await page.addInitScript(value => {
      localStorage.setItem("mycellios:bots-sidebar-width:demo-owner", String(value));
    }, width);
    await page.goto("/e2e/fixtures/actividad.html?interventions");
    const sidebar = page.getByTestId("bots-sidebar");
    const bar = sidebar.getByTestId("sidebar-topbar");
    const search = sidebar.getByTestId("sidebar-search");
    const create = sidebar.getByTestId("create-menu-trigger");
    const chat = page.getByTestId("conversation-header");
    await chat.waitFor();
    await expect(sidebar).toHaveCSS("width", width + "px");
    await expect(bar).toHaveCSS("height", "40px");
    await expect(chat).toHaveCSS("height", "40px");
    const top = (await bar.boundingBox())!.y;
    expect((await chat.boundingBox())!.y).toBeCloseTo(top);
    for (const control of [search, create]) {
      const box = (await control.boundingBox())!;
      expect(Math.abs(box.y + box.height / 2 - top - 20)).toBeLessThanOrEqual(0.5);
      expect(box.height).toBe(28);
    }
    expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const filters = sidebar.getByTestId("sidebar-chat-filters");
    const pending = sidebar.getByTestId("sidebar-decisions");
    await expect(filters).toHaveCSS("height", "36px");
    await expect(pending).toContainText("Pendientes");
    const tabs = (await filters.boundingBox())!;
    expect(tabs.y - (top + 40)).toBe(8);
    expect((await pending.boundingBox())!.y).toBe(tabs.y);
    expect(await filters.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("header.png"), clip: { x: 0, y: 0, width: 1200, height: 185 } });
    await create.click();
    await expect(create).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await search.click();
    await expect(page.getByTestId("command-palette-search")).toBeFocused();
  });
}
