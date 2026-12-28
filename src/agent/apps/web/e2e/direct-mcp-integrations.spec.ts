import type { McpServer } from "@mycellios/contracts";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openIntegrations, rpc, signup } from "./helpers";

test("shows directly registered MCP servers in Integrations without catalog connections", async ({
  page,
}, testInfo) => {
  await signup(page, `direct-mcp-list-${Date.now()}@mycellios.test`, "password12", "Direct MCP List");
  await completeOnboarding(page);
  // A link can open the connection editor directly, without carrying a credential.
  await page.goto("/app?settings=space-mcp");
  const panel = page.getByTestId("user-settings");
  await expect(panel).toHaveAttribute("data-settings-section", "space-mcp");
  await expect(panel.getByRole("textbox", { name: "Server name", exact: true })).toBeVisible();
  const serverUrl = panel.getByLabel("Server URL", { exact: true });
  await serverUrl.evaluate((input) => {
    const data = new DataTransfer();
    data.setData(
      "text/plain",
      JSON.stringify({
        mcpServers: {
          GitHub: {
            type: "http",
            url: "https://github.example.test/mcp",
            headers: { Authorization: "Bearer fake-import-credential" },
          },
        },
      }),
    );
    input.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(serverUrl).toHaveValue("https://github.example.test/mcp");
  await expect(panel.getByLabel("Server name", { exact: true })).toHaveValue("GitHub");
  await expect(panel).not.toContainText("fake-import-credential");
  await expect(panel.getByRole("button", { name: "Add and connect" })).toBeEnabled();
  await captureScreenshot(page, testInfo, "mcp-import-review");
  await expect(rpc(page, "mcp/servers/list", undefined)).resolves.toEqual([]);
  // Use the real create and list endpoints, isolating only the external server probe.
  let probes = 0;
  await page.route("**/rpc/mcp/servers/test", async (route) => {
    const stored = await rpc<McpServer[]>(page, "mcp/servers/list", undefined);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: route.request().postDataJSON().json.id,
      name: "GitHub",
      allMicos: true,
      hasSecret: true,
      endpoint: "https://github.example.test/mcp",
      oauthStatus: "none",
    });
    expect(JSON.stringify(stored)).not.toContain("fake-import-credential");
    probes += 1;
    const health = {
      status: "ok",
      toolCount: 3,
      message: null,
      checkedAt: new Date().toISOString(),
    };
    await route.fulfill({ json: { json: { ...stored[0], health } } });
  });
  await panel.getByRole("button", { name: "Add and connect", exact: true }).click();
  await expect(panel.getByTestId("mcp-health")).toHaveAttribute("data-status", "ok");
  expect(probes).toBe(1);
  await expect(serverUrl).toHaveValue("");
  expect(page.url()).not.toContain("fake-import-credential");
  await rpc(page, "mcp/servers/create", {
    slug: "dropbox",
    name: "Dropbox",
    allMicos: false,
    transport: "streamable_http",
    endpoint: "https://dropbox.example.test/mcp",
    secret: "fake-mcp-credential",
  });
  expect(await rpc(page, "connections/list", undefined)).toEqual([]);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  await openIntegrations(page);
  const servers = page.getByTestId("registered-mcp-servers");
  await expect(servers.getByText("Dropbox", { exact: true })).toBeVisible();
  await expect(servers.getByText("GitHub", { exact: true })).toBeVisible();
  await expect(servers.getByTestId("registered-mcp-server")).toHaveCount(2);
  for (const name of ["Dropbox", "GitHub"]) {
    const server = servers.getByTestId("registered-mcp-server").filter({
      has: page.getByText(name, { exact: true }),
    });
    await expect(server.getByText("Credential saved", { exact: true })).toBeVisible();
    await expect(server.getByText(name.charAt(0), { exact: true })).toBeVisible();
    await expect(server.getByRole("button")).toHaveCount(0);
  }
  await expect(servers).not.toContainText("fake-mcp-credential");
  await captureScreenshot(page, testInfo, "integrations-direct-mcp-servers");
  await page.getByRole("textbox", { name: "Search", exact: true }).fill("github");
  await expect(servers.getByTestId("registered-mcp-server")).toHaveCount(1);
  await expect(servers.getByText("GitHub", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await captureScreenshot(page, testInfo, "integrations-direct-mcp-mobile");
  await expect(page.getByRole("button", { name: "Manage MCP servers", exact: true })).toHaveCount(
    1,
  );
  await servers.getByRole("button", { name: "Manage MCP servers", exact: true }).click();
  await expect(page.getByRole("heading", { name: "MCP servers", exact: true })).toBeVisible();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("GitHub", { exact: true })).toBeVisible();
  const shared = dialog.getByRole("switch", { name: "All Micos by default · GitHub" });
  const mico = dialog.getByRole("group", { name: "GitHub", exact: true }).getByRole("button").first();
  await expect(shared).toBeChecked();
  await expect(mico).toHaveAttribute("aria-pressed", "true");
  await mico.click();
  await expect(mico).toHaveAttribute("aria-pressed", "false");
  await expect(shared).toBeChecked();
  await captureScreenshot(page, testInfo, "mcp-exception-mobile");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mico.scrollIntoViewIfNeeded();
  await mico.hover();
  await mico.focus();
  await expect(mico).toBeFocused();
  await captureScreenshot(page, testInfo, "mcp-exception-desktop");
  await mico.press("Space");
  await expect(mico).toHaveAttribute("aria-pressed", "true");
  await expect(shared).toBeChecked();
});
