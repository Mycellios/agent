import { productBrand } from "@mycellios/contracts";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "./helpers";

test("desktop ADE preserves the active chat and unsent text", async ({ page }, testInfo) => {
  await signup(page, `ade-${Date.now()}@mycellios.test`, "password12", "ADE Sample");
  await completeOnboarding(page);
  const sidebar = page.locator("aside").filter({ has: page.getByRole("button", { name: "ADE", exact: true }) });
  const composer = page.getByRole("combobox", { name: `Message ${productBrand.companionName}` });
  await composer.fill("An unsent note");
  const route = page.url();
  await sidebar.getByRole("button", { name: "ADE", exact: true }).click();
  await expect(sidebar.locator('[data-ade-thread][aria-current="page"]')).toContainText(productBrand.companionName);
  await expect(composer).toHaveValue("An unsent note");
  await expect(page).toHaveURL(route);
  await captureScreenshot(page, testInfo, "ade-sidebar");
  await sidebar.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(sidebar.locator("[data-ade-thread]")).toHaveCount(0);
  await expect(composer).toHaveValue("An unsent note");
  await expect(page).toHaveURL(route);
});
