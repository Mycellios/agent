// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AdeTools } from "./ade-tools";
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
it("keeps tools accessible without a project and scopes the layout to the conversation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host);
  const browser = vi.fn();
  const render = (scope: string) =>
    act(async () =>
      root.render(
        <AdeTools key={scope} scope={scope} rpc={{} as never} botId="mico" browser={browser} created={vi.fn()} />,
      ),
    );
  try {
    await render("owner/thread");
    expect(host.textContent).toContain("Mycellios Desktop");
    expect(host.querySelector("select")?.disabled).toBe(true);
    const click = (name: string) =>
      act(async () => host.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!.click());
    await click("Changes");
    expect(host.textContent).toContain("Branch, changes and commits");
    await click("Terminal");
    expect(host.querySelector('[aria-label="Terminal"]')?.getAttribute("aria-expanded")).toBe("true");
    await click("Browser");
    expect(browser).toHaveBeenCalledOnce();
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
