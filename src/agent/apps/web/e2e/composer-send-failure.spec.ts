import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Routine, ThreadMessage } from "@mycellios/contracts";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  createNamedBot,
  rpc,
  signup,
} from "./helpers";

async function openComposer(page: Page, prefix: string) {
  await signup(page, `${prefix}-${Date.now()}@mycellios.test`, "password12", "Draft Keeper");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /Message/ });
  await expect(composer).toBeVisible();
  return composer;
}

test("a failed send keeps the message and its attachment in the composer", async ({
  page,
}, testInfo) => {
  const composer = await openComposer(page, "send-failure");
  await page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("meeting notes"),
  });
  const removeAttachment = page.getByRole("button", { name: "Remove notes.txt" });
  await expect(removeAttachment).toBeVisible();

  await page.route("**/rpc/threads/send", (route) => route.abort("internetdisconnected"));
  await composer.fill("message that fails to send");
  await composer.press("Enter");

  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(composer).toHaveValue("message that fails to send");
  await expect(removeAttachment).toBeVisible();
  await captureScreenshot(page, testInfo, "composer-send-failure-keeps-draft");

  await page.unroute("**/rpc/threads/send");
  await composer.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("message that fails to send", { exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveValue("");
  await expect(removeAttachment).toBeHidden();
  await expect(page.getByTestId("composer-error")).toBeHidden();
});

test("an interrupted upload keeps its identity after a visit to Tasks", async ({
  page,
}, testInfo) => {
  const composer = await openComposer(page, "upload-retry");
  const uploads: { key: string; id: string }[] = [];
  const sent: string[][] = [];
  await page.route("**/rpc/artifacts/create", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    uploads.push({
      key: route.request().postDataJSON().json.clientNonce,
      id: (await response.json()).json.id,
    });
    if (uploads.length === 1) await route.abort("internetdisconnected");
    else await route.fulfill({ response });
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/rpc/threads/send"))
      sent.push(request.postDataJSON().json.artifactIds);
  });
  await page.locator('.rk-composer input[type="file"]').setInputFiles({
    name: "minutes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Team minutes"),
  });
  const text = "Summarize the meeting";
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(composer).toHaveValue(text);
  await page
    .getByTestId("workspace-rail")
    .getByRole("button", { name: "Tasks", exact: true })
    .click();
  await page.getByTestId("tasks-workspace").getByRole("button", { name: "Back to chat" }).click();
  await expect(composer).toHaveValue(text);
  const remove = page.getByRole("button", { name: "Remove minutes.txt" });
  await expect(remove).toBeVisible();
  expect(sent).toEqual([]);
  await captureScreenshot(page, testInfo, "attachment-after-return");
  await composer.press("Enter");
  await expect(remove).toBeHidden();
  expect(uploads).toHaveLength(2);
  expect(uploads[0]?.key).toBeTruthy();
  expect(uploads[1]).toEqual(uploads[0]);
  expect(sent).toEqual([[uploads[0]?.id]]);
});

test("the missing-model send error opens model settings", async ({ page }, testInfo) => {
  const composer = await openComposer(page, "send-needs-model");
  await page.route("**/rpc/threads/send", (route) =>
    route.fulfill({
      status: 400,
      json: {
        json: {
          defined: false,
          code: "BAD_REQUEST",
          status: 400,
          message: "Connect a model to start a run.",
        },
      },
    }),
  );
  await composer.fill("what can you do?");
  await composer.press("Enter");

  const link = page.getByRole("button", { name: "Connect a model to start a run.", exact: true });
  await expect(link).toBeVisible();
  await captureScreenshot(page, testInfo, "composer-send-needs-model");

  await link.click();
  const settings = page.getByTestId("bot-settings");
  await expect(settings).toBeVisible();
  const model = settings.getByTestId("bot-model-settings").getByLabel("Model", { exact: true });
  await expect(model).toBeVisible();
  await expect(model).toBeFocused();
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(composer).toHaveValue("what can you do?");
});

