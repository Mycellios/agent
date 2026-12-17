// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { RpcClient } from "./rpc";
import { connectMcpOauth } from "./mcp-connect";

const client = { mcp: { oauth: { begin: vi.fn().mockResolvedValue({ status: "authorization_required", authorizationUrl: "https://provider.example/authorize" }) } } } as unknown as RpcClient;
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
