// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useNewChatHotkey } from "./sidebar-header";

// The header's copy is not under test.
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function Probe({ ready, onNewChat }: { ready: boolean; onNewChat: () => void }) {
  useNewChatHotkey(ready, onNewChat);
  return null;
}

it("starts one chat per Cmd/Ctrl-N, keeping a press made before the first data arrives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onNewChat = vi.fn();
  const press = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { key: "n", ctrlKey: true, cancelable: true, ...init });
  try {
    await act(async () => root.render(<Probe ready={false} onNewChat={onNewChat} />));
    const early = press({});
    await act(async () => window.dispatchEvent(early));
    expect(early.defaultPrevented).toBe(true);
    expect(onNewChat).not.toHaveBeenCalled();
    await act(async () => root.render(<Probe ready onNewChat={onNewChat} />));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(press({ shiftKey: true })));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(press({ ctrlKey: false, metaKey: true })));
    expect(onNewChat).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});
