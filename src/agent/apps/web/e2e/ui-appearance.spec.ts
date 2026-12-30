import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  connectSettingsTestModel,
  createNamedBot,
  openIntegrations,
  openMobileFooter,
  rpc,
  signup,
} from "./helpers";

async function captureSidebarSearchSelected(
  page: Page,
  testInfo: Parameters<typeof captureScreenshot>[1],
  name: string,
) {
  const aside = page.getByTestId("bots-sidebar");
  const search = aside.getByTestId("sidebar-search");
  const selected = aside.getByRole("button", { name: /^Coordinator/ }).first();
  await expect(search).toBeVisible();
  await expect(selected).toBeVisible();
  await search.scrollIntoViewIfNeeded();

  const searchBox = await search.boundingBox();
  const selectedBox = await selected.boundingBox();
  expect(searchBox).toBeTruthy();
  expect(selectedBox).toBeTruthy();
  if (searchBox && selectedBox) {
    // The search now shares its row with Back, Forward and Create.
    expect(searchBox.x).toBeGreaterThanOrEqual(selectedBox.x - 1);
    expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(selectedBox.x + selectedBox.width + 1);
  }

  const box = await aside.boundingBox();
  if (box) {
    const screenshotPath = testInfo.outputPath(`${name}.png`);
    await page.screenshot({
      animations: "disabled",
      caret: "hide",
      path: screenshotPath,
      clip: {
        x: Math.max(0, box.x),
        y: Math.max(0, box.y),
        width: Math.min(box.width + 24, 360),
        height: Math.min(Math.max(box.height * 0.45, 280), 420),
      },
    });
    await testInfo.attach(name, { contentType: "image/png", path: screenshotPath });
    return;
  }
  await captureScreenshot(page, testInfo, name);
}

test("account settings appearance control switches to light mode", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `ui-appearance-${stamp}@mycellios.test`, "password12", "Appearance QA");
  await completeOnboarding(page, testInfo);
  await connectSettingsTestModel(page);

  await page.getByTestId("workspace-rail").getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByTestId("user-settings");
  await expect(settings).toBeVisible();

  await settings.getByTestId("settings-nav-appearance").press("Enter");
  const picker = settings.getByTestId("ui-appearance-select");
  await expect(picker.getByRole("button", { name: "System", exact: true })).toBeVisible();
  await expect(picker).toBeVisible();
  await captureScreenshot(page, testInfo, "ui-appearance-control");

  await picker.getByRole("button", { name: "Dark", exact: true }).press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await captureScreenshot(page, testInfo, "ui-appearance-dark-settings");

  await settings.getByTestId("ui-appearance-light").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(settings.getByTestId("ui-appearance-light")).toHaveAttribute("aria-pressed", "true");
  await captureScreenshot(page, testInfo, "ui-appearance-light-settings");

  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await captureScreenshot(page, testInfo, "ui-appearance-light-shell");
  await captureSidebarSearchSelected(page, testInfo, "sidebar-search-selected-light");

  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill("Please review `shared/PROJECT_CHECKPOINT_WRAPUP.md`.");
  await composer.press("Enter");
  const assistantReply = page
    .getByTestId("transcript")
    .locator("[data-message-id]")
    .filter({ hasText: "done. i handled:" });
  const inlinePath = assistantReply
    .locator("code")
    .filter({ hasText: "shared/PROJECT_CHECKPOINT_WRAPUP.md" });
  await expect(inlinePath).toBeVisible({ timeout: 30_000 });
  await expect(inlinePath).toHaveCSS("color", "rgb(10, 10, 12)");
  await captureScreenshot(page, testInfo, "inline-code-light");

  await page.getByTestId("workspace-rail").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(settings).toBeVisible();
  await settings.getByTestId("settings-nav-appearance").click();
  await settings.getByTestId("ui-appearance-dark").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await captureSidebarSearchSelected(page, testInfo, "sidebar-search-selected-dark");
});

