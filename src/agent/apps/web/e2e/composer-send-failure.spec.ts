import type { Locator, Page, TestInfo } from "@playwright/test";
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

test("a task keeps its attachment and confirmation after leaving Tasks and losing the reply", async ({
  page,
}, testInfo) => {
  await openComposer(page, "task-receipt");
  const tasks = page
    .getByTestId("workspace-rail")
    .getByRole("button", { name: "Tasks", exact: true });
  await tasks.click();
  const workspace = page.getByTestId("tasks-workspace");
  const field = workspace.getByRole("textbox", { name: "What would you like done?" });
  const pending = page.getByTestId("task-pending");
  const remove = workspace.getByRole("button", { name: "Remove agenda.txt" });
  const text = "Put the project notes in order";
  const starts: { key: string; id: string; files: string[] }[] = [];
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/rpc/taskInbox/start", async (route) => {
    const input = route.request().postDataJSON().json;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    starts.push({
      key: input.clientNonce,
      id: (await response.json()).json.id,
      files: input.artifactIds,
    });
    if (starts.length === 1) {
      await paused;
      await route.abort("internetdisconnected");
    } else await route.fulfill({ response });
  });
  try {
    await field.fill(text);
    const picker = workspace.getByRole("button", { name: /^Upload files to / });
    const chooser = page.waitForEvent("filechooser");
    await picker.click();
    await (await chooser).setFiles({
      name: "agenda.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Project notes"),
    });
    await expect(remove).toBeVisible();
    await expect(field).toBeEnabled();
    await field.press("Enter");
    const undo = pending.getByRole("button", { name: "Undo" });
    await expect(undo).toBeFocused();
    await expect(pending.getByRole("status")).toContainText("Waiting to send");
    await page.keyboard.press("Space");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(text);
    await expect(remove).toBeVisible();
    expect(starts).toHaveLength(0);
    await field.press("Enter");
    await pending.getByRole("button", { name: "Open" }).press("Enter");
    await expect.poll(() => starts.length).toBe(1);
    await workspace.getByRole("button", { name: "Back to chat" }).click();
    await expect(workspace).toHaveCount(0);
    await tasks.click();
    await expect(pending.getByRole("status")).toContainText("Sending…");
    await expect(pending.getByRole("button", { name: "Retry sending" })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(pending.getByRole("status")).toContainText("Delivery unconfirmed");
  await expect(pending.getByRole("status")).toContainText(text);
  await captureScreenshot(page, testInfo, "unconfirmed-task-with-attachment");
  await page.reload();
  await expect(pending.getByRole("status")).toContainText("Delivery unconfirmed");
  const recoveredFile = workspace.getByRole("button", { name: /^Remove Attachment/ });
  await expect(recoveredFile).toBeVisible();
  await expect(recoveredFile).toBeDisabled();
  await captureScreenshot(page, testInfo, "unconfirmed-task-after-reload");
  expect(starts).toHaveLength(1);
  await pending.getByRole("button", { name: "Retry sending" }).press("Enter");
  const receipt = page.getByTestId("task-receipt");
  await expect(receipt.getByRole("status")).toContainText("Task sent");
  await expect(receipt.getByRole("button", { name: "Open" })).toBeFocused();
  await expect(recoveredFile).toHaveCount(0);
  expect(starts).toHaveLength(2);
  expect(starts[0]?.key).toBeTruthy();
  expect(starts[0]?.id).toBeTruthy();
  expect(starts[0]?.files).toHaveLength(1);
  expect(starts[1]).toEqual(starts[0]);
  const rows = await rpc<{ id: string }[]>(page, "taskInbox/list", undefined);
  expect(rows.filter((row) => row.id === starts[0]?.id)).toHaveLength(1);
});

