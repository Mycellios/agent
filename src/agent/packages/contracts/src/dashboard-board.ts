import { z } from "zod";
import type { DashboardChart } from "./dashboard-input.js";

const name = z.string().trim().min(1).max(100);
const cell = z.union([z.string().max(500), z.number().min(-1e12).max(1e12), z.null()]);
const unique = (items: string[]) => new Set(items).size === items.length;
const dataset = z
  .strictObject({
    name,
    columns: z.array(name).min(1).max(24).refine(unique),
    rows: z.array(z.array(cell).max(24)).min(1).max(1000),
  })
  .refine(
    (d) => d.rows.every((row) => row.length === d.columns.length),
    "Match each row to the columns",
  );
type Dataset = z.infer<typeof dataset>;

const widget = z.strictObject({
  kind: z.enum(["metric", "progress", "chart", "table"]),
  title: name,
  dataset: name,
  field: name.optional(),
  groupBy: name.optional(),
  aggregate: z.enum(["sum", "avg", "min", "max", "count"]).optional(),
  unit: name.optional(),
  target: z.number().positive().max(1e15).optional(),
  style: z.enum(["bars", "area", "line", "pie"]).optional(),
});
export type BoardWidget = z.infer<typeof widget>;

function validWidget(d: Dataset, w: BoardWidget) {
  if (w.kind === "table") return Object.keys(w).length === 3;
  if ((w.kind === "progress") !== (w.target !== undefined)) return false;
  if (w.kind !== "chart" && (w.groupBy || w.style)) return false;
  if (w.aggregate !== "count") {
    const index = d.columns.indexOf(w.field ?? "");
    if (index < 0 || !d.rows.some((r) => typeof r[index] === "number")) return false;
    if (d.rows.some((r) => r[index] !== null && typeof r[index] !== "number")) return false;
  } else if (w.field) return false;
  if (w.kind !== "chart") return true;
  const index = d.columns.indexOf(w.groupBy ?? "");
  if (index < 0) return false;
  const groups = d.rows.map((r) => r[index]);
  if (groups.some((v) => v == null || !String(v).trim() || String(v).length > 100)) return false;
  if (new Set(groups.map(String)).size > 120) return false;
  if (w.style === "pie" && w.field) {
    const field = d.columns.indexOf(w.field);
    if (d.rows.some((row) => Number(row[field]) < 0)) return false;
  }
  return true;
}

export const DashboardBoardSpec = z
  .strictObject({
    datasets: z.array(dataset).min(1).max(6),
    filters: z.array(name).max(6).refine(unique),
    widgets: z.array(widget).min(1).max(24),
  })
  .superRefine((board, ctx) => {
    if (!unique(board.datasets.map((d) => d.name)))
      ctx.addIssue({ code: "custom", message: "Dataset names must be unique" });
    for (const filter of board.filters) {
      if (!board.datasets.some((d) => d.columns.includes(filter)))
        ctx.addIssue({ code: "custom", message: "Unknown filter column" });
    }
    board.widgets.forEach((w, i) => {
      const data = board.datasets.find((d) => d.name === w.dataset);
      if (!data || !validWidget(data, w))
        ctx.addIssue({
          code: "custom",
          path: ["widgets", i],
          message: "Check dataset, numeric field, grouping and target",
        });
    });
  });
export type DashboardBoardSpec = z.infer<typeof DashboardBoardSpec>;

export function boardRows(data: Dataset, search: string, filters: ReadonlyMap<string, string>) {
  const term = search.trim().toLowerCase();
  const tests = Array.from(filters, ([key, value]) => ({
    index: data.columns.indexOf(key),
    value,
  })).filter((t) => t.index >= 0);
  return data.rows.filter(
    (row) =>
      tests.every(({ index, value }) => row[index] != null && String(row[index]) === value) &&
      (!term || row.some((value) => value != null && String(value).toLowerCase().includes(term))),
  );
}

