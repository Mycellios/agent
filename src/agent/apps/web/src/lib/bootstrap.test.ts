import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./rpc", () => {
  // Query keys walk the client's procedure paths; these tests never call through it.
  const client = (): unknown => new Proxy(() => undefined, { get: () => client() });
  return {
    rpc: { bootstrap: vi.fn() },
    selectedSpaceId: vi.fn(),
    createSpaceRpc: client,
    rpcForSpace: client,
  };
});
vi.mock("./performance", () => ({ markOnce: vi.fn() }));
vi.mock("./conversation-preload", () => ({ warmRememberedConversation: vi.fn() }));

import { rpc, selectedSpaceId } from "./rpc";
import { warmRememberedConversation } from "./conversation-preload";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("bootstrap upload configuration", () => {
  it.each([undefined, 2 * 1024 * 1024, 25 * 1024 * 1024])(
    "uses the server limit %s with an older-server fallback",
    async (maxUploadSizeBytes) => {
      vi.stubGlobal("window", { location: { pathname: "/sign-in" } });
      vi.mocked(rpc.bootstrap).mockResolvedValue({
        me: { ticketBoardEnabled: false, maxUploadSizeBytes },
      } as Awaited<ReturnType<typeof rpc.bootstrap>>);
      const { takeInitialBootstrap, getMaxUploadSizeBytes } = await import("./bootstrap");
      await takeInitialBootstrap();
      expect(getMaxUploadSizeBytes()).toBe(maxUploadSizeBytes ?? 10 * 1024 * 1024);
    },
  );
});

describe("desktop startup history", () => {
  it.each([["current-space", true], ["other-space", false]] as const)(
    "warms a remembered conversation only when the startup reply confirms the selected Space (%s)",
    async (spaceId, shouldWarm) => {
      vi.stubGlobal("window", { location: { pathname: "/app", search: "" }, mycelliosDesktop: {} });
      vi.mocked(selectedSpaceId).mockReturnValue("current-space");
      vi.mocked(warmRememberedConversation).mockClear();
      vi.mocked(rpc.bootstrap).mockResolvedValue({
        me: { userId: "owner", spaceId }, bots: [{ id: "current-bot" }],
      } as Awaited<ReturnType<typeof rpc.bootstrap>>);
      const { peekInitialBootstrap } = await import("./bootstrap");
      await peekInitialBootstrap();
      if (shouldWarm) {
        expect(warmRememberedConversation).toHaveBeenCalledExactlyOnceWith("owner", "current-space", "current-bot");
      } else {
        expect(warmRememberedConversation).not.toHaveBeenCalled();
      }
    },
  );
});

describe("speculative first load", () => {
  it("keeps the first-load speculative bootstrap for the shell to take once", async () => {
    vi.stubGlobal("window", { location: { pathname: "/app" } });
    const initial = { me: { ticketBoardEnabled: true } } as Awaited<
      ReturnType<typeof rpc.bootstrap>
    >;
    vi.mocked(rpc.bootstrap).mockReset().mockResolvedValue(initial);
    const { peekInitialBootstrap, takeInitialBootstrap, getTicketBoardEnabled } = await import(
      "./bootstrap"
    );
    await expect(peekInitialBootstrap()).resolves.toBe(initial);
    expect(getTicketBoardEnabled()).toBe(true);
    await expect(takeInitialBootstrap()).resolves.toBe(initial);
    expect(rpc.bootstrap).toHaveBeenCalledTimes(1);
  });
});