test.describe(() => {
  test.use({ hasTouch: true });
  test("can edit a recovered task after a refusal arrives outside Tasks", async ({
    page,
  }, testInfo) => {
    await openComposer(page, "task-return-refused");
    const tasks = page
      .getByTestId("workspace-rail")
      .getByRole("button", { name: "Tasks", exact: true });
    await tasks.click();
    const workspace = page.getByTestId("tasks-workspace");
    const field = workspace.getByRole("textbox", { name: "What would you like done?" });
    const pending = page.getByTestId("task-pending");
    const text = "Review the project notes";
    const attempts: { clientNonce: string; artifactIds: string[] }[] = [];
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/rpc/taskInbox/start", async (route) => {
      const input = route.request().postDataJSON().json;
      attempts.push(input);
      if (attempts.length === 1) return route.abort("internetdisconnected");
      // Ask the real API to refuse an incomplete request without creating a task.
      const response = await route.fetch({ postData: { json: { ...input, text: "" } } });
      expect(response.status()).toBe(400);
      await paused;
      await route.fulfill({ response });
    });
    try {
      await field.fill(text);
      const chooser = page.waitForEvent("filechooser");
      await workspace.getByRole("button", { name: /^Upload files to / }).click();
      await (await chooser).setFiles({
        name: "review.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Review notes"),
      });
      await expect(workspace.getByRole("button", { name: "Remove review.txt" })).toBeVisible();
      await field.press("Enter");
      await pending.getByRole("button", { name: "Open" }).press("Enter");
      await expect(pending.getByRole("status")).toContainText("Delivery unconfirmed");
      await page.reload();
      const retry = pending.getByRole("button", { name: "Retry sending" });
      await expect(retry).toBeEnabled();
      await retry.press("Enter");
      await expect.poll(() => attempts.length).toBe(2);
      await workspace.getByRole("button", { name: "Back to chat" }).click();
      await expect(workspace).toHaveCount(0);
      const refused = page.waitForResponse("**/rpc/taskInbox/start");
      release();
      expect((await refused).status()).toBe(400);
    } finally {
      release();
    }
    expect(attempts[0]?.artifactIds).toHaveLength(1);
    expect(attempts[1]).toEqual(attempts[0]);
    await tasks.click();
    await expect(field).toHaveValue(text);
    await expect(field).toBeEnabled();
    const remove = workspace.getByRole("button", { name: "Remove Attachment 1" });
    await expect(remove).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(remove).toBeVisible();
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const size = await remove.boundingBox();
    expect(size?.width).toBeGreaterThanOrEqual(44);
    expect(size?.height).toBeGreaterThanOrEqual(44);
    const alert = workspace.getByRole("alert");
    await expect(alert).toHaveText("Could not send the task. You can edit the draft.");
    await captureScreenshot(page, testInfo, "refused-task-recovered");
    await remove.tap({ position: { x: 3, y: 22 } });
    await expect(remove).toHaveCount(0);
    await expect(alert).toHaveCount(0);
    await expect(field).toHaveValue(text);
    expect(attempts).toHaveLength(2);
    await expect(rpc(page, "taskInbox/list", undefined)).resolves.toEqual([]);
  });
});

test("opens the exact draft from the embedded split view using the keyboard", async ({
  page,
}, testInfo) => {
  const composer = await openComposer(page, "split-review");
  const id = activeBotId(page);
  const bots = await rpc<{ id: string; name: string }[]>(page, "bots/list", {});
  const original = bots.find((bot) => bot.id === id)!;
  await createNamedBot(page, "Draft reviewer");
  await page.goto(`/app/${id}`);
  await composer.fill("@Draft");
  await expect(page.getByRole("option", { name: "@Draft reviewer" })).toBeVisible();
  await composer.press("Enter");
  await composer.fill("Keep this note for the reviewer");
  await page
    .getByTestId("bots-sidebar")
    .getByText("Draft reviewer", { exact: true })
    .first()
    .click();
  await expect(composer).toHaveValue("");
  await page.getByRole("button", { name: "Split view", exact: true }).first().press("Enter");
  const split = page.getByRole("complementary", { name: "Parallel chats" });
  await split.getByRole("button", { name: original.name }).first().press("Enter");
  const action = split.getByText("Open in the chat", { exact: true });
  await expect(action).toBeVisible();
  const close = split.getByRole("button", { name: "Close", exact: true });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const [button, key] of [
      [close, "Shift+Tab"],
      [action, "Tab"],
    ] as const) {
      if (button === close) await action.focus();
      await page.keyboard.press(key);
      await expect(button).toBeFocused();
      await expect
        .poll(
          () =>
            button.evaluate((node) => {
              const style = getComputedStyle(node);
              return (
                node.matches(":focus-visible") &&
                style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                style.backgroundColor !== getComputedStyle(node.parentElement!).backgroundColor &&
                style.backgroundColor !== style.color
              );
            }),
          { timeout: 2000 },
        )
        .toBe(true);
    }
    await captureScreenshot(page, testInfo, `split-open-with-keyboard-${theme}`);
  }
  await page.keyboard.press("Enter");
  await expect(split).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/app/${id}(?:[?#]|$)`));
  await expect(composer).toHaveValue("Keep this note for the reviewer");
  await expect(page.getByTestId("mention-chip").locator('[dir="auto"]')).toHaveText(
    "Draft reviewer",
  );
  await captureScreenshot(page, testInfo, "split-original-draft");
});

