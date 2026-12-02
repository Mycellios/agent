import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

const viewports = [
  { name: "desktop-1440x900", width: 1440, height: 900 },
  { name: "mobile-320x640", width: 320, height: 640 },
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
];

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    const mobile = viewport.width < 768;
    test.use({ viewport: { width: viewport.width, height: viewport.height }, isMobile: mobile, hasTouch: mobile });
    test("natural replies put work under one Activity control and leave the answer and approval visible", async ({ page }, testInfo) => {
      await page.goto("/e2e/fixtures/natural-replies.html");
      const transcript = page.getByTestId("transcript");
      const activity = transcript.getByTestId("turn-activity");
      const trigger = activity.getByRole("button", { name: "Activity · 10s" });
      await expect(activity).toHaveCount(1);
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(activity.getByText("Read the job log")).toBeHidden();
      await expect(activity.getByText("The registry is reachable.")).toBeHidden();
      await expect(transcript.getByTestId("message-bot-bubble").first()).toHaveText(
        "The web image build fails on this commit.",
      );
      await expect(transcript.getByText("deploy-report.txt", { exact: true })).toBeVisible();
      await expect(transcript.getByTestId("plan-card")).toContainText("Rerun the image build");
      await expect(transcript.getByTestId("plan-card").getByRole("button", { name: /^Start/ })).toBeVisible();
      await expect(page.locator("body")).toHaveJSProperty("scrollWidth", viewport.width);
      await captureScreenshot(page, testInfo, `natural-replies-${viewport.name}`);
      if (mobile) {
        expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        await trigger.tap();
      } else {
        await trigger.click();
      }
      await expect(trigger.locator("svg")).toHaveCSS("rotate", "90deg");
      await expect(activity.getByTestId("message-progress-note")).toHaveText([
        "Checking the failing deploy job first.",
        "The image build fails, not the registry.",
      ]);
      await expect(activity.getByText("Read the job log")).toBeVisible();
      await expect(activity.getByText("Read the failing job")).toBeVisible();
      await expect(activity.getByText("The registry is reachable.")).toBeVisible();
      await expect(page.locator("body")).toHaveJSProperty("scrollWidth", viewport.width);
      await captureScreenshot(page, testInfo, `natural-replies-expanded-${viewport.name}`);
      await trigger.press("Enter");
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    test("long plan approvals keep Start accessible and fold details on mobile", async ({ page }, testInfo) => {
      await page.goto("/e2e/fixtures/natural-replies.html?long-plan");
      const card = page.getByTestId("plan-card");
      const start = card.getByRole("button", { name: /^Start/ });
      const details = card.getByRole("button", { name: "Plan details" });
      const step = card.getByText("Rerun the image build", { exact: true });
      await expect(start).toBeEnabled();
      if (mobile) {
        await expect(details).toHaveAttribute("aria-expanded", "false");
        await expect(step).toBeHidden();
        expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect((await start.boundingBox())!.width).toBeGreaterThan((await card.boundingBox())!.width - 36);
        await captureScreenshot(page, testInfo, `plan-approval-compact-${viewport.name}`);
        await details.tap();
        await expect(step).toBeVisible();
        await expect(details).toHaveAttribute("aria-expanded", "true");
      } else {
        await expect(details).toHaveCount(0);
        await expect(step).toBeVisible();
      }
      await expect(page.locator("body")).toHaveJSProperty("scrollWidth", viewport.width);
      await captureScreenshot(page, testInfo, `plan-approval-expanded-${viewport.name}`);
    });
  });
}

test.describe("mobile running turn", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("shows one status row and opens its activity sheet", async ({ page }, testInfo) => {
    await page.route("**/rpc/**", (route) => route.abort());
    await page.goto("/e2e/fixtures/natural-replies.html?live");
    const row = page.getByTestId("run-activity-status");
    const trigger = row.getByRole("button", { name: "Show task activity" });
    await expect(row).toHaveCount(1);
    await expect(page.getByTestId("turn-activity")).toHaveCount(0);
    await expect(page.getByText("The image build fa", { exact: true })).toHaveCount(0);
    await expect(trigger).toBeVisible();
    await captureScreenshot(page, testInfo, "natural-live-mobile");
    await trigger.tap();
    const sheet = page.getByRole("dialog", { name: "Task activity" });
    await expect(sheet.getByText("Checking the failing deploy job first.")).toBeVisible();
    await expect(sheet.getByText("Read the failing job")).toBeVisible();
    await expect(sheet.getByText("The registry is reachable.")).toBeVisible();
    await captureScreenshot(page, testInfo, "natural-live-sheet-mobile");
    await sheet.getByRole("button", { name: "Close" }).tap();
    await expect(trigger).toBeFocused();
  });
});
