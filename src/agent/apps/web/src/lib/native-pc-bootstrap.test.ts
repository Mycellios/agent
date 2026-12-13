// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

const original = window.fetch;
afterEach(() => {
  window.fetch = original;
  delete (window as { mycelliosDesktop?: unknown }).mycelliosDesktop;
  window.history.replaceState(null, "", "/");
  vi.resetModules();
});

it("asks for this PC before the first send even when the page started outside /app", async () => {
  window.history.replaceState(null, "", "/");
  const requestAccess = vi.fn(async () => true);
  (window as { mycelliosDesktop?: unknown }).mycelliosDesktop = {
    computer: {
      requestAccess,
      connect: vi.fn(async () => ({ here: true })),
      connected: vi.fn(async () => true),
      projectAvailable: vi.fn(async () => true),
    },
  };
  const sent = vi.fn(async () => new Response("{}"));
  window.fetch = sent as typeof window.fetch;
  await import("./native-pc-bootstrap");
  expect(window.fetch).not.toBe(sent);
  await window.fetch(`${window.location.origin}/rpc/threads/send`, {
    method: "POST",
    body: JSON.stringify({ json: { botId: "mico-1" } }),
  }).catch(() => undefined); // The stub server has no workspace answer; consent came first.
  expect(requestAccess).toHaveBeenCalledOnce();
});