test("a failed send leaves a newer draft alone", async ({ page }) => {
  const composer = await openComposer(page, "send-failure-newer");
  let failSend = () => {};
  const sendFailed = new Promise<void>((resolve) => {
    failSend = resolve;
  });
  await page.route("**/rpc/threads/send", async (route) => {
    await sendFailed;
    await route.abort("internetdisconnected");
  });

  await composer.fill("first message");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await composer.fill("newer draft");
  failSend();

  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(composer).toHaveValue("newer draft");
});

async function createRoutine(page: Page, name: string) {
  return rpc<Routine>(page, "routines/create", {
    botId: activeBotId(page),
    name,
    prompt: "Summarize today",
    crons: ["0 9 * * *"],
    timezone: "UTC",
    active: false,
    notify: false,
  });
}

async function mentionRoutine(page: Page, composer: Locator, name: string) {
  await composer.fill(`@${name.slice(0, 4)}`);
  await expect(page.getByRole("option", { name: `@${name}` })).toBeVisible();
  await composer.press("Enter");
}

test("a routine that already ran is not put back when the thread refresh fails", async ({
  page,
}) => {
  const composer = await openComposer(page, "send-failure-routine");
  await createRoutine(page, "daily-digest");
  await page.reload();
  await mentionRoutine(page, composer, "daily-digest");
  const chip = page.getByTestId("mention-chip");
  await expect(chip).toHaveText("daily-digest");

  const testRun = page.waitForResponse(
    (response) => response.url().includes("/rpc/routines/testRun") && response.ok(),
  );
  await page.route("**/rpc/threads/get", (route) => route.abort("internetdisconnected"));
  await composer.press("Enter");
  await testRun;

  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(chip).toHaveCount(0);
  await expect(composer).toHaveValue("");
});

test("a message is not put back when one of its routines already ran", async ({ page }) => {
  const composer = await openComposer(page, "send-failure-routines");
  await createRoutine(page, "daily-digest");
  const failing = await createRoutine(page, "weekly-review");
  await page.reload();
  await mentionRoutine(page, composer, "daily-digest");
  await mentionRoutine(page, composer, "weekly-review");
  await expect(page.getByTestId("mention-chip")).toHaveCount(2);

  await page.route("**/rpc/routines/testRun", (route) => {
    const input = route.request().postDataJSON() as { json: { routineId: string } };
    return input.json.routineId === failing.id
      ? route.abort("internetdisconnected")
      : route.continue();
  });
  const accepted = page.waitForResponse(
    (response) => response.url().includes("/rpc/routines/testRun") && response.ok(),
  );
  await composer.fill("and the notes");
  await composer.press("Enter");
  await accepted;

  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(page.getByTestId("mention-chip")).toHaveCount(0);
  await expect(composer).toHaveValue("");
});

for (const target of ["bot", "group"] as const) {
  test(`an unchanged ${target} retry after a lost response creates only one message`, async ({
    page,
  }) => {
    // Withhold the subscription too. An independent, durable echo would make a retry unnecessary.
    let resume = () => {};
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route("**/rpc/threads/subscribe", async (route) => {
      await paused;
      await route.continue();
    });
    const composer = await openComposer(page, `send-lost-${target}`);
    const botId = activeBotId(page);
    const threadTarget =
      target === "group"
        ? {
            groupId: (
              await rpc<{ id: string }>(page, "groups/create", {
                name: "Retry team",
                botIds: [botId, await createNamedBot(page, "Retry peer")],
              })
            ).id,
          }
        : { botId };
    if ("groupId" in threadTarget) {
      await page.goto(`/app/g/${threadTarget.groupId}`);
      await expect(composer).toBeVisible();
    }
    const nonces: string[] = [];
    const receipts: unknown[] = [];
    await page.route("**/rpc/threads/send", async (route) => {
      nonces.push(route.request().postDataJSON().json.clientNonce);
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      receipts.push((await response.json()).json);
      if (nonces.length === 1) await route.abort("internetdisconnected");
      else await route.fulfill({ response });
    });
    try {
      await composer.fill("retry after a lost response");
      await composer.press("Enter");
      await expect(page.getByTestId("composer-error")).toBeVisible();
      await expect(composer).toHaveValue("retry after a lost response");
      const retryResponse = page.waitForResponse(
        (response) => response.url().includes("/rpc/threads/send") && response.ok(),
      );
      await composer.press("Enter");
      await retryResponse;
    } finally {
      resume();
    }
    await expect(page.getByTestId("composer-error")).toBeHidden();
    expect(nonces).toHaveLength(2);
    expect(nonces[1]).toBe(nonces[0]);
    expect(receipts[1]).toEqual(receipts[0]);
    const snapshot = await rpc<{ messages: ThreadMessage[] }>(page, "threads/get", threadTarget);
    expect(
      snapshot.messages.filter(
        (message) =>
          message.role === "user" &&
          message.blocks.some(
            (block) => block.kind === "text" && block.text === "retry after a lost response",
          ),
      ),
    ).toHaveLength(1);
  });
}

