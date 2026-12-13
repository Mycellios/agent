import { expect, it } from "vitest";
import { withLiveTurnNarration } from "./pi-runtime.js";

it("adds the opening-line rule once, whatever the case of the host's own sentence", () => {
  const once = withLiveTurnNarration("Answer the person.");
  expect(once).toContain("Before the first tool call, write one short sentence");
  expect(once).toContain("roughly how long it will take");
  expect(withLiveTurnNarration(once)).toBe(once);
  const host = "Before your first tool call, say in one line what you will check.";
  expect(withLiveTurnNarration(host)).toBe(host);
});
