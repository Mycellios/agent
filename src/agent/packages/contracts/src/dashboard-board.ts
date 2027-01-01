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
export type Dataset = z.infer<typeof dataset>;

const widget = z.strictObject({
  kind: z.enum(["metric", "progress", "chart", "table", "text"]),
  title: name,
  dataset: name,
  caption: z.string().trim().min(1).max(500).optional(),
  width: z.enum(["quarter", "half", "full"]).optional(),
  format: z.enum(["number", "compact", "currency", "percent"]).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  decimals: z.number().int().min(0).max(6).optional(),
  body: z.string().trim().min(1).max(4000).optional(),
  field: name.optional(),
  groupBy: name.optional(),
  aggregate: z.enum(["sum", "avg", "min", "max", "count", "first", "last"]).optional(),
  unit: name.optional(),
  compare: z.literal("previous").optional(),
  compareField: name.optional(),
  changeLabel: name.optional(),
  lowerIsBetter: z.boolean().optional(),
  target: z.number().positive().max(1e15).optional(),
  labelField: name.optional(),
  targetField: name.optional(),
  style: z.enum(["bars", "area", "line", "pie"]).optional(),
  extraFields: z.array(name).min(1).max(5).refine(unique).optional(),
  seriesBy: name.optional(),
  horizontal: z.boolean().optional(),
  stacked: z.boolean().optional(),
  columns: z.array(name).min(1).max(24).refine(unique).optional(),
  sortBy: name.optional(),
  descending: z.boolean().optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});
export type BoardWidget = z.infer<typeof widget>;

export function boardNumberOptions(
  widget: Pick<BoardWidget, "format" | "currency" | "decimals">,
): Intl.NumberFormatOptions {
  const { format, currency, decimals } = widget;
  const options: Intl.NumberFormatOptions = {};
  if (format === "currency") {
    options.style = "currency";
    options.currency = currency;
  } else if (format === "percent") {
    options.style = "percent";
    options.maximumFractionDigits = 2;
  } else if (format === "compact") {
    options.notation = "compact";
    options.maximumFractionDigits = 1;
  } else if (decimals === undefined) {
    options.maximumSignificantDigits = 15;
  }
  if (decimals !== undefined) {
    options.minimumFractionDigits = decimals;
    options.maximumFractionDigits = decimals;
  }
  return options;
}

const measure = ["field", "aggregate", "unit", "decimals", "format", "currency"];
const allowed: Record<BoardWidget["kind"], string[]> = {
  text: ["body"],
  table: ["columns", "sortBy", "descending", "limit", "decimals"],
  metric: [...measure, "groupBy", "compare", "compareField", "changeLabel", "lowerIsBetter"],
  progress: [...measure, "target", "labelField", "targetField"],
  chart: [...measure, "groupBy", "style", "extraFields", "seriesBy", "horizontal", "stacked"],
};

