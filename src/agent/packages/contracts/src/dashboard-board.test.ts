import { describe, expect, it } from "vitest";
import {
  boardNarrative,
  boardRows,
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
  });
});
