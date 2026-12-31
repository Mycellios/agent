const MCP_OAUTH_NAME = "rakazo-mcp-oauth";
const OAUTH_POPUP_NAMES = new Set([
  "rakazo-app-connect",
  MCP_OAUTH_NAME,
  "rakazo-sso-oauth",
  "rakazo-model-oauth",
  "rakazo-plugin-connect",
]);

// The web client adds one lowercase UUID v4 (newClientId) per MCP sign-in.
const MCP_OAUTH_SESSION = /^-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function shouldOpenInAppPopup(
  appOrigin: string | null,
  childUrl: string,
  frameName: string,
) {
  let target: URL;
  try {
    target = new URL(childUrl);
  } catch {
    return false;
  }

  if (childUrl === "about:blank" && frameName === "rakazo-sso-oauth") return true;

  const isHttp = target.protocol === "http:" || target.protocol === "https:";
  if (appOrigin !== null && target.origin === appOrigin) return isHttp;
  return (
    target.protocol === "https:" &&
    (OAUTH_POPUP_NAMES.has(frameName) ||
      (frameName.startsWith(MCP_OAUTH_NAME) &&
        MCP_OAUTH_SESSION.test(frameName.slice(MCP_OAUTH_NAME.length))))
  );
}

/** Keep auth cookies in the parent app's server-specific session. */
export function oauthPopupSessionPreferences(partition: string | null) {
  return {
    preload: "",
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    ...(partition === null ? {} : { partition }),
  };
}
