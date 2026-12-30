import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import { activeBotId, captureScreenshot, completeOnboarding, showFocusCard, signup } from "./helpers";

/** Submit from the Send control so an in-flight prior send cannot swallow Enter. */
async function sendComposerMessage(page: Page, composer: Locator, text: string) {
  await composer.fill(text);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  await expect(composer).toHaveValue("");
}

async function revealHoverRail(row: Locator): Promise<Locator> {
  const rail = row.getByTestId("message-hover-rail");
  await expect
    .poll(async () => {
      await row.hover();
      return rail.evaluate((element) => {
        const style = getComputedStyle(element);
        return { opacity: style.opacity, pointerEvents: style.pointerEvents };
      });
    })
    .toEqual({ opacity: "1", pointerEvents: "auto" });
  // Incoming replies can move the row away from the pointer; keep real focus for screenshots.
  await rail.getByRole("button", { name: "More" }).focus();
  return rail;
}

/** Touch drops the side gutter, so the bubble cap stays wider than the row minus 8rem. */
async function expectNoTouchSideGutter(frame: Locator) {
  const widths = await frame.evaluate((element) => {
    const parentWidth = element.parentElement?.getBoundingClientRect().width ?? 0;
    const maxWidth = getComputedStyle(element).maxWidth;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    // Let the browser resolve the cap (it mixes percentages and rem) by
    // overflowing the frame and reading back its clamped width.
    const frame = element as HTMLElement;
    const width = frame.style.width;
    frame.style.width = "100000px";
    const max = frame.getBoundingClientRect().width;
    frame.style.width = width;
    return {
      parentWidth,
      max,
      maxWidth,
      gutter: 8 * rem,
    };
  });
  expect(widths.parentWidth).toBeGreaterThan(widths.gutter);
  expect(widths.max, `max-width ${widths.maxWidth}`).toBeGreaterThan(
    widths.parentWidth - widths.gutter,
  );
}

/** Park the pointer outside the message and blur focus so the rail returns to opacity-0. */
async function expectRailAtRest(page: Page, row: Locator) {
  const rail = row.getByTestId("message-hover-rail");
  const box = await row.boundingBox();
  if (box) {
    // (0,0) can still sit on the first transcript row; leave below the row instead.
    await page.mouse.move(Math.max(0, box.x) + 8, box.y + box.height + 32);
  }
  // More keeps focus after Escape; blur so focus-within does not leave the rail visible.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await expect(rail).toHaveCSS("opacity", "0");
  await expect(rail).toHaveCSS("pointer-events", "none");
}