export function boardValue(data: Dataset, w: BoardWidget) {
  if (w.aggregate === "count") return data.rows.length;
  const index = data.columns.indexOf(w.field ?? "");
  const values = data.rows
    .map((row) => row[index])
    .filter((v): v is number => typeof v === "number");
  if (!values.length) return null;
  if (w.aggregate === "min") return Math.min(...values);
  if (w.aggregate === "max") return Math.max(...values);
  const total = values.reduce((a, b) => a + b, 0);
  return w.aggregate === "avg" ? total / values.length : total;
}

export function boardChart(data: Dataset, w: BoardWidget): DashboardChart | null {
  const index = data.columns.indexOf(w.groupBy ?? "");
  if (index < 0) return null;
  const groups = new Map<string, Dataset["rows"]>();
  for (const row of data.rows) {
    const key = String(row[index]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const points = Array.from(groups, ([label, rows]) => ({
    label,
    value: boardValue({ ...data, rows }, w),
  }));
  if (!points.some((p) => p.value !== null && (w.style !== "pie" || p.value > 0))) return null;
  return {
    kind: "chart",
    style: w.style ?? "bars",
    unit: w.unit,
    points: w.style === "pie" ? points.filter((p) => p.value != null && p.value > 0) : points,
  };
}

// Existing servers can produce a standard Markdown table. Only infer a board from
// an unambiguous, rectangular table. Never interpret prose, code or formatted amounts.
export function resolveDashboardBoard(content: { body: string; board?: DashboardBoardSpec }) {
  return content.board ?? inferBoard(content.body)?.board;
}

export function boardNarrative(content: { body: string; board?: DashboardBoardSpec }) {
  return content.board ? content.body : (inferBoard(content.body)?.narrative ?? content.body);
}

function inferBoard(body: string) {
  const lines = body.split(/\r?\n/);
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((v) => v.trim());
  let fence = "";
  for (let i = 0; i < lines.length - 2; i++) {
    const line = lines[i]!.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line === marker) fence = "";
      continue;
    }
    if (fence || !line.includes("|") || line.includes("\\|")) continue;
    const columns = cells(line);
    const divider = cells(lines[i + 1]!);
    if (
      columns.length < 2 ||
      columns.length > 24 ||
      divider.length !== columns.length ||
      !divider.every((s) => /^:?-{3,}:?$/.test(s))
    )
      continue;
    const start = i;
    const rows: Dataset["rows"] = [];
    for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) {
      const raw = cells(lines[i]!);
      if (raw.length !== columns.length || lines[i]!.includes("\\|") || rows.length >= 1000) return;
      rows.push(
        raw.map((v) => (!v ? null : /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) ? Number(v) : v)),
      );
    }
    const groupBy = columns[0]!;
    const fields = columns
      .slice(1)
      .filter(
        (_, j) =>
          rows.some((r) => typeof r[j + 1] === "number") &&
          rows.every((r) => r[j + 1] === null || typeof r[j + 1] === "number"),
      );
    if (!fields.length || !rows.length) return;
    const dataset = groupBy;
    const filters = columns.filter((c) => !fields.includes(c)).slice(0, 4);
    const widgets: BoardWidget[] = fields
      .slice(0, 4)
      .map((field) => ({ kind: "metric", dataset, field, title: "Σ " + field, aggregate: "sum" }));
    if (
      new Set(rows.map((r) => r[0])).size <= 120 &&
      rows.every((r) => r[0] != null && String(r[0]).length <= 100)
    ) {
      for (const field of fields.slice(0, 2))
        widgets.push({
          kind: "chart",
          dataset,
          title: field + " · " + groupBy,
          field,
          groupBy,
          style: "bars",
        });
    }
    widgets.push({ kind: "table", dataset, title: groupBy });
    const result = DashboardBoardSpec.safeParse({
      datasets: [{ name: dataset, columns, rows }],
      filters,
      widgets,
    });
    if (!result.success) return;
    return { board: result.data, narrative: [...lines.slice(0, start), "", ...lines.slice(i)].join("\n") };
  }
}