test("workspace rail footer follows the reference app and reaches integrations from Hifa Store", async ({
  page,
}, testInfo) => {
  await signup(page, `footer-web-${Date.now()}@mycellios.test`, "password12", "Footer Demo");
  await completeOnboarding(page);
  const rail = page.getByTestId("workspace-rail");
  await expect(rail).toBeVisible();
  // Desktop has no account footer: no avatar menu, no Connect apps pill, in the rail or the chat sidebar.
  await expect(page.getByTestId("sidebar-footer")).toHaveCount(0);
  await expect(page.getByTestId("user-menu-trigger")).toHaveCount(0);
  await expect(rail.getByRole("button", { name: "Connect apps", exact: true })).toHaveCount(0);
  const chatSidebar = page.getByTestId("bots-sidebar");
  await expect(chatSidebar.getByTestId("mycellios-micos")).toBeVisible();
  const store = rail.getByRole("button", { name: "Hifa Store", exact: true });
  const help = rail.getByRole("button", { name: "Help", exact: true });
  const settings = rail.getByRole("button", { name: "Settings", exact: true });
  const labels = await rail
    .locator("button[aria-label]")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  expect(labels.indexOf("Hifa Store")).toBeGreaterThanOrEqual(0);
  expect(labels.indexOf("Hifa Store")).toBeLessThan(labels.indexOf("Help"));
  expect(labels.indexOf("Help")).toBeLessThan(labels.indexOf("Settings"));
  // Server connections sit below Settings at the very bottom of the rail.
  const servers = rail
    .getByTestId("desktop-server-menu")
    .or(rail.getByRole("button", { name: "Servers", exact: true }))
    .first();
  const [storeBox, helpBox, settingsBox, serversBox] = await Promise.all(
    [store, help, settings, servers].map((control) => control.boundingBox()),
  );
  expect(storeBox!.y).toBeLessThan(helpBox!.y);
  expect(helpBox!.y).toBeLessThan(settingsBox!.y);
  expect(settingsBox!.y).toBeLessThan(serversBox!.y);
  await captureScreenshot(page, testInfo, "workspace-rail-footer");

  await help.click();
  await expect(page.getByTestId("help-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("help-menu")).toHaveCount(0);

  await openIntegrations(page);
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
  await expect(page.getByTestId("marketplace-workspace")).toHaveCount(0);

  await page.getByTestId("bots-sidebar-edge").click();
  await expect(chatSidebar).toHaveCSS("width", "72px");
  await expect(settings).toBeInViewport();
  await expect(page.getByTestId("user-menu-trigger")).toHaveCount(0);
  await page.getByTestId("bots-sidebar-edge").click();
  await expect(settings).toBeInViewport();
});

test.describe("mobile Marketplace navigation", () => {
  test.use({ hasTouch: true });

  test("keeps enlarged section names whole and shows the requested integration first", async ({
    page,
  }, testInfo) => {
    await page.route("https://linear.app/favicon.ico", (route) =>
      route.abort("internetdisconnected"),
    );
    await signup(page, `market-zoom-${Date.now()}@mycellios.test`, "password12", "App Search");
    await completeOnboarding(page);
    const url = new URL(page.url());
    url.searchParams.set("view", "marketplace");
    url.searchParams.set("market", "apps");
    const market = page.getByTestId("marketplace-workspace");
    const nav = market.locator(".rk-market-nav nav");
    const tabs = nav.getByRole("button");
    const selected = nav.locator('[aria-current="page"]');
    const catalog = market.getByTestId("marketplace-apps");
    for (const [locale, zoom, width, height] of [
      ["es", 125, 390, 844],
      ["es", 200, 320, 640],
      ["he", 175, 360, 780],
    ] as const) {
      await page.evaluate(
        ({ locale, zoom }) => {
          localStorage.setItem("mycellios.uiLocale", locale);
          localStorage.setItem("mycellios.uiLocaleConfirmed", locale);
          localStorage.setItem("mycellios.interfaceSize", String(zoom));
        },
        { locale, zoom },
      );
      await page.setViewportSize({ width, height });
      await page.goto(url.href);
      await expect(page.locator("html")).toHaveCSS("zoom", String(zoom / 100));
      await expect(nav).toHaveCSS("direction", locale === "he" ? "rtl" : "ltr");
      await expect(tabs).toHaveCount(4);
      await expect(catalog.locator(".rk-market-rows").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const overflow = () =>
        market
          .locator(".rk-market-content")
          .evaluate((element) => element.scrollWidth - element.clientWidth);
      expect.soft(await overflow(), `list at ${zoom}%`).toBeLessThanOrEqual(1);
      const clipped = await catalog
        .locator(".rk-market-search > button, [data-testid=x-replies] button")
        .evaluateAll((buttons) =>
          buttons
            .filter(
              (el) =>
                (el instanceof HTMLElement && el.offsetHeight < 44) ||
                el.scrollWidth > el.clientWidth + 1 ||
                el.scrollHeight > el.clientHeight + 1,
            )
            .map((el) => el.textContent),
        );
      expect.soft(clipped, `controls at ${zoom}%`).toEqual([]);
      if (locale === "he") {
        await expect(catalog).not.toContainText(
          "Connect the tools and services your Micos work with.",
        );
        await expect(catalog).not.toContainText("Add custom");
      }
      await captureScreenshot(page, testInfo, `integrations-${locale}-${zoom}`);
      const broken = await tabs.evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const label = button.querySelector("span")!;
          const text = document.createRange();
          text.selectNodeContents(label);
          return text.getClientRects().length === 1 &&
            label.scrollWidth <= label.clientWidth + 1 &&
            button.getBoundingClientRect().height >= 44
            ? []
            : [label.textContent];
        }),
      );
      expect.soft(broken, `${locale} at ${zoom}%`).toEqual([]);
      await expect.soft(selected).toBeInViewport({ ratio: 0.98, timeout: 1800 });
      await selected.focus();
      for (const index of [2, 3]) {
        await page.keyboard.press("Tab");
        const tab = tabs.nth(index);
        await expect(tab).toBeFocused();
        await expect.soft(tab).toBeInViewport({ ratio: 0.98, timeout: 1800 });
        await expect.soft
          .poll(
            () =>
              tab.evaluate((button) => {
                const style = getComputedStyle(button);
                return (
                  button.matches(":focus-visible") &&
                  style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                  style.backgroundColor !== style.color &&
                  style.backgroundColor !== getComputedStyle(button.parentElement!).backgroundColor
                );
              }),
            { timeout: 1200 },
          )
          .toBe(true);
      }
      await captureScreenshot(page, testInfo, `sections-${locale}-${zoom}`);
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(selected).toBeFocused();
      await expect.soft(selected).toBeInViewport({ ratio: 0.98, timeout: 1800 });
      await tabs.last().tap();
      await expect(tabs.last()).toHaveAttribute("aria-current", "page");
      await tabs.nth(1).tap();
      await expect(tabs.nth(1)).toHaveAttribute("aria-current", "page");
      const search = catalog.locator(".rk-market-search input");
      await search.fill(width === 390 ? "seguimiento de incidencias" : "Linear");
      const linear = catalog
        .locator(".rk-market-rows")
        .getByText("Linear", { exact: true })
        .first();
      await expect(linear).toBeVisible();
      if (width === 390) {
        await expect.soft(linear).toBeInViewport({ ratio: 0.99, timeout: 1800 });
      } else {
        await linear.scrollIntoViewIfNeeded();
      }
      await captureScreenshot(page, testInfo, `integration-search-${zoom}`);
      expect.soft(await overflow(), `results at ${zoom}%`).toBeLessThanOrEqual(1);
      expect
        .soft(await linear.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      const row = catalog
        .locator(".rk-market-rows > div")
        .filter({ has: page.getByText("Linear", { exact: true }) })
        .first();
      const connect = row.getByRole("button").last();
      await expect(connect).toBeVisible();
      expect(
        await connect.evaluate((el) => (el instanceof HTMLElement ? el.offsetHeight : 0)),
      ).toBeGreaterThanOrEqual(44);
      await expect(row.locator(".rk-connector-icon")).toHaveText("L");
      await row.getByRole("button").first().press("Enter");
      const detail = catalog.getByTestId("builtin-detail");
      await expect(detail.locator("h1")).toHaveText("Linear");
      await expect(detail.locator(".rk-connector-icon")).toHaveText("L");
      expect.soft(await overflow(), `detail at ${zoom}%`).toBeLessThanOrEqual(1);
      const back = detail.locator(".rk-integration-identity button");
      await back.focus();
      await page.keyboard.press("Tab");
      const start = detail.getByTestId("builtin-detail-connect");
      await expect(start).toBeFocused();
      await expect(start).toHaveCSS("text-decoration-line", "underline");
      expect(
        await start.evaluate((el) => (el instanceof HTMLElement ? el.offsetHeight : 0)),
      ).toBeGreaterThanOrEqual(44);
      await captureScreenshot(page, testInfo, `integration-detail-${zoom}`);
      await page.keyboard.press("Shift+Tab");
      await expect(back).toBeFocused();
      await page.keyboard.press("Space");
      await expect(catalog.locator(".rk-market-search input")).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  });

  test("confirms managed account removal once and returns focus on cancellation", async ({
    page,
  }, testInfo) => {
    await signup(
      page,
      `review-accounts-${Date.now()}@mycellios.test`,
      "password12",
      "Tool Accounts",
    );
    await completeOnboarding(page);
    let accounts = ["Home", "Work", "Waiting"].map((id) => ({
      id,
      connectorId: "demo",
      provider: "linear",
      displayName: id,
      identity: { label: id },
      status: id === "Waiting" ? "pending" : "connected",
      capabilities: [],
      createdAt: "2026-01-01T00:00:00Z",
    }));
    const revoked: string[] = [];
    await page.route("**/rpc/connections/catalog", (route) =>
      route.fulfill({
        json: {
          json: [
            {
              connectorId: "demo",
              slug: "linear",
              name: "Linear",
              logo: null,
              connected: accounts.length > 0,
              noAuth: false,
            },
          ],
        },
      }),
    );
    for (const path of ["list", "accounts", "tools"]) {
      await page.route(`**/rpc/connections/${path}`, (route) =>
        route.fulfill({ json: { json: path === "tools" ? [] : accounts } }),
      );
    }
    await page.route("**/rpc/connections/revoke", (route) => {
      const id = route.request().postDataJSON().json.connectionId;
      revoked.push(id);
      accounts = accounts.filter((account) => account.id !== id);
      return route.fulfill({ json: { json: { ok: true } } });
    });
    await openIntegrations(page);
    const catalog = page.getByTestId("marketplace-apps");
    await catalog.locator(".rk-market-search input").fill("Linear");
    await catalog.locator(".rk-market-rows").getByText("Linear", { exact: true }).first().click();
    const detail = catalog.getByTestId("connection-detail");
    const all = detail.getByRole("button", { name: "Disconnect all", exact: true });
    const panel = detail.getByTestId("connection-disconnect-confirmation");
    const cancel = panel.getByRole("button", { name: "Cancel", exact: true });
    const confirm = panel.getByRole("button", { name: "Confirm disconnect", exact: true });
    await expect(detail.getByTestId("connection-disconnect-all")).toContainText(
      "Connected accounts (2)",
    );
    await expect(detail.getByTestId("connection-disconnect-all")).toContainText(
      "1 pending connection",
    );
    await all.dblclick();
    expect(revoked).toEqual([]);
    await expect(cancel).toBeFocused({ timeout: 3000 });
    await captureScreenshot(page, testInfo, "review-bulk-disconnect");
    await page.keyboard.press("Escape");
    await expect(all).toBeFocused();
    await expect(panel).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    const home = detail.getByRole("group", { name: "Home", exact: true });
    const renames: string[] = [];
    await page.route("**/rpc/connections/rename", (route) => {
      const { connectionId, displayName } = route.request().postDataJSON().json;
      renames.push(connectionId);
      accounts = accounts.map((row) => (row.id === connectionId ? { ...row, displayName } : row));
      return route.fulfill({ json: { json: accounts.find((row) => row.id === connectionId) } });
    });
    const rename = home.getByRole("button", { name: "Rename", exact: true });
    await rename.tap();
    const account = home.getByRole("textbox", { name: "Account label", exact: true });
    await captureScreenshot(page, testInfo, "touch-account-title");
    await expect(account).toBeFocused({ timeout: 2000 });
    await account.fill("Discard this label");
    await account.press("Escape");
    await expect(account).toHaveCount(0);
    await expect(home).not.toContainText("Discard this label");
    expect(renames).toEqual([]);
    await rename.tap();
    await expect(account).toBeFocused();
    await account.fill("Personal");
    await account.press("Enter");
    await expect(home).toContainText("Personal");
    expect(renames).toEqual(["Home"]);
    const removeOne = home.getByRole("button", { name: "Disconnect", exact: true });
    await removeOne.tap();
    await expect(panel).toContainText("Disconnect Home");
    await expect(cancel).toBeFocused();
    await cancel.tap();
    await expect(removeOne).toBeFocused({ timeout: 3000 });
    expect(revoked).toEqual([]);
    await all.press("Space");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await expect(confirm).toHaveCSS("text-decoration-line", "underline");
    await captureScreenshot(page, testInfo, "review-bulk-mobile");
    await page.keyboard.press("Enter");
    await expect(detail).toBeHidden();
    expect(revoked).toEqual(["Home", "Work", "Waiting"]);
  });
});

async function simulateMacDesktop(page: Page) {
  await page.addInitScript(() => {
    const state = {
      phase: "ready",
      currentVersion: "0.1.0",
      availableVersion: "0.2.0",
      percent: 100,
      message: null,
      checkedAt: null,
    };
    Object.defineProperty(window, "mycelliosDesktop", {
      value: {
        platform: "darwin",
        window: {
          close: async () => {},
          minimize: async () => {},
          toggleMaximize: async () => {},
          state: async () => ({ minimized: false, maximized: false, fullScreen: false }),
        },
        oauth: { onCallback: () => () => {} },
        update: {
          state: async () => state,
          check: async () => state,
          download: async () => state,
          install: async () => {
            document.documentElement.dataset.updateInstalled = String(
              Number(document.documentElement.dataset.updateInstalled ?? 0) + 1,
            );
            return state;
          },
        },
      },
    });
  });
}

test.describe("macOS chat header", () => {
  test.use({ hasTouch: true });

  test("keeps navigation, the Mico and chat tools separate in a narrow desktop window", async ({
    page,
  }, testInfo) => {
    await simulateMacDesktop(page);
    await signup(page, `mac-header-${Date.now()}@mycellios.test`, "password12", "Desktop QA");
    await completeOnboarding(page);
    const name = "Coordinator for the international product launch";
    await createNamedBot(page, name);
    const header = page.getByTestId("conversation-header");
    const settings = header.getByTestId("bot-settings-trigger");
    const navigation = header.locator("button[data-guest-allowed]").first();
    const tools = header.locator('button[aria-controls="chat-tools-sidebar"]');
    for (const [width, zoom, locale] of [
      [320, 100, "en"],
      [390, 125, "es"],
      [767, 100, "he"],
      [320, 200, "en"],
      [390, 175, "he"],
      [320, 67, "en"],
    ] as const) {
      const size = `${width}-${zoom}-${locale}`;
      await page.evaluate(
        ({ zoom, locale }) => {
          localStorage.setItem("mycellios.interfaceSize", String(zoom));
          localStorage.setItem("mycellios.uiLocale", locale);
          localStorage.setItem("mycellios.uiLocaleConfirmed", locale);
        },
        { zoom, locale },
      );
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await expect(page.locator("html")).toHaveCSS("zoom", String(zoom / 100));
      await expect(header).toHaveCSS("direction", locale === "he" ? "rtl" : "ltr");
      await expect(settings).toHaveAccessibleName(name);
      await expect(navigation).toBeVisible();
      await expect(tools).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settings.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(navigation).toBeFocused();
      await expect
        .poll(() =>
          navigation.evaluate((button) => {
            const probe = document.createElement("span");
            probe.style.color = "var(--foreground)";
            button.appendChild(probe);
            const painted =
              getComputedStyle(button).backgroundColor === getComputedStyle(probe).color;
            probe.remove();
            return painted;
          }),
        )
        .toBe(true);
      await captureScreenshot(page, testInfo, `mac-navigation-${size}`);
      const boxes = await Promise.all(
        [navigation, settings, tools].map((control) =>
          control.evaluate((button) => {
            const rect = button.getBoundingClientRect();
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            );
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              hit: button.contains(hit),
              width: button instanceof HTMLElement ? button.offsetWidth : 0,
              height: button instanceof HTMLElement ? button.offsetHeight : 0,
            };
          }),
        ),
      );
      boxes.sort((a, b) => a.left - b.left);
      const [left, middle, right] = boxes;
      expect
        .soft(
          boxes.every((b) => b.hit && b.width >= 44 && b.height >= 44),
          size,
        )
        .toBe(true);
      expect.soft(left!.top >= 51 || left!.left >= 77, size).toBe(true);
      expect.soft(left!.right, size).toBeLessThanOrEqual(middle!.left);
      expect.soft(middle!.right, size).toBeLessThanOrEqual(right!.left);
      expect.soft(right!.right, size).toBeLessThanOrEqual(width + 1);
      expect
        .soft(await header.evaluate((el) => el.scrollWidth - el.clientWidth), size)
        .toBeLessThanOrEqual(1);
      if (zoom >= 175) {
        const editor = page.getByTestId("composer-bar");
        const intro = page.getByTestId("transcript").locator("h2").first();
        await expect.soft(intro, size).toBeInViewport({ ratio: 0.98, timeout: 1500 });
        if (locale === "he")
          await expect.soft(intro).not.toHaveText("What shall we work on?", { timeout: 500 });
        const escaped = await editor.evaluate((bar) => {
          const bounds = bar.getBoundingClientRect();
          return [...bar.querySelectorAll("button,textarea")].flatMap((element) => {
            const rect = element.getBoundingClientRect();
            if (!rect.width || !rect.height) return [];
            return rect.left < bounds.left - 1 || rect.right > bounds.right + 1
              ? [element.getAttribute("aria-label")]
              : [];
          });
        });
        expect.soft(escaped, size).toEqual([]);
        const sidebar = page.getByTestId("bots-sidebar");
        await expect(sidebar).toHaveAttribute("aria-hidden", "true");
        const top = sidebar.getByTestId("sidebar-topbar");
        await navigation.tap();
        const close = top.getByRole("button", {
          name: locale === "he" ? "סגירת הניווט" : "Close navigation",
          exact: true,
        });
        await expect(close).toBeVisible();
        await expect.soft(close, size).toBeInViewport({ ratio: 0.98, timeout: 1500 });
        await captureScreenshot(page, testInfo, `mac-sidebar-${size}`);
        expect
          .soft(await top.evaluate((el) => el.scrollWidth - el.clientWidth), size)
          .toBeLessThanOrEqual(1);
        const activeRow = sidebar.locator('[data-roster-bot-id][aria-current="page"]').first();
        await activeRow.scrollIntoViewIfNeeded();
        const label = activeRow.locator("[data-roster-bot-name]");
        await expect(label).toHaveText(name);
        expect.soft(await label.evaluate((el) => el.clientWidth), size).toBeGreaterThanOrEqual(44);
        const row = activeRow.locator("..");
        const actions = row.locator("[data-roster-actions]");
        const expand = row.locator("[data-roster-expand]");
        for (const control of [activeRow, actions, expand]) {
          const box = await control.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return {
              width: el instanceof HTMLElement ? el.offsetWidth : 0,
              height: el instanceof HTMLElement ? el.offsetHeight : 0,
              left: rect.left,
              right: rect.right,
            };
          });
          expect.soft(box.width, size).toBeGreaterThanOrEqual(44);
          expect.soft(box.height, size).toBeGreaterThanOrEqual(44);
          expect.soft(box.left, size).toBeGreaterThanOrEqual(-1);
          expect.soft(box.right, size).toBeLessThanOrEqual(width + 1);
        }
        await activeRow.focus();
        await page.keyboard.press("Tab");
        await expect(actions).toBeFocused();
        await captureScreenshot(page, testInfo, `mac-roster-${size}`);
        await page.keyboard.press("Enter");
        await expect(page.getByRole("menu").last()).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(actions).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(expand).toBeFocused();
        const expanded = await expand.getAttribute("aria-expanded");
        await page.keyboard.press("Enter");
        await expect(expand).toHaveAttribute(
          "aria-expanded",
          expanded === "true" ? "false" : "true",
        );
        await close.tap({ timeout: 2500 });
        await expect(sidebar).toHaveAttribute("aria-hidden", "true");
      }
      if (locale === "en" && zoom === 100) {
        await page.keyboard.press("Enter");
        const close = page
          .getByTestId("bots-sidebar")
          .getByRole("button", { name: "Close navigation", exact: true });
        await close.tap();
        await settings.tap();
        const panel = page.getByTestId("bot-settings");
        await expect(panel).toBeVisible();
        const editName = panel.getByRole("button", { name: "Edit name", exact: true });
        const field = panel.getByRole("textbox", { name: "Name", exact: true });
        for (const method of ["click", "tap"] as const) {
          await editName[method]();
          await expect(field).toBeFocused({ timeout: 2000 });
          await field.fill("Discard this change");
          await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
          await expect(field).toHaveValue("Discard this change");
          if (method === "tap") await captureScreenshot(page, testInfo, "touch-mico-name");
          await page.keyboard.press("Escape");
          await expect(editName).toHaveText(name);
          await expect(editName).toBeFocused();
        }
        await editName.dispatchEvent("keydown", { key: "Escape", isComposing: true });
        await expect(panel).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("bot-settings")).toBeHidden();
        await expect(settings).toBeFocused();
        await tools.tap();
        const toolPanel = page.getByTestId("chat-tools-panel");
        await expect(toolPanel).toBeVisible();
        const closeTools = toolPanel.locator("[data-header-panel-close]");
        await expect(closeTools).toBeFocused();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(closeTools).toBeFocused();
        await captureScreenshot(page, testInfo, `tools-close-focus-${size}`);
        await page.keyboard.press("Shift+Tab");
        // The conversation is fully covered here. Tabbing back must not reach its composer.
        await expect
          .soft(page.locator("[data-shell-main] :focus"))
          .toHaveCount(0, { timeout: 500 });
        await closeTools.focus();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("chat-tools-panel")).toBeHidden();
        await expect(tools).toBeFocused();
      }
    }
  });
});

