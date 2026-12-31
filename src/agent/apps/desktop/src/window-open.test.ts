import { describe, expect, it } from "vitest";
import { oauthPopupSessionPreferences, shouldOpenInAppPopup } from "./window-open.js";

const appOrigin = "https://mycellios.example.com";
const mcpSession = "e5d9299e-9d4f-4509-8b4b-6a5d79f6c826";
const mcpName = "rakazo-mcp-oauth";
const mcpFrame = `${mcpName}-${mcpSession}`;

describe("desktop child windows", () => {
  it("keeps same-origin app routes in Electron", () => {
    expect(shouldOpenInAppPopup(appOrigin, `${appOrigin}/mcp/oauth/callback`, "_blank")).toBe(true);
  });

  it("opens ordinary external links outside Electron", () => {
    expect(
      shouldOpenInAppPopup(appOrigin, "https://github.com/elie222/rakazo/pull/395", "_blank"),
    ).toBe(false);
  });

  it("hands integration authorization links to the system browser", () => {
    expect(
      shouldOpenInAppPopup(
        appOrigin,
        "https://connect.composio.dev/link/fixture-not-a-real-connection",
        "_blank",
      ),
    ).toBe(false);
  });

  it.each([
    "rakazo-model-oauth",
    mcpName,
    mcpFrame,
    "rakazo-sso-oauth",
    "rakazo-app-connect",
    "rakazo-plugin-connect",
  ])("keeps the intentional %s flow in an Electron popup", (frameName) => {
    expect(
      shouldOpenInAppPopup(appOrigin, "https://provider.example.com/authorize", frameName),
    ).toBe(true);
  });

  it.each([
    `${mcpName}-`,
    `${mcpName}-session`,
    mcpFrame.replace("-mcp-", "-sso-"),
    `other-${mcpFrame}`,
    `${mcpFrame}-extra`,
    `${mcpName}-${mcpSession.toUpperCase()}`,
    mcpFrame.replace("-4509-", "-5509-"),
    mcpFrame.replace("-8b4b-", "-cb4b-"),
    mcpFrame.slice(0, -1),
  ])("rejects malformed cross-origin MCP popup names like %s", (name) => {
    expect(shouldOpenInAppPopup(appOrigin, "https://provider.example.com/authorize", name)).toBe(
      false,
    );
  });

  it.each(["not a url", "http://provider.example.com", "about:blank", "file:///callback"])(
    "does not allow a session-specific MCP popup for %s",
    (url) => {
      expect(shouldOpenInAppPopup(appOrigin, url, mcpFrame)).toBe(false);
    },
  );

  it("rejects malformed URLs and non-HTTPS third-party targets", () => {
    expect(shouldOpenInAppPopup(appOrigin, "not a url", "rakazo-model-oauth")).toBe(false);
    expect(
      shouldOpenInAppPopup(appOrigin, "http://provider.example.com", "rakazo-model-oauth"),
    ).toBe(false);
  });
});

it("keeps SSO popups sandboxed in the parent session without a privileged preload", () => {
  expect(oauthPopupSessionPreferences("persist:test-server")).toEqual({
    partition: "persist:test-server",
    preload: "",
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
  });
  expect(oauthPopupSessionPreferences(null)).not.toHaveProperty("partition");
  expect(shouldOpenInAppPopup(appOrigin, "http://provider.example.com", "rakazo-sso-oauth")).toBe(
    false,
  );
});

it("allows only the named SSO blank popup before provider navigation", () => {
  expect(shouldOpenInAppPopup(appOrigin, "about:blank", "rakazo-sso-oauth")).toBe(true);
  for (const name of ["_blank", "rakazo-mcp-oauth", ""])
    expect(shouldOpenInAppPopup(appOrigin, "about:blank", name)).toBe(false);
  expect(shouldOpenInAppPopup(appOrigin, "about:blank#unsafe", "rakazo-sso-oauth")).toBe(false);
});
