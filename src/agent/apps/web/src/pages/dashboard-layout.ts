import type { DashboardEntry } from "@mycellios/contracts";
export const sizes = ["1x1", "2x1", "1x2", "2x2", "2x3", "4x2", "2x4", "4x3", "4x4"];
export type Layout = {
  order: string[];
  sizes: Record<string, string>;
  tabs: string[];
  closed: string[];
};
export function readLayout(key: string): Layout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    const ids = (v: unknown) =>
      Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
    return {
      order: ids(value.order),
      sizes: value.sizes && typeof value.sizes === "object" ? value.sizes : {},
      tabs: ids(value.tabs),
      closed: ids(value.closed),
    };
  } catch {
    return { order: [], sizes: {}, tabs: [], closed: [] };
  }
}
export function sizesFor(item: DashboardEntry) {
  const c = item.content;
  if (c.kind !== "chart") return sizes;
  return sizes.filter((size) => {
    const w = Number(size[0]);
    const h = Number(size[2]);
    if (c.style === "gantt") return h >= 4;
    if (c.style === "radar") return h >= 3;
    if (c.style === "heatmap") return h >= 3 || size === "1x2";
    if (c.style === "pie" || c.style === "funnel") return w >= 2 && h >= 2;
    return h >= 2;
  });
}
export function sizeFor(item: DashboardEntry, layout: Layout) {
  const saved = layout.sizes[item.familyId];
  const legacy: Record<string, string> = {
    normal: "1x1",
    wide: "2x1",
    tall: "1x2",
    large: "2x2",
  };
  const allowed = sizesFor(item);
  const size = saved && Object.hasOwn(legacy, saved) ? legacy[saved] : saved;
  if (size && allowed.includes(size)) return size;
  const c = item.content;
  if (c.kind === "chart")
    return c.style === "gantt"
      ? "2x4"
      : c.style === "radar" || c.style === "heatmap"
        ? "2x3"
        : "2x2";
  return c.kind === "group" || c.kind === "note" ? "2x1" : "1x1";
}
export function nearestSize(size: string, dx: number, dy: number, allowed = sizes) {
  const w = Number(size[0]) + dx,
    h = Number(size[2]) + dy;
  const distance = (s: string) => Math.abs(Number(s[0]) - w) + Math.abs(Number(s[2]) - h);
  return [...allowed].sort(
    (a, b) =>
      distance(a) - distance(b) ||
      (dx
        ? Math.sign(dx) * (Number(b[0]) - Number(a[0]))
        : Math.sign(dy) * (Number(b[2]) - Number(a[2]))),
  )[0]!;
}