test("keeps the selected group and the same file after a failed send and a visit to Tasks", async ({
  page,
}, testInfo) => {
  await retryGroupSend(page, testInfo, false);
});

test("keeps the group, file and text without repeating a confirmed routine after a visit to Tasks", async ({
  page,
}, testInfo) => {
  await retryGroupSend(page, testInfo, true);
});

async function retryGroupSend(page: Page, testInfo: TestInfo, withRoutine: boolean) {
  const composer = await openComposer(page, withRoutine ? "routine-group-return" : "group-return");
  const botId = activeBotId(page);
  if (withRoutine) await createRoutine(page, "daily-digest");
  const peer = await createNamedBot(page, "Other Mico");
  const { id: groupId } = await rpc<{ id: string }>(page, "groups/create", {
    name: "Design",
    botIds: [botId, peer],
  });
  await page.goto(`/app/${botId}`);
  let routineRuns = 0;
  if (withRoutine) {
    await mentionRoutine(page, composer, "daily-digest");
    page.on("request", (request) => {
      if (request.url().endsWith("/rpc/routines/testRun")) routineRuns++;
    });
  }
  await composer.fill("@Design");
  await expect(page.getByTestId("mention-picker")).toContainText("Design");
  await composer.press("Enter");
  const chip = page.getByTestId("mention-chip").locator('[dir="auto"]');
  await expect(chip).toHaveText(withRoutine ? ["daily-digest", "Design"] : ["Design"]);
  await composer.fill("Review the attached document");
  await page.locator('.rk-composer input[type="file"]').setInputFiles({
    name: "team-only.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Team only"),
  });
  const deliveries: {
    groupId?: string;
    botId?: string;
    clientNonce: string;
    artifactIds: string[];
  }[] = [];
  await page.route("**/rpc/threads/send", async (route) => {
    const input = route.request().postDataJSON().json;
    deliveries.push(input);
    // Even on a regression, never forward this test message to another target.
    if (deliveries.length === 1 || input.groupId !== groupId)
      await route.abort("internetdisconnected");
    else await route.continue();
  });
  await composer.press("Enter");
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await page
    .getByTestId("workspace-rail")
    .getByRole("button", { name: "Tasks", exact: true })
    .click();
  await page.getByTestId("tasks-workspace").getByRole("button", { name: "Back to chat" }).click();
  await expect(chip).toHaveText("Design");
  await expect(composer).toHaveValue("Review the attached document");
  await expect(page.getByRole("button", { name: "Remove team-only.txt" })).toBeVisible();
  await captureScreenshot(
    page,
    testInfo,
    withRoutine ? "routine-group-after-return" : "attachment-group-after-return",
  );
  await composer.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/g/${groupId}`));
  expect(deliveries).toHaveLength(2);
  expect(deliveries[0]?.groupId).toBe(groupId);
  expect(deliveries[0]?.botId).toBeUndefined();
  expect(deliveries[0]?.artifactIds).toHaveLength(1);
  expect(deliveries[1]).toEqual(deliveries[0]);
  expect(routineRuns).toBe(withRoutine ? 1 : 0);
}

test("reuses a first conversation opened by the dashboard after a lost response in the chat", async ({
  page,
}) => {
  await openComposer(page, "first-open-retry");
  const composer = page.getByRole("combobox", { name: /Start a new conversation with/ });
  const botId = activeBotId(page);
  await page.goto(`/app/${botId}?view=dashboard`);
  await page.getByRole("button", { name: "Ask Mico", exact: true }).first().click();
  const panel = page.locator(".dashboard-chat");
  await panel.getByRole("button", { name: "New conversation", exact: true }).click();
  const requests: { key: string; thread: string }[] = [];
  await page.route("**/rpc/development/open", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    requests.push({
      key: route.request().postDataJSON().json.taskKey,
      thread: (await response.json()).json.threadId,
    });
    if (requests.length === 1) await route.abort("internetdisconnected");
    else await route.fulfill({ response });
  });
  const text = "One conversation only";
  await panel.locator(".rk-composer textarea").fill(text);
  await panel.locator(".rk-composer textarea").press("Enter");
  await expect(panel.getByTestId("composer-error")).toBeVisible();
  await page.goto(`/app/${botId}?draft=1`);
  await expect(composer).toHaveValue(text);
  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/rpc/threads/send") && response.ok(),
  );
  await composer.press("Enter");
  await posted;
  expect(requests).toHaveLength(2);
  expect(requests[0]?.key).toBeTruthy();
  expect(requests[0]?.thread).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
  const conversations = await rpc<{ threadId: string }[]>(page, "development/list", { botId });
  expect(
    conversations.filter((row) => requests.some((request) => row.threadId === request.thread)),
  ).toHaveLength(1);
});

test("editing ahead does not duplicate the first accepted group message or its file on retry", async ({
  page,
}) => {
  const composer = await openComposer(page, "group-response-lost");
  const botId = activeBotId(page);
  const peer = await createNamedBot(page, "Review peer");
  const { id: groupId } = await rpc<{ id: string }>(page, "groups/create", {
    name: "Research",
    botIds: [botId, peer],
  });
  await page.goto(`/app/${botId}`);
  await composer.fill("@Research");
  await expect(page.getByTestId("mention-picker")).toContainText("Research");
  await composer.press("Enter");
  const text = "Research note";
  await composer.fill(text);
  await page.locator('.rk-composer input[type="file"]').setInputFiles({
    name: "research.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Data for the team"),
  });
  const receipts: {
    groupId: string;
    clientNonce: string;
    artifactIds: string[];
    messageId: string;
  }[] = [];
  let acknowledge = () => {};
  const waitForEdit = new Promise<void>((resolve) => {
    acknowledge = resolve;
  });
  await page.route("**/rpc/threads/send", async (route) => {
    const { groupId: target, clientNonce, artifactIds } = route.request().postDataJSON().json;
    if (target !== groupId) return route.abort();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    receipts.push({
      groupId: target,
      clientNonce,
      artifactIds,
      messageId: (await response.json()).json.messageId,
    });
    if (receipts.length === 1) {
      await waitForEdit;
      await route.abort("internetdisconnected");
    } else await route.fulfill({ response });
  });
  try {
    await composer.press("Enter");
    await expect.poll(() => receipts.length).toBe(1);
    await composer.fill("next draft");
  } finally {
    acknowledge();
  }
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await expect(composer).toHaveValue("next draft");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/g/${groupId}`));
  expect(receipts).toHaveLength(2);
  expect(receipts[0]?.artifactIds).toHaveLength(1);
  expect(receipts[0]?.messageId).toBeTruthy();
  expect(receipts[1]).toEqual(receipts[0]);
  const snapshot = await rpc<{ messages: ThreadMessage[] }>(page, "threads/get", { groupId });
  expect(snapshot.messages.filter((message) => message.role === "user")).toHaveLength(1);
});

