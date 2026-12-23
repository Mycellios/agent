// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SuggestionToasts } from "./suggestion-toasts";
const { info, dismiss, claim, space } = vi.hoisted(() => {
  const claim = vi.fn(async () => ({ id: "notice" }));
  return {
    info: vi.fn(),
    dismiss: vi.fn(),
    claim,
    space: vi.fn((_id: string) => ({ preferences: { followUpNotice: claim } })),
  };
});
vi.mock("@mycellios/ui-web", () => ({ toast: { info, dismiss } }));
vi.mock("../../lib/rpc", () => ({ rpcForSpace: space }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings[0] }),
}));
it("only claims in a focused, unmuted tab and opens the unread Space without content", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const root = createRoot(document.createElement("div"));
  const open = vi.fn();
  const focus = () =>
    act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
  try {
    await act(async () =>
      root.render(
        <SuggestionToasts
          userId="user"
          open={open}
          bots={[
            { spaceId: "s", unread: true },
            { spaceId: "x", unread: false },
          ]}
        />,
      ),
    );
    expect(claim).not.toHaveBeenCalled();
    focused.mockReturnValue(true);
    localStorage.setItem(
      "mycellios:notifications:v1:user",
      JSON.stringify({ attentionOnly: true }),
    );
    await focus();
    expect(claim).not.toHaveBeenCalled();
    localStorage.removeItem("mycellios:notifications:v1:user");
    await focus();
    await focus();
    expect(space).toHaveBeenCalledWith("s");
    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0]![0]).toBe("You have a private suggestion.");
    info.mock.calls[0]![1].action.onClick();
    expect(open).toHaveBeenCalledWith("s");
    window.dispatchEvent(
      new CustomEvent("mycellios:follow-up-read", { detail: "notice" }),
    );
    expect(dismiss).toHaveBeenCalledWith("notice");
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    localStorage.removeItem("mycellios:notifications:v1:user");
  }
});

it.each(["visible", "hidden"] as const)("claims once for an unfocused %s Desktop, even with a stale hidden roster", async (visibility) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
  const show = vi.fn(async () => {});
  vi.stubGlobal("mycelliosDesktop", { notifications: { show, status: async () => ({ supported: true }) } });
  vi.stubGlobal("Notification", { permission: "denied" });
  const root = createRoot(document.createElement("div"));
  const key = "mycellios:notifications:v1:user";
  const check = () => act(async () => { window.dispatchEvent(new Event("focus")); });
  try {
    await act(async () => root.render(<SuggestionToasts userId="user" open={vi.fn()}
      bots={[{ spaceId: "s", unread: visibility === "visible" }, { spaceId: "s", unread: false }]} />));
    expect(claim).not.toHaveBeenCalled();
    vi.stubGlobal("Notification", { permission: "granted" });
    for (const prefs of [{ attentionOnly: true }, { mutedUntil: Date.now() + 60000 }, { enabled: false }]) {
      localStorage.setItem(key, JSON.stringify(prefs));
      await check();
      expect(claim).not.toHaveBeenCalled();
    }
    localStorage.setItem(key, JSON.stringify({ sound: false }));
    await check();
    expect(show).toHaveBeenCalledWith({
      title: "Mycellios", body: "You have a private suggestion.", silent: true,
      tag: "mycellios:user:suggestion:notice",
      url: expect.stringMatching(/\/app\?noticeSpace=s&settings=proactivity&space=s&followUps=list$/),
    });
    visible.mockReturnValue("visible");
    focused.mockReturnValue(true);
    await check();
    expect(show).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    visible.mockRestore();
    vi.unstubAllGlobals();
    localStorage.removeItem(key);
  }
});