test("a narrow desktop chat keeps one accessible menu beside grouped messages", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1120, height: 700 });
  await page.goto("/e2e/fixtures/tool-activity.html?phase=done&grouped&long-reply");
  const chat = page.locator("main");
  await chat.evaluate((element) => {
    element.classList.add("rk-chat-canvas");
    element.style.inlineSize = "482px";
  });

  const row = chat.locator('[data-message-id="user-0"]');
  const bubble = row.getByTestId("message-user-bubble");
  const next = chat.locator('[data-message-id="user-1"]').getByTestId("message-user-bubble");
  const rail = row.getByTestId("message-hover-rail");
  await expect(rail).toHaveCSS("opacity", "0");
  const [bubbleBox, nextBox] = await Promise.all([bubble.boundingBox(), next.boundingBox()]);
  expect(nextBox!.y - (bubbleBox!.y + bubbleBox!.height)).toBeLessThanOrEqual(4);

  await page.keyboard.press("Tab");
  const more = rail.getByRole("button", { name: "More", exact: true });
  await expect(more).toBeFocused();
  await expect(rail).toHaveCSS("opacity", "1");
  await expect(rail.getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Reactions", exact: true }).press("ArrowRight");
  await expect(page.getByRole("menuitem", { name: "🎉", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "🎉", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(more).toBeFocused();

  const bot = chat.locator('[data-message-id="bot-0"]');
  for (const width of [378, 415, 482, 610, 767, 768, 769, 780, 790, 832, 833, 1000]) {
    await chat.evaluate((element, width) => { element.style.inlineSize = `${width}px`; }, width);
    const botRail = await revealHoverRail(bot);
    await expect(botRail.getByRole("button")).toHaveCount(width <= 832 ? 1 : 3);
    const railBox = (await botRail.boundingBox())!;
    const botBox = (await bot.getByTestId("message-bot-bubble").boundingBox())!;
    const chatBox = (await chat.boundingBox())!;
    expect(railBox.x).toBeGreaterThanOrEqual(botBox.x + botBox.width);
    expect(railBox.x + railBox.width).toBeLessThanOrEqual(chatBox.x + chatBox.width);
    // A pane beside the sidebar gives the reply everything but the menu button.
    if (width < 768) expect(chatBox.width - botBox.width).toBeLessThanOrEqual(80);
    await expect(botRail.locator("time")).toBeVisible({ visible: width >= 768 });
    if (width === 482 || width === 1000) await captureScreenshot(page, testInfo, `message-actions-panel-${width}`);
  }
  await bot.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByTestId("message-menu-metadata")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await chat.evaluate((element) => { element.style.inlineSize = "415px"; });
  await revealHoverRail(bot);
  await bot.getByRole("button", { name: "More" }).click();
  await expect(page.getByTestId("message-menu-metadata").locator("time")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("message hover shows beside-bubble actions; reply links to parent", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `hover-actions-${stamp}@mycellios.test`, "password12", "Hover Actions");
  await completeOnboarding(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  const transcript = page.getByTestId("transcript");

  // Seed a focus card so a plain bot text bubble exists for hover layout checks.
  await showFocusCard(page);
  await expect(page.getByText("What do you want me on first?", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("button", { name: /Day-to-day work/ }).click();
  const botText = page.getByText(/Got it\./);
  await expect(botText).toBeVisible({ timeout: 20_000 });
  const botRow = transcript.locator(`[data-message-id]`).filter({ has: botText }).first();
  await expect(botRow).toBeVisible();
  await expectRailAtRest(page, botRow);
  await captureScreenshot(page, testInfo, "message-actions-rest-desktop");

  const botRail = await revealHoverRail(botRow);
  const botToolbar = botRow.getByTestId("message-hover-actions");
  await expect(botRail.locator("time[datetime]")).toBeVisible();

  await expect(botToolbar.getByRole("button", { name: "Reply" })).toBeVisible();
  await expect(botToolbar.getByRole("button", { name: "More" })).toBeVisible();
  // Measure a unique visible bubble, so an oversized wrapper cannot hide a gap.
  const botBubble = botRow.getByTestId("message-bot-bubble").first();
  await expect
    .poll(async () => {
      const railBox = await botRail.boundingBox();
      const bubbleBox = await botBubble.boundingBox();
      if (!railBox || !bubbleBox) return null;
      const railMid = railBox.y + railBox.height / 2;
      const bubbleMid = bubbleBox.y + bubbleBox.height / 2;
      return {
        beside: railBox.x >= bubbleBox.x + bubbleBox.width - 2,
        flush: railBox.x - (bubbleBox.x + bubbleBox.width) < 8,
        centered: Math.abs(railMid - bubbleMid) <= 12,
        notBelow: railBox.y + railBox.height <= bubbleBox.y + bubbleBox.height + 12,
      };
    })
    .toEqual({ beside: true, flush: true, centered: true, notBelow: true });
  await captureScreenshot(page, testInfo, "message-bot-actions-desktop");
  await expectRailAtRest(page, botRow);

  const parentText = `hover-parent-${stamp}`;
  const replyText = `hover-reply-${stamp}`;
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await sendComposerMessage(page, composer, parentText);

  const parentRow = transcript.locator(`[data-message-id]`).filter({ hasText: parentText }).first();
  await expect(parentRow).toBeVisible({ timeout: 20_000 });

  const rail = await revealHoverRail(parentRow);
  const toolbar = parentRow.getByTestId("message-hover-actions");
  await expect(toolbar.getByRole("button", { name: "Reply" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "More" })).toBeVisible();
  const react = toolbar.getByRole("button", { name: "React" });
  await expect(react).toBeVisible();
  // Default reaction matches Reply/More: muted control color, not yellow.
  await expect
    .poll(async () => {
      const mutedColor = await toolbar
        .getByRole("button", { name: "More" })
        .evaluate((el) => getComputedStyle(el).color);
      const reactionColor = await react.evaluate((el) => getComputedStyle(el).color);
      return reactionColor === mutedColor;
    })
    .toBe(true);

  // User bubble (right): icons sit to the left, vertically centered — not under the bubble.
  const frame = parentRow.getByTestId("message-bubble-frame");
  await expect
    .poll(async () => {
      const railBox = await rail.boundingBox();
      const frameBox = await frame.boundingBox();
      if (!railBox || !frameBox) return null;
      const railMid = railBox.y + railBox.height / 2;
      const frameMid = frameBox.y + frameBox.height / 2;
      return {
        beside: railBox.x + railBox.width <= frameBox.x + 2,
        flush: frameBox.x - (railBox.x + railBox.width) < 8,
        centered: Math.abs(railMid - frameMid) <= 12,
        notBelow: railBox.y >= frameBox.y - 12,
      };
    })
    .toEqual({ beside: true, flush: true, centered: true, notBelow: true });

  // User bubble is a muted elevated surface (not cream invert / bright pill).
  const userSurface = parentRow.getByTestId("message-user-bubble");
  await expect(userSurface).toBeVisible();
  await expect
    .poll(async () => userSurface.evaluate((el) => getComputedStyle(el).backgroundColor))
    .not.toMatch(/^rgb\(241,\s*241,\s*239\)$/); // not cream primary foreground

  // Long user bubble: rail stays ~6px beside the bubble edge, not the full row width.
  const longText = `hover-long-${stamp}-${"x".repeat(220)}`;
  await sendComposerMessage(page, composer, longText);
  const longRow = transcript
    .locator(`[data-message-id]`)
    .filter({ hasText: longText.slice(0, 40) })
    .first();
  await expect(longRow).toBeVisible({ timeout: 20_000 });
  const longRail = await revealHoverRail(longRow);
  const longFrame = longRow.getByTestId("message-bubble-frame");
  await expect
    .poll(async () => {
      const railBox = await longRail.boundingBox();
      const frameBox = await longFrame.boundingBox();
      if (!railBox || !frameBox) return null;
      return Math.abs(frameBox.x - (railBox.x + railBox.width));
    })
    .toBeLessThan(8);
  await captureScreenshot(page, testInfo, "message-bubble-wide-desktop");

  await revealHoverRail(parentRow);
  await toolbar.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menu").locator("time")).toHaveCount(0);
  // Escape closes More and restores focus to the trigger so the rail stays up.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "More" })).toBeFocused();
  await captureScreenshot(page, testInfo, "message-user-actions-hover-desktop");
  // Default transcript shot: rail at rest (no hover pin, mouse clear).
  await expectRailAtRest(page, parentRow);
  await captureScreenshot(page, testInfo, "message-user-bubble-desktop");

  // Clip shot of bubble + rail for gallery geometry.
  await revealHoverRail(parentRow);
  const railBox = await rail.boundingBox();
  const frameBox = await frame.boundingBox();
  if (!railBox || !frameBox) throw new Error("missing hover toolbar geometry");
  const pad = 16;
  const top = Math.min(railBox.y, frameBox.y);
  const clip = {
    x: Math.max(0, Math.min(railBox.x, frameBox.x) - pad),
    y: Math.max(0, top - pad),
    width:
      Math.max(railBox.x + railBox.width, frameBox.x + frameBox.width) -
      Math.min(railBox.x, frameBox.x) +
      pad * 2,
    height: Math.max(railBox.y + railBox.height, frameBox.y + frameBox.height) - top + pad * 2,
  };
  const hoverPath = testInfo.outputPath("message-hover-toolbar.png");
  await page.screenshot({
    animations: "disabled",
    caret: "hide",
    clip,
    path: hoverPath,
  });
  await testInfo.attach("message-hover-toolbar", { contentType: "image/png", path: hoverPath });

  await react.click();
  for (const emoji of ["👍", "👎", "❤️", "😂", "🎉", "😮"]) {
    await expect(page.getByRole("button", { name: emoji, exact: true })).toBeVisible();
  }
  await captureScreenshot(page, testInfo, "message-reaction-picker");
  await page.getByRole("button", { name: "❤️", exact: true }).click();
  await expect(parentRow.getByTestId("message-reactions")).toHaveText("❤️");
  await parentRow.hover();
  await react.click();
  await page.getByRole("button", { name: "👍", exact: true }).click();
  await expect(parentRow.getByTestId("message-reactions")).toContainText("👍");
  await parentRow.hover();
  await react.click();
  await page.getByRole("button", { name: "❤️", exact: true }).click();
  await expect(parentRow.getByTestId("message-reactions")).toContainText("❤️ 2");
  await captureScreenshot(page, testInfo, "message-multiple-reactions");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(parentRow.getByTestId("message-reactions")).toContainText("❤️ 2");
  await expect(parentRow.getByTestId("message-reactions")).toContainText("👍");

  await parentRow.hover();
  await toolbar.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await expect
    .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(parentText);
  await expect(toolbar.getByRole("button", { name: "More" })).toBeFocused();

  await parentRow.hover();
  await toolbar.getByRole("button", { name: "Reply" }).click();
  const replyChip = page.getByTestId("reply-chip");
  await expect(replyChip).toBeVisible();
  await expect(replyChip).toContainText(parentText);

  await sendComposerMessage(page, composer, replyText);
  await expect(replyChip).toHaveCount(0);

  const replyRow = transcript.locator(`[data-message-id]`).filter({ hasText: replyText }).first();
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  const parentPreview = replyRow.getByTestId("reply-parent-preview");
  await expect(parentPreview).toBeVisible();
  await expect(parentPreview).toContainText(parentText);
  // The reply line sits above the bubble; the rail centers on the bubble, not the pair.
  const replyRail = await revealHoverRail(replyRow);
  const replyBubble = replyRow.getByTestId("message-user-bubble");
  await expect
    .poll(async () => {
      const railBox = await replyRail.boundingBox();
      const bubbleBox = await replyBubble.boundingBox();
      if (!railBox || !bubbleBox) return null;
      return Math.abs(railBox.y + railBox.height / 2 - (bubbleBox.y + bubbleBox.height / 2));
    })
    .toBeLessThan(2);
  await expect(transcript.getByTestId("time-separator").first()).toContainText(/Today/);
  await captureScreenshot(page, testInfo, "message-reply-thread");

  await parentPreview.click();
  await expect(parentRow).toBeInViewport();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(transcript.getByTestId("message-hover-rail")).toHaveCount(0);
  await parentRow.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "message-bubbles-mobile");
});

test("a message with an attachment centers hover actions on its text bubble", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `hover-attach-${stamp}@mycellios.test`, "password12", "Hover Attach");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await expect(composer).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("meeting notes"),
  });
  await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  const text = `hover-attach-${stamp}`;
  await sendComposerMessage(page, composer, text);

  const row = page
    .getByTestId("transcript")
    .locator("[data-message-id]")
    .filter({ hasText: text })
    .first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByText("notes.txt")).toBeVisible();
  // Blocks in one message keep the same gap as separate messages instead of touching.
  // Poll: the bot's reply can land and scroll the transcript between the two measurements.
  await expect
    .poll(async () => {
      const bubbleBox = await row.getByTestId("message-user-bubble").boundingBox();
      const fileBox = await row
        .getByRole("button", { name: "Preview notes.txt", exact: true })
        .boundingBox();
      return bubbleBox && fileBox ? fileBox.y - (bubbleBox.y + bubbleBox.height) : null;
    })
    .toBeGreaterThanOrEqual(6);
  const rail = await revealHoverRail(row);
  const bubble = row.getByTestId("message-user-bubble");
  await expect
    .poll(async () => {
      const railBox = await rail.boundingBox();
      const bubbleBox = await bubble.boundingBox();
      if (!railBox || !bubbleBox) return null;
      return Math.abs(railBox.y + railBox.height / 2 - (bubbleBox.y + bubbleBox.height / 2));
    })
    .toBeLessThan(2);
  await captureScreenshot(page, testInfo, "message-attachment-actions-desktop");
});