test("mobile navigation footer keeps the account identity readable and a ready desktop update installs", async ({
  page,
}, testInfo) => {
  await simulateMacDesktop(page);
  // Keep the mark-width bands independent of which providers are configured.
  await page.route("**/rpc/connections/catalog", (route) =>
    route.fulfill({
      json: {
        json: ["Mail", "Calendar", "Tasks"].map((name) => ({
          connectorId: "demo",
          slug: name.toLowerCase(),
          name,
          connected: false,
          noAuth: false,
        })),
      },
    }),
  );
  const email = `footer-${Date.now()}@mycellios.test`;
  await signup(page, email, "password12", "Footer Demo");
  await completeOnboarding(page);
  await page.request.post("/api/auth/update-user", { data: { name: "Footer Demo" } });
  await page.reload();
  const session = await (await page.request.get("/api/auth/get-session")).json();
  // Desktop installs the ready update from the chat sidebar; the rail has no account footer.
  await expect(page.getByTestId("workspace-rail").getByTestId("sidebar-footer")).toHaveCount(0);
  const sidebarUpdate = page
    .getByTestId("bots-sidebar")
    .getByRole("button", { name: "Install update", exact: true });
  await expect(sidebarUpdate).toBeVisible();
  await sidebarUpdate.click();
  await expect(page.locator("html")).toHaveAttribute("data-update-installed", "1");

  await page.setViewportSize({ width: 320, height: 900 });
  const footer = await openMobileFooter(page);
  const avatar = footer.getByTestId("user-menu-trigger");
  await expect(avatar).toHaveAccessibleName(`Account menu for ${session.user.name}`);
  await expect(avatar).toBeInViewport();
  // The phone footer has no update button; updates stay in the navigation's update slot.
  await expect(footer.getByRole("button", { name: "Install update", exact: true })).toHaveCount(0);
  await avatar.click();
  const header = page.getByTestId("account-menu-header");
  await expect(header).toHaveText(`${session.user.name}${email}`);
  await captureScreenshot(page, testInfo, "mobile-footer-account-menu");
  await page.keyboard.press("Escape");
  await expect(header).toBeHidden();
  await openMobileFooter(page);

  // Font metrics can change the count at this viewport; exact bands are covered below.
  await expect(footer.locator('span[aria-hidden="true"] > span:visible').first()).toBeVisible();
  const pill = footer.getByRole("button", { name: "Connect apps", exact: true });
  const label = pill.locator("span").first();
  expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const boxes = await Promise.all([avatar, pill].map((control) => control.boundingBox()));
  expect(boxes.every((box) => box?.height === 36 && box.y === boxes[0]?.y)).toBe(true);
  expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Keep focus inside More so its content stays mounted across resize checks.
  await avatar.click();
  await avatar.click();
  expect(await avatar.evaluate((el) => el.matches(":focus-visible"))).toBe(false);
  await pill.focus();
  expect(await pill.evaluate((el) => el.matches(":focus-visible"))).toBe(false);
  await page.keyboard.press("Shift+Tab");
  await expect(avatar).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(pill).toBeFocused();
  expect(await pill.evaluate((el) => el.matches(":focus-visible"))).toBe(true);

  // Width changes must drop marks before taking space from the label or padding.
  // Measure the fixed controls and label, then target the middle of each band.
  // Marks need 26px initially and 22px per additional mark, leaving 11px margin.
  const fixedWidth = await pill.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      el.parentElement!.getBoundingClientRect().width -
      el.clientWidth +
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight) +
      el.querySelector("span")!.scrollWidth +
      Number.parseFloat(style.columnGap)
    );
  });
  for (const [availableWidth, count] of [
    [17, 0],
    [37, 1],
    [59, 2],
    [81, 3],
  ]) {
    const width = fixedWidth + availableWidth!;
    await footer.evaluate((el, width) => {
      el.style.width = `${width}px`;
    }, width);
    await expect(footer).toBeVisible();
    const marks = footer.locator('span[aria-hidden="true"] > span');
    await expect(marks).toHaveCount(count!);
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (count) {
      const rightInset = await pill.evaluate((el) => {
        const marks = el.querySelector('span[aria-hidden="true"]')!;
        return el.getBoundingClientRect().right - marks.getBoundingClientRect().right;
      });
      expect(rightInset).toBeGreaterThanOrEqual(11);
    }
  }
  await footer.evaluate((el) => el.style.removeProperty("width"));
  // A translation wider than the pill must still truncate inside the footer.
  await label.evaluate((el) => {
    el.textContent = "Connecter des applications au nouvel espace de travail";
  });
  await expect(footer.locator('span[aria-hidden="true"] > span')).toHaveCount(0);
  const translatedPill = footer.getByRole("button", {
    name: "Connecter des applications au nouvel espace de travail",
    exact: true,
  });
  const translatedLabel = translatedPill.locator("span").first();
  expect(await translatedLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(translatedLabel).toHaveCSS("text-overflow", "ellipsis");
  const labelBox = await translatedLabel.boundingBox();
  const pillBox = await translatedPill.boundingBox();
  expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(pillBox!.x + pillBox!.width - 11);
  expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.setViewportSize({ width: 740, height: 320 });
  await (await openMobileFooter(page)).getByTestId("user-menu-trigger").click();
  const menu = page.locator('[data-slot="popover-content"]').filter({ has: header });
  await expect
    .poll(async () => {
      const box = await menu.boundingBox();
      return box && box.y >= 0 && box.y + box.height <= 320;
    })
    .toBe(true);
  await expect(header).toBeInViewport();
  await expect(page.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
  const logOut = menu.getByRole("button", { name: "Log out", exact: true });
  await logOut.scrollIntoViewIfNeeded();
  await expect(logOut).toBeInViewport();
  expect((await logOut.boundingBox())!.height).toBe(36);
  await captureScreenshot(page, testInfo, "sidebar-footer-short-screen");
  await menu.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByTestId("user-settings")).toBeVisible();
});