test("moves an unconfirmed first message with its mentions, file and receipt while preserving the next draft", async ({
  page,
}, testInfo) => {
  await openComposer(page, "first-unconfirmed");
  const botId = activeBotId(page);
  await createNamedBot(page, "Analyst");
  await page.goto(`/app/${botId}?draft=1`);
  const draft = page.getByRole("combobox", { name: /Start a new conversation with/ });
  await draft.fill("@Analyst");
  await expect(page.getByTestId("mention-picker")).toContainText("Analyst");
  await draft.press("Enter");
  const text = "Prepare the outline";
  await draft.fill(text);
  await page.locator('.rk-composer input[type="file"]').setInputFiles({
    name: "outline.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Outline"),
  });
  const sends: {
    messageId: string;
    nonce: string;
    thread: string;
    files: string[];
    mentions: unknown[];
  }[] = [];
  let loseReply = () => {};
  const afterEdit = new Promise<void>((resolve) => {
    loseReply = resolve;
  });
  await page.route("**/rpc/threads/send", async (route) => {
    const input = route.request().postDataJSON().json;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    sends.push({
      messageId: (await response.json()).json.messageId,
      nonce: input.clientNonce,
      thread: input.taskThreadId,
      files: input.artifactIds,
      mentions: input.mentions,
    });
    if (sends.length === 1) {
      await afterEdit;
      await route.abort("internetdisconnected");
    } else await route.fulfill({ response });
  });
  try {
    await draft.press("Enter");
    await expect.poll(() => sends.length).toBe(1);
    await draft.fill("Keep this second draft");
  } finally {
    loseReply();
  }
  const composer = page.getByRole("combobox", { name: /in this conversation/ });
  await expect(composer).toBeEnabled();
  await expect(page.getByTestId("transcript")).toContainText(text);
  await captureScreenshot(page, testInfo, "first-unconfirmed-mention");
  await expect(page.getByTestId("mention-chip").locator('[dir="auto"]')).toHaveText("Analyst");
  await expect(composer).toHaveValue(text);
  await expect(page.getByRole("button", { name: "Remove outline.txt" })).toBeVisible();
  expect(sends).toHaveLength(1);
  await composer.press("Enter");
  await expect.poll(() => sends.length).toBe(2);
  expect(sends[0]?.thread).toBeTruthy();
  expect(sends[0]?.files).toHaveLength(1);
  expect(sends[0]?.mentions).toHaveLength(1);
  expect(sends[0]?.messageId).toBeTruthy();
  expect(sends[1]).toEqual(sends[0]);
  await expect(composer).toHaveValue("");
  await page.goto(`/app/${botId}?draft=1`);
  await expect(draft).toHaveValue("Keep this second draft");
  await expect(page.getByTestId("mention-chip")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove outline.txt" })).toHaveCount(0);
});

