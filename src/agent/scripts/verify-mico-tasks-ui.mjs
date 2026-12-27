import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

// Only a loopback component fixture, with synthetic RPCs and no account or backend.
process.env.RAKAZO_PROJECT_LOCAL = "1";
process.env.SCREEN_PROXY_SECRET = randomBytes(32).toString("hex");
const root = path.resolve("apps/web");
process.chdir(root);
const output = process.env.MICO_ACCEPTANCE_OUTPUT ? path.resolve(process.env.MICO_ACCEPTANCE_OUTPUT) : await mkdtemp(path.join(tmpdir(), "mycellios-task-ui-"));
await mkdir(output, { recursive: true });
const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [{ name: "private-task-acceptance", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const fixture = req.url?.split("?")[0] === "/__task_acceptance" ? "mico-task-preview" : req.url === "/__surfaces_acceptance" ? "conversation-surfaces-preview"
        : req.url === "/__branch_acceptance" ? "conversation-branch-preview" : null;
      if (!fixture) return next();
      const html = await server.transformIndexHtml(req.url, `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/e2e/fixtures/${fixture}.tsx"></script></body></html>`);
      res.setHeader("content-type", "text/html"); res.end(html);
    });
  } }],
});
async function verifyMobileMenu(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${url}?phone-menu`);
    const trigger = page.getByRole("button", { name: "Conversations, new replies" });
    await trigger.tap();
    const picker = page.locator('[data-slot="popover-content"]');
    const unread = picker.getByRole("group", { name: "Unread · 1" });
    const pending = unread.locator('[data-mobile-conversation="task-two"]');
    await pending.getByRole("img", { name: "New reply" }).waitFor();
    await picker.getByText("Waiting for you: 1", { exact: true }).waitFor();
    await picker.getByRole("group", { name: "Read", exact: true }).getByText("Review API").waitFor();
    await picker.getByRole("group", { name: "Archived", exact: true }).getByText("Old budget").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(output, "mobile-conversation-menu.png"), animations: "disabled" });
    await pending.getByRole("button", { name: /^Actions for/ }).tap();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).tap();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await page.screenshot({ path: path.join(output, "mobile-conversation-delete.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await dialog.waitFor({ state: "hidden" });
    if (!(await picker.isVisible())) await trigger.tap();
    await pending.getByText("A task with a deliberately long project and functionality name").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Conversation options" }).tap();
    await page.getByRole("menuitem", { name: "Compact now…" }).tap();
    const compaction = page.getByRole("dialog", { name: "Compact this conversation?" });
    await compaction.waitFor();
    const bounds = await compaction.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.screenshot({ path: path.join(output, "mobile-context-compaction.png"), animations: "disabled" });
    await compaction.getByRole("button", { name: "Compact now", exact: true }).tap();
    await compaction.waitFor({ state: "hidden" });
    await page.getByText("Context compaction requested.").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  const url = `http://127.0.0.1:${address.port}/__task_acceptance`;
  browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
    : existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }) });
  if (process.argv.includes("--mobile-menu-only")) {
    await verifyMobileMenu(browser, url);
    console.log("Mobile conversation menu passed with synthetic RPCs.");
  } else if (process.argv.includes("--sidebar-tabs-only")) {
    const page = await browser.newPage({ viewport: { width: 1247, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(new URL("/__surfaces_acceptance", url).href);
    const sidebar = page.getByTestId("fixture-sidebar");
    await sidebar.waitFor({ timeout: 90_000 });
    const row = sidebar.locator('[data-sidebar-conversation="notes"]');
    assert.equal(await row.count(), 0);
    // A tab in the personal window must not leak into the explicitly scoped window.
    await page.evaluate(async () => {
      const { updateConversationTabs, adoptNewConversation } = await import("/src/lib/thread-tabs.ts");
      updateConversationTabs(JSON.stringify(["fixture-user", null, "mico"]), state => adoptNewConversation(state, "budget"));
    });
    assert.equal(await sidebar.locator('[data-sidebar-conversation="budget"]').count(), 0);
    await page.goto(new URL("/__surfaces_acceptance#personal", url).href);
    await page.reload();
    await sidebar.locator('[data-sidebar-conversation="budget"]').waitFor({ timeout: 10000 });
    // The main window has no pinned Space. Simulate its first successful send.
    await page.evaluate(async () => {
      const { updateConversationTabs, adoptNewConversation } = await import("/src/lib/thread-tabs.ts");
      updateConversationTabs(JSON.stringify(["fixture-user", null, "mico"]), state => adoptNewConversation(state, "notes"));
    });
    await row.waitFor({ timeout: 5000 });
    await row.focus();
    await page.keyboard.press("Enter");
    assert.match(await page.getByTestId("opened").textContent(), /task=notes/);
    await page.getByTestId("opened").click();
    await row.and(page.locator('[aria-current="page"]')).waitFor({ timeout: 5000 });
    assert.equal(await sidebar.locator("[aria-current=page]").count(), 1);
    const time = row.locator("..").locator("time");
    assert.match(await time.textContent(), /^1\d min$/);
    assert.ok(await time.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const title = node.parentElement.querySelector("[dir=auto]").getBoundingClientRect();
      return rect.height <= 20 && rect.left >= title.right && rect.right <= node.parentElement.getBoundingClientRect().right;
    }), "The time must fit on one line beside the title");
    await sidebar.screenshot({ path: path.join(output, "active-sidebar.png"), animations: "disabled" });
    const expand = sidebar.locator('[data-roster-expand="mico"]');
    await expand.click();
    await sidebar.getByTestId("sidebar-mico-conversations").waitFor();
    assert.equal(await sidebar.locator("[aria-current=page]").count(), 1);
    await expand.click();
    await page.reload();
    await row.waitFor({ timeout: 10000 });
    await row.hover();
    await page.screenshot({ path: path.join(output, "personal-sidebar.png"), animations: "disabled" });
    await sidebar.locator('[data-close-conversation="notes"]').click();
    await row.waitFor({ state: "detached", timeout: 5000 });
    assert.deepEqual(errors, []);
    const mobile = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
    mobile.on("pageerror", error => errors.push(error.message));
    await mobile.goto(new URL("/__surfaces_acceptance#mobile-roster", url).href);
    const mobileSidebar = mobile.getByTestId("fixture-sidebar");
    await mobileSidebar.locator('[data-roster-expand="mico"]').tap({ timeout: 15000 });
    const waiting = mobileSidebar.locator('[data-sidebar-conversation="asks"]');
    await waiting.tap({ timeout: 5000 });
    assert.match(await mobile.getByTestId("opened").textContent(), /task=asks/);
    assert.equal(await mobileSidebar.locator("[aria-current=page]").count(), 1);
    assert.ok(await mobileSidebar.evaluate(node => node.scrollWidth <= node.clientWidth));
    await mobileSidebar.screenshot({ path: path.join(output, "mobile-sidebar.png"), animations: "disabled" });
    assert.deepEqual(errors, []);
    console.log("Personal sidebar follows tab adoption, selection, reload and close on desktop and selection on mobile.");
  } else if (process.argv.includes("--sidebar-only")) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error.stack); });
    await verifySidebarSurfaces(page, url, async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false));
    assert.deepEqual(errors, []);
    console.log("Sidebar and conversation surfaces passed with synthetic RPCs.");
  } else if (process.argv.includes("--navigation-only")) await verifyConversationNavigation(browser, url);
  else await verifyConversationSurfaces(browser, url);
} finally { await browser?.close(); await server.close(); }

