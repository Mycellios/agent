import { expect, test, type Page } from "@playwright/test";
import { captureScreenshot } from "./helpers";

async function openHistory(page: Page) {
  await page.getByTestId("workspace-rail").getByRole("button", {name: "Más", exact:true}).click();
  await page.getByRole("menuitem", {name:"Actividad",exact:true}).click();
}

test("desktop decisions stay actionable above the filtered Micos", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const rail = page.getByTestId("workspace-rail");
  await expect(rail.getByTestId("needs-you-overview-open")).toHaveCount(0);
  await rail.getByRole("button", { name: "Micos", exact: true }).click();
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
  await expect(panel.locator("[data-sidebar-decision]")).toHaveCount(2);
  await panel.locator('[data-sidebar-decision="bruno"]').click();
  await expect(panel.getByText(/conserve las copias/)).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
  await panel.getByRole("textbox").fill("Conserva las copias");
  await captureScreenshot(page, testInfo, "decision-reply");
  await panel.getByRole("button", {name:"Enviar respuesta"}).click();
  await expect(page.locator("body")).toHaveAttribute("data-write","threads/answer");
  await expect(decisions.getByTestId("activity-decisions")).toHaveText("1");
  await expect(panel.locator('[data-sidebar-decision="bruno"]')).toHaveCount(0);
  await panel.getByRole("button", {name:"Cerrar"}).click();
  await expect(panel).toBeHidden();
  await expect(chat).toContainText("Ya está listo el informe");
  await expect(composer).toHaveValue("Borrador para Jarvis");
});

test("desktop hides empty decisions and retains Activity in More", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?quiet");
  const rail = page.getByTestId("workspace-rail");
  await rail.getByRole("button", { name: "Micos", exact: true }).click();
  await expect(page.getByTestId("sidebar-chat-filters")).toBeVisible();
  await expect(page.getByTestId("sidebar-decisions")).toHaveCount(0);
  await rail.getByRole("button", {name: "Más", exact:true}).click();
  await page.getByRole("menuitem", { name: "Actividad", exact: true }).click();
  await expect(page.getByTestId("activity-feed")).toBeVisible();
});

test("Activity opens a specific topic while a Mico opens its main chat", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html");
  const feed = page.getByTestId("activity-feed");
  const badge = page.getByTestId("activity-decisions");
  await expect(badge).toHaveText("2");
  await expect(feed.locator("[data-activity-thread]")).toHaveCount(3);
  await page.getByRole("button", { name: "Proyectos", exact: true }).click();
  await expect(page.locator('[aria-expanded="false"] [data-project-signal="unread"]')).toBeVisible();
  await page.locator('[data-roster-bot-id="jarvis"]').click();
  await expect(page.getByTestId("transcript")).toContainText("Ya está listo el informe");
  await openHistory(page);
  await feed.getByText("Integración con LeadFlow").click();
  await expect(page.getByTestId("transcript")).toContainText("8 contactos nuevos");
  await openHistory(page);
  await expect(feed.locator("[data-activity-thread]")).toHaveCount(2);
  await expect(badge).toHaveText("2");
});

test("reading a question on mobile leaves it pending", async ({ page }, testInfo) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/e2e/fixtures/actividad.html");
  const questions = page.getByTestId("activity-feed").locator('[data-needs-you-item="question"]');
  await expect(questions).toHaveCount(2);
  await expect(questions.first()).toContainText("Responder");
  await captureScreenshot(page, testInfo, "activity-mobile");
  await questions.first().click();
  await expect(page.getByTestId("transcript")).toContainText("últimos 30 días");
  await page.getByRole("button", {name:"Volver a Actividad"}).click();
  await expect(questions).toHaveCount(2);
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
});

