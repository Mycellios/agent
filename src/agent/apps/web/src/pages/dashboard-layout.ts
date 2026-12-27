import type { DashboardEntry } from "@mycellios/contracts";
export const sizes = ["1x1", "2x1", "1x2", "2x2", "2x3", "4x2", "2x4", "4x3", "4x4"];
export type Layout = {
  main?: string|null;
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
      main: typeof value.main==="string"?value.main:null,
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

export function composeLayout(entries: DashboardEntry[], layout: Layout, available: number) {
  const columns = available >= 720 ? 4 : available >= 340 ? 2 : 1;
  const order = [...new Set([...layout.order, ...entries.map((item) => item.familyId)])];
  const items = [...entries].sort((a, b) => order.indexOf(a.familyId) - order.indexOf(b.familyId));
  const manual = layout.order.length > 0;
  const feature =
    (!manual &&
      items.find(
        ({ content: c }) =>
          c.kind === "chart" && ["line", "area", "mixed", "band"].includes(c.style),
      )) ||
    items.find((item) => item.content.kind === "chart");
  if (!manual && feature) items.unshift(...items.splice(items.indexOf(feature), 1));
  const taken = new Set<number>();
  let cursor = 0;
  const placed = items
    .map((item) => {
      const c = item.content;
      const saved = !!layout.sizes[item.familyId];
      let size = sizeFor(item, layout);
      if (!saved && !manual && item === feature)
        size = columns === 4 ? (size === "2x4" ? "4x4" : "4x3") : "2x4";
      if (!saved && c.kind === "note" && c.body.length > 140) size = "2x2";
      const width = Math.min(
        columns,
        columns === 2 && c.kind !== "number" && c.kind !== "live" ? 2 : Number(size[0]),
      );
      const cells = Array.from(
        { length: width * Number(size[2]) },
        (_, i) => Math.floor(i / width) * columns + (i % width),
      );
      let pos = manual ? cursor : 0;
      while ((pos % columns) + width > columns || cells.some((offset) => taken.has(pos + offset)))
        pos++;
      for (const offset of cells) taken.add(pos + offset);
      cursor = pos + 1;
      return { item, size, width, pos, feature: item === feature, saved };
    })
    .sort((a, b) => a.pos - b.pos);
  for (const p of placed) {
    if (
      !p.saved &&
      p.size === "1x1" &&
      p.pos % columns < columns - 1 &&
      !taken.has(p.pos + 1) &&
      (p.pos % columns === columns - 2 || taken.has(p.pos + 2))
    ) {
      p.width = 2;
      p.size = "2x1";
      taken.add(p.pos + 1);
    }
  }
  return placed.map((p) => ({
    ...p,
    column: 1 + (p.pos % columns),
    row: 1 + Math.floor(p.pos / columns),
  }));
}