test("reply preview jumps to parent outside the loaded page", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `hover-page-${stamp}@mycellios.test`, "password12", "Hover Page");
  await completeOnboarding(page);

  const parentText = `page-parent-${stamp}`;
  const replyText = `page-reply-${stamp}`;
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await sendComposerMessage(page, composer, parentText);

  const transcript = page.getByTestId("transcript");
  const parentRow = transcript.locator(`[data-message-id]`).filter({ hasText: parentText }).first();
  await expect(parentRow).toBeVisible({ timeout: 20_000 });
  const parentId = await parentRow.getAttribute("data-message-id");
  expect(parentId).toBeTruthy();

  await parentRow.hover();
  await parentRow.getByRole("button", { name: "Reply" }).click();
  await sendComposerMessage(page, composer, replyText);

  const replyRow = transcript.locator(`[data-message-id]`).filter({ hasText: replyText }).first();
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  await expect(replyRow.getByTestId("reply-parent-preview")).toContainText(parentText);

  // Simulate a paginated snapshot where the parent is older than the loaded page.
  // Bootstrap and threads/get both hydrate the transcript on reload.
  const stripParent = (body: {
    json?: {
      messages?: Array<{ id: string }>;
      olderCursor?: number | null;
      thread?: { messages?: Array<{ id: string }>; olderCursor?: number | null };
    };
  }) => {
    if (body.json?.messages) {
      body.json.messages = body.json.messages.filter((message) => message.id !== parentId);
      body.json.olderCursor = body.json.olderCursor ?? 1;
    }
    if (body.json?.thread?.messages) {
      body.json.thread.messages = body.json.thread.messages.filter(
        (message) => message.id !== parentId,
      );
      body.json.thread.olderCursor = body.json.thread.olderCursor ?? 1;
    }
  };

  // One handler for both hydrate RPCs avoids overlapping globs racing on reload
  // (Playwright "Route is already handled" when fulfill runs twice).
  const hydrateRpc = /\/rpc\/(bootstrap|threads\/get)(?:\?|$)/;
  const stripHydrate = async (route: Route) => {
    try {
      const response = await route.fetch();
      const body = (await response.json()) as Parameters<typeof stripParent>[0];
      stripParent(body);
      await route.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: JSON.stringify(body),
      });
    } catch (error) {
      // Reload can cancel an in-flight intercepted request after fetch returns.
      if (/already handled|Target closed|Request context disposed/i.test(String(error))) return;
      throw error;
    }
  };
  await page.route(hydrateRpc, stripHydrate);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("combobox", { name: /^Message/ })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`[data-message-id="${parentId}"]`)).toHaveCount(0);
  const offlinePreview = page
    .locator(`[data-message-id]`)
    .filter({ hasText: replyText })
    .getByTestId("reply-parent-preview");
  await expect(offlinePreview).toBeVisible();
  await expect(offlinePreview).toContainText(parentText);

  await page.unroute(hydrateRpc, stripHydrate);
  await offlinePreview.click();
  await expect(page.locator(`[data-message-id="${parentId}"]`)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`[data-message-id="${parentId}"]`)).toContainText(parentText);
});

