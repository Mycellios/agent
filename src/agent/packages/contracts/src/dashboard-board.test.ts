import { describe, expect, it } from "vitest";
import { boardBarGeometry, dashboardPlot } from "./dashboard-plot.js";
import {
  boardNarrative,
  boardNumberOptions,
  boardRows,
  boardComparison,
  boardProgress,
  boardTable,
  boardValue,
  boardChart,
  DashboardBoardSpec,
  resolveDashboardBoard,
} from "./dashboard-board.js";
const data = {
  name: "Sales",
  columns: ["Month", "Region", "Price"],
  rows: [
    ["Jan", "North", 4],
    ["Feb", "South", null],
    ["Feb", "North", 6],
    ["Jan", "South", 2],
  ],
};
const metric = { kind: "metric", title: "Price", dataset: "Sales", field: "Price" } as const;
const chart = { ...metric, kind: "chart", groupBy: "Month" } as const;
const board = { datasets: [data], filters: ["Region"], widgets: [metric, chart] };
describe("board presentation", () => {
  it("accepts only built-in palettes and compatible measure formats", () => {
    const widgets = [
      { ...metric, format: "number", unit: "kg" },
      { ...metric, format: "currency", currency: "EUR" },
      { ...metric, kind: "progress", format: "percent", aggregate: "last", target: 1 },
      { ...chart, format: "compact", unit: "kg" },
    ];
    for (const theme of ["forest", "indigo"]) {
      const input = { ...board, theme, widgets };
      expect(DashboardBoardSpec.parse(input)).toEqual(input);
    }
    expect(DashboardBoardSpec.safeParse({ ...board, theme: "url(x)" }).success).toBe(false);
    const count = { kind: "metric", title: "Rows", dataset: "Sales", aggregate: "count" };
    for (const invalid of [
      { ...metric, format: "custom" },
      { ...metric, format: "currency" },
      { ...metric, format: "currency", currency: "eur" },
      { ...metric, format: "currency", currency: "EU" },
      { ...metric, format: "currency", currency: "EUR", unit: "€" },
      { ...metric, currency: "USD" },
      { ...chart, format: "compact", currency: "USD" },
      { ...chart, format: "percent", unit: "%" },
      { ...count, format: "percent" },
      { ...count, format: "currency", currency: "USD" },
      { kind: "table", dataset: "Sales", title: "Data", format: "number" },
      { kind: "text", dataset: "Sales", title: "Note", body: "Text", format: "compact" },
    ]) {
      expect(DashboardBoardSpec.safeParse({ ...board, widgets: [invalid] }).success).toBe(false);
    }
  });

  it("formats raw measures with locale defaults and explicit decimal overrides", () => {
    const format = (value: number, options: Parameters<typeof boardNumberOptions>[0]) =>
      new Intl.NumberFormat("en", boardNumberOptions(options)).format(value);
    expect(format(0.1 + 0.2, {})).toBe("0.3");
    expect(format(1234, { format: "number", decimals: 2 })).toBe("1,234.00");
    expect(format(1234567, { format: "compact" })).toBe("1.2M");
    expect(format(1200, { format: "compact", decimals: 2 })).toBe("1.20K");
    expect(format(12, { format: "currency", currency: "JPY" })).toBe("¥12");
    expect(format(12, { format: "currency", currency: "USD" })).toBe("$12.00");
    expect(format(12, { format: "currency", currency: "USD", decimals: 0 })).toBe("$12");
    expect(format(0.12, { format: "percent" })).toBe("12%");
    expect(format(0.125, { format: "percent", decimals: 2 })).toBe("12.50%");
    const rates = { ...data, rows: [["Jan", "North", 0.12]] };
    const options = { format: "percent", aggregate: "last" } as const;
    expect(boardValue(rates, { ...metric, ...options })).toBe(0.12);
    expect(boardChart(rates, { ...chart, ...options })?.points[0]?.value).toBe(0.12);
  });
});

