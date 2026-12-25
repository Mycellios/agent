import { Trans, useLingui } from "@lingui/react/macro";
import { BotAvatar, Button, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { Maximize, Minus, Plus, ChevronLeft, ChevronRight } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import mark from "../../../public/mycellios/mark.png";
import { type Colony, colonyPage, memoryScene, offset, type Point } from "../../lib/memory-map";
import type { VaultGraphEdge, VaultGraphNode } from "../../lib/memory-vault";
import "./memory-map.css";

export function MemoryAvatar({ group, size }: { group: Colony; size: number }) {
  return group.key === "general" ? (
    <img
      draggable={false}
      alt=""
      src={mark}
      width={size}
      height={size}
      className="rounded-full bg-white"
    />
  ) : (
    <BotAvatar identity={group.key} color={group.avatar ?? "green"} size={size} />
  );
}

function strand(a: Point, b: Point, bend: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  return `M${a.x},${a.y}c${dx * 0.36 - dy * bend},${dy * 0.36 + dx * bend} ${dx * 0.64 + dy * bend},${dy * 0.64 - dx * bend} ${dx},${dy}`;
}

// Fine, forked growth around the avatars is decoration. Only saved notes get solid dots.
function growth(p: Point, size: number, index: number) {
  let d = "";
  for (let i = 0; i < 17; i++) {
    const a = i * 2.4 + index * 0.7;
    const r = size * (0.72 + (0.65 * (Math.sin(i * 46 + index) + 1)) / 2);
    const branch = offset(p, a, r * 0.69);
    d += strand(offset(p, a + 0.12, size * 0.4), branch, 0.21);
    const tip = offset(branch, a - 0.26, r * 0.35);
    d += strand(branch, tip, -0.18);
    d += strand(tip, offset(tip, a - 0.79, r * 0.16), 0.16);
    d += strand(tip, offset(tip, a + 0.14, r * 0.25), -0.12);
    d += strand(branch, offset(branch, a + 0.42, r * 0.25), 0.18);
  }
  return d;
}
type Camera = Point & { scale: number };
const place = (p: Point) => ({ left: p.x, top: p.y });

export function MemoryMap({
  groups: all,
  nodes: allNodes,
  edges: allEdges,
  selected,
  matches,
  onOpen,
  onNew,
  onList,
}: {
  groups: readonly Colony[];
  nodes: readonly VaultGraphNode[];
  edges: readonly VaultGraphEdge[];
  selected: string | null;
  matches: ReadonlySet<string> | null;
  onOpen: (id: string, group: string) => void;
  onNew: (group: string) => void;
  onList: () => void;
}) {
  const { t } = useLingui();
  const host = useRef<HTMLDivElement>(null);
  const [{ width, height }, resize] = useState({ width: 0, height: 0 });
  const [camera, move] = useState<Camera | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [pins, pin] = useState(new Map<string, Point>());
  const drag = useRef<{
    pointer: number;
    start: Point;
    camera: Camera;
    id?: string;
    origin?: Point;
    moved: boolean;
  } | null>(null);
  const [requested, goToPage] = useState(0);
  const [manual, setManual] = useState<string | null>(null);
  const { page, pages, groups, nodes, edges } = useMemo(
    () => colonyPage(all, allNodes, allEdges, requested, manual === selected ? null : selected),
    [all, allNodes, allEdges, requested, manual, selected],
  );
  useEffect(() => {
    goToPage(page);
    if (manual !== selected) setManual(null);
  }, [page, selected, manual]);
  function changePage(next: number) {
    goToPage(next);
    setManual(selected);
    setHover(null);
    pin(new Map());
    move(null);
  }
  const scene = useMemo(
    () => memoryScene(width, height, groups, nodes, edges, selected, matches),
    [width, height, groups, nodes, edges, selected, matches],
  );
  const fit = Math.min(width / scene.w, height / scene.h) || 1;
  const point = (id: string) => pins.get(id) ?? scene.positions.get(id)!;
  const target = selected && scene.positions.has(selected) ? point(selected) : scene.center;
  const scale = selected && scene.positions.has(selected) ? Math.max(fit, 1.26) : fit;
  const view = camera ?? {
    x: width / 2 - target.x * scale,
    y: height / 2 - target.y * scale,
    scale,
  };
  const zoom = useRef<(factor: number, x: number, y: number) => void>(() => undefined);
  zoom.current = (factor, x, y) => {
    const next = Math.max(fit * 0.5, Math.min(4, view.scale * factor));
    move({
      scale: next,
      x: x - ((x - view.x) * next) / view.scale,
      y: y - ((y - view.y) * next) / view.scale,
    });
  };
  useEffect(() => {
    const el = host.current!;
    function measure() {
      resize({ width: el.clientWidth, height: el.clientHeight });
      move(null);
      pin(new Map());
    }
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoom.current(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer?.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  useEffect(() => {
    move(null);
  }, [selected]);
  const focus = hover ?? selected;
  const highlightedGroup = groups.find((g) => g.root === focus);
  const hovered = hover ? nodes.find((n) => n.id === hover) : undefined;
  const neighbours = new Set<string>();
  const links = scene.links.filter((e) => {
    if (e.source === focus) neighbours.add(e.target);
    if (e.target === focus) neighbours.add(e.source);
    return e.source === focus || e.target === focus;
  });
  const drawn = scene.links.length > 900 ? links : scene.links;
  const showSelection = scene.limited || scene.links.length > 900;
  const nameWidth = scene.nameWidth;
  const boxes = [...scene.occupied];
  const labels = new Map<string, Point>();
  const priority = (id: string) =>
    id === focus ? 4 : matches?.has(id) ? 3 : neighbours.has(id) ? 2 : 1;
  const ordered = [...scene.spores].sort((a, b) => priority(b.node.id) - priority(a.node.id));
  const labelWidth = 108;
  for (const { node } of ordered) {
    if (labels.size >= 60 || (matches && !matches.has(node.id) && node.id !== focus)) continue;
    const p = point(node.id);
    for (const delta of [17, -17, 33, -33]) {
      const x = p.x - labelWidth / 2,
        y = p.y + delta - 10;
      if (x < 0 || x + labelWidth > scene.w || y < 0 || y + 20 > scene.h) continue;
      if (boxes.some((b) => b.x < x + labelWidth && x < b.x + b.w && b.y < y + 20 && y < b.y + b.h))
        continue;
      if (
        scene.spores.some((s) => {
          const q = point(s.node.id);
          return Math.abs(q.x - p.x) < labelWidth / 2 + 6 && Math.abs(q.y - y - 10) < 16;
        })
      )
        continue;
      labels.set(node.id, { x: p.x, y: y + 10 });
      boxes.push({ x, y, w: labelWidth, h: 20 });
      break;
    }
  }
  return (
    <div className="mem-map" data-testid="memory-graph">
      <div
        ref={host}
        className="mem-viewport"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const id = (e.target as Element).closest<HTMLElement>("[data-spore]")?.dataset.spore;
          if (!id && (e.target as Element).closest("button")) return;
          drag.current = {
            pointer: e.pointerId,
            start: { x: e.clientX, y: e.clientY },
            camera: view,
            id,
            origin: id ? point(id) : undefined,
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || e.pointerId !== d.pointer) return;
          const x = e.clientX - d.start.x,
            y = e.clientY - d.start.y;
          if (!d.moved && Math.hypot(x, y) < 4) return;
          d.moved = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          if (d.id && d.origin) {
            move(d.camera);
            pin(
              new Map(pins).set(d.id, {
                x: d.origin.x + x / d.camera.scale,
                y: d.origin.y + y / d.camera.scale,
              }),
            );
          } else move({ ...d.camera, x: d.camera.x + x, y: d.camera.y + y });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerLeave={() => {
          if (!drag.current?.moved) drag.current = null;
        }}
      >
        <div
          className="mem-plane"
          style={{
            width: scene.w,
            height: scene.h,
            visibility: width ? undefined : "hidden",
            transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`,
            transition: camera ? "none" : undefined,
          }}
        >
          <svg
            aria-hidden="true"
            width={scene.w}
            height={scene.h}
            className="mem-strands"
            fill="none"
            strokeLinecap="round"
          >
            {groups.map((g, i) => {
              const p = scene.hubs.get(g.key)!;
              return (
                <g key={g.key} stroke={g.color}>
                  {g.key !== "general" &&
                    scene.hubs.has("general") &&
                    [0.075, 0.115, 0.18, -0.06].map((k, j) => (
                      <path
                        key={k}
                        d={strand(scene.center, p, k * (i % 2 ? 1 : -1))}
                        opacity={j === 0 ? 0.53 : 0.21}
                        strokeWidth={j === 0 ? 1.65 : 0.9}
                      />
                    ))}
                  <path d={growth(p, scene.size, i)} opacity=".34" strokeWidth="1.1" />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={scene.size * 0.73}
                    strokeDasharray="1 6"
                    opacity=".52"
                  />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={scene.size * 0.58}
                    fill={g.color}
                    fillOpacity=".11"
                    strokeOpacity=".45"
                  />
                </g>
              );
            })}
            {scene.spores.map(({ node, group }) =>
              node.ghost ? null : (
                <path
                  key={node.id}
                  stroke={group.color}
                  opacity={node.id === focus ? 0.95 : 0.45}
                  d={strand(scene.hubs.get(group.key)!, point(node.id), 0.16)}
                />
              ),
            )}
            {drawn.map((e) => (
              <path
                key={JSON.stringify([e.source, e.target])}
                d={strand(point(e.source), point(e.target), -0.22)}
                stroke="currentColor"
                strokeWidth="1.8"
                strokeDasharray="5 5"
                opacity={!focus || e.source === focus || e.target === focus ? 0.8 : 0.13}
              />
            ))}
          </svg>
          {groups.map((g, i) => {
            const p = scene.hubs.get(g.key)!;
            const size = Math.round(scene.size * (g.key === "general" ? 1.13 : 1));
            return (
              <Button
                key={g.key}
                variant="ghost"
                className="mem-hub"
                style={
                  {
                    ...place(p),
                    width: size,
                    height: size,
                    "--branch": g.color,
                    animationDelay: `${Math.min(8, i) * 55}ms`,
                  } as CSSProperties
                }
                aria-pressed={!!g.root && g.root === selected}
                title={g.name}
                data-match={!!matches && !!g.root && matches.has(g.root)}
                onPointerEnter={() => setHover(g.root ?? null)}
                onPointerLeave={() => setHover(null)}
                onClick={() => (g.root ? onOpen(g.root, g.key) : onNew(g.key))}
              >
                <MemoryAvatar group={g} size={size} />
                <span className="mem-owner" style={{ maxWidth: nameWidth }}>
                  <bdi className="truncate">{g.name}</bdi>
                  <small>{g.count}</small>
                </span>
              </Button>
            );
          })}
          {scene.spores.map(({ node, group }) => {
            const active =
              node.id === focus ||
              neighbours.has(node.id) ||
              matches?.has(node.id) ||
              highlightedGroup?.key === group.key;
            const label = labels.get(node.id);
            return (
              <Button
                variant="ghost"
                key={node.id}
                data-spore={node.id}
                className="mem-spore"
                title={node.label}
                aria-label={node.label}
                style={
                  {
                    ...place(point(node.id)),
                    opacity: !active && (matches || focus) ? 0.32 : 1,
                    "--branch": group.color,
                  } as CSSProperties
                }
                onPointerEnter={() => setHover(node.id)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(node.id)}
                onBlur={() => setHover(null)}
                onClick={() => onOpen(node.id, group.key)}
              >
                <span
                  data-ghost={node.ghost}
                  data-ring={!!active || node.essential}
                  style={{ width: Math.min(18, 10 + node.degree), aspectRatio: "1" }}
                />
                {label && (
                  <bdi
                    className="mem-label"
                    style={{
                      width: labelWidth,
                      top: `calc(50% + ${label.y - point(node.id).y}px)`,
                    }}
                  >
                    {node.label}
                  </bdi>
                )}
              </Button>
            );
          })}
        </div>
      </div>
      {hovered && !labels.has(hovered.id) && (
        <div className="mem-tip" aria-hidden="true">
          {highlightedGroup?.name ?? hovered.label}
        </div>
      )}
      <div className="mem-zoom">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Zoom in`}
          onClick={() => zoom.current(1.25, width / 2, height / 2)}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Zoom out`}
          onClick={() => zoom.current(0.8, width / 2, height / 2)}
        >
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Fit graph`}
          onClick={() => {
            pin(new Map());
            move({ scale: fit, x: (width - scene.w * fit) / 2, y: (height - scene.h * fit) / 2 });
          }}
        >
          <Maximize />
        </Button>
      </div>
      <div className="mem-hint">
        {pages > 1 ? (
          <div className="mem-hint-actions">
            <div className="mem-pages">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t`Previous`}
                disabled={!page}
                onClick={() => changePage(page - 1)}
              >
                <ChevronLeft />
              </Button>
              <NativeSelect
                size="sm"
                aria-label={t`Page`}
                value={page}
                onChange={(e) => changePage(Number(e.target.value))}
              >
                {Array.from({ length: pages }, (_, i) => (
                  <NativeSelectOption key={i} value={i}>
                    {i + 1} / {pages}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t`Next`}
                disabled={page === pages - 1}
                onClick={() => changePage(page + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
            {showSelection && (
              <Button size="sm" variant="secondary" onClick={onList}>
                <Trans>Showing a selection · See all notes</Trans>
              </Button>
            )}
          </div>
        ) : showSelection ? (
          <Button size="sm" variant="secondary" onClick={onList}>
            <Trans>Showing a selection · See all notes</Trans>
          </Button>
        ) : groups.length === 0 ? (
          <Trans>Show a group to explore its notes.</Trans>
        ) : scene.spores.length === 0 ? (
          <Trans>Choose a Mico to read its memory or create a note to start a branch.</Trans>
        ) : (
          <Trans>Dashed lines show [[links]] between notes.</Trans>
        )}
      </div>
    </div>
  );
}
