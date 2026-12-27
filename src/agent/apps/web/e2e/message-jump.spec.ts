import { expect, test } from "@playwright/test";
import { activeBotId, captureScreenshot, completeOnboarding, rpc, signup } from "./helpers";

test("a ?m= deep link jumps while the thread is streaming", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `jump-${stamp}@mycellios.test`, "password12", "Jump Tester");
  await completeOnboarding(page);

  const botId = activeBotId(page);
  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const rows = transcript.locator("[data-message-id]");

  const targetText = `jump-target-${stamp}`;
  await composer.fill(targetText);
  await composer.press("Enter");
  const targetRow = rows
    .filter({ has: page.getByTestId("message-user-bubble") })
    .filter({ hasText: targetText })
    .first();
  await expect(targetRow).toBeVisible({ timeout: 20_000 });
  const messageId = await targetRow.getAttribute("data-message-id");
  if (!messageId) throw new Error("missing data-message-id");

  // Flood the thread: every successful send steers the run, so SSE events keep
  // committing urgent updates — the churn that previously starved the router's
  // navigation transition. Only completed sends count; a flood that cannot
  // land makes the streaming precondition below fail instead of passing
  // vacuously.
  let flooding = true;
  let sent = 0;
  const flood = Promise.all(
    Array.from({ length: 3 }, async (_, lane) => {
      let i = 0;
      while (flooding) {
        const nonce = `jf-${stamp}-${lane}-${i++}`;
        try {
          await rpc(page, "threads/send", {
            botId,
            text: `jump-flood-${stamp}-${lane}-${i}`,
            clientNonce: nonce,
          });
          sent++;
        } catch {
          // A rejected send contributes no churn; keep flooding and let the
          // precondition decide whether enough landed.
        }
      }
    }),
  );
  try {
    // Precondition: the stream is really committing — rows keep appearing.
    const rowsBefore = await rows.count();
    await expect.poll(() => rows.count(), { timeout: 20_000 }).toBeGreaterThan(rowsBefore);

    // The flood has pushed the target out of the live window.
    await expect(targetRow).not.toBeInViewport({ timeout: 20_000 });
    const sentAtPush = sent;

    const aroundJump = page.waitForResponse(
      (response) =>
        response.url().includes("/rpc/threads/messages") &&
        (response.request().postData() ?? "").includes('"around"'),
      { timeout: 15_000 },
    );
    await page.evaluate((id) => {
      history.pushState({}, "", `?m=${id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, messageId);
    // The jump's finally strips this one-shot param as soon as the around-fetch
    // settles. toHaveURL only samples the current URL, so under load the first
    // poll can already miss ?m= and then retry a value that will not return.
    // The around response is the proof the router observed the deep link.

    // The jump lands mid-stream: the around-page fetch succeeds while sends
    // keep landing, and the target scrolls back into view. (The transcript
    // unfollows the tail for a jump; before that, follow commits could cancel
    // the scroll — asserting the viewport also guards that path.)
    const aroundResponse = await aroundJump;
    expect(aroundResponse.ok()).toBe(true);
    await expect.poll(() => sent, { timeout: 10_000 }).toBeGreaterThan(sentAtPush);
    await expect(targetRow).toBeInViewport({ timeout: 20_000 });
    await captureScreenshot(page, testInfo, "message-jump-during-stream");

    // The one-shot param is stripped so a refresh does not re-jump.
    await expect(page).not.toHaveURL(/[?&]m=/, { timeout: 20_000 });
  } finally {
    flooding = false;
    await flood;
    await rpc(page, "threads/stop", { botId }).catch(() => {});
  }
});

test("jumping to the last message keeps the header and composer in place", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `jump-end-${stamp}@mycellios.test`, "password12", "Jump End Tester");
  await completeOnboarding(page);

  const botId = activeBotId(page);
  const composer = page.getByRole("combobox", { name: /Message/ });
  const targetText = `jump-end-${stamp}`;
  await composer.fill(targetText);
  await composer.press("Enter");
  const targetRow = page
    .getByTestId("transcript")
    .locator("[data-message-id]")
    .filter({ hasText: targetText })
    .last();
  await expect(targetRow).toBeVisible({ timeout: 20_000 });
  const messageId = await targetRow.getAttribute("data-message-id");
  if (!messageId) throw new Error("missing data-message-id");
  await rpc(page, "threads/stop", { botId }).catch(() => {});

  // A row near the end cannot be centered inside the transcript; the jump must
  // not move the app container instead (header off screen, empty band below).
  await page.evaluate((id) => {
    history.pushState({}, "", `?m=${id}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, messageId);
  await expect(page).not.toHaveURL(/[?&]m=/, { timeout: 20_000 });
  await expect(page.getByTestId("conversation-header")).toBeInViewport();
  expect(await page.getByTestId("shell-root").evaluate((root) => root.scrollTop)).toBe(0);
  const composerBottom = await composer.evaluate((field) => field.getBoundingClientRect().bottom);
  const viewportHeight = page.viewportSize()?.height ?? 0;
  expect(viewportHeight - composerBottom).toBeLessThan(120);
  await captureScreenshot(page, testInfo, "message-jump-last-message");
});

test("a proactive look selects its exact reply while the chat is already open", async ({
  page,
}) => {
  await signup(page, `look-jump-${Date.now()}@mycellios.test`, "password12", "Look Tester");
  await completeOnboarding(page);
  const botId = activeBotId(page);
  const { threadId } = await rpc<{ threadId: string }>(page, "threads/head", { botId });
  const transcript = page.getByTestId("transcript");
  const lookRunId = "fixture-look";
  const anchors: string[] = [];
  await page.route("**/rpc/threads/messages", (route) => {
    const input = route.request().postDataJSON()?.json;
    if (!input?.around?.lookRunId) return route.continue();
    anchors.push(input.around.lookRunId);
    expect(input.botId).toBe(botId);
    const anchorMessageId = "saved-look-reply";
    return route.fulfill({
      json: {
        json: {
          threadId,
          anchorMessageId,
          olderCursor: null,
          messages: [
            { id: "earlier-look-progress", seq: 14, progress: true, text: "Looking for updates" },
            { id: anchorMessageId, seq: 15, text: "Review the invitation before Friday" },
          ].map(({ text, ...row }) => ({
            ...row,
            threadId,
            botId,
            role: "bot",
            runId: lookRunId,
            blocks: [{ kind: "text", text }],
            createdAt: new Date().toISOString(),
          })),
        },
      },
    });
  });
  const reply = transcript.locator('[data-message-id="saved-look-reply"]');
  await expect(reply).toHaveCount(0);
  await page.evaluate((runId) => {
    document.documentElement.dataset.lookTest = "same-document";
    history.pushState({}, "", `?look=${runId}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, lookRunId);
  await expect(reply).toBeInViewport();
  await expect(reply).toContainText("Review the invitation before Friday");
  await expect(page.locator("html")).toHaveAttribute("data-look-test", "same-document");
  await expect(page).not.toHaveURL(/[?&]look=/);
  expect(anchors).toEqual([lookRunId]);
});
