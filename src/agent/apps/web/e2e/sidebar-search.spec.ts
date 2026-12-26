import { expect, type Page, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "./helpers";

test("desktop sidebar search opens the global search from the top bar, expanded or collapsed", async ({
  page,
}, testInfo) => {
  await signup(page, `sidebar-search-${Date.now()}@mycellios.test`, "password12", "Search Sample");
  await completeOnboarding(page);
  const sidebar = page.getByTestId("bots-sidebar");
  const header = sidebar.getByTestId("sidebar-topbar");
  const trigger = header.getByTestId("sidebar-search-trigger");
  const row = sidebar.getByTestId("sidebar-search-row");
  await expect(row.getByTestId("create-menu-trigger")).toBeVisible();
  await expect(sidebar.locator("[data-sidebar-new-chat]")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "sidebar-search-visible");

  const palette = page.getByTestId("command-palette-search");
  await row.getByTestId("sidebar-search").click();
  await expect(palette).toBeFocused();
  await palette.fill("Coordinator");
  await expect(page.getByTestId("search-section-micos")).toContainText("Coordinator");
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
  test(`pinned Micos lead one compact list at ${width}px`, async ({ page }, testInfo) => {
    await page.addInitScript(value => {
      localStorage.setItem("mycellios:bots-sidebar-width:demo-owner", String(value));
    }, width);
    await page.goto("/e2e/fixtures/actividad.html?seven");
    const sidebar = page.getByTestId("bots-sidebar");
    await sidebar.waitFor({ state: "visible", timeout: 60_000 });
    const rows = sidebar.locator("[data-roster-bot-id]");
    const pins = sidebar.locator('[data-roster-pinned="true"]');
    await expect(pins).toHaveCount(7);
    await expect(rows).toHaveCount(8);
    await expect(rows.last()).toHaveAttribute("data-roster-bot-id", "elena");
    await expect(sidebar.getByRole("button", { name: "Contraer Micos", exact: true })).toHaveCount(1);
    await expect(sidebar.getByText("Favoritos", { exact: true })).toHaveCount(0);
    await expect(sidebar.getByTestId("favorite-strip")).toHaveCount(0);
    await expect(sidebar.getByRole("button", {name:"Desfijar", exact:true})).toHaveCount(7);
    const names = rows.locator("[data-roster-bot-name]");
    await expect(names).toHaveCount(8);
    await expect(rows.locator("[data-roster-preview]")).toHaveCount(8);
    const leftEdges = await names.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().left));
    expect(new Set(leftEdges).size).toBe(1);
    const heights = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(new Set(heights).size).toBe(1);
    await expect(pins.first().locator("[data-mood]").first()).toHaveCSS("width", "32px");
    await expect(rows.last().locator("[data-mood]").first()).toHaveCSS("width", "26px");
    await expect(names.first()).toHaveCSS("font-weight", "600");
    await expect(names.last()).toHaveCSS("font-weight", "500");
    expect(await sidebar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await sidebar.screenshot({ path: testInfo.outputPath("micos.png") });
    await sidebar.getByText("No leídos", { exact: true }).click();
    await expect(pins).toHaveCount(3);
    await sidebar.locator('[data-roster-bot-id="jarvis"]').click();
    await expect(page.getByTestId("transcript")).toContainText("Ya está listo el informe");
  });
}

test("pinned Micos stay reachable when every chat is pinned", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?favorites");
  const sidebar = page.getByTestId("bots-sidebar");
  await expect(sidebar.locator('[data-roster-pinned="true"]')).toHaveCount(9);
  await sidebar.locator('[data-roster-bot-id="luna"]').click();
  await expect(page.getByTestId("transcript")).toContainText("Hola desde Luna");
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

test("the sidebar has no projects or profile menu and chat folders start from Micos", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html");
  const sidebar = page.getByTestId("bots-sidebar");
  await sidebar.waitFor({ state: "visible", timeout: 90_000 });
  await expect(sidebar.getByText(/Proyectos|Marketing$/)).toHaveCount(0);
  await expect(sidebar.getByText(/Las carpetas de chats no están disponibles/)).toHaveCount(0);
  await sidebar.screenshot({ path: testInfo.outputPath("personal.png") });
  await expect(page.getByTestId("profile-menu-trigger")).toHaveCount(0);
  await sidebar.getByRole("button", {name:"Acciones para Micos"}).click();
  await page.getByTestId("create-new-chat-folder").click();
  await expect(sidebar.getByRole("textbox", {name: "Nombre de la carpeta"})).toBeFocused();
});

test("a link to a project's Mico and settings opens the personal ones", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?projectLink");
  await expect(page.getByTestId("user-settings")).toHaveAttribute("data-settings-section", "profile", { timeout: 90_000 });
  await page.keyboard.press("Escape");
  const sidebar = page.getByTestId("bots-sidebar");
  await expect(sidebar.locator('[data-roster-bot-id="jarvis"]')).toBeVisible();
  await expect(sidebar.locator('[data-roster-bot-id="hugo"]')).toHaveCount(0);
  await expect(page.getByTestId("transcript")).toContainText("¿En qué te ayudo hoy?");
});

test("the mobile account menu has no account settings or archive of its own", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixtures/actividad.html?largeRoster");
  const sidebar = page.getByTestId("bots-sidebar");
  await page.getByRole("button", { name: "Abrir navegación" }).first().click();
  await sidebar.locator('[aria-haspopup="dialog"]').and(sidebar.getByRole("button", { name: "Más", exact: true })).click();
  await page.getByTestId("user-menu-trigger").click();
  await expect(page.getByTestId("account-menu-header")).toBeVisible();
  await expect(page.getByText(/^(Ajustes de Cuenta|Archivado)/)).toHaveCount(0);
});

const openArchived = async (page: Page) => {
  await page.goto("/e2e/fixtures/actividad.html?largeRoster&archivedChats");
  const archived = page.getByTestId("archived-chats");
  await expect(archived.getByText("Anterior", { exact: true })).toBeVisible({ timeout: 90_000 });
  return archived;
};

test("scroll through all 70 Micos with pins first", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html?seven&largeRoster");
  const sidebar = page.getByTestId("bots-sidebar");
  const rows = sidebar.locator("[data-roster-bot-id]");
  await expect(rows).toHaveCount(70, { timeout: 90_000 });
  for (let index = 0; index < 7; index++) await expect(rows.nth(index)).toHaveAttribute("data-roster-pinned", "true");
  await expect(rows.nth(7)).not.toHaveAttribute("data-roster-pinned", "true");
  await expect(sidebar.getByText(/^(Ver todo|Archivado)/)).toHaveCount(0);
  await expect(rows.last()).not.toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("micos.png") });
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`archived chats confirm a deletion above Settings at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const archived = await openArchived(page);
    await expect(archived.getByRole("button", { name: "Restaurar Anterior", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("archived.png"), animations: "disabled" });
    await archived.getByRole("button", { name: "Eliminar Anterior", exact: true }).click();
    const cancel = page.getByRole("button", { name: "Cancelar", exact: true });
    await page.screenshot({ path: testInfo.outputPath("delete.png"), animations: "disabled" });
    // A trial click fails if Settings covers the confirmation.
    await cancel.click();
    await expect(cancel).toHaveCount(0);
    await expect(page.getByTestId("user-settings")).toHaveAttribute("data-settings-section", "archived-chats");
  });
}
