import { DashboardBoardSpec } from "./dashboard-board.js";
import { z } from "zod";

const label = z.string().trim().min(1).max(100);
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);
const numeric = z.number().min(-1e15).max(1e15);
const optional = numeric.optional();
const point = z.strictObject({
  label,
  value: numeric.nullable().describe("Close for candles, median for boxes, null for a gap"),
  x: optional,
  low: optional,
  high: optional,
  open: optional,
  q1: optional,
  q3: optional,
  start: optional,
  end: optional,
  target: label.optional(),
  annotation: label.optional(),
});
const points = z.array(point).min(1).max(120);
const series = z.strictObject({
  name: label,
  points,
  style: z.enum(["bar", "line", "area"]).optional(),
});
const chart = z.strictObject({
  kind: z.literal("chart"),
  style: z.enum([
    "bars",
    "bar",
    "line",
    "area",
    "pie",
    "radar",
    "funnel",
    "scatter",
    "heatmap",
    "sankey",
    "gauge",
    "candlestick",
    "gantt",
    "mixed",
    "waterfall",
    "box",
    "lollipop",
    "gain-loss",
    "band",
    "rings",
    "radial",
  ]),
  name: label.optional(),
  points,
  series: z
    .array(series)
    .max(5)
    .optional()
    .describe("Additional series aligned to the same labels"),
  unit: label.optional(),
  max: numeric.positive().optional(),
});
export const dashboardChartStyles = chart.shape.style.options;
export const dashboardLiveSources = ["messages", "completed_runs", "open_tasks", "model_usage"] as const;
export type DashboardChart = z.infer<typeof chart>;
export function chartSeries(c: DashboardChart) {
  return [{ name: c.name ?? "", points: c.points, style: undefined }, ...(c.series ?? [])];
}
function chartValid(c: DashboardChart) {
  const rows = chartSeries(c);
  if (
    rows.some(
      (s) =>
        s.points.length !== c.points.length ||
        s.points.some((p, i) => p.label !== c.points[i]?.label),
    )
  )
    return false;
  if (
    rows.length > 1 &&
    ![
      "bar",
      "bars",
      "line",
      "area",
      "mixed",
      "radar",
      "scatter",
      "heatmap",
      "band",
      "lollipop",
      "gain-loss",
    ].includes(c.style)
  )
    return false;
  if (c.style === "radar" && c.points.length < 3) return false;
  const edges = new Map<string, string[]>();
  for (const row of rows) {
    if (row.points.every((p) => p.value === null)) return false;
    for (const p of row.points) {
      const v = p.value;
      if (v === null) {
        if (
          !["line", "area", "mixed", "bar", "bars", "scatter", "heatmap", "band"].includes(c.style)
        )
          return false;
        continue;
      }
      switch (c.style) {
        case "sankey":
          if (!p.target || v <= 0) return false;
          edges.set(p.label, [...(edges.get(p.label) ?? []), p.target]);
          break;
        case "gantt":
          if (p.start == null || p.end == null || p.start >= p.end) return false;
          break;
        case "scatter":
          if (p.x == null) return false;
          break;
        case "box":
          if (
            p.q1 == null ||
            p.q3 == null ||
            p.low == null ||
            p.high == null ||
            !(p.low <= p.q1 && p.q1 <= v && v <= p.q3 && p.q3 <= p.high)
          )
            return false;
          break;
        case "candlestick":
        case "band":
          if (
            c.style === "candlestick" &&
            (p.open == null || p.low == null || p.high == null || p.open < p.low || p.open > p.high)
          )
            return false;
          if (p.low == null || p.high == null || p.low > v || p.high < v) return false;
          break;
        case "gauge":
        case "rings":
        case "radial":
          if (v < 0 || v > (c.max ?? 100)) return false;
          break;
        case "pie":
        case "funnel":
        case "radar":
          if (v < 0) return false;
          break;
      }
    }
  }
  if (c.style === "pie" && !c.points.some((p) => p.value! > 0)) return false;
  const active = new Set<string>(),
    done = new Set<string>();
  function cycle(n: string): boolean {
    if (active.has(n)) return true;
    if (done.has(n)) return false;
    active.add(n);
    if (edges.get(n)?.some(cycle)) return true;
    active.delete(n);
    done.add(n);
    return false;
  }
  return !Array.from(edges.keys()).some(cycle);
}
const choices = z.array(label).max(12).optional();
const report = { body: z.string().trim().min(1).max(48000), choices };
const metric = {
  value: numeric,
  unit: label.optional(),
  delta: numeric.optional(),
  trend: z.array(numeric).min(2).max(60).optional(),
};
export function dashboardSections(body: string) {
  const sections = [{ title: "", body: "" }];
  let fence = "";
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = "";
    }
    const title = !fence && /^ {0,3}##\s+(.+?)\s*$/.exec(line)?.[1];
    if (title) sections.push({ title, body: "" });
    else sections.at(-1)!.body += line + "\n";
  }
  return sections;
}
export const DashboardWrite = z
  .strictObject({
    key,
    title: label,
    content: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("number"), ...metric }),
      z.strictObject({
        kind: z.literal("group"),
        style: z.enum(["bars", "rings"]),
        metrics: z
          .array(
            z.strictObject({
              label,
              ...metric,
              max: numeric.positive().optional(),
            }),
          )
          .min(2)
          .max(4),
      }),
      z.strictObject({
        kind: z.literal("note"),
        body: z.string().trim().min(1).max(4000),
      }),
      chart,
      z.strictObject({
        kind: z.literal("live"),
        source: z.enum(dashboardLiveSources),
        refreshSeconds: z.number().int().min(15).max(3600).optional(),
      }),
      z.strictObject({
        kind: z.literal("markdown"),
        board: DashboardBoardSpec.optional(),
        ...report,
        panels: z
          .array(
            z.strictObject({
              section: z
                .number()
                .int()
                .min(0)
                .describe("0 is the introduction, 1 the first ## heading"),
              chart: chart.optional(),
              choices,
            }),
          )
          .max(16)
          .optional(),
      }),
      z.strictObject({
        kind: z.literal("html"),
        choices,
        body: z.string().trim().min(1).max(256000),
      }),
    ]),
  })
  .refine(({ content: c }) => {
    if (c.kind !== "html" && JSON.stringify(c).length > 100000) return false;
    if (c.kind === "chart") return chartValid(c);
    if (c.kind === "markdown" && c.panels) {
      const sections = dashboardSections(c.body);
      return (
        new Set(c.panels.map((p) => p.section)).size === c.panels.length &&
        c.panels.every((p) => sections[p.section] && (!p.chart || chartValid(p.chart)))
      );
    }
    return true;
  }, "Invalid dashboard data, section, range or cyclic flow");
export type DashboardWrite = z.infer<typeof DashboardWrite>;
export const DashboardAction = z.union([
  DashboardWrite,
  z.strictObject({ action: z.enum(["list", "help"]) }),
  z.strictObject({ action: z.enum(["read", "show"]), key }),
  DashboardWrite.safeExtend({ action: z.literal("update") }),
]);
