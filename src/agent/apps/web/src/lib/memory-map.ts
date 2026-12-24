import { isEmptyBotMemory } from "@mycellios/contracts";
import type { VaultGraphEdge, VaultGraphNode, VaultNote } from "./memory-vault";

/** Only the exact untouched templates get a reading hint. Editing and export use the source. */
export function starterMemory(note: VaultNote) {
  return (
    !note.userControlled &&
    note.revision <= 1 &&
    note.path === "MEMORY.md" &&
    (isEmptyBotMemory(note) ||
      (note.scope === "user" &&
        note.content ===
          "# Space memory\n\nPreferences and context kept within this space live here.\n"))
  );
}

export type Colony = {
  key: string;
  name: string;
  color: string;
  avatar?: string;
  root?: string;
  count: number;
};
export type Point = { x: number; y: number };
const tau = Math.PI * 2;
export function offset(p: Point, angle: number, distance: number): Point {
  return { x: p.x + Math.cos(angle) * distance, y: p.y + Math.sin(angle) * distance };
}

/** Reserve a larger virtual canvas for crowded maps. The camera can fit it or pan through it. */
export function memoryScene(
  width: number,
  height: number,
  groups: readonly Colony[],
  nodes: readonly VaultGraphNode[],
  edges: readonly VaultGraphEdge[],
  selected?: string | null,
  matches?: ReadonlySet<string> | null,
) {
  const outer = groups.filter((g) => g.key !== "general");
  const n = outer.length;
  const mobile = width < 560;
  const unit = mobile ? 104 : 172;
  const w = Math.max(width, mobile ? 340 : 560, (n * unit) / Math.PI + unit);
  const h = Math.max(height, mobile ? 420 : 400, (n * unit) / Math.PI + unit);
  const center = { x: w / 2, y: h / 2 };
  const hubs = new Map<string, Point>();
  if (groups.some((g) => g.key === "general")) hubs.set("general", center);
  outer.forEach((group, i) => {
    const a = (tau * i) / n - (n <= 2 && w > h ? 0 : Math.PI / 2);
    hubs.set(group.key, {
      x: center.x + Math.cos(a) * Math.min(w * 0.344, w / 2 - unit * 0.56),
      y: center.y + Math.sin(a) * Math.min(h * 0.345, h / 2 - unit * 0.62),
    });
  });
  const size = mobile ? 48 : Math.min(94, Math.max(56, h * 0.12), w * 0.099);
  const nameWidth = Math.min(160, Math.max(84, size * 1.9));
  const occupied = Array.from(hubs.values(), (p) => ({
    x: p.x - nameWidth / 2,
    y: p.y - size * 0.65,
    w: nameWidth,
    h: size * 1.32 + 30,
  }));
  const positions = new Map<string, Point>();
  const owners = new Map<string, string>();
  const grouped = new Map<string, VaultGraphNode[]>();
  const roots = new Set<string>();
  for (const g of groups) {
    grouped.set(g.key, []);
    if (g.root) {
      roots.add(g.root);
      positions.set(g.root, hubs.get(g.key)!);
    }
  }
  for (const node of nodes) if (!node.ghost) owners.set(node.id, node.group);
  for (const edge of edges)
    if (!owners.has(edge.target)) owners.set(edge.target, owners.get(edge.source) ?? "general");
  const neighbours = new Set<string>();
  for (const edge of edges) {
    if (edge.source === selected) neighbours.add(edge.target);
    if (edge.target === selected) neighbours.add(edge.source);
  }
  for (const node of nodes)
    if (!roots.has(node.id)) grouped.get(owners.get(node.id) ?? "")?.push(node);
  const score = (node: VaultGraphNode) =>
    node.id === selected
      ? 5
      : matches?.has(node.id)
        ? 4
        : neighbours.has(node.id)
          ? 3
          : node.essential
            ? 2
            : node.degree
              ? 1
              : 0;
  const spores: { node: VaultGraphNode; group: Colony }[] = [];
  const limit = Math.max(
    1,
    Math.min(mobile ? 12 : 36, Math.floor(480 / Math.max(1, groups.length))),
  );
  const placed: Point[] = [];
  for (const [index, group] of groups.entries()) {
    const hub = hubs.get(group.key)!;
    const candidates = grouped.get(group.key)!;
    if (candidates.length > limit) candidates.sort((a, b) => score(b) - score(a));
    for (const [i, node] of candidates.slice(0, limit).entries()) {
      const angle = index * 1.7 + i * 2.39996;
      const r = size * 0.86 + (mobile ? 14 : 24) + Math.sqrt(i) * (mobile ? 9 : 17);
      // Walk the golden angle to avoid the next avatar, its caption and already placed notes.
      let point: Point | undefined;
      for (let attempt = 0; attempt < 48; attempt++) {
        const p = offset(hub, angle + attempt * 2.39996, r + Math.floor(attempt / 12) * 24);
        if (p.x < 16 || p.x > w - 16 || p.y < 16 || p.y > h - 16) continue;
        if (
          occupied.some(
            (b) => p.x > b.x - 12 && p.x < b.x + b.w + 12 && p.y > b.y - 12 && p.y < b.y + b.h + 12,
          )
        )
          continue;
        if (placed.some((q) => Math.abs(q.x - p.x) < 26 && Math.abs(q.y - p.y) < 26)) continue;
        point = p;
        break;
      }
      if (!point && node.id !== selected) continue;
      point ??= offset(hub, angle, r);
      placed.push(point);
      positions.set(node.id, point);
      spores.push({ node, group });
    }
  }
  const links = edges.filter((e) => positions.has(e.source) && positions.has(e.target));
  return {
    w,
    h,
    size,
    nameWidth,
    occupied,
    center,
    hubs,
    positions,
    spores,
    links,
    limited: positions.size < nodes.length,
  };
}

/** Page by owner, never by note. General stays at the centre on every page. */
export function colonyPage(
  all: readonly Colony[],
  nodes: readonly VaultGraphNode[],
  edges: readonly VaultGraphEdge[],
  requested: number,
  selected: string | null,
) {
  const outer = all.filter((g) => g.key !== "general");
  const pages = Math.max(1, Math.ceil(outer.length / 8));
  const owner = selected ? nodes.find((n) => n.id === selected)?.group : null;
  const ownerIndex = outer.findIndex((g) => g.key === owner);
  const page = ownerIndex < 0 ? Math.min(requested, pages - 1) : Math.floor(ownerIndex / 8);
  const groups = [
    ...all.filter((g) => g.key === "general"),
    ...outer.slice(page * 8, page * 8 + 8),
  ];
  const visible = new Set(groups.map((g) => g.key));
  const ids = new Set(nodes.filter((n) => visible.has(n.group)).map((n) => n.id));
  const ghosts = new Set(nodes.filter((n) => n.ghost).map((n) => n.id));
  for (const edge of edges)
    if (ids.has(edge.source) && ghosts.has(edge.target)) ids.add(edge.target);
  return {
    page,
    pages,
    groups,
    nodes: nodes.filter((n) => ids.has(n.id)),
    edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
  };
}