test("a durable echo confirms the message even when its HTTP response is lost", async ({
  page,
}) => {
  const composer = await openComposer(page, "send-echo-first");
  const text = "already delivered by the subscription";
  const transcript = page.getByTestId("transcript");
  let attempts = 0;
  await page.route("**/rpc/threads/send", async (route) => {
    attempts++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const { messageId } = (await response.json()).json;
    await expect(transcript.locator(`[data-message-id="${messageId}"]`)).toContainText(text);
    await route.abort("internetdisconnected");
  });
  const lost = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/rpc/threads/send"),
  );
  await composer.fill(text);
  await composer.press("Enter");
  await lost;
  await expect(transcript.getByText(text, { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("pending-message")).toHaveCount(0);
  await expect(page.getByTestId("composer-error")).toBeHidden();
  await expect(composer).toHaveValue("");
  await page.reload();
  await expect(transcript.getByText(text, { exact: true })).toHaveCount(1);
  await expect(composer).toHaveValue("");
  expect(attempts).toBe(1);
});

test("an unchanged routine retry after a lost response reuses the run", async ({ page }) => {
  const composer = await openComposer(page, "send-lost-routine");
  await createRoutine(page, "daily-digest");
  await page.reload();
  await mentionRoutine(page, composer, "daily-digest");
  const nonces: string[] = [];
  const runIds: string[] = [];
  await page.route("**/rpc/routines/testRun", async (route) => {
    nonces.push(route.request().postDataJSON().json.clientNonce);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    runIds.push((await response.json()).json.runId);
    if (nonces.length === 1) await route.abort("internetdisconnected");
    else await route.fulfill({ response });
  });
  await composer.press("Enter");
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(page.getByTestId("mention-chip")).toHaveText("daily-digest");
  const retryResponse = page.waitForResponse(
    (response) => response.url().includes("/rpc/routines/testRun") && response.ok(),
  );
  await composer.press("Enter");
  await retryResponse;
  await expect(page.getByTestId("composer-error")).toBeHidden();
  await expect(page.getByTestId("mention-chip")).toHaveCount(0);
  expect(nonces).toHaveLength(2);
  expect(nonces[1]).toBe(nonces[0]);
  expect(runIds[1]).toBe(runIds[0]);
});

test("an accepted send clears recovered text after returning to the thread", async ({ page }) => {
  await openComposer(page, "pending-return");
  const id = activeBotId(page);
  const initial = (await rpc<{ id: string; name: string }[]>(page, "bots/list", {})).find(
    (bot) => bot.id === id,
  );
  if (!initial) throw new Error("Missing first Mico");
  await createNamedBot(page, "Other thread");
  const sidebar = page.getByTestId("bots-sidebar");
  const original = sidebar.getByText(initial.name, { exact: true }).first();
  await original.click();
  const composer = page.getByRole("combobox", { name: `Message ${initial.name}`, exact: true });
  let releaseSend = () => {};
  const released = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  await page.route("**/rpc/threads/send", async (route) => {
    await released;
    await route.continue();
  });
  await composer.fill("pending accepted message");
  const request = page.waitForRequest("**/rpc/threads/send");
  await composer.press("Enter");
  await request;
  await expect(composer).toHaveValue("");
  await sidebar.getByText("Other thread", { exact: true }).first().click();
  await original.click();
  await expect(composer).toHaveValue("pending accepted message");
  releaseSend();
  await expect(composer).toHaveValue("");
  await page.reload();
  await expect(composer).toHaveValue("");
});