describe("interactive dashboard", () => {
  it("combines search and shared filters without modifying the report", () => {
    const north = {
      ...data,
      rows: boardRows(
        data,
        "",
        new Map([
          ["Region", "North"],
          ["Missing", "x"],
        ]),
      ),
    };
    expect(boardValue(north, metric)).toBe(10);
    expect(boardValue(north, { ...metric, aggregate: "avg" })).toBe(5);
    expect(boardChart(north, chart)?.points).toEqual([
      { label: "Jan", value: 4 },
      { label: "Feb", value: 6 },
    ]);
    expect(boardRows(data, "FEB", new Map([["Region", "South"]]))).toEqual([
      ["Feb", "South", null],
    ]);
    expect(boardValue(data, metric)).toBe(12);
    expect(boardChart(data, chart)?.points[0]?.value).toBe(6);
    expect(boardValue({ ...data, rows: [] }, metric)).toBeNull();
    expect(
      boardValue(data, { kind: "metric", dataset: "Sales", title: "Rows", aggregate: "count" }),
    ).toBe(4);
    expect(boardValue(data, { ...metric, aggregate: "min" })).toBe(2);
    expect(boardValue(data, { ...metric, aggregate: "max" })).toBe(6);
  });
  it("rejects broken references, mixed measures and executable fields", () => {
    expect(DashboardBoardSpec.parse(board)).toEqual(board);
    for (const bad of [
      { filters: ["unknown"] },
      { datasets: [data, data] },
      { datasets: [{ ...data, rows: [[1]] }] },
      { widgets: [{ ...chart, groupBy: "unknown" }] },
      { widgets: [{ ...metric, kind: "progress", target: 0 }] },
      { widgets: [{ ...metric, field: "Region" }] },
      { widgets: [{ ...metric, script: "x" }] },
    ])
      expect(DashboardBoardSpec.safeParse({ ...board, ...bad }).success).toBe(false);
  });
  it("supports plain tables from earlier agents without parsing code or guessing formatted numbers", () => {
    const body = "| Region | Sales |\n|---|---|\n| East | 42 |\n| West | 23 |";
    expect(boardNarrative({ body: body + "\n## Analysis\nText" }).trim()).toBe("## Analysis\nText");
    expect(resolveDashboardBoard({ body })?.widgets.map((w) => w.kind)).toEqual([
      "metric",
      "chart",
      "table",
    ]);
    expect(resolveDashboardBoard({ body: "~~~md\n" + body + "\n~~~" })).toBeUndefined();
    expect(resolveDashboardBoard({ body: body.replace("42", "42,00 €") })).toBeUndefined();
    expect(resolveDashboardBoard({ body, board })).toBe(board);
    const version = { body };
    const inferred = resolveDashboardBoard(version);
    expect(resolveDashboardBoard(version)).toBe(inferred);
    expect(resolveDashboardBoard({ body })).not.toBe(inferred);
    version.body = "No table";
    expect(resolveDashboardBoard(version)).toBeUndefined();
  });
});

const goals = {
  name: "Sales",
  columns: [...data.columns, "Plan"],
  rows: [
    ["Jan", "North", 0, 5],
    ["Feb", "South", null, 10],
    ["Feb", "North", 6, null],
    ["Mar", "South", 2, 5],
  ],
};
const progress = { ...metric, kind: "progress", targetField: "Plan" } as const;
const table = { kind: "table", dataset: "Sales", title: "Details" } as const;
const spec = { ...board, datasets: [goals] };

const monthly = { ...metric, compare: "previous", groupBy: "Month" } as const;
const count = {
  kind: "metric",
  title: "Rows",
  dataset: "Sales",
  compare: "previous",
  groupBy: "Month",
  aggregate: "count",
} as const;