function validWidget(d: Dataset, w: BoardWidget) {
  const keys = ["kind", "title", "dataset", "caption", "width", ...allowed[w.kind]];
  if (Object.keys(w).some((key) => !keys.includes(key))) return false;
  if (w.kind === "text") return !!w.body;
  if (w.kind === "table")
    return (
      (!w.columns || w.columns.every((c) => d.columns.includes(c))) &&
      (w.sortBy ? d.columns.includes(w.sortBy) : w.descending === undefined)
    );

  function numeric(field?: string) {
    const i = d.columns.indexOf(field ?? "");
    return (
      i >= 0 &&
      d.rows.some((r) => typeof r[i] === "number") &&
      d.rows.every((r) => r[i] === null || typeof r[i] === "number")
    );
  }
  function labels(field: string | undefined, max: number) {
    const i = d.columns.indexOf(field ?? "");
    const values = d.rows.map((row) => row[i]);
    return (
      i >= 0 &&
      values.every((v) => v != null && String(v).trim() && String(v).length <= 100) &&
      new Set(values.map(String)).size <= max
    );
  }
  const count = w.aggregate === "count";
  if ((w.format === "currency") !== (w.currency !== undefined)) return false;
  if ((w.format === "currency" || w.format === "percent") && (w.unit || count)) return false;
  if (count ? w.field !== undefined : !numeric(w.field)) return false;
  if (w.kind === "metric") {
    if (w.groupBy) return w.compare === "previous" && !w.compareField && labels(w.groupBy, 120);
    if (w.compare) return !count && !w.compareField && (!w.aggregate || w.aggregate === "last");
    if (w.compareField) return !count && w.compareField !== w.field && numeric(w.compareField);
    return w.changeLabel === undefined && w.lowerIsBetter === undefined;
  }
  if (w.kind === "progress") {
    if ((w.target !== undefined) === !!w.targetField) return false;
    if (w.labelField && !labels(w.labelField, 1000)) return false;
    if (!w.targetField) return true;
    const i = d.columns.indexOf(w.targetField);
    return numeric(w.targetField) && d.rows.every((r) => r[i] === null || Number(r[i]) > 0);
  }
  if (!labels(w.groupBy, 120)) return false;
  if ((w.horizontal || w.stacked) && w.style && w.style !== "bars") return false;
  if (
    w.stacked &&
    ((!w.seriesBy && !w.extraFields) || !["sum", "count"].includes(w.aggregate ?? "sum"))
  )
    return false;
  if (w.seriesBy && (w.extraFields || !labels(w.seriesBy, 6))) return false;
  if (w.extraFields && (count || !w.extraFields.every((f) => f !== w.field && numeric(f))))
    return false;
  if (w.style === "pie") {
    if (w.seriesBy || w.extraFields) return false;
    const i = d.columns.indexOf(w.field ?? "");
    if (!count && d.rows.some((row) => Number(row[i]) < 0)) return false;
  }
  return true;
}

const filterOption = z.strictObject({
  field: name,
  label: name.optional(),
  mode: z.enum(["select", "search"]).optional(),
  initial: z.string().max(500).optional(),
});

export const DashboardBoardSpec = z
  .strictObject({
    theme: z.enum(["forest", "indigo"]).optional(),
    datasets: z.array(dataset).min(1).max(6),
    filters: z.array(name).max(6).refine(unique),
    filterOptions: z.array(filterOption).max(6).optional(),
    widgets: z.array(widget).min(1).max(24),
  })
  .superRefine((board, ctx) => {
    if (!unique(board.datasets.map((d) => d.name)))
      ctx.addIssue({ code: "custom", message: "Dataset names must be unique" });
    for (const filter of board.filters) {
      if (!board.datasets.some((d) => d.columns.includes(filter)))
        ctx.addIssue({ code: "custom", message: "Unknown filter column" });
    }
    const options = board.filterOptions ?? [];
    if (!unique(options.map((o) => o.field)))
      ctx.addIssue({ code: "custom", message: "Duplicate filter options" });
    for (const { field, mode, initial } of options) {
      if (!board.filters.includes(field))
        ctx.addIssue({ code: "custom", message: "Unknown filter option" });
      if (
        initial &&
        mode !== "search" &&
        !board.datasets.some((d) => {
          const index = d.columns.indexOf(field);
          return d.rows.some((r) => r[index] != null && String(r[index]) === initial);
        })
      )
        ctx.addIssue({ code: "custom", message: "Unknown initial filter value" });
    }
    board.widgets.forEach((w, i) => {
      const data = board.datasets.find((d) => d.name === w.dataset);
      if (!data || !validWidget(data, w))
        ctx.addIssue({
          code: "custom",
          path: ["widgets", i],
          message: "Check dataset, numeric field, format, grouping and target",
        });
    });
  });
export type DashboardBoardSpec = z.infer<typeof DashboardBoardSpec>;

