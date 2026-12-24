import { expect, it } from "vitest";
import { colonyPage, memoryScene } from "./memory-map";
const groups = ["general", "a", "b", "c", "d", "e", "f", "g"].map((key) => ({
  key,
  name: key,
  color: "black",
  root: key,
  count: 1,
}));
const nodes = groups.map(({ key }) => ({
  id: key,
  label: key,
  group: key,
  ghost: false,
  essential: false,
  degree: 0,
}));
it("places the bootstrap notes on real hubs and creates no wiki links", () => {
  for (const width of [350, 1200]) {
    const scene = memoryScene(width, 560, groups, nodes, []);
    expect(scene.hubs.size).toBe(8);
    expect(scene.positions.get("general")).toEqual(scene.center);
    expect(scene.spores).toHaveLength(0);
    expect(scene.links).toHaveLength(0);
    for (const [key, a] of scene.hubs)
      for (const [other, b] of scene.hubs)
        if (key !== other) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(scene.size);
  }
});
it("bounds large colonies while retaining selected notes, search results and missing targets", () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ ...nodes[0]!, id: String(i) }));
  const scene = memoryScene(
    1000,
    720,
    groups,
    [...nodes, ...many, { ...nodes[0]!, id: "missing", ghost: true, group: "ghost" }],
    [{ source: "4999", target: "missing" }],
    "4999",
    new Set(["4998"]),
  );
  expect(scene.limited).toBe(true);
  expect(scene.spores.length).toBeLessThan(50);
  expect(scene.positions.has("4998")).toBe(true);
  expect(scene.links).toHaveLength(1);
});

it("keeps 85 long names and 211 notes reachable across eleven pages", () => {
  const owners = Array.from({ length: 86 }, (_, i) => ({
    ...groups[0]!,
    key: i ? "bot-" + i : "general",
    name: "M".repeat(45),
    root: "n" + i,
  }));
  const docs = Array.from({ length: 211 }, (_, i) => ({
    ...nodes[0]!,
    id: "n" + i,
    group: owners[i % 86]!.key,
  }));
  const seen = new Set<string>();
  for (let i = 0; i < 11; i++) {
    const page = colonyPage(owners, docs, [], i, null);
    expect(page.pages).toBe(11);
    expect(page.groups.length).toBeLessThanOrEqual(9);
    expect(page.groups[0]?.key).toBe("general");
    const scene = memoryScene(1240, 680, page.groups, page.nodes, page.edges);
    expect(scene.size).toBeGreaterThan(70);
    for (const id of scene.positions.keys()) seen.add(id);
  }
  expect(seen.size).toBe(211);
  expect(colonyPage(owners, docs, [], 0, "n171").page).toBe(10);
});
