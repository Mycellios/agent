import type { McpServer } from "@mycellios/contracts";
import { expect, test } from "@playwright/test";
import { activeBotId, captureScreenshot, completeOnboarding, rpc, signup } from "./helpers";

test("only approves the account revision checked before connecting", async ({ page }) => {
  await signup(page, `mcp-revision-${Date.now()}@mycellios.test`, "password12", "MCP Revision");
  await completeOnboarding(page);
  const botId = activeBotId(page);
  const config = {
    name: "Revision fixture",
    slug: "revision-fixture",
    allMicos: false,
    transport: "stdio",
    command: "echo",
  };
  const first = await rpc<McpServer>(page, "mcp/servers/create", config);
  const changed = await rpc<McpServer>(page, "mcp/servers/update", {
    id: first.id,
    config: { ...config, name: "Changed fixture" },
  });
  expect(changed.revision).toBeGreaterThan(first.revision);
  const approve = (revision: number) =>
    rpc(page, "mcp/assignments/approve", { botId, serverId: first.id, revision });
  const list = () => rpc<{ serverId: string }[]>(page, "mcp/assignments/list", { botId });
  await expect(approve(first.revision)).rejects.toThrow(/mcp\/assignments\/approve 404/);
  expect((await list()).some((row) => row.serverId === first.id)).toBe(false);
  await expect(approve(changed.revision)).resolves.toMatchObject({ botId, serverId: first.id });
  expect((await list()).filter((row) => row.serverId === first.id)).toHaveLength(1);
});

test("keeps the approved MCP card state after the thread remounts", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `mcp-approval-${stamp}@mycellios.test`, "password12", "MCP Approval");
  await completeOnboarding(page);

  const botId = activeBotId(page);
  const composer = page.getByPlaceholder(/Message/);
  await composer.fill("show an mcp approval card");
  await page.keyboard.press("Enter");

  const card = page.getByTestId("mcp-approval-card");
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toContainText("Fixture MCP");
  await expect(card.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "mcp-approval-card");
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 400, height: 900 });
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
  if (viewport) await page.setViewportSize(viewport);

  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(card.getByText(/Connected/i)).toBeVisible({ timeout: 15_000 });
  // Approving is the user's turn: the bot carries on without another message.
  await expect(
    page.getByTestId("transcript").getByText(/connected the MCP server "Fixture MCP"/),
  ).toBeVisible({
    timeout: 60_000,
  });
  await captureScreenshot(page, testInfo, "mcp-approval-connected");

  // The assignment and the card decision live server-side, so a full remount
  // must render the approved state instead of fresh approval buttons.
  const assignment = await rpc<{ serverId: string }[]>(page, "mcp/assignments/list", { botId });
  expect(assignment.some((row) => row.serverId.length > 0)).toBe(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  const restored = page.getByTestId("mcp-approval-card");
  await expect(restored).toBeVisible({ timeout: 15_000 });
  await expect(restored.getByText(/Connected/i)).toBeVisible();
  await expect(restored.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
});