export function boardRows(
  data: Dataset,
  search: string,
  filters: ReadonlyMap<string, string>,
  options?: DashboardBoardSpec["filterOptions"],
) {
  const term = search.trim().toLowerCase();
  const tests = Array.from(filters, ([key, value]) => {
    const partial = options?.some((o) => o.field === key && o.mode === "search");
    return {
      index: data.columns.indexOf(key),
      value: partial ? value.trim().toLowerCase() : value,
      partial,
    };
  }).filter((t) => t.index >= 0 && (!t.partial || t.value));
  return data.rows.filter(
    (row) =>
      tests.every(({ index, value, partial }) => {
        const cell = row[index];
        return (
          cell != null &&
          (partial ? String(cell).toLowerCase().includes(value) : String(cell) === value)
        );
      }) &&
      (!term || row.some((value) => value != null && String(value).toLowerCase().includes(term))),
  );
}

function numberAt(row: Dataset["rows"][number] | undefined, index: number) {
  const value = row?.[index];
  return typeof value === "number" ? value : null;
}

function groupRows(data: Dataset, index: number) {
  const groups = new Map<string, Dataset["rows"]>();
  for (const row of data.rows) {
    const key = String(row[index]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function aggregateValue(data: Dataset, w: BoardWidget): number | null {
  if (w.aggregate === "count") return data.rows.length;
  const index = data.columns.indexOf(w.field ?? "");
  if (w.aggregate === "last") return numberAt(data.rows.at(-1), index);
  if (w.aggregate === "first") return numberAt(data.rows[0], index);
  const values = data.rows
    .map((row) => row[index])
    .filter((v): v is number => typeof v === "number");
  if (!values.length) return null;
  if (w.aggregate === "min") return Math.min(...values);
  if (w.aggregate === "max") return Math.max(...values);
  const total = values.reduce((a, b) => a + b, 0);
  return w.aggregate === "avg" ? total / values.length : total;
}

function previousValues(data: Dataset, w: BoardWidget) {
  if (!w.groupBy) {
    const index = data.columns.indexOf(w.field ?? "");
    return {
      current: numberAt(data.rows.at(-1), index),
      baseline: numberAt(data.rows.at(-2), index),
    };
  }
  const groups = Array.from(groupRows(data, data.columns.indexOf(w.groupBy)).values());
  function value(rows: Dataset["rows"] | undefined) {
    return rows ? aggregateValue({ ...data, rows }, w) : null;
  }
  return { current: value(groups.at(-1)), baseline: value(groups.at(-2)) };
}

export function boardValue(data: Dataset, w: BoardWidget): number | null {
  return w.compare === "previous" ? previousValues(data, w).current : aggregateValue(data, w);
}

export function boardComparison(data: Dataset, w: BoardWidget) {
  if (!w.compare && !w.compareField) return null;
  const { current, baseline } =
    w.compare === "previous"
      ? previousValues(data, w)
      : {
          current: boardValue(data, w),
          baseline: boardValue(data, { ...w, field: w.compareField }),
        };
  if (current === null || baseline === null) return null;
  const delta = current - baseline;
  const percent = baseline === 0 ? null : (delta / Math.abs(baseline)) * 100;
  return { baseline, delta, percent: Number.isFinite(percent) ? percent : null };
}

export function boardProgress(data: Dataset, w: BoardWidget) {
  if (!w.labelField) {
    const target = w.targetField
      ? boardValue(data, { ...w, field: w.targetField, aggregate: "sum" })
      : (w.target ?? null);
    return [{ label: "", value: boardValue(data, w), target }];
  }
  const label = data.columns.indexOf(w.labelField);
  const field = data.columns.indexOf(w.field ?? "");
  const target = data.columns.indexOf(w.targetField ?? "");
  return data.rows.map((row) => ({
    label: String(row[label] ?? ""),
    value: w.aggregate === "count" ? 1 : numberAt(row, field),
    target: w.target ?? numberAt(row, target),
  }));
}

export function boardTable(data: Dataset, w: BoardWidget): Dataset {
  const columns = [...(w.columns ?? data.columns)];
  const indices = columns.map((c) => data.columns.indexOf(c));
  const sort = data.columns.indexOf(w.sortBy ?? "");
  const rows = [...data.rows];
  if (sort >= 0) {
    rows.sort((a, b) => {
      const x = a[sort];
      const y = b[sort];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      const order =
        typeof x === "number"
          ? typeof y === "number"
            ? x - y
            : -1
          : typeof y === "number"
            ? 1
            : x.localeCompare(y, "en", { numeric: true });
      return w.descending ? -order : order;
    });
  }
  return {
    name: data.name,
    columns,
    rows: rows.slice(0, w.limit).map((row) => indices.map((i) => row[i] ?? null)),
  };
}

export function boardChart(data: Dataset, w: BoardWidget): DashboardChart | null {
  const index = data.columns.indexOf(w.groupBy ?? "");
  if (index < 0) return null;
  const groups = groupRows(data, index);
  const split = data.columns.indexOf(w.seriesBy ?? "");
  const names =
    split >= 0
      ? [...new Set(data.rows.map((r) => String(r[split])))]
      : [w.field ?? w.title, ...(w.extraFields ?? [])];
  if (groups.size > 120 || names.length > 6 || (w.style === "pie" && names.length > 1)) return null;
  const series = names
    .map((name) => {
      const measure = split >= 0 ? w : { ...w, field: name };
      const points = Array.from(groups, ([label, group]) => {
        const rows = split >= 0 ? group.filter((row) => String(row[split]) === name) : group;
        return { label, value: rows.length ? boardValue({ ...data, rows }, measure) : null };
      });
      return {
        name,
        points: w.style === "pie" ? points.filter((p) => p.value != null && p.value > 0) : points,
      };
    })
    .filter((s) => s.points.some((p) => p.value !== null));
  const [primary, ...rest] = series;
  if (!primary) return null;
  return {
    kind: "chart",
    style: w.style ?? "bars",
    unit: w.unit,
    ...primary,
    ...(rest.length ? { series: rest } : {}),
  };
}

type Report = { body: string; board?: DashboardBoardSpec; panels?: { chart?: DashboardChart }[] };

// Keep the inferred board stable across tab changes for the lifetime of this
// snapshot. The reader can then scope filter state to the same immutable version.
const inferredReports = new WeakMap<
  Report,
  { body: string; result: ReturnType<typeof inferBoard> }
>();
function inferReport(content: Report) {
  if (content.board || content.panels?.some((panel) => panel.chart)) return;
  const cached = inferredReports.get(content);
  if (cached?.body === content.body) return cached.result;
  const result = inferBoard(content.body);
  inferredReports.set(content, { body: content.body, result });
  return result;
}

export function resolveDashboardBoard(content: Report) {
  return content.board ?? inferReport(content)?.board;
}

export function boardNarrative(content: Report) {
  return inferReport(content)?.narrative ?? content.body;
}

function additiveColumn(column: string) {
  const words = column
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9%]+/g, " ");
  return !/%|\b(?:percent(?:age)?s?|pct|porcentajes?|por ciento|rates?|tasas?|ratios?|years?|anos?|yyyy|ids?|identifiers?|identificador(?:es)?|codigos?|codes?|sku|uuid|zip|ref|referencias?|serial|ean|isbn|telefono|phone|periodo|period|dni|nif|rank|ranking|fecha|date)\b/.test(
    words,
  );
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
    // Preserve the whole table in Markdown if rollups could be counted twice.
    const rollup = /\b(?:sub[ -]?totals?|totals?|totales|subtotales|overall|acumulado)\b/i;
    if (rows.some((row) => row.some((v) => typeof v === "string" && rollup.test(v)))) return;
    const groupBy = columns[0]!;
    const fields = columns
      .slice(1)
      .filter(
        (column, j) =>
          additiveColumn(column) &&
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
    return {
      board: result.data,
      narrative: [...lines.slice(0, start), "", ...lines.slice(i)].join("\n"),
    };
  }
}