for (const [width, height] of [
  [320, 740],
  [1366, 840],
] as const) {
  test.describe(`a dashboard at ${width}px`, () => {
    const touch = width === 320;
    test.use({ hasTouch: touch });

    test("cannot silently discard saved recipients after a reload", async ({ page }, testInfo) => {
      const composer = await openComposer(page, "saved-recipient");
      const botId = activeBotId(page);
      const peer = await createNamedBot(page, "Second Mico");
      const group = "Editorial team for the quarterly international report";
      await rpc(page, "groups/create", { name: group, botIds: [botId, peer] });
      await page.goto(`/app/${botId}`);
      for (const name of ["Editorial", "Second"]) {
        await composer.fill(`@${name}`);
        await expect(page.getByTestId("mention-picker")).toContainText(name);
        await composer.press("Enter");
      }
      await composer.fill("Team draft");
      await expect(page.getByTestId("mention-chip")).toHaveCount(2);
      let posts = 0;
      await page.route("**/rpc/threads/send", (route) => {
        posts += 1;
        return route.abort();
      });
      await page.setViewportSize({ width, height });
      await page.goto(`/app/${botId}?view=dashboard`);
      await page.getByRole("button", { name: "Ask Mico", exact: true }).first().click();
      const panel = page.locator(".dashboard-chat");
      const field = panel.locator(".rk-composer textarea");
      await expect(field).toHaveValue("Team draft");
      await expect(panel.getByRole("alert")).toContainText("Check the mentions");
      const submit = panel.getByRole("button", { name: "Send", exact: true });
      await expect(submit).toBeDisabled();
      await field.press("Enter");
      await expect(field).toHaveValue("Team draft");
      const remove = panel.getByRole("button", { name: `Remove mention ${group}` });
      const second = panel.getByRole("button", { name: "Remove mention Second Mico" });
      await field.press("Shift+Tab");
      await expect(second).toBeFocused();
      // The decorative Mico animation between these buttons must not consume a Tab stop.
      await page.keyboard.press("Shift+Tab");
      await expect(remove).toBeFocused();
      const size = touch ? 44 : 32;
      await expect(remove).toHaveCSS("width", `${size}px`);
      await expect(remove).toHaveCSS("height", `${size}px`);
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        const visible = await remove.evaluate((button) => {
          const style = getComputedStyle(button);
          const box = button.getBoundingClientRect();
          return (
            button.matches(":focus-visible") &&
            style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
            style.backgroundColor !== getComputedStyle(button.parentElement!).backgroundColor &&
            style.color !== style.backgroundColor &&
            document.elementFromPoint(box.right - 3, box.top + box.height / 2) === button &&
            document.documentElement.scrollWidth <= innerWidth
          );
        });
        expect(visible).toBe(true);
        await captureScreenshot(page, testInfo, `dashboard-mention-${width}-${theme}`);
      }
      await remove.press(touch ? "Space" : "Enter");
      await expect(field).toBeFocused();
      await expect(submit).toBeDisabled();
      await expect(second).toBeVisible();
      const position = { x: size - 3, y: size / 2 };
      if (touch) await second.tap({ position });
      else await second.click({ position });
      await expect(submit).toBeEnabled();
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await page.goto(`/app/${botId}`);
      await expect(composer).toHaveValue("Team draft");
      await expect(page.getByTestId("mention-chip")).toHaveCount(0);
      expect(posts).toBe(0);
    });
  });
}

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