describe("filtered board calculations", () => {
  it("compares adjacent filtered rows in source order, including gaps and zero", () => {
    const previous = { ...metric, compare: "previous" } as const;
    const north = {
      ...goals,
      rows: boardRows(goals, "", new Map([["Region", " OR "]]), [
        { field: "Region", mode: "search", initial: "South" },
      ]),
    };
    expect(north.rows).toEqual([goals.rows[0], goals.rows[2]]);
    expect(boardValue(north, { ...metric, aggregate: "first" })).toBe(0);
    expect(boardValue(north, previous)).toBe(6);
    expect(boardComparison(north, previous)).toEqual({ baseline: 0, delta: 6, percent: null });
    expect(boardValue(goals, previous)).toBe(2);
    for (const size of [0, 1, 2, 3])
      expect(boardComparison({ ...goals, rows: goals.rows.slice(0, size) }, previous)).toBeNull();
    expect(
      boardValue({ ...goals, rows: goals.rows.slice(0, 2) }, { ...metric, aggregate: "last" }),
    ).toBeNull();
    expect(
      boardComparison(goals, { ...metric, compareField: "Plan", lowerIsBetter: true }),
    ).toEqual({ baseline: 20, delta: -12, percent: -60 });
  });

  it("compares non-contiguous groups in first appearance order after filtering", () => {
    const sales = {
      ...data,
      rows: [
        ["Dec", "North", 3],
        ["Jan", "North", 8],
        ["Jan", "South", 100],
        ["Jan", "North", 4],
        ["Dec", "North", 1],
        ["Feb", "South", 200],
      ],
    };
    const north = { ...sales, rows: boardRows(sales, "", new Map([["Region", "North"]])) };
    expect(boardValue(north, monthly)).toBe(12);
    expect(boardComparison(north, monthly)).toEqual({ baseline: 4, delta: 8, percent: 200 });
    for (const [aggregate, current, baseline] of [
      ["sum", 12, 4],
      ["avg", 6, 2],
      ["min", 4, 1],
      ["max", 8, 3],
      ["first", 8, 3],
      ["last", 4, 1],
    ] as const) {
      const widget = { ...monthly, aggregate };
      expect(DashboardBoardSpec.safeParse({ ...board, widgets: [widget] }).success).toBe(true);
      expect(boardValue(north, widget)).toBe(current);
      expect(boardComparison(north, widget)?.baseline).toBe(baseline);
    }
    const last = { ...metric, compare: "previous", aggregate: "last" } as const;
    expect(boardValue(north, last)).toBe(1);
    expect(boardComparison(north, last)).toEqual({ baseline: 4, delta: -3, percent: -75 });
  });

  it("keeps empty periods, missing endpoints and zero baselines distinct", () => {
    const gap = { ...goals, rows: goals.rows.filter((row) => row[2] !== 6) };
    expect(boardValue(gap, monthly)).toBe(2);
    expect(boardComparison(gap, monthly)).toBeNull();
    expect(boardComparison(goals, { ...monthly, aggregate: "first" })).toBeNull();
    const throughFeb = { ...goals, rows: goals.rows.slice(0, 3) };
    expect(boardComparison(throughFeb, monthly)).toEqual({ baseline: 0, delta: 6, percent: null });
    const missing = { ...goals, rows: goals.rows.slice(0, 2) };
    expect(boardValue(missing, monthly)).toBeNull();
    expect(boardComparison(missing, monthly)).toBeNull();
    expect(DashboardBoardSpec.safeParse({ ...spec, widgets: [count, monthly] }).success).toBe(true);
    expect(boardComparison(throughFeb, count)).toEqual({ baseline: 1, delta: 1, percent: 100 });
    const single = { ...goals, rows: goals.rows.slice(1, 3) };
    expect(boardValue(single, count)).toBe(2);
    expect(boardComparison(single, count)).toBeNull();
    for (const widget of [count, monthly]) {
      expect(boardValue({ ...goals, rows: [] }, widget)).toBeNull();
      expect(boardComparison({ ...goals, rows: [] }, widget)).toBeNull();
    }
  });

  it("keeps per-row missing values and sums only filtered targets", () => {
    expect(boardProgress(goals, { ...progress, labelField: "Region" })).toEqual([
      { label: "North", value: 0, target: 5 },
      { label: "South", value: null, target: 10 },
      { label: "North", value: 6, target: null },
      { label: "South", value: 2, target: 5 },
    ]);
    expect(boardProgress({ ...goals, rows: goals.rows.slice(2) }, progress)).toEqual([
      { label: "", value: 8, target: 5 },
    ]);
    expect(boardProgress({ ...goals, rows: [] }, progress)).toEqual([
      { label: "", value: null, target: null },
    ]);
  });

  it("sorts numerically before projecting and limiting, preserving ties and placing nulls last", () => {
    const view = { ...table, sortBy: "Plan", columns: ["Region", "Month"] };
    expect(boardTable(goals, view).rows).toEqual([
      ["North", "Jan"],
      ["South", "Mar"],
      ["South", "Feb"],
      ["North", "Feb"],
    ]);
    expect(boardTable(goals, { ...view, descending: true, limit: 1 })).toEqual({
      name: "Sales",
      columns: view.columns,
      rows: [["South", "Feb"]],
    });
    expect(goals.rows[0]).toEqual(["Jan", "North", 0, 5]);
  });

  it("aligns sparse series and distinguishes a missing group from a zero or a count", () => {
    const split = boardChart(goals, { ...chart, seriesBy: "Region" });
    expect(split?.name).toBe("North");
    expect(split?.points.map((p) => p.value)).toEqual([0, 6, null]);
    expect(split?.series).toEqual([
      {
        name: "South",
        points: [
          { label: "Jan", value: null },
          { label: "Feb", value: null },
          { label: "Mar", value: 2 },
        ],
      },
    ]);
    const count = boardChart(goals, {
      ...chart,
      field: undefined,
      aggregate: "count",
      seriesBy: "Region",
    });
    expect(count?.points.map((p) => p.value)).toEqual([1, 1, null]);
    const extra = boardChart(goals, { ...chart, extraFields: ["Plan"] });
    expect(extra?.name).toBe("Price");
    expect(extra?.series?.[0]?.points.map((p) => p.value)).toEqual([5, 10, 5]);
    expect(boardChart({ ...goals, rows: [] }, chart)).toBeNull();
  });
});

