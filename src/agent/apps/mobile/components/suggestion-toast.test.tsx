// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { suggestionNotice, suggestionRead } from "../lib/suggestion-notice";
import { SuggestionToast } from "./suggestion-toast";

const { router, rpc, session } = vi.hoisted(() => ({
  router: { push: vi.fn() },
  rpc: vi.fn(async () => ({ id: "notice" })),
  session: { generation: 1 },
}));
vi.mock("../lib/api", () => ({
  rpc,
  captureApiRequestContext: async (spaceId: string) => ({ spaceId, apiBase: "local", sessionGeneration: 1 }),
  currentApiBase: () => "local",
  subscribeSessionRejected: () => () => {},
}));
vi.mock("../lib/session", () => ({ currentSessionGeneration: () => session.generation }));
vi.mock("../lib/live-notifications", () => ({ getLiveNotificationSettings: async () => ({ messages: true }) }));
vi.mock("../lib/native", () => ({ native: { page: "white" } }));
vi.mock("../lib/settings-sheet", () => ({ closeSettingsSheet: vi.fn() }));
vi.mock("../lib/i18n", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("expo-router", () => ({ useRouter: () => router }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: vi.fn() }) },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./settings-group", () => ({
  SettingsRow: ({ title, onPress }: { title: string; onPress: () => void }) =>
    <button onClick={onPress}>{title}</button>,
}));

it("claims the foreground suggestion in its Space and rejects stale session clicks", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = () => act(async () => suggestionNotice({ id: "notice", spaceId: "s" }));
  try {
    await act(async () => root.render(<SuggestionToast />));
    await show();
    expect(rpc).toHaveBeenCalledWith("preferences/followUpNotice", { action: "show", id: "notice" }, {
      requestContext: { spaceId: "s", apiBase: "local", sessionGeneration: 1 }, skipSpaceAuthRecovery: true,
    });
    await act(async () => suggestionRead("other"));
    expect(host.textContent).toBe("You have a private suggestion.");
    await act(async () => host.querySelector("button")!.click());
    expect(router.push).toHaveBeenCalledWith({ pathname: "/(settings)/proactivity", params: { spaceId: "s", followUps: "list" } });
    await show();
    session.generation++;
    await act(async () => host.querySelector("button")!.click());
    expect(router.push).toHaveBeenCalledOnce();
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});
