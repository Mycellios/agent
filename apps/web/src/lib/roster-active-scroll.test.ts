import { describe, expect, it, vi } from "vitest";
import { revealActiveRosterRow } from "./roster-active-scroll";

describe("revealActiveRosterRow", () => {
  it("scrolls the selected roster row into the nearest visible position", () => {
    const scrollIntoView = vi.fn();
    const row = { scrollIntoView } as unknown as HTMLElement;
    const root = { querySelector: vi.fn(() => row) } as unknown as ParentNode;

    revealActiveRosterRow(root);

    expect(root.querySelector).toHaveBeenCalledWith('[data-roster-active="true"]');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("does nothing when no row is selected or rendered", () => {
    const root = { querySelector: vi.fn(() => null) } as unknown as ParentNode;

    expect(() => revealActiveRosterRow(root)).not.toThrow();
    expect(() => revealActiveRosterRow(null)).not.toThrow();
    expect(() => revealActiveRosterRow(undefined)).not.toThrow();
  });
});