async function verifyConversationNavigation(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1327, height: 680 } });
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${url}?locale=es`);
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    const picker = page.locator('[data-slot="popover-content"]');
    const switcher = page.getByRole("button", { name: /Nueva conversación e historial/ });
    const mainTab = page.locator("[data-main-chat-tab]");
    const routineTab = page.locator('[data-thread-tab="task-routine"]');
    const routineRow = picker.getByRole("button", { name: /Daily digest/ });
    await switcher.waitFor();
    assert.equal(await switcher.locator("svg.lucide-plus").count(), 1);
    for (const id of ["task-one", "task-two"]) {
      const box = await page.locator(`[data-thread-tab="${id}"]`).boundingBox();
      assert.ok(box && box.width >= 88 && box.width <= 220 && box.height === 26, JSON.stringify(box));
    }
    // The fixed Home tab belongs to the shell header, outside this component.
    assert.equal(await mainTab.count(), 0);
    assert.equal(await routineTab.count(), 0);
    await switcher.click();
    assert.equal(await picker.locator("button").first().textContent(), "Nueva conversación");
    await picker.getByRole("button", { name: /Review API/ }).waitFor();
    await page.screenshot({ path: path.join(output, "conversation-navigation-desktop.png"), animations: "disabled" });
    await routineRow.click();
    await routineTab.locator('button[aria-current="page"]').waitFor();
    await switcher.click();
    await routineRow.and(page.locator('[aria-current="page"]')).waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await routineTab.hover();
    await routineTab.locator("button[aria-label]").click();
    await routineTab.waitFor({ state: "detached" });
    await switcher.click();
    await routineRow.click();
    await page.getByRole("button", { name: "Narrow header", exact: true }).click();
    await page.setViewportSize({ width: 520, height: 680 });
    await routineTab.waitFor();
    assert.equal(await page.locator("[data-thread-tab]").count(), 3);
    const review = page.locator('[data-thread-tab="task-one"]');
    const visible = tab => tab.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const strip = el.closest("nav").getBoundingClientRect();
      return bounds.left >= strip.left - 1 && bounds.right <= strip.right + 1;
    });
    await page.waitForFunction(() => {
      const tab = document.querySelector('[data-thread-tab="task-routine"]');
      return tab && tab.getBoundingClientRect().right <= tab.closest("nav").getBoundingClientRect().right + 1;
    });
    assert.ok(await visible(routineTab));
    assert.equal(await visible(review), false);
    await review.locator("button").first().focus();
    await page.keyboard.press("Enter");
    await review.locator('button[aria-current="page"]').waitFor();
    assert.ok(await visible(review));
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.screenshot({ path: path.join(output, "conversation-navigation-narrow.png"), animations: "disabled" });
    await switcher.focus();
    await page.keyboard.press("Enter");
    await picker.waitFor();
    await picker.getByRole("button", { name: "Nueva conversación", exact: true }).click();
    await page.locator('[data-thread-tab="new-conversation"]').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // Twelve tabs at the narrow desktop split used by the reference strip.
    await page.setViewportSize({ width: 620, height: 680 });
    await page.evaluate(() => {
      const rows = Array.from({ length: 12 }, (_, i) => ({
        threadId: "side-" + i, title: "Conversation " + i, kind: "conversation", state: "idle",
      }));
      sessionStorage.setItem("mico-fixture-rows", JSON.stringify(rows));
      localStorage.setItem("mycellios:open-task-tabs:fixture", JSON.stringify(rows.map(row => row.threadId)));
    });
    await page.reload();
    await page.locator('[data-thread-tab="side-11"]').waitFor();
    assert.equal(await page.locator("[data-thread-tab]").count(), 12);
    const strip = page.locator("[data-tab-strip-scroller]");
    await page.locator('[data-tab-scroll="end"]').click();
    await page.waitForFunction(() => document.querySelector("[data-tab-strip-scroller]")?.scrollLeft > 0);
    await page.locator('[data-tab-scroll="start"]').click();
    await page.waitForFunction(() => document.querySelector("[data-tab-strip-scroller]")?.scrollLeft === 0);
    assert.ok(await strip.evaluate(el => el.scrollWidth > el.clientWidth));
    await page.screenshot({ path: path.join(output, "conversation-navigation-overflow.png"), animations: "disabled" });
    assert.deepEqual(errors, []);
    console.log(`Conversation navigation passed in Spanish, at wide and narrow widths. Screenshots: ${output}`);
  } finally {
    await page.close();
  }
}

async function verifyConversationSurfaces(browser, url) {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  const reviewTab = () => page.locator('[data-thread-tab="task-one"] button:not([aria-label])');
  await reviewTab().waitFor({ timeout: 90_000 });
  const picker = () => page.locator('[data-slot="popover-content"]');
  const createMenu = () => page.getByRole("button", { name: /New conversation and history/ });
  const openPicker = async () => {
    await createMenu().click();
    await picker().waitFor();
  };
  const active = () => page.getByTestId("active-task").textContent();
  const tabIds = () => page.locator("[data-thread-tab]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-thread-tab")));
  const storedTabs = () => page.evaluate(() => JSON.parse(localStorage.getItem("mycellios:open-task-tabs:fixture") ?? "{}").ids ?? []);
  const tab = (id) => page.locator(`[data-thread-tab="${id}"]`);
  const menu = () => page.locator('[role="menu"]');
  const openTabMenu = async (id) => { await tab(id).click({ button: "right" }); await menu().waitFor(); };
  const noOverflow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  for (const [name, width, height, theme] of [["desktop", 1280, 800, "light"], ["desktop-dark", 1280, 800, "dark"], ["mobile", 390, 844, "light"], ["mobile-dark", 390, 844, "dark"]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
    await noOverflow();
    assert.equal(await createMenu().isVisible(), true);
    await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
    await openPicker();
    await noOverflow();
    await page.screenshot({ path: path.join(output, `${name}-picker.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await picker().waitFor({ state: "hidden" });
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await reviewTab().click();
  assert.equal(await active(), "task-one");
  // The status mark is part of the tab's accessible name.
  assert.equal(await reviewTab().getAttribute("aria-current"), "page");
  assert.match(await page.getByRole("button", { name: /Review API/ }).first().textContent(), /Review API/);

  // Status marks on tabs; the picker keeps New conversation first, open threads by activity with
  // their mark and time, kind labels, and the Archived group last.
  assert.equal(await tab("task-one").locator("[data-thread-status]").getAttribute("data-thread-status"), "working");
  await openPicker();
  const rows = await picker().locator("button:not([aria-label])").allTextContents();
  assert.deepEqual(rows.slice(0, 2), ["New conversation", "Main chat"]);
  // Routine runs sit under their own Routines heading instead of carrying a label on each row.
  assert.ok(rows.some(row => row.startsWith("Daily digest")) && rows.some(row => row.startsWith("Check supplier pricesDelegated")), rows.join(" | "));
  assert.equal(await picker().locator("legend").filter({ hasText: "Routines" }).count(), 1);
  assert.ok(rows.at(-1).startsWith("Old budget"), rows.join(" | "));
  const marks = await picker().locator("[data-thread-status]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-thread-status")));
  for (const mark of ["working", "unread", "waiting", "failed", "queued"]) assert.ok(marks.includes(mark), `${mark} in ${marks}`);
  assert.ok(await picker().locator("time[data-thread-time]").count() >= 6);
  const archived = picker().getByRole("group", { name: "Archived", exact: true });
  assert.equal(await archived.locator("button:not([aria-label])").count(), 1);
  // Choosing an archived conversation restores it and opens its tab.
  await archived.locator("button:not([aria-label])").first().click();
  await page.waitForFunction(() => document.querySelector('[data-testid="active-task"]')?.textContent === "task-archived");
  assert.ok((await storedTabs()).includes("task-archived"));

  // Archive closes the tab; the picker then lists the conversation under Archived.
  await openTabMenu("task-two");
  await menu().getByRole("menuitem", { name: "Archive" }).click();
  await tab("task-two").waitFor({ state: "detached" });
  await openPicker();
  assert.ok((await picker().getByRole("group", { name: "Archived" }).textContent()).includes("A task with a deliberately long"));
  await page.keyboard.press("Escape");
  await picker().waitFor({ state: "hidden" });

  // The + menu opens a draft tab; nothing is created until the first message, and the draft survives a reload.
  const before = await storedTabs();
  await openPicker();
  await picker().getByRole("button", { name: "New conversation", exact: true }).click();
  assert.equal(await active(), "Draft");
  await tab("new-conversation").waitFor();
  const message = page.getByRole("textbox", { name: "Start a new conversation with Existing Mico" });
  await message.fill("Plan the spring trip\nWith hotels and trains");
  await page.screenshot({ path: path.join(output, "draft-tab.png"), animations: "disabled" });
  await page.reload();
  await tab("new-conversation").waitFor();
  await tab("new-conversation").locator("button:not([aria-label])").click();
  assert.equal(await message.inputValue(), "Plan the spring trip\nWith hotels and trains");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="active-task"]')?.textContent?.startsWith("mico-task:mico-fixture:"));
  const created = await active();
  assert.equal(await tab("new-conversation").count(), 0);
  assert.equal(await tab(created).locator("button:not([aria-label])").textContent(), "Plan the spring trip");
  assert.equal((await storedTabs()).length, before.length + 1);
  await page.screenshot({ path: path.join(output, "created-task.png"), animations: "disabled" });

  // A tab's menu: open, close actions, then rename, archive and delete; delete waits while it works.
  await openTabMenu(created);
  assert.deepEqual(await menu().getByRole("menuitem").allTextContents(),
    ["Open", "Close tab", "Close other tabs", "Close tabs to the right", "Rename conversation", "Archive", "Delete"]);
  assert.equal(await menu().getByRole("menuitem", { name: "Delete" }).getAttribute("data-disabled"), "");
  await page.screenshot({ path: path.join(output, "tab-menu.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await menu().waitFor({ state: "hidden" });

  // Delete hides the tab at once; Undo puts it back in the same place.
  const order = await tabIds();
  await openTabMenu("task-archived");
  await menu().getByRole("menuitem", { name: "Delete" }).click();
  await tab("task-archived").waitFor({ state: "detached" });
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Old budget deleted" });
  await toast.waitFor();
  await page.screenshot({ path: path.join(output, "delete-undo.png"), animations: "disabled" });
  await toast.getByRole("button", { name: "Undo" }).click();
  await tab("task-archived").waitFor();
  assert.deepEqual(await tabIds(), order);

  // A conversation the Mico starts joins the end of the tabs without taking focus.
  const shown = await active();
  await page.getByRole("button", { name: "Mico starts a task", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-thread-tab^="mico-started-"]'));
  assert.equal(await active(), shown);
  const stored = await storedTabs();
  assert.ok(stored.at(-1).startsWith("mico-started-"), stored.join(","));

  // Keyboard: Delete closes a focused tab; Ctrl+Shift+O starts a conversation; Alt+Shift+Up steps back.
  const startedId = stored.at(-1);
  await tab(startedId).locator("button:not([aria-label])").focus();
  await page.keyboard.press("Delete");
  await tab(startedId).waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+O");
  await page.waitForFunction(() => document.querySelector('[data-testid="active-task"]')?.textContent === "Draft");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await page.waitForFunction(() => document.querySelector('[data-testid="active-task"]')?.textContent !== "Draft");

  // Narrow desktop strips retain their open tabs.
  await page.getByRole("button", { name: "Narrow header", exact: true }).click();
  await page.locator("[data-thread-tab]").first().waitFor();
  await page.screenshot({ path: path.join(output, "compact.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Narrow header", exact: true }).click();

  // Below the mobile breakpoint, Delete asks first and offers no Undo.
  await page.setViewportSize({ width: 620, height: 844 });
  await page.reload();
  // A phone shows one readable tab; the others stay in the picker.
  await createMenu().waitFor({ timeout: 60_000 });
  await openPicker();
  await picker().locator("button:not([aria-label])").filter({ hasText: "Old budget" }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="active-task"]')?.textContent === "task-archived");
  assert.equal(await page.locator("[data-thread-tab]").count(), 1);
  await openTabMenu("task-archived");
  await menu().getByRole("menuitem", { name: "Delete" }).click();
  await page.getByText("Delete this conversation?", { exact: true }).waitFor();
  await noOverflow();
  await page.screenshot({ path: path.join(output, "mobile-delete-confirm.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await openTabMenu("task-archived");
  await page.screenshot({ path: path.join(output, "mobile-dark-tab-menu.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  // Back to the main chat and on to the Mico's other work surfaces.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPicker();
  await picker().getByRole("button", { name: "Main chat", exact: true }).click();
  assert.equal(await active(), "Main chat");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByRole("combobox", { name: "Simultaneous tasks", exact: true }).selectOption("2");
  assert.equal(await page.getByRole("combobox", { name: "Simultaneous tasks" }).inputValue(), "2");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Cancel task", exact: true }).click();
  await page.getByText("Cancelled", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Workflows", exact: true }).click();
  await page.getByRole("textbox", { name: "Workflow name" }).fill("Synthetic workflow");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Run: Start", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByText("cancelled", { exact: true }).waitFor();
  await noOverflow();
  await page.locator('[data-slot="dialog-content"]').evaluate(root => { for (const node of [root, ...root.querySelectorAll('*')]) if (node instanceof HTMLElement) node.scrollTop = 0; });
  await page.screenshot({ path: path.join(output, "workflow-mobile.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getBoundingClientRect().width > 1000);
  assert.ok((await page.getByRole("dialog").boundingBox()).width > 1000, "desktop workflow editor must use the available width");
  assert.ok((await page.getByLabel("Workflow canvas").boundingBox()).width > 700, "desktop graph must remain visible beside its properties");
  await page.screenshot({ path: path.join(output, "workflow-desktop.png"), animations: "disabled" });

  await verifySidebarSurfaces(page, url, noOverflow);

  // Branching: the action on the last Mico reply of each finished turn, waiting while a turn runs,
  // the new tab right after its source, and the divider that links back.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(new URL("/__branch_acceptance", url).href);
  const thread = () => page.getByTestId("fixture-transcript");
  await thread().waitFor({ timeout: 90_000 });
  const conversation = () => page.getByTestId("active-conversation").textContent();
  const branchItem = () => menu().getByRole("menuitem", { name: "Branch in new conversation" });
  const bubble = (text) => thread().locator("[data-message-id]").filter({ hasText: text });
  const openMore = async (text) => { await bubble(text).hover(); await bubble(text).getByRole("button", { name: "More" }).click(); await menu().waitFor(); };
  const branchTabs = () => page.evaluate(() => JSON.parse(localStorage.getItem("mycellios:open-task-tabs:branch-fixture") ?? "{}").ids ?? []);
  const closeMenu = async () => { await page.keyboard.press("Escape"); await menu().waitFor({ state: "hidden" }); };
  await openMore("Here is a first plan");
  assert.equal(await branchItem().count(), 1);
  await closeMenu();
  assert.equal(await bubble("Plan the spring trip").getByRole("button", { name: "More" }).count(), 0);
  await page.getByRole("button", { name: "Start a turn" }).click();
  await openMore("Two hotels near each station");
  assert.equal(await branchItem().isDisabled(), true);
  assert.equal(await branchItem().getAttribute("title"), "Wait until the current turn ends to branch this conversation.");
  await page.screenshot({ path: path.join(output, "branch-waiting.png"), animations: "disabled" });
  await closeMenu();
  await page.getByRole("button", { name: "Finish the turn" }).click();
  await openMore("Two hotels near each station");
  await page.screenshot({ path: path.join(output, "branch-menu.png"), animations: "disabled" });
  await branchItem().click();
  await page.waitForFunction(() => document.querySelector('[data-testid="active-conversation"]')?.textContent?.startsWith("branch-"));
  const fromMain = await conversation();
  assert.deepEqual(await branchTabs(), [fromMain, "trip", "notes"]);
  assert.deepEqual(await tabIds(), [fromMain, "trip", "notes"]);
  assert.equal(await tab(fromMain).locator("button:not([aria-label])").textContent(), "And the hotels?");
  assert.equal(await tab(fromMain).locator("button:not([aria-label])").getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("branch-origin-divider").textContent(), "Branched from Main chat");
  await page.screenshot({ path: path.join(output, "branch-from-main.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Branched from Main chat" }).click();
  assert.equal(await conversation(), "main");
  assert.match(await page.getByTestId("jump-target").textContent(), /^main#main-[0-9]+$/);
  // A side conversation: its tab gets the branch right after it, named "{title} #2".
  await tab("trip").locator("button:not([aria-label])").click();
  assert.equal(await conversation(), "trip");
  await openMore("About 900 euros");
  assert.equal(await branchItem().count(), 1);
  await closeMenu();
  await openMore("Night trains bring it down");
  await branchItem().click();
  await page.waitForFunction(id => document.querySelector('[data-testid="active-conversation"]')?.textContent !== "trip" &&
    document.querySelector('[data-testid="active-conversation"]')?.textContent !== id, fromMain);
  const fromTrip = await conversation();
  assert.deepEqual(await branchTabs(), [fromMain, "trip", fromTrip, "notes"]);
  // The row shows as many tabs as fit, always with the open one; the rest stay in the picker.
  assert.ok((await tabIds()).includes(fromTrip));
  assert.equal(await tab(fromTrip).locator("button:not([aria-label])").textContent(), "Trip budget #2");
  assert.equal(await page.getByTestId("branch-origin-divider").textContent(), "Branched from Trip budget");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.screenshot({ path: path.join(output, "branch-from-conversation-dark.png"), animations: "disabled" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  // Once the source is gone the divider says so and no longer links.
  await page.getByRole("button", { name: "Delete the budget" }).click();
  await tab("notes").locator("button:not([aria-label])").click();
  await tab(fromTrip).locator("button:not([aria-label])").click();
  await page.getByText("Branched from a deleted conversation", { exact: true }).waitFor();
  assert.equal(await page.getByTestId("branch-origin-divider").getByRole("button").count(), 0);
  await page.screenshot({ path: path.join(output, "branch-source-deleted.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
  await page.screenshot({ path: path.join(output, "branch-mobile-width.png"), animations: "disabled" });
  assert.deepEqual(errors, []);
  const result = { passed: true, fixtureOnly: true, productionAccess: false, screenshots: output, checks: [
    "desktop and mobile overflow", "light and dark theme", "select private task", "status marks on tabs and picker rows",
    "picker kind labels, activity order with times and archived group last", "restore an archived conversation into its tab",
    "draft tab creates nothing until the first message and keeps its text across a reload", "first message creates the conversation in the draft's place",
    "tab menu with close, rename, archive and delete; delete disabled while working", "archive closes the tab",
    "delete hides the tab with Undo that restores its place", "Mico-started conversation opens as a background tab",
    "Delete key, Ctrl+Shift+O and Alt+Shift+Up", "scrollable narrow tab strip", "phone delete asks first",
    "return to main chat", "change Mico concurrency", "save and execute visual workflow", "stop workflow",
    "Conversations pane lists open conversations with state, time and Waiting for you", "a conversation opens beside the chat and its tab menu closes it with neighbour fallback",
    "Open in the chat moves a beside conversation into the chat", "Open waits card shows each wait, its request, cancels one and never claims a woken wait",
    "sidebar unread count, numberless conversation badge and pending status", "expanded Mico row with Show more / Show less opens a conversation",
    "hover card after a pause shows loaded conversations without reading them", "Mark all as read, Mico Mark as Unread and Mark as Read",
    "filter empty state and Clear filters", "surfaces at desktop and phone widths in light and dark",
    "Branch in new conversation on the last Mico reply of each finished turn, disabled while a turn runs",
    "a main-chat branch opens first with the last request as its title and a divider back to the main chat",
    "a side branch opens right after its source as \"{title} #2\" and its divider names the source",
    "the divider says when the source was deleted", "no browser errors"] };
  await writeFile(path.join(output, "result.json"), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
}

async function verifySidebarSurfaces(page, url, noOverflow) {
  // Conversation surfaces: the side panel's Conversations pane, a conversation beside the chat,
  // the sidebar's Mico rows, pending status and Mark all as read.
  await page.goto(new URL("/__surfaces_acceptance", url).href);
  const pane = () => page.getByTestId("conversations-pane");
  await pane().waitFor({ timeout: 90_000 });
  const opened = () => page.getByTestId("opened").textContent();
  const sidebar = () => page.getByTestId("fixture-sidebar");
  for (const [name, width, height, theme] of [["surfaces-desktop", 1440, 900, "light"], ["surfaces-desktop-dark", 1440, 900, "dark"], ["surfaces-mobile", 390, 844, "light"], ["surfaces-mobile-dark", 390, 844, "dark"]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
    await noOverflow();
    await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled", fullPage: width < 768 });
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await page.setViewportSize({ width: 1440, height: 900 });
  const paneRows = await pane().locator("[data-conversation-row]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-conversation-row")));
  assert.deepEqual(paneRows, ["plan", "asks", "offers", "invoices", "notes", "budget", "recipes", "travel"]);
  assert.equal(await pane().getByTestId("conversations-waiting").textContent(), "Waiting for you: 1");
  const besideToggle = (id) => pane().locator(`[data-conversation-row="${id}"] button[aria-pressed]`);
  await besideToggle("offers").click();
  await page.locator('[data-side-conversation="offers"]').getByText("Two options look good", { exact: false }).waitFor();
  await pane().getByRole("tab", { name: "Conversations" }).click();
  await besideToggle("notes").click();
  await page.locator('[data-side-conversation="notes"]').waitFor();
  await page.screenshot({ path: path.join(output, "surfaces-split-view.png"), animations: "disabled" });
  // Closing the shown tab shows its neighbour; Open in the chat moves it into the chat.
  await pane().getByRole("button", { name: "Actions for Meeting notes" }).click();
  await page.getByRole("menuitem", { name: "Close", exact: true }).click();
  await page.locator('[data-side-conversation="offers"]').waitFor();
  await page.locator('[data-side-conversation="offers"]').getByRole("button", { name: "Open in the chat" }).click();
  assert.equal(await opened(), "/app/mico?task=offers");
  await pane().locator('[data-conversation-row="offers"]').waitFor();
  assert.equal(await page.locator("[data-side-conversation]").count(), 0);

  // Waits in the conversation: one closed line each, its note and request inside, and Cancel the wait
  // that leaves the line in place and never claims a woken wait.
  const waits = page.getByTestId("fixture-waits");
  const wait = (id) => waits.locator(`[data-wait-id="${id}"]`);
  await wait("wait-report").waitFor();
  assert.equal(await waits.getByTestId("conversation-wait").count(), 2);
  assert.equal(await waits.getByRole("button", { name: "Cancel the wait" }).count(), 0);
  assert.match(await wait("wait-report").textContent(), /will continue after the next run of “Nightly sales report”/);
  assert.equal(await pane().locator('[data-conversation-row="offers"] [data-open-waits]').count(), 1);
  await wait("wait-report").locator("[aria-expanded]").click();
  await wait("wait-report").getByText("When the nightly report lands", { exact: false }).waitFor();
  await waits.screenshot({ path: path.join(output, "surfaces-open-waits.png"), animations: "disabled" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await waits.screenshot({ path: path.join(output, "surfaces-open-waits-dark.png"), animations: "disabled" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await wait("wait-report").getByRole("button", { name: "Cancel the wait" }).click();
  await wait("wait-report").getByText("Wait cancelled").waitFor();
  await wait("wait-deploy").locator("[aria-expanded]").click();
  await wait("wait-deploy").getByRole("button", { name: "Cancel the wait" }).click();
  await waits.locator('[data-wait-id="wait-deploy"][data-wait-status="woke"]').waitFor();
  assert.equal(await wait("wait-deploy").locator('[role="alert"]').textContent(),
    "The wait had already ended, so it was not cancelled. The request goes on.");
  assert.equal(await waits.getByRole("button", { name: "Cancel the wait" }).count(), 0);
  await page.screenshot({ path: path.join(output, "surfaces-open-waits-cancelled.png"), animations: "disabled" });

  // Sidebar: the main chat's count, a numberless badge for replies only in conversations, pending status.
  assert.equal(await sidebar().locator('[data-roster-bot-id="mico"] [data-roster-unread-count]').textContent(), "3");
  assert.equal(await sidebar().locator('[data-roster-bot-id="writer"] [data-roster-conversation-unread]').count(), 1);
  await sidebar().locator('[data-roster-bot-id="helper"] [data-roster-status="waiting_input"]').waitFor();
  // A Mico row expands into its conversations: those needing a look, three recent, then Show more.
  await sidebar().locator('[data-roster-expand="mico"]').click();
  const listedInSidebar = () => sidebar().locator("[data-sidebar-conversation]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sidebar-conversation")));
  await sidebar().getByTestId("sidebar-mico-conversations").waitFor();
  assert.deepEqual(await listedInSidebar(), ["plan", "asks", "offers", "invoices", "notes", "budget", "recipes"]);
  await sidebar().getByRole("button", { name: "Show 1 more" }).click();
  assert.equal((await listedInSidebar()).at(-1), "travel");
  await page.screenshot({ path: path.join(output, "surfaces-sidebar-expanded.png"), animations: "disabled" });
  await sidebar().getByRole("button", { name: "Show less" }).click();
  await sidebar().locator('[data-sidebar-conversation="budget"]').click();
  assert.equal(await opened(), "/app/mico?task=budget");
  // Resting on a Mico opens its card after a pause; it shows loaded conversations and reads nothing.
  await sidebar().locator('[data-roster-bot-id="writer"]').hover();
  await page.getByTestId("roster-conversation-card").waitFor({ timeout: 5_000 });
  assert.match(await page.getByTestId("roster-conversation-card").textContent(), /Draft the forum post/);
  await page.screenshot({ path: path.join(output, "surfaces-hover-card.png"), animations: "disabled" });
  assert.equal(await sidebar().locator('[data-roster-bot-id="writer"] [data-roster-conversation-unread]').count(), 1);
  await page.mouse.move(900, 600);

  // Mark all as read from the sidebar's view menu; then a Mico's Mark as Unread and Mark as Read.
  await page.getByTestId("sidebar-view-menu").click();
  await page.getByRole("button", { name: "Recent activity" }).waitFor();
  await page.screenshot({ path: path.join(output, "surfaces-view-menu.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await sidebar().locator("[data-roster-unread-count]").waitFor({ state: "detached" });
  assert.equal(await sidebar().locator("[data-roster-conversation-unread]").count(), 0);
  await sidebar().locator('[data-roster-bot-id="mico"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as Unread", exact: true }).click();
  await sidebar().locator('[data-roster-bot-id="mico"] [data-roster-unread-count]').waitFor();
  await sidebar().locator('[data-roster-bot-id="mico"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as Read", exact: true }).click();
  await sidebar().locator("[data-roster-unread-count]").waitFor({ state: "detached" });
  // A filter with no match says so and clears; the default order and grouping never change.
  await page.getByTestId("sidebar-view-menu").click();
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await page.keyboard.press("Escape");
  await sidebar().getByTestId("sidebar-filter-empty").waitFor();
  await sidebar().getByRole("button", { name: "Clear filters" }).click();
  await sidebar().locator('[data-roster-bot-id="mico"]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
}