test("mobile footer app marks follow the integrations overlay", async ({ page }) => {
  await signup(page, `footer-apps-${Date.now()}@mycellios.test`, "password12", "Footer Demo");
  await completeOnboarding(page);
  let connected = true;
  let listed = true;
  let failCatalog = false;
  let failConnections = false;
  const logo =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Ctext x='5' y='15'%3ES%3C/text%3E%3C/svg%3E";
  await page.route("**/rpc/connections/list", async (route) => {
    if (failConnections) {
      await route.fulfill({ status: 503, json: { message: "Demo connections unavailable" } });
      return;
    }
    await route.continue();
  });
  await page.route("**/rpc/connections/catalog", async (route) => {
    if (failCatalog) {
      await route.fulfill({ status: 503, json: { message: "Demo catalog unavailable" } });
      return;
    }
    await route.fulfill({
      json: {
        json:
          listed && !failConnections
            ? [
                {
                  connectorId: "demo",
                  slug: "slack",
                  name: "Slack",
                  logo,
                  connected,
                  noAuth: false,
                },
              ]
            : [],
      },
    });
  });
  // App marks only appear in the phone navigation footer; desktop actions stay in the rail.
  const desktop = { width: 1280, height: 720 };
  const phone = { width: 390, height: 844 };
  const expectFooterMark = async (src: string | null) => {
    await page.setViewportSize(phone);
    const marks = (await openMobileFooter(page)).locator("img");
    if (src) await expect(marks).toHaveAttribute("src", src);
    else await expect(marks).toHaveCount(0);
    await page.keyboard.press("Escape");
    // Returning to desktop closes the phone navigation.
    await page.setViewportSize(desktop);
  };
  const backToChat = async () => {
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await expect(page.getByTestId("marketplace-workspace")).toHaveCount(0);
  };
  await page.setViewportSize(phone);
  await (await openMobileFooter(page)).getByRole("button", { name: "Connect apps", exact: true }).click();
  await expect(page.getByTestId("marketplace-workspace")).toBeVisible();
  await page.setViewportSize(desktop);
  await backToChat();
  await expectFooterMark(logo);
  failCatalog = true;
  await openIntegrations(page);
  await expect(page.getByText("Could not reach the server", { exact: true })).toBeVisible();
  await backToChat();
  await expectFooterMark(logo);
  failCatalog = false;
  connected = false;
  await openIntegrations(page);
  await backToChat();
  // Disconnected catalog entries remain available as suggestions.
  await expectFooterMark(logo);
  failCatalog = true;
  const roster = page.getByTestId("bots-sidebar");
  const failedRefresh = page.waitForResponse(
    (response) => response.url().includes("connections/catalog") && response.status() === 503,
  );
  await roster
    .getByRole("button", { name: /^Coordinator/ })
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(roster.getByRole("button", { name: /^Coordinator copy/ }).first()).toBeVisible();
  await failedRefresh;
  await expectFooterMark(logo);
  failCatalog = false;
  failConnections = true;
  const failedConnections = page.waitForResponse(
    (response) => response.url().includes("connections/list") && response.status() === 503,
  );
  await roster
    .getByRole("button", { name: /^Coordinator copy/ })
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(
    roster.getByRole("button", { name: /^Coordinator copy copy/ }).first(),
  ).toBeVisible();
  await failedConnections;
  await expectFooterMark(logo);
  failConnections = false;
  for (const name of [/^Coordinator copy copy/, /^Coordinator copy/, /^Coordinator/]) {
    const bot = roster.getByRole("button", { name }).first();
    await bot.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await expect(bot).toBeHidden();
  }
  await page.reload();
  await expectFooterMark(logo);
  listed = false;
  await openIntegrations(page);
  await backToChat();
  await expectFooterMark(null);
});

