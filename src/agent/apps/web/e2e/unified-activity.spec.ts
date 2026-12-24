import { expect, test } from "@playwright/test";

test("Activity opens a specific topic while a Mico opens its main chat", async ({ page }) => {
  await page.goto("/e2e/fixtures/actividad.html");
  const feed = page.getByTestId("activity-feed");
  const badge = page.getByTestId("activity-decisions");
  await expect(badge).toHaveText("2");
  await expect(feed.locator("[data-activity-thread]")).toHaveCount(3);
  await expect(page.locator('[aria-expanded="false"] [data-project-signal="unread"]')).toBeVisible();
  await page.locator('[data-roster-bot-id="jarvis"]').click();
  await expect(page.getByTestId("transcript")).toContainText("Ya está listo el informe");
  await page.getByTestId("needs-you-overview-open").click();
  await feed.getByText("Integración con LeadFlow").click();
  await expect(page.getByTestId("transcript")).toContainText("8 contactos nuevos");
  await page.getByTestId("needs-you-overview-open").click();
  await expect(feed.locator("[data-activity-thread]")).toHaveCount(2);
  await expect(badge).toHaveText("2");
});

test("reading a question on mobile leaves it pending", async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/e2e/fixtures/actividad.html");
  const questions = page.getByTestId("activity-feed").locator('[data-needs-you-item="question"]');
  await expect(questions).toHaveCount(2);
  await questions.first().click();
  await expect(page.getByTestId("transcript")).toContainText("últimos 30 días");
  await page.getByRole("button", {name:"Volver a Actividad"}).click();
  await expect(questions).toHaveCount(2);
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
});
