// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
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
  authorize: vi.fn(async () => ({ ok: true })),
  oauth: vi.fn(async () => ({
    sessionId: "session-one",
    status: "authorization_required",
    authorizationUrl: "https://auth.example.invalid",
  })),
  approve: vi.fn(async () => ({ ok: true })),
  dismiss: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../lib/rpc", () => ({
  rpc: {
    connections: { begin: calls.begin, complete: calls.complete },
    onboarding: { appConnected: calls.mark },
    mcp: {
      oauth: { begin: calls.oauth, complete: calls.authorize },
      assignments: { approve: calls.approve, dismiss: calls.dismiss },
    },
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + (index ? values[index - 1] : "") + part, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { McpOAuthCallbackPage } from "../McpOAuthCallback";
import { AppConnectCard, McpApprovalCard } from "./message-cards";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function approval(threadId: string, needsOAuth = true, serverId = "demo") {
  return (
    <McpApprovalCard
      botId="bot"
      threadId={threadId}
      block={{
        kind: "mcp_approval",
        name: "Agenda",
        serverId,
        transport: "streamable_http",
        endpoint: "https://agenda.example.invalid",
        status: "pending",
        needsOAuth,
      }}
    />
  );
}

it("assigns only the server whose OAuth window completed, even with two open cards", async () => {
  const open = vi
    .spyOn(window, "open")
    .mockImplementation(() => ({ closed: false, close: vi.fn() }) as unknown as Window);
  const closed = vi.spyOn(window, "close").mockImplementation(() => {});
  const initialName = window.name;
  const host = document.createElement("div");
  const cards = createRoot(host);
  const callback = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      cards.render(
        <>
          {approval("left", true, "agenda")}
          {approval("right", true, "documents")}
        </>,
      ),
    );
    for (const [index, sessionId] of ["session-one", "session-two"].entries()) {
      calls.oauth.mockResolvedValueOnce({
        sessionId,
        status: "authorization_required",
        authorizationUrl: "https://provider.example.test/authorize",
      });
      const button = host
        .querySelectorAll('[data-testid="mcp-approval-card"]')
        [index]!.querySelector("button")!;
      await act(async () => button.click());
    }
    expect(open).toHaveBeenCalledTimes(2);
    expect(calls.approve).not.toHaveBeenCalled();
    window.name = open.mock.calls[1]![1]!;
    await act(async () =>
      callback.render(
        <MemoryRouter initialEntries={["/mcp/oauth/callback?state=session-two&code=example"]}>
          <McpOAuthCallbackPage />
        </MemoryRouter>,
      ),
    );
    expect(calls.authorize).toHaveBeenCalledWith({
      sessionId: "session-two",
      code: "example",
      state: "session-two",
    });
    await act(async () => {
      await vi.waitFor(() => expect(calls.approve).toHaveBeenCalled());
    });
    expect(calls.approve).toHaveBeenCalledOnce();
    expect(calls.approve).toHaveBeenCalledWith(
      { botId: "bot", threadId: "right", serverId: "documents" },
      expect.anything(),
    );
    expect(open.mock.calls[0]![1]).not.toBe(window.name);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    window.name = initialName;
    await act(async () => {
      cards.unmount();
      callback.unmount();
    });
  }
});

it("cancels a pending OAuth approval when the authorized thread changes", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  let finish!: () => void;
  calls.oauth.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            sessionId: "session-one",
            status: "authorization_required",
            authorizationUrl: "https://auth.example.invalid",
          });
      }),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(approval("first")));
    await act(async () => {
      host.querySelector("button")!.click();
      host.querySelectorAll("button")[1]!.click();
    });
    expect(calls.oauth).toHaveBeenCalledOnce();
    expect(calls.dismiss).not.toHaveBeenCalled();
    await act(async () => root.render(approval("second")));
    await act(async () => finish());
    expect(opened).not.toHaveBeenCalled();
    expect(calls.approve).not.toHaveBeenCalled();
    expect(host.querySelector("button")?.textContent).toBe("Authorize");
  } finally {
    await act(async () => root.unmount());
  }
});

it("does not grant access when a card needs OAuth and the server skips sign-in", async () => {
  calls.oauth.mockResolvedValueOnce({
    sessionId: "",
    status: "authorization_not_requested",
    authorizationUrl: "",
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(approval("first")));
    await act(async () => host.querySelector("button")!.click());
    expect(calls.approve).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("did not request");
    expect(host.querySelector("button")?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("sends one explicit decision per server, even with two immediate clicks", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(approval("first", false)));
    expect(calls.approve).not.toHaveBeenCalled();
    await act(async () => {
      host.querySelector("button")!.click();
      host.querySelector("button")!.click();
    });
    expect(calls.approve).toHaveBeenCalledOnce();
    expect(calls.approve).toHaveBeenCalledWith(
      { botId: "bot", threadId: "first", serverId: "demo" },
      { signal: expect.any(AbortSignal) },
    );
    expect(host.querySelector("button")).toBeNull();
    await act(async () => root.render(approval("second")));
    await act(async () => host.querySelectorAll("button")[1]!.click());
    expect(calls.dismiss).toHaveBeenCalledOnce();
    expect(calls.oauth).not.toHaveBeenCalled();
    expect(calls.approve).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("Dismissed");
  } finally {
    await act(async () => root.unmount());
  }
});

it("drops a late sign-in link when the card changes chats during authorization", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  let finish!: () => void;
  calls.begin.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ connectionId: "old", authorizationUrl: "https://auth.example.invalid" });
      }),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (threadId: string) =>
    root.render(
      <AppConnectCard
        botId="bot"
        threadId={threadId}
        block={{
          kind: "app_connect",
          connectorId: "demo",
          provider: "demo",
          name: "Calendar",
          description: "",
          logo: null,
          status: "pending",
        }}
      />,
    );
  try {
    await act(async () => render("first"));
    await act(async () => {
      host.querySelector("button")!.click();
      host.querySelector("button")!.click();
    });
    expect(calls.begin).toHaveBeenCalledOnce();
    await act(async () => render("second"));
    await act(async () => finish());
    expect(opened).not.toHaveBeenCalled();
    expect(calls.complete).not.toHaveBeenCalled();
    expect(calls.mark).not.toHaveBeenCalled();
    expect(host.querySelector("button")?.textContent).toBe("Authorize");
  } finally {
    await act(async () => root.unmount());
  }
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
