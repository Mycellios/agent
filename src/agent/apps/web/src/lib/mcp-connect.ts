import { appPath } from "./app-path";
import { newClientId } from "./client-id";
import { MCP_OAUTH_CHANNEL } from "./mcp-oauth-channel";
import { rpc, type RpcClient } from "./rpc";

export { MCP_OAUTH_CHANNEL } from "./mcp-oauth-channel";

const MCP_OAUTH_TIMEOUT_MS = 2 * 60 * 1000;

export type McpOauthResult =
  | "connected"
  | "cancelled"
  | "already_connected"
  | "authorization_not_requested";

/** Run the browser OAuth popup flow for an MCP server: request an
 * authorization URL, open the popup, and wait until the callback page
 * broadcasts completion or the popup is closed without finishing.
 *
 * The BroadcastChannel (not window.opener) is the completion signal because
 * provider login pages with COOP sever the opener link. */
/** Where providers send the user back; a pre-registered client must allow it. */
export function mcpOAuthRedirectUri(): string {
  return `${window.location.origin}${appPath("/mcp/oauth/callback")}`;
}

/** `signal` lets the person give up while the sign-in window is open: the window closes and the result is "cancelled". */
export async function connectMcpOauth(serverId: string, client: RpcClient = rpc, signal?: AbortSignal): Promise<McpOauthResult> {
  if (signal?.aborted) return "cancelled";
  let started: Awaited<ReturnType<typeof client.mcp.oauth.begin>>;
  try {
    started = await client.mcp.oauth.begin(
      { serverId, redirectUri: mcpOAuthRedirectUri() },
      { signal },
    );
  } catch (error) {
    if (signal?.aborted) return "cancelled";
    throw error;
  }
  // The provider may finish despite cancellation. Never open a popup or redirect afterwards.
  if (signal?.aborted) return "cancelled";
  if (started.status !== "authorization_required") return started.status;
  const { sessionId } = started;
  // Each request has its own window. Closing one must not cancel another server's setup.
  const popup = window.open(
    started.authorizationUrl,
    `${MCP_OAUTH_CHANNEL}-${newClientId()}`,
    "popup,width=560,height=720",
  );
  if (!popup) {
    // Popup blocked: navigate this tab instead; the callback page returns to /app.
    window.location.assign(started.authorizationUrl);
    return "cancelled";
  }
  return await new Promise<McpOauthResult>((resolve) => {
    const channel = new BroadcastChannel(MCP_OAUTH_CHANNEL);
    let settled = false;
    let pollTimer = 0;
    let timeoutTimer = 0;
    const finish = (result: McpOauthResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      channel.close();
      resolve(result);
    };
    const onAbort = () => { popup.close(); finish("cancelled"); };
    signal?.addEventListener("abort", onAbort);
    pollTimer = window.setInterval(() => {
      if (!popup.closed) return;
      finish("cancelled");
    }, 500);
    timeoutTimer = window.setTimeout(() => {
      popup.close();
      finish("cancelled");
    }, MCP_OAUTH_TIMEOUT_MS);
    channel.onmessage = (event: MessageEvent) => {
      const message = event.data as { type?: unknown; sessionId?: unknown } | null;
      if (message?.type !== "mcp-oauth-complete" || !sessionId || message.sessionId !== sessionId)
        return;
      finish("connected");
    };
  });
}
