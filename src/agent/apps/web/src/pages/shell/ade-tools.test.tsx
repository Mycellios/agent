// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AdeTools, adeWidths } from "./ade-tools";
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
it("keeps tools accessible without a project and scopes the layout to the conversation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host);
  const browser = vi.fn(), onClose = vi.fn();
  const render = (scope: string) =>
    act(async () =>
      root.render(
        <AdeTools
          onClose={onClose}
          key={scope}
          scope={scope}
          rpc={{} as never}
          botId="mico"
          browser={browser}
          created={vi.fn()}
        />,
      ),
    );
  try {
    await render("owner/thread");
    expect(host.textContent).toContain("Mycellios Desktop");
    expect(host.querySelector("select")).toBeNull();
    const click = (name: string) =>
      act(async () => host.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!.click());
    await click("Changes");
    expect(host.textContent).toContain("Branch, changes and commits");
    await click("Terminal");
    expect(host.querySelector('[aria-label="Terminal"]')?.getAttribute("aria-expanded")).toBe("true");
    await click("Browser");
    expect(browser).toHaveBeenCalledOnce();
    await act(() => {
      host.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
    await click("Close");
    expect(onClose).toHaveBeenCalledTimes(2);
    await render("other/thread");
    expect(host.textContent).toContain("Project files");
    await render("owner/thread");
    expect(host.textContent).toContain("Branch, changes and commits");
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("reserves 320px each for chat and browser before resizing tools", () => {
  expect(adeWidths(959, 410, false, true).tabs).toBe(true);
  expect(adeWidths(960, 410, false, true)).toMatchObject({
    tabs: false,
    width: 320,
  });
  expect(adeWidths(1200, 800, false, true).width).toBe(560);
  expect(adeWidths(800, 700, false, false).width).toBe(480);
  expect(adeWidths(630, 410, false, false).overlay).toBe(true);
});

it("reattaches the native terminal only in its own conversation and stops explicitly", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ade = vi.fn(async ({ taskThreadId, action }) => {
    if (action.kind === "resume" && taskThreadId === "one") return { session: "first" };
    if (action.kind === "poll") return { text: "private output", revision: 1 };
    return {};
  });
  vi.stubGlobal("mycelliosDesktop", {
    computer: { ade, chooseProject: vi.fn() },
  });
  const host = document.createElement("div"),
    root = createRoot(host);
  const render = (id: string) =>
    act(async () =>
      root.render(
        <AdeTools
          onClose={vi.fn()}
          key={id}
          scope={id}
          botId="mico"
          project="repo"
          thread={id}
          rpc={{} as never}
          browser={vi.fn()}
          created={vi.fn()}
        />,
      ),
    );
  const click = (name: string) =>
    act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === name)!
        .click(),
    );
  try {
    await render("one");
    await click("Terminal");
    expect(host.textContent).toContain("private output");
    await render("two");
    await click("Terminal");
    expect(host.textContent).not.toContain("private output");
    expect(ade.mock.calls.some(([r]) => r.action.kind === "stop")).toBe(false);
    await render("one");
    expect(host.textContent).toContain("private output");
    await click("Stop");
    expect(ade).toHaveBeenCalledWith({
      botId: "mico",
      taskThreadId: "one",
      action: { kind: "stop", session: "first" },
    });
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("shows a bounded preview and clears explicit additions on refresh", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ade = vi.fn(async ({ action }) =>
    action.kind === "list" ? { entries: [] } : action.kind === "read" ? { text: "selected text" } :
      { newFiles: ["new file"], unavailableFiles: ["shortcut"], truncated: true, version: "v1" },
  );
  vi.stubGlobal("mycelliosDesktop", {
    computer: { ade, requestAccess: async () => true, prepareTask: vi.fn() },
  });
  const host = document.createElement("div"),
    root = createRoot(host);
  const click = (name: string) =>
    act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === name)!
        .click(),
    );
  try {
    await act(async () =>
      root.render(
        <AdeTools
          onClose={vi.fn()}
          scope="fixture"
          botId="mico"
          project="repo"
          thread="thread"
          rpc={{} as never}
          browser={vi.fn()}
          created={vi.fn()}
        />,
      ),
    );
    await click("Changes");
    await click("Open worktree");
    expect(host.textContent).toContain("Only the first 1 MiB");
    expect(host.textContent).toContain("shortcut");
    expect(host.querySelector('[aria-label="shortcut"]')).toBeNull();
    expect(host.textContent).not.toContain("selected text");
    const box = () => host.querySelector<HTMLButtonElement>('[aria-label="new file"]')!;
    expect(box().getAttribute("aria-checked")).toBe("false");
    await act(async () => box().click());
    expect(host.textContent).toContain("selected text");
    expect(host.textContent).toContain("Commit tracked changes and selected files");
    await click("Refresh changes");
    expect(host.textContent).not.toContain("selected text");
    expect(box().getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