test("repeated errors stay compact and each affected conversation opens separately", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/actividad.html?failures=1");
  const feed = page.getByTestId("activity-feed");
  await expect(feed.getByRole("heading", { name: "Necesitan tu atención" })).toBeVisible();
  const updates = feed.locator('[data-needs-you-level="today"]');
  await expect(updates.getByText("Jarvis", { exact: true })).toHaveCount(1);
  const failure = updates.getByText("Un turno se detuvo con un error", { exact: false });
  await expect(failure.filter({ visible: true })).toHaveCount(1);
  await captureScreenshot(page, testInfo, "activity-desktop");
  await failure.filter({ visible: true }).click();
  await updates.getByText("Informe semanal", { exact: true }).click();
  await expect(page.getByTestId("transcript")).toContainText("He preparado el informe semanal.");
});

test("desktop Activity keeps mixed actions and times aligned on hover", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?failures=1");
  const feed = page.getByTestId("activity-feed");
  const decisions = feed.locator('[data-needs-you-level="now"]');
  const actions = decisions.locator("[data-activity-action]");
  await expect(actions).toHaveText(["Responder", "Tomar el control", "Tomar el control"]);
  await expect(decisions.locator("[data-needs-you-actions]")).toHaveCount(2);
  await expect(feed.locator("[data-activity-thread]")).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const measure = () => feed.evaluate(root => {
    const boxes = (selector: string) => Array.from(root.querySelectorAll(selector))
      .map(el => el.getBoundingClientRect()).filter(rect => rect.height > 0);
    return {
      avatars: boxes('[data-needs-you-level="now"] .rakazo-bot-avatar').map(rect => rect.left),
      names: boxes('[data-needs-you-level="now"] [data-needs-you-item] span.font-semibold[dir="auto"]').map(rect => rect.left),
      actions: boxes("[data-activity-action]").map(rect => [rect.left, rect.right]),
      times: boxes("time").map(rect => rect.right),
      heights: boxes('[data-needs-you-level="now"] li').map(rect => rect.height),
    };
  });
  const before = await measure();
  for (const starts of [before.avatars, before.names]) {
    expect(starts).toHaveLength(3);
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(1);
  }
  expect(new Set(before.actions.map(([left]) => left)).size).toBe(1);
  expect(new Set(before.actions.map(([, right]) => right)).size).toBe(1);
  expect(before.times.length).toBeGreaterThanOrEqual(5);
  expect(Math.max(...before.times) - Math.min(...before.times)).toBeLessThanOrEqual(1);
  expect(Math.max(...before.heights)).toBeLessThanOrEqual(65);
  await actions.first().hover();
  expect(await measure()).toEqual(before);
});

test("name, avatar, preview and action go to the question without sending a reply", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const row = page.locator('[data-needs-you-item="question"]');
  for (const target of [row.getByText("Bruno", { exact: true }), row.locator(".rakazo-bot-avatar"),
    row.getByText(/conserve las copias/), row.locator("[data-activity-action]")]) {
    await target.click();
    await expect(page.getByTestId("transcript").getByText(/conserve las copias/).first()).toBeInViewport();
    await expect(page.getByTestId("composer-bar").locator("textarea")).toBeFocused();
    await expect(page.locator("body")).not.toHaveAttribute("data-write");
    await openHistory(page);
  }
});

test("the takeover row targets the waiting task without taking control", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  await page.locator('[data-needs-you-item="takeover"]').getByText("Jarvis", { exact: true }).click();
  await expect(page.getByTestId("computer-card-open")).toBeInViewport();
  await expect(page.getByTestId("computer-card")).toContainText("Inicia sesión para continuar");
  await expect(page.locator("body")).not.toHaveAttribute("data-write");
});

test("marking a decision done stays on Activity", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html?interventions");
  const feed = page.getByTestId("activity-feed");
  await feed.locator('[data-needs-you-item="question"]').hover();
  await feed.getByRole("button", { name: "Marcar como hecho" }).first().click();
  await expect(page.locator("body")).toHaveAttribute("data-write", "needsYou/update");
  await expect(feed).toBeVisible();
});
