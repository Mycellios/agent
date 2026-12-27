import type { DashboardEntry } from "@mycellios/contracts";
import { expect, it } from "vitest";
import { composeLayout, nearestSize, sizeFor, sizes, sizesFor } from "./dashboard-layout";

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

it("composes the reading order and preserves explicit sizes and order", () => {
  const items = ["number", "chart", "chart", "number", "note"].map((kind, i) => ({
    familyId: String(i),
    content: { kind, style: i === 2 ? "area" : "bars", body: "a".repeat(141) },
  })) as unknown as DashboardEntry[];
  const layout = { order: [], sizes: {}, closed: [], tabs: [] };
  const desktop = composeLayout(items, layout, 720);
  expect(desktop.map((p) => p.item.familyId)).toEqual(["2", "0", "3", "1", "4"]);
  expect(desktop.map((p) => p.size)).toEqual(["2x3", "1x1", "1x1", "2x2", "2x2"]);
  expect(composeLayout(items, layout, 390)[0]?.size).toBe("2x2");
  expect(composeLayout(items, layout, 339).every((p) => p.width === 1)).toBe(true);
  const manual = composeLayout(
    items,
    { ...layout, order: ["0", "1", "2"], sizes: { "1": "4x3" } },
    820,
  );
  expect(manual[0]?.item.familyId).toBe("0");
  expect(manual[1]?.size).toBe("4x3");
});
