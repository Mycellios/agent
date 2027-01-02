import { expect, test } from "@playwright/test";

const fixture = "/e2e/fixtures/system-dictation.html";

test("records a shortcut with the keyboard and turns dictation off", async ({ page }) => {
  await page.goto(fixture);
  const section = page.getByTestId("system-dictation");
  const shortcut = section.getByRole("button");
  await shortcut.focus();
  await page.keyboard.press("Enter");
  await expect(shortcut).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(shortcut).toHaveText("CtrlAltD");
  await shortcut.click();
  await page.keyboard.press("Control+Shift+F9");
  await expect(shortcut).toHaveText("CtrlShiftF9");
  await section.getByRole("switch").click();
  await expect(shortcut).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`every state fits at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 });
    for (const state of ["off", "model", "taken", "permission", "ready&dark"]) {
      await page.goto(`${fixture}?${state}`);
      const section = page.getByTestId("system-dictation");
      await expect(section.getByRole("switch")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await section.screenshot({
        path: info.outputPath(`${state.replace("&", "-")}-${width}.png`),
      });
    }
  });
}
