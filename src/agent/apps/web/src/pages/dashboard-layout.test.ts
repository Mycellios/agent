import { it, expect } from "vitest";
import type { DashboardEntry } from "@mycellios/contracts";
import { nearestSize, sizes, sizesFor, sizeFor } from "./dashboard-layout";

it("resizes in either direction across supported grid sizes", () => {
  expect(nearestSize("4x4", -1, 0)).toBe("2x4");
  expect(nearestSize("2x2", 1, 0)).toBe("4x2");
  expect(nearestSize("1x1", 0, 1)).toBe("1x2");
  for (const size of sizes) expect(nearestSize(size, 0, 0)).toBe(size);
});

it("honors chart minima on saved layouts and resizing", () => {
  for (const [style, minimum] of [
    ["radar", "2x3"],
    ["gantt", "2x4"],
    ["pie", "2x2"],
    ["heatmap", "2x3"],
  ]) {
    const item = { familyId: "a", content: { kind: "chart", style } } as DashboardEntry;
    const allowed = sizesFor(item);
    expect(sizeFor(item, { order: [], sizes: { a: "normal" }, tabs: [], closed: [] })).toBe(
      minimum,
    );
    expect(allowed).not.toContain("1x1");
    expect(allowed).toContain(nearestSize("2x2", -1, -1, allowed));
  }
});