test.describe("touch message actions", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  async function holdMessage(page: Page, bubble: Locator) {
    await bubble.scrollIntoViewIfNeeded();
    const bounds = (await bubble.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    try {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
      });
      await expect(page.getByRole("dialog", { name: "Message actions" })).toBeVisible();
    } finally {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    }
    return page.getByRole("dialog", { name: "Message actions" });
  }

  test("mobile messages stay compact and open actions only on hold", async ({ page }, testInfo) => {
    await page.goto("/e2e/fixtures/tool-activity.html?phase=done");
    const user = page.getByTestId("message-user-bubble");
    const bot = page.getByTestId("message-bot-bubble");
    await expect(bot).toBeVisible();
    await expect(page.getByTestId("message-hover-rail")).toHaveCount(0);
    await expectNoTouchSideGutter(user.locator("xpath=ancestor::*[@data-testid='message-bubble-frame']"));
    const first = (await user.boundingBox())!;
    const second = (await bot.boundingBox())!;
    expect(second.y - first.y - first.height).toBeLessThan(16);
    await bot.tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await captureScreenshot(page, testInfo, "mobile-compact-transcript");
    const actions = await holdMessage(page, bot);
    await expect(actions.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    await expect(actions.getByRole("group", { name: "Reactions" })).toBeVisible();
    await captureScreenshot(page, testInfo, "mobile-message-actions");
    await actions.getByRole("button", { name: "Close" }).tap();
    await expect(actions).toHaveCount(0);
  });

  test("copy from the hold sheet works without the async clipboard API", async ({ page }) => {
    await page.goto("/e2e/fixtures/tool-activity.html?phase=done");
    const reply = page.getByText("Tuesday at 2 pm is free.", { exact: true });
    await expect(reply).toBeVisible();
    const actions = await holdMessage(page, reply);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: (command: string) => {
          (
            window as unknown as { __copied?: string | null }
          ).__copied = document.querySelector("textarea")?.value ?? null;
          return command === "copy";
        },
      });
    });
    await actions.getByRole("button", { name: "Copy", exact: true }).tap();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __copied?: string }).__copied))
      .toBe("Tuesday at 2 pm is free.");
  });

  test("touch actions can react and reply to a saved message", async ({ page }) => {
    await signup(page, `touch-actions-${Date.now()}@mycellios.test`, "password12", "Touch Actions");
    await completeOnboarding(page);
    await showFocusCard(page);
    await page.getByRole("button", { name: /Day-to-day work/ }).click();
    const row = page.getByTestId("transcript").locator("[data-message-id]")
      .filter({ hasText: /Got it\./ }).first();
    const bubble = row.getByTestId("message-bot-bubble").first();
    await expect(bubble).toBeVisible({ timeout: 20_000 });
    const actions = await holdMessage(page, bubble);
    await actions.getByRole("button", { name: "🎉", exact: true }).tap();
    await expect(row.getByTestId("message-reactions")).toHaveText("🎉");
    await holdMessage(page, bubble);
    await actions.getByRole("button", { name: "Reply", exact: true }).tap();
    await expect(page.getByRole("button", { name: "Cancel reply" })).toBeVisible();
  });
});

