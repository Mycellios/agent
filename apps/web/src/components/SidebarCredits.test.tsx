// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SidebarCredits } from "./SidebarCredits";

const mock = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }) }));
vi.mock("./MycelliosCredits", () => ({ MycelliosCredits: () => <span>Credits 0.33</span> }));
vi.mock("./SidebarContribution", () => ({
  SidebarContribution: () => <button type="button" onClick={mock.start}>Earn credits</button>,
}));

it("starts folded, keeps the balance visible, and opens without starting contribution", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<SidebarCredits ownerId="owner" />));
    const disclosure = host.querySelector<HTMLButtonElement>('[aria-label="Contribution controls"]')!;
    const content = document.getElementById(disclosure.getAttribute("aria-controls")!)!;
    expect(host.textContent).toContain("Credits 0.33");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(content.getAttribute("aria-hidden")).toBe("true");
    const contribution = content.firstElementChild;

    await act(async () => disclosure.click());
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(content.getAttribute("aria-hidden")).toBe("false");
    expect(mock.start).not.toHaveBeenCalled();

    await act(async () => disclosure.click());
    expect(content.getAttribute("aria-hidden")).toBe("true");
    expect(content.firstElementChild).toBe(contribution);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
