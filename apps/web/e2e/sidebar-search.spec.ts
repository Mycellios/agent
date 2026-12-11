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
  await expect(trigger).toBeVisible();
  await expect(header.getByTestId("create-menu-trigger")).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-search-row")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "sidebar-search-visible");

  const palette = page.getByTestId("command-palette-search");
  await trigger.click();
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