test("a reaction receipt refreshes live work and exposes Stop", async ({ page }, testInfo) => {
  await signup(page, `reaction-work-${Date.now()}@mycellios.test`, "password12", "Reaction Work");
  await completeOnboarding(page);
  await showFocusCard(page);
  await expect(page.getByText("What do you want me on first?", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("button", { name: /Day-to-day work/ }).click();
  const botText = page.getByText(/Got it\./);
  await expect(botText).toBeVisible({ timeout: 20_000 });
  const row = page
    .getByTestId("transcript")
    .locator("[data-message-id]")
    .filter({ has: botText })
    .first();
  const botId = activeBotId(page);
  let reacted = false;
  // No run events are emitted: the receipt alone must refresh the active state.
  await page.route("**/rpc/threads/react", async (route) => {
    reacted = true;
    await route.fulfill({ json: { json: { ok: true, runIds: ["reaction-run"] } } });
  });
  await page.route("**/rpc/threads/get", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (reacted) {
      const run = {
        id: "reaction-run",
        botId,
        threadId: body.json.threadId,
        taskId: "reaction-task",
        status: "running",
        trigger: "reaction",
        routineId: null,
        modelProvider: null,
        modelId: null,
        error: null,
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
      };
      body.json.run = run;
      body.json.activeRuns = [run];
    }
    await route.fulfill({ response, json: body });
  });
  const rail = await revealHoverRail(row);
  await rail.getByRole("button", { name: "React" }).click();
  await page.getByRole("button", { name: "🎉", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "reaction-run-working");
});
