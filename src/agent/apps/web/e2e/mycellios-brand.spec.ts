import { prepareSignedOutEntry } from "./helpers";
import { expect, test } from "@playwright/test";

test.use({ video: "off" });

for (const viewport of [
  { width: 1280, height: 850 },
  { width: 390, height: 844 },
]) {
  for (const appearance of ["light", "dark"] as const) {
    test(`Mycellios entry goes straight to sign-in at ${viewport.width}px in ${appearance}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(
        (value) => localStorage.setItem("mycellios.uiAppearance", value),
        appearance,
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await prepareSignedOutEntry(page);
      await page.goto("/");
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: testInfo.outputPath("mycellios-sign-in.png"), fullPage: true });
      await page.getByRole("link", { name: "Sign up", exact: true }).click();
      await expect(page).toHaveURL(/\/sign-up$/);
      await expect(page.getByRole("heading", { name: "Create account", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(errors).toEqual([]);
    });
  }
}
