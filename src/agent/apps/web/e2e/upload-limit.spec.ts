import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "./helpers";

test("chat attachments use the upload limit from bootstrap", async ({ page }, testInfo) => {
  await signup(page, `upload-limit-${Date.now()}@mycellios.test`, "password12", "Upload Test");
  await completeOnboarding(page);
  await page.route("**/rpc/bootstrap", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.me.maxUploadSizeBytes = 1024 * 1024;
    await route.fulfill({ response, json: body });
  });
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  await expect(page.getByRole("combobox", { name: /Message/ })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({
    name: "large.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(1024 * 1024 + 1),
  });
  await expect(page.getByText("Skipped large.txt (over 1 MiB)", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove large.txt" })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "configured-upload-limit");
  const input = page.locator('.rk-composer input[type="file"]');
  const draft = page.getByRole("combobox", { name: /Message/ });
  await draft.fill("Compare the two documents");
  const repeated = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes") };
  await input.setInputFiles([
    repeated,
    { name: "large.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(1024 * 1024 + 1) },
    { name: "data.custom", mimeType: "application/octet-stream", buffer: Buffer.from("Data") },
  ]);
  await expect(page.getByRole("status").filter({ hasText: "large.pdf" })).toHaveText(
    "Added 2 of 3. Skipped large.pdf (over 1 MiB)",
  );
  await expect(input).toHaveValue("");
  await expect(page.getByRole("button", { name: "Remove data.custom" })).toBeVisible();
  await captureScreenshot(page, testInfo, "partially-accepted-attachments");
  await input.setInputFiles(repeated);
  const copies = page.getByRole("button", { name: "Remove notes.txt" });
  await expect(copies).toHaveCount(2);
  await copies.last().click();
  await expect(copies).toHaveCount(1);
  await expect(page.getByText(/Skipped large.pdf/)).toHaveCount(0);
  await expect(draft).toHaveValue("Compare the two documents");
});

test.describe("first task on a phone", () => {
  test.use({ hasTouch: true });

  test("a mixed selection keeps the valid task attachment within reach at 125%", async ({
    page,
  }, testInfo) => {
    await signup(page, `task-files-${Date.now()}@mycellios.test`, "password12", "Task Test");
    await completeOnboarding(page);
    const url = new URL(page.url());
    url.searchParams.set("view", "tasks");
    await page.evaluate(() => {
      localStorage.setItem("mycellios.uiLocale", "es");
      localStorage.setItem("mycellios.uiLocaleConfirmed", "es");
      localStorage.setItem("mycellios.interfaceSize", "125");
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url.href);
    const tasks = page.getByTestId("tasks-workspace");
    const picker = tasks.locator("button.rk-task-upload");
    await expect(page.locator("html")).toHaveCSS("zoom", "1.25");
    await expect(picker).toBeInViewport({ ratio: 0.99 });
    const choosing = page.waitForEvent("filechooser");
    await picker.tap();
    const chooser = await choosing;
    expect(chooser.isMultiple()).toBe(true);
    await chooser.setFiles([
      { name: "agenda.txt", mimeType: "text/plain", buffer: Buffer.from("Agenda") },
      { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
    ]);
    await expect(tasks.getByRole("status").filter({ hasText: "empty.txt" })).toBeInViewport();
    const remove = tasks.getByRole("button", { name: /agenda\.txt/ });
    await expect(remove).toBeInViewport({ ratio: 0.99 });
    await expect(tasks.locator(".rk-tasks-scroll")).toHaveJSProperty("scrollTop", 0);
    await captureScreenshot(page, testInfo, "first-task-mixed-files");
    await remove.tap();
    await expect(remove).toHaveCount(0);
    await expect(picker).toBeEnabled();
  });
});