for (const target of ["bot", "group"] as const) {
  test(`a partial routine failure keeps only the undelivered ${target} text and unfinished routine`, async ({
    page,
  }, testInfo) => {
    const composer = await openComposer(page, `mixed-routines-${target}`);
    const botId = activeBotId(page);
    const first = await createRoutine(page, "daily-digest");
    const failing = await createRoutine(page, "weekly-review");
    const destination =
      target === "group"
        ? {
            groupId: (
              await rpc<{ id: string }>(page, "groups/create", {
                name: "Our team",
                botIds: [botId, await createNamedBot(page, "Other Mico")],
              })
            ).id,
          }
        : { botId };
    if ("groupId" in destination) await page.goto(`/app/g/${destination.groupId}`);
    else await page.reload();
    await mentionRoutine(page, composer, "daily-digest");
    await mentionRoutine(page, composer, "weekly-review");
    const chips = page.getByTestId("mention-chip").locator('[dir="auto"]');
    await expect(chips).toHaveCount(2);
    const runs: string[] = [];
    const messages: { groupId?: string; botId?: string; text: string }[] = [];
    await page.route("**/rpc/routines/testRun", (route) => {
      const { routineId } = route.request().postDataJSON().json;
      runs.push(routineId);
      return routineId === failing.id && runs.filter((id) => id === failing.id).length === 1
        ? route.abort("internetdisconnected")
        : route.continue();
    });
    await page.route("**/rpc/threads/send", (route) => {
      messages.push(route.request().postDataJSON().json);
      return route.continue();
    });
    await composer.fill("and the notes");
    await composer.press("Enter");
    await expect(page.getByTestId("composer-error")).toBeVisible();
    await captureScreenshot(page, testInfo, `partial-routines-${target}`);
    expect(messages).toHaveLength(0);
    expect(runs.sort()).toEqual([first.id, failing.id].sort());
    await expect(chips).toHaveText(["weekly-review"], { timeout: 3000 });
    await expect(composer).toHaveValue("and the notes");
    await page.reload();
    await expect(chips).toHaveText(["weekly-review"]);
    await expect(composer).toHaveValue("and the notes");
    await expect(
      page.locator(".rk-composer").getByRole("button", {
        name: /^(Send|Add to queue|Update current task)$/,
      }),
    ).toBeEnabled();
    const accepted = page.waitForResponse(
      (response) => response.url().includes("/rpc/threads/send") && response.ok(),
    );
    await composer.press("Enter");
    await accepted;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ...destination, text: "and the notes" });
    expect(runs.filter((id) => id === first.id)).toHaveLength(1);
    expect(runs.filter((id) => id === failing.id)).toHaveLength(2);
    await expect(chips).toHaveCount(0);
    await expect(composer).toHaveValue("");
  });
}