test("sidebar list fades above the credits foot and keeps the last row reachable", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signup(page, `footer-scroll-${Date.now()}@mycellios.test`, "password12", "Demo User");
  await completeOnboarding(page);
  for (let index = 0; index < 20; index++) {
    await rpc(page, "bots/create", {
      name: `Demo chat ${index}`,
      title: "",
      description: "",
      notifyOnFinish: true,
      computerMode: "team",
    });
  }
  await page.reload();
  const sidebar = page.getByTestId("bots-sidebar");
  // Desktop has no account footer; the chat list ends above the credits block.
  await expect(page.getByTestId("sidebar-footer")).toHaveCount(0);
  const foot = sidebar.getByTestId("mycellios-micos");
  const list = sidebar.locator(".rk-scroll").first();
  const lastRow = list.getByRole("button", { name: /^Demo chat 19/ }).first();
  await expect(lastRow).toHaveCount(1);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => localStorage.setItem("mycellios.uiAppearance", theme), theme);
    await page.reload();
    await expect(lastRow).toHaveCount(1);
    await expect(foot).toBeVisible();
    await list.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    await expect
      .poll(() =>
        list.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--scroll-fade-b"))),
      )
      .toBeGreaterThan(20);
    const listBox = await list.boundingBox();
    const footBox = await foot.boundingBox();
    expect(listBox!.y + listBox!.height).toBeLessThan(footBox!.y);
    // Disabling animations fast-forwards the scroll timeline and removes its fade.
    const screenshotPath = testInfo.outputPath(`sidebar-list-scrolled-${theme}.png`);
    await page.screenshot({ path: screenshotPath, animations: "allow" });
    await testInfo.attach(`sidebar-list-scrolled-${theme}`, {
      contentType: "image/png",
      path: screenshotPath,
    });
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect
      .poll(() =>
        list.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--scroll-fade-b"))),
      )
      .toBe(0);
    await lastRow.focus();
    await expect(lastRow).toBeFocused();
    await expect(lastRow).toBeInViewport();
    const rowBox = await lastRow.boundingBox();
    expect(rowBox!.y + rowBox!.height).toBeLessThan(footBox!.y);
  }
});
