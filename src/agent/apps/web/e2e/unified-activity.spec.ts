import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

test("desktop Pending replaces the roster and opens only the selected action", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const rail = page.getByTestId("workspace-rail");
  await rail.waitFor({ state: "visible" });
  await expect(rail.getByTestId("needs-you-overview-open")).toHaveCount(0);
  const filters = page.getByTestId("sidebar-chat-filters");
  const decisions = page.getByTestId("sidebar-decisions");
  await expect(decisions.getByTestId("activity-decisions")).toHaveText("2");
  await expect(page.locator('[data-roster-bot-id="bruno"]')).toBeVisible();
  await expect(page.getByTestId("activity-feed")).toBeHidden();
  await captureScreenshot(page, testInfo, "desktop-sidebar");
  await filters.getByText("No leídos", {exact:true}).click();
  await expect(page.locator('[data-roster-bot-id="bruno"]')).toHaveCount(0);
  await expect(page.locator('[data-roster-bot-id="jarvis"]')).toBeVisible();
  await expect(decisions).toBeVisible();
  await filters.getByText("Todos", {exact:true}).click();
  await expect(page.locator('[data-roster-bot-id="bruno"]')).toBeVisible();
  await page.locator('[data-roster-bot-id="jarvis"]').click();
  const chat = page.getByTestId("transcript");
  await expect(chat).toContainText("Ya está listo el informe");
  const composer = page.getByTestId("composer-bar").locator("textarea");
  await composer.fill("Borrador para Jarvis");
  await decisions.click();
  const panel = page.getByTestId("decision-panel");
  await expect(panel).toBeHidden();
  await expect(decisions).toHaveAttribute("aria-pressed", "true");
  const list = page.getByTestId("bots-sidebar").getByTestId("decision-list");
  await expect(list.locator("[data-sidebar-decision]")).toHaveCount(2);
  await expect(page.locator("[data-roster-bot-id]")).toHaveCount(0);
  await list.locator('[data-sidebar-decision="bruno"]').click();
  await expect(panel.getByText(/conserve las copias/)).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
  await panel.getByRole("textbox").fill("Conserva las copias");
  await captureScreenshot(page, testInfo, "decision-reply");
  await panel.getByRole("button", {name:"Enviar respuesta"}).click();
  await expect(page.locator("body")).toHaveAttribute("data-write","threads/answer");
  await expect(decisions.getByTestId("activity-decisions")).toHaveText("1");
  await expect(list.locator('[data-sidebar-decision="bruno"]')).toHaveCount(0);
  await expect(panel).toBeHidden();
  await list.locator('[data-sidebar-decision="jarvis"]').click();
  await expect(panel).toBeVisible();
  await filters.getByText("No leídos", {exact:true}).click();
  await expect(list).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(chat).toContainText("Ya está listo el informe");
  await expect(composer).toHaveValue("Borrador para Jarvis");
});

test("desktop hides the empty badge and removes Activity in More", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?quiet");
  const rail = page.getByTestId("workspace-rail");
  await expect(page.getByTestId("sidebar-chat-filters")).toBeVisible();
  await expect(page.getByTestId("activity-decisions")).toHaveCount(0);
  await page.getByTestId("sidebar-decisions").click();
  await expect(page.getByTestId("needs-you-overview-empty")).toBeVisible();
  await rail.getByRole("button", {name: "Más", exact:true}).click();
  await expect(page.getByRole("menuitem", { name: "Actividad", exact: true })).toHaveCount(0);
});

test("mobile opens pending questions without submitting them", async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const trigger = page.getByTestId("sidebar-decisions");
  await expect(page.getByTestId("transcript")).toBeAttached();
  await page.getByRole("button", { name: "Abrir navegación" }).first().click();
  await trigger.click();
  await page.locator('[data-sidebar-decision="bruno"]').click();
  await expect(page.getByTestId("decision-panel").getByRole("textbox")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
});

test("repeated errors stay compact and each affected conversation opens separately", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html?failures=1");
  await page.getByTestId("sidebar-decisions").click();
  const feed = page.getByTestId("decision-list");
  const updates = feed.locator('[data-needs-you-level="today"]');
  await expect(updates.getByText("Jarvis", { exact: true })).toHaveCount(1);
  const failure = updates.getByText("Un turno se detuvo con un error", { exact: false });
  await expect(failure.filter({ visible: true })).toHaveCount(1);
  await captureScreenshot(page, testInfo, "activity-desktop");
  await failure.filter({ visible: true }).click();
  await updates.getByText("Informe semanal", { exact: true }).click();
  await expect(page.getByTestId("transcript")).toContainText("He preparado el informe semanal.");
});

test("the takeover row targets the waiting task without taking control", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  await page.getByTestId("sidebar-decisions").click();
  await page.locator('[data-needs-you-item="takeover"]').getByText("Jarvis", { exact: true }).click();
  await page.getByRole("button",{name:"Abrir en el chat"}).click();
  await expect(page.getByTestId("computer-card-open")).toBeInViewport();
  await expect(page.getByTestId("computer-card")).toContainText("Inicia sesión para continuar");
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
});

test("marking a decision done keeps the filter open", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  await page.getByTestId("sidebar-decisions").click();
  const feed = page.getByTestId("decision-list");
  await feed.locator('[data-needs-you-item="question"]').hover();
  await feed.getByRole("button", { name: "Marcar como hecho" }).first().click();
  await expect(page.locator("body")).toHaveAttribute("data-write", "needsYou/update");
  await expect(feed).toBeVisible();
});

test("collapsed sidebar keeps the same pending panel accessible", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mycellios:bots-sidebar-collapsed:demo-owner", "1"));
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const sidebar = page.getByTestId("bots-sidebar");
  await expect(sidebar).toHaveAttribute("data-collapsed", "true", {timeout:30000});
  await sidebar.getByRole("button", {name:/Necesitan tu atención/}).click();
  await expect(page.getByTestId("decision-panel").locator("[data-sidebar-decision]")).toHaveCount(2);
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
});

test("legacy Activity links open pending decisions over the current chat", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?legacy&interventions");
  await page.getByTestId("workspace-rail").waitFor();
  await expect(page.getByTestId("decision-panel")).toBeVisible();
  await expect(page.getByTestId("transcript")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
});
