import type { ThreadSnapshot } from "@mycellios/contracts";
import { expect, test } from "@playwright/test";
import { activeBotId, captureScreenshot, completeOnboarding, rpc, signup } from "./helpers";

test("approval input resumes durable work", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `approval-${stamp}@mycellios.test`, "password12", "Approval");
  await completeOnboarding(page);

  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill("ask me which city to use");
  await page.keyboard.press("Enter");

  const prompt = page.locator("p").filter({ hasText: /^Which city should I use\?$/ });
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Reply with one city name.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send it" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit first" })).toBeVisible();
  await captureScreenshot(page, testInfo, "20-approval-input-request");

  await page.getByRole("button", { name: "Edit first" }).click();
  const answer = page.getByRole("textbox", { name: "Answer" });
  await answer.fill("ask me which city to use again");
  await expect(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
  await captureScreenshot(page, testInfo, "21-approval-custom-answer");
  await page.getByRole("button", { name: "Send answer" }).click();

  const answeredRows = page.getByTestId("answered-question-row");
  const answers = page.getByTestId("answered-question-card");
  await expect(answeredRows).toHaveCount(1, { timeout: 30_000 });
  await expect(answers.getByText("ask me which city to use again", { exact: true })).toBeVisible();
  await expect(prompt).toHaveCount(1, { timeout: 30_000 });
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("button", { name: "Send it" })).toHaveCount(1);
  await captureScreenshot(page, testInfo, "22-second-approval-prompt");

  await page.getByRole("button", { name: "Edit first" }).click();
  await answer.fill("Paris");
  await captureScreenshot(page, testInfo, "23-second-approval-answer");
  await page.getByRole("button", { name: "Send answer" }).click();

  const resumed = page.getByText(
    "on it. i will work this in the background and come back with a result.",
    { exact: true },
  );
  await expect(resumed).toBeVisible({ timeout: 30_000 });
  const handledAnswer = page.getByText("done. i handled: Paris", { exact: true });
  await expect(handledAnswer).toBeVisible();
  await expect(answeredRows).toHaveCount(2);
  const paris = answers.getByText("Paris", { exact: true });
  await expect(paris).toBeVisible();
  await expect(prompt).toHaveCount(0);

  const owner = page.getByTestId("message-user-bubble").filter({ hasText: /^ask me which city to use$/ });
  await expect.poll(async () => {
    const right = await owner.evaluate(node => node.getBoundingClientRect().right);
    return Math.abs(await paris.evaluate(node => node.getBoundingClientRect().right) - right);
  }).toBeLessThan(1);
  await expect(answeredRows.last()).toHaveText("Answered question · Which city should I use?");

  await page.reload();
  await expect(resumed).toBeVisible({ timeout: 20_000 });
  await expect(handledAnswer).toBeVisible();
  await expect(answeredRows).toHaveCount(2);
  await expect(paris).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await captureScreenshot(page, testInfo, "24-approval-resumed-after-reload");

  await composer.fill("ask me which city to use");
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveCount(1, { timeout: 30_000 });
  await expect(prompt).toBeVisible();
  await expect(answeredRows).toHaveCount(2);
  // Waiting for an answer keeps Send. A stop from another session must retire
  // that card, not answer it, even on a phone with a draft in progress.
  await page.setViewportSize({ width: 390, height: 844 });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await composer.fill("Keep this draft");
  await expect(send).toBeEnabled();
  await composer.press("Tab");
  const botId = activeBotId(page);
  await expect(page).toHaveURL(/\/app\/[^/?#]+$/);
  const snapshot = await rpc<ThreadSnapshot>(page, "threads/get", { botId });
  expect(snapshot.botId).toBe(botId);
  const active = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  expect(active).toHaveLength(1);
  const cardId = await prompt.evaluate((node) =>
    node.closest("[data-message-id]")?.getAttribute("data-message-id"),
  );
  expect(cardId).toBeTruthy();
  expect(active[0]?.status).toBe("waiting_input");
  expect(snapshot.messages.find((message) => message.id === cardId)?.runId).toBe(active[0]!.id);

  await rpc(page, "threads/stop", { botId });
  const inactive = page.getByText("No longer active", { exact: true });
  await expect(inactive).toBeVisible();
  await expect(page.getByRole("button", { name: "Send it" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit first" })).toHaveCount(0);
  await expect(composer).toHaveValue("Keep this draft");
  await page.reload();
  await expect(inactive).toBeVisible();
  await expect(answeredRows).toHaveCount(2);
  await expect(paris).toBeVisible();
  await expect(composer).toHaveValue("Keep this draft");
  await captureScreenshot(page, testInfo, "25-stopped-approval-prompt");
});

test("keyboard Stop retries a lost request and ignores a second activation while pending", async ({
  page,
}, testInfo) => {
  await signup(page, `stop-retry-${Date.now()}@mycellios.test`, "password12", "Stop retry");
  await completeOnboarding(page);
  const botId = activeBotId(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill("work for 90 seconds");
  await composer.press("Enter");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const attempts: string[] = [];
  await page.route("**/rpc/threads/stop", async (route) => {
    attempts.push(route.request().postDataJSON().json.botId);
    if (attempts.length === 1) return route.abort("internetdisconnected");
    await held;
    await route.continue();
  });
  await stop.press("Enter");
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(stop).toBeEnabled();
  await captureScreenshot(page, testInfo, "stop-retry");
  const stopped = page.waitForResponse((response) => response.url().endsWith("/rpc/threads/stop"));
  try {
    await stop.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(stop).toBeDisabled();
    await expect.poll(() => attempts.length).toBeGreaterThanOrEqual(2);
  } finally {
    release();
  }
  expect((await stopped).ok()).toBe(true);
  await expect(stop).toHaveCount(0);
  await expect(page.getByTestId("composer-error")).toBeHidden();
  await expect(composer).toHaveValue("");
  await page.reload();
  await expect(composer).toBeVisible();
  await expect(stop).toHaveCount(0);
  const after = await rpc<ThreadSnapshot>(page, "threads/get", { botId });
  // The snapshot clears successful cancellations. Only failed terminal runs are retained.
  expect(after.activeRuns).toEqual([]);
  expect(after.run).toBeNull();
  expect(attempts).toEqual([botId, botId]);
});
