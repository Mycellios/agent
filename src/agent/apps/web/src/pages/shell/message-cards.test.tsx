// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  begin: vi.fn(
    async (): Promise<{ connectionId: string; authorizationUrl: string | null }> => ({
      connectionId: "connection",
      authorizationUrl: null,
    }),
  ),
  complete: vi.fn(async () => ({ status: "connected" })),
  mark: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../lib/rpc", () => ({
  rpc: {
    connections: { begin: calls.begin, complete: calls.complete },
    onboarding: { appConnected: calls.mark },
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + (index ? values[index - 1] : "") + part, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { AppConnectCard } from "./message-cards";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("authorizes a card in a normal chat and marks its thread connected", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <AppConnectCard
          botId="bot"
          threadId="normal-chat"
          block={{
            kind: "app_connect",
            connectorId: "fake",
            provider: "gmail",
            name: "Gmail",
            description: "",
            logo: null,
            status: "pending",
          }}
        />,
      ),
    );
    expect(host.querySelector("button")?.textContent).toBe("Authorize");
    await act(async () => host.querySelector("button")?.click());
    expect(calls.mark).toHaveBeenCalledWith({
      botId: "bot",
      threadId: "normal-chat",
      connectorId: "fake",
      provider: "gmail",
    });
    expect(host.textContent).toContain("Connected");
    expect(host.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("finishes browser authorization through the server when Desktop returns no popup", async () => {
  const authorizationUrl = "https://connect.composio.dev/link/fixture-not-a-real-connection";
  calls.begin.mockResolvedValueOnce({ connectionId: "external-connection", authorizationUrl });
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <AppConnectCard
          botId="bot"
          threadId="normal-chat"
          block={{
            kind: "app_connect",
            connectorId: "composio",
            provider: "twitter",
            name: "X",
            description: "",
            logo: null,
            status: "pending",
          }}
        />,
      ),
    );
    await act(async () => host.querySelector("button")?.click());
    expect(opened).toHaveBeenCalledWith(authorizationUrl, "_blank", "noopener,noreferrer");
    expect(calls.complete).toHaveBeenCalledWith(
      { connectionId: "external-connection" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(calls.mark).toHaveBeenCalledWith({
      botId: "bot",
      threadId: "normal-chat",
      connectorId: "composio",
      provider: "twitter",
    });
    expect(host.textContent).toContain("Connected");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("renders the sign-in-first Composio card instead of the provider authorize button", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <AppConnectCard
          botId="bot"
          threadId="chat"
          block={{
            kind: "app_connect",
            connectorId: "composio-connect",
            provider: "composio-connect",
            name: "Composio",
            description: "",
            logo: null,
            status: "pending",
            forApp: { name: "Discord", logo: null },
          }}
        />,
      ),
    );
    // The card loads on demand; wait for its chunk.
    for (let i = 0; i < 100 && !host.querySelector('[data-testid="composio-connect-card"]'); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(host.querySelector('[data-testid="composio-connect-card"]')).not.toBeNull();
    expect(host.textContent).toContain("Discord");
    expect(host.textContent).not.toContain("Authorize");
    expect(calls.begin).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