describe("board admission and legacy reports", () => {
  it("accepts display options and rejects invalid references, limits and conflicting modes", () => {
    const text = { ...table, kind: "text", body: "Notes", width: "quarter", caption: "Context" };
    expect(
      DashboardBoardSpec.safeParse({
        ...spec,
        filterOptions: [{ field: "Region", label: "Area", initial: "North" }],
        widgets: [
          text,
          progress,
          { ...metric, compare: "previous", decimals: 6 },
          { ...chart, extraFields: ["Plan"] },
          { ...table, columns: ["Month"], limit: 1 },
        ],
      }).success,
    ).toBe(true);
    for (const widget of [
      { ...text, body: " " },
      { ...text, field: "Price" },
      { ...metric, decimals: 7 },
      { ...metric, groupBy: "Month" },
      { ...metric, groupBy: "Month", compareField: "Plan" },
      { ...monthly, compareField: "Plan" },
      { ...monthly, groupBy: "missing" },
      { ...monthly, groupBy: "Plan" },
      { ...monthly, aggregate: "count" },
      { ...metric, compare: "previous", aggregate: "sum" },
      { ...count, groupBy: undefined },
      { ...metric, compareField: "Region" },
      { ...metric, compare: "previous", compareField: "Plan" },
      { ...progress, target: 1 },
      { ...progress, labelField: "missing" },
      { ...progress, targetField: "Region" },
      { ...chart, extraFields: ["Price"] },
      { ...chart, extraFields: ["Plan"], seriesBy: "Region" },
      { ...chart, seriesBy: "Region", style: "pie" },
      { ...chart, seriesBy: "missing" },
      { ...table, columns: ["Month", "Month"] },
      { ...table, sortBy: "missing" },
      { ...table, descending: true },
      { ...table, limit: 1001 },
    ])
      expect(DashboardBoardSpec.safeParse({ ...spec, widgets: [widget] }).success).toBe(false);
    for (const filterOptions of [
      [{ field: "Month" }],
      [{ field: "Region", initial: "missing" }],
      [{ field: "Region" }, { field: "Region" }],
    ])
      expect(DashboardBoardSpec.safeParse({ ...spec, filterOptions }).success).toBe(false);
    for (const size of [6, 7]) {
      const rows = Array.from({ length: size }, (_, i) => ["Jan", String(i), i]);
      expect(
        DashboardBoardSpec.safeParse({
          ...board,
          datasets: [{ ...data, rows }],
          widgets: [{ ...chart, seriesBy: "Region" }],
        }).success,
      ).toBe(size === 6);
    }
  });

  it("keeps ambiguous Markdown intact and never duplicates an existing chart", () => {
    const body = "Region | Sales\n---|---\nEast | 10\nWest | 20";
    for (const raw of [
      body + "\n**Total** | 30",
      body + "\nSubtotal | 30",
      ...["Año", "Year", "Customer ID", "userId", "Código", "Margen %", "Porcentaje", "Rate"].map(
        (field) => body.replace("Sales", field),
      ),
    ]) {
      expect(resolveDashboardBoard({ body: raw })).toBeUndefined();
      expect(boardNarrative({ body: raw })).toBe(raw);
    }
    const report = { body, panels: [{ chart: boardChart(data, chart)! }] };
    expect(resolveDashboardBoard(report)).toBeUndefined();
    expect(boardNarrative(report)).toBe(body);
    const mixed = "Region | ID | Sales\n---|---|---\nEast | 123 | 10";
    const inferred = resolveDashboardBoard({ body: mixed });
    expect(inferred?.widgets.map((w) => w.field)).toEqual(["Sales", "Sales", undefined]);
    expect(inferred?.datasets[0]?.columns).toEqual(["Region", "ID", "Sales"]);
  });
});