test("an accepted group delivery after a routine survives a lost receipt and reload", async ({
  page,
}, testInfo) => {
  const composer = await openComposer(page, "lost-group-routine");
  const botId = activeBotId(page);
  await createRoutine(page, "daily-digest");
  const { id: groupId } = await rpc<{ id: string }>(page, "groups/create", {
    name: "Design",
    botIds: [botId, await createNamedBot(page, "Other Mico")],
  });
  await page.goto(`/app/${botId}`);
  await mentionRoutine(page, composer, "daily-digest");
  await composer.fill("@Design");
  await expect(page.getByTestId("mention-picker")).toContainText("Design");
  await composer.press("Enter");
  const text = "One group delivery";
  await composer.fill(text);
  let routineRuns = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/rpc/routines/testRun")) routineRuns++;
  });
  const deliveries: { nonce: string; messageId: string }[] = [];
  await page.route("**/rpc/threads/send", async (route) => {
    const input = route.request().postDataJSON().json;
    if (input.groupId !== groupId || input.botId) return route.abort();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const { messageId } = (await response.json()).json;
    deliveries.push({ nonce: input.clientNonce, messageId });
    if (deliveries.length === 1) await route.abort("internetdisconnected");
    else await route.fulfill({ response });
  });
  await composer.press("Enter");
  await expect(page.getByTestId("composer-error")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("mention-chip").locator('[dir="auto"]')).toHaveText(["Design"]);
  await expect(composer).toHaveValue(text);
  await expect(
    page.locator(".rk-composer").getByRole("button", {
      name: /^(Send|Add to queue|Update current task)$/,
    }),
  ).toBeEnabled();
  await captureScreenshot(page, testInfo, "group-routine-after-lost-receipt");
  await composer.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/g/${groupId}`));
  await captureScreenshot(page, testInfo, "group-routine-after-retry");
  expect(routineRuns).toBe(1);
  expect(deliveries).toHaveLength(2);
  const snapshot = await rpc<{ messages: ThreadMessage[] }>(page, "threads/get", { groupId });
  const saved = snapshot.messages.filter(
    (message) =>
      message.role === "user" &&
      message.blocks.some((block) => block.kind === "text" && block.text === text),
  );
  expect.soft(saved).toHaveLength(1);
  expect(deliveries[0]?.messageId).toBeTruthy();
  expect(deliveries[1]).toEqual(deliveries[0]);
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
  await retryLostRoutine(page, false);
});

test("a routine retry after losing the response and reloading reuses the run", async ({ page }) => {
  await retryLostRoutine(page, true);
});

async function retryLostRoutine(page: Page, reload: boolean) {
  const composer = await openComposer(page, reload ? "send-reload-routine" : "send-lost-routine");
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
  if (reload) {
    await page.reload();
    await expect(page.getByTestId("mention-chip")).toHaveText("daily-digest");
    await expect(
      page
        .locator(".rk-composer")
        .getByRole("button", { name: /^(Send|Add to queue|Update current task)$/ }),
    ).toBeEnabled();
  }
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
}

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
