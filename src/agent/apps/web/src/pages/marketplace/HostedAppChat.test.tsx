// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { HostedAppChat } from "./HostedAppChat";

const failure = "Insufficient credits. Add credits in Billing or connect your own API key.";
vi.mock("../../lib/rpc", () => ({
  rpc: {},
  createSpaceRpc: () => ({
    threads: {
      get: async () => ({
        messages: [],
        olderCursor: null,
        run: { id: "run", status: "failed", error: failure },
      }),
    },
  }),
}));
vi.mock("@mycellios/core", async (original) => ({
  ...(await original<typeof import("@mycellios/core")>()),
  runThreadSubscription: async ({ loadInitial }: { loadInitial: () => Promise<void> }) => loadInitial(),
}));
vi.mock("../tasks/TaskComposer", () => ({ TaskComposer: () => null }));
vi.mock("../../components/AskCard", () => ({ AskCard: () => null }));
vi.mock("./TeamPresence", () => ({ teamBuildRequest: () => "" }));
vi.mock("./hosted-web-files", () => ({ issue: String }));
vi.mock("@mycellios/chat-ui/web", () => ({ ChatMarkdown: () => null }));

it.each([true, false])("renders stored web editor failures with store mode %s", async (store) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__mycelliosStore", store);
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <HostedAppChat
          agent={{ botId: "bot", threadId: "thread", name: "Mico", color: null }}
          spaceId={null}
          scope="test"
          blocked={false}
          onWorking={() => {}}
          onShowBot={() => {}}
        />,
      );
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      store ? "Insufficient credits. Connect your own API key." : failure,
    );
  } finally {
    await act(async () => root.unmount());
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  }
});
