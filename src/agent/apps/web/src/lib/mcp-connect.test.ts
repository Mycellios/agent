// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { RpcClient } from "./rpc";
import { connectMcpOauth, MCP_OAUTH_CHANNEL } from "./mcp-connect";

const client = { mcp: { oauth: { begin: vi.fn().mockResolvedValue({ status: "authorization_required", sessionId: "session", authorizationUrl: "https://provider.example/authorize" }) } } } as unknown as RpcClient;
afterEach(() => vi.restoreAllMocks());

it("closes the sign-in window and reports cancelled when the person aborts", async () => {
  const popup = { closed: false, close: vi.fn(() => { popup.closed = true; }) };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const controller = new AbortController();
  const result = connectMcpOauth("server", client, controller.signal);
  await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
  controller.abort();
  expect(await result).toBe("cancelled");
  expect(popup.close).toHaveBeenCalled();
});

it("does not open a window when the signal is already aborted", async () => {
  const open = vi.spyOn(window, "open");
  const controller = new AbortController();
  controller.abort();
  expect(await connectMcpOauth("server", client, controller.signal)).toBe("cancelled");
  expect(open).not.toHaveBeenCalled();
});

it("does not launch sign-in when the person cancels while the provider is responding", async () => {
  const open = vi.spyOn(window, "open").mockImplementation(() => {
    throw new Error("Unexpected sign-in window");
  });
  const controller = new AbortController();
  const result = connectMcpOauth("server", client, controller.signal);
  controller.abort();
  expect(await result).toBe("cancelled");
  expect(open).not.toHaveBeenCalled();
});

it("does not continue setup on a late already-connected result after cancellation", async () => {
  vi.mocked(client.mcp.oauth.begin).mockResolvedValueOnce({ status: "already_connected" });
  const controller = new AbortController();
  const result = connectMcpOauth("server", client, controller.signal);
  controller.abort();
  expect(await result).toBe("cancelled");
});

it("treats a provider request interrupted by an abort as a cancellation", async () => {
  const controller = new AbortController();
  vi.mocked(client.mcp.oauth.begin).mockRejectedValueOnce(
    new DOMException("Stopped", "AbortError"),
  );
  const result = connectMcpOauth("server", client, controller.signal);
  controller.abort();
  await expect(result).resolves.toBe("cancelled");
});

it("ignores unscoped callback messages and keeps cancellation available", async () => {
  const popup = { closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const controller = new AbortController();
  const pending = connectMcpOauth("server", client, controller.signal);
  await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
  const sender = new BroadcastChannel(MCP_OAUTH_CHANNEL);
  const observer = new BroadcastChannel(MCP_OAUTH_CHANNEL);
  try {
    const received = new Promise<void>((resolve) => { observer.onmessage = () => resolve(); });
    sender.postMessage({ type: "mcp-oauth-complete" });
    await received;
    controller.abort();
    await expect(pending).resolves.toBe("cancelled");
    expect(popup.close).toHaveBeenCalledOnce();
  } finally {
    sender.close();
    observer.close();
    controller.abort();
  }
});

it("keeps a provider error visible if the person did not cancel", async () => {
  vi.mocked(client.mcp.oauth.begin).mockRejectedValueOnce(new Error("Provider unavailable"));
  await expect(connectMcpOauth("server", client)).rejects.toThrow("Provider unavailable");
});
