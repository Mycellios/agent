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

for (const width of [316, 240]) {
  test(`favorites strip keeps a single row and opens hidden chats at ${width}px`, async ({ page }, testInfo) => {
    await page.addInitScript(value => {
      localStorage.setItem("mycellios:bots-sidebar-width:demo-owner", String(value));
    }, width);
    await page.goto("/e2e/fixtures/actividad.html?favorites");
    await page.getByTestId("bots-sidebar").waitFor({ state: "visible", timeout: 60_000 });
    const sidebar = page.getByTestId("bots-sidebar");
    const strip = sidebar.getByTestId("favorite-strip");
    const tiles = strip.locator("[data-roster-bot-id]");
    const more = sidebar.getByTestId("favorite-overflow");
    await expect(more).toBeVisible();
    const visible = await tiles.count();
    expect(visible).toBeGreaterThanOrEqual(width === 316 ? 6 : 4);
    await expect(more).toHaveText(`+${9 - visible}`);
    const positions = await tiles.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(new Set(positions.map(rect => rect.y)).size).toBe(1);
    expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight <= 52)).toBe(true);
    await expect(sidebar.getByText("Favoritos", { exact: true })).toBeHidden();
    await sidebar.screenshot({ path: testInfo.outputPath("favorites.png") });
    await more.click();
    await page.getByText("Luna", { exact: true }).filter({ visible: true }).click();
    await expect(page.getByTestId("transcript")).toContainText("Hola desde Luna");
    await sidebar.getByText("No leídos", { exact: true }).click();
    await expect(tiles).toHaveCount(3);
    await expect(more).toBeHidden();
    await strip.locator('[data-roster-bot-id="jarvis"]').click();
    await expect(page.getByTestId("transcript")).toContainText("Ya está listo el informe");
  });
}

test("favorites strip shows all seven names on demand without duplicating chats", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mycellios:bots-sidebar-width:demo-owner", "316"));
  await page.goto("/e2e/fixtures/actividad.html?seven");
  const strip = page.getByTestId("favorite-strip");
  await expect(strip.locator("[data-roster-bot-id]")).toHaveCount(7);
  await expect(page.getByTestId("favorite-overflow")).toHaveCount(0);
  await expect(page.getByTestId("bots-sidebar").locator('[data-roster-bot-id="jarvis"]')).toHaveCount(1);
  const jarvis = strip.getByRole("button", { name: "Jarvis", exact: true });
  await jarvis.hover();
  await expect(page.getByText("Jarvis", { exact: true }).filter({ visible: true }).first()).toBeVisible();
});

test("mobile favorites keep visible names without hover", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixtures/actividad.html?seven");
  await expect(page.getByTestId("transcript")).toBeAttached();
  await page.getByRole("button", { name: "Abrir navegación" }).first().click();
  const sidebar = page.getByTestId("bots-sidebar");
  await expect(sidebar.getByTestId("favorite-strip")).toHaveCount(0);
  await expect(sidebar.locator('[data-roster-bot-id="jarvis"]')).toContainText("Jarvis");
});