describe("dashboard bar layouts", () => {
  const weekly = {
    name: "Sales",
    columns: ["Month", "Price", "Local", "Online"],
    rows: [
      ["Jan", 4, 3, -5],
      ["Feb", -2, -6, 8],
      ["Mar", null, 0, null],
    ],
  };
  const bars = { ...chart, extraFields: ["Local", "Online"], stacked: true, horizontal: true };
  const report = { datasets: [weekly], filters: [], widgets: [bars] };
  it("uses separate stacks on either side of zero without filling gaps", () => {
    expect(DashboardBoardSpec.safeParse(report).success).toBe(true);
    const rendered = boardChart(weekly, bars)!;
    const stacked = boardBarGeometry(rendered, true);
    expect(stacked.min).toBe(-8);
    expect(stacked.max).toBe(8);
    expect(stacked.bars.filter((bar) => bar.index === 0)).toEqual([
      { index: 0, series: 0, from: 0, to: 4 },
      { index: 0, series: 1, from: 4, to: 7 },
      { index: 0, series: 2, from: 0, to: -5 },
    ]);
    expect(stacked.bars.filter((bar) => bar.index === 2)).toEqual([
      { index: 2, series: 1, from: 0, to: 0 },
    ]);
    const grouped = boardBarGeometry(rendered, false);
    expect(grouped.min).toBe(-6);
    expect(grouped.bars.every((bar) => bar.from === 0)).toBe(true);
    const horizontal = dashboardPlot(rendered, bars);
    const vertical = dashboardPlot(rendered, { stacked: true });
    expect(horizontal).toHaveLength(6);
    expect(vertical).toHaveLength(6);
    expect(horizontal[0]?.d).not.toBe(vertical[0]?.d);
    expect(JSON.stringify([...horizontal, ...vertical])).not.toMatch(/NaN|Infinity|undefined/);
  });
  it("keeps non-additive aggregates and non-bar charts out of stacks", () => {
    for (const invalid of [
      { ...bars, aggregate: "avg" },
      { ...bars, aggregate: "max" },
      { ...bars, style: "line" },
      { ...chart, stacked: true },
      { ...chart, horizontal: true, style: "pie" },
    ])
      expect(DashboardBoardSpec.safeParse({ ...report, widgets: [invalid] }).success).toBe(false);
  });
});
