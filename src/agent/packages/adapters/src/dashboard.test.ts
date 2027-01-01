import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { type Prisma } from "@mycellios/db";
import { DashboardAction } from "@mycellios/contracts";
import { dashboardToolHelp, lookupDashboard } from "./dashboard.js";
import { DashboardWrite, readDashboardSnapshot } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { builtinAgentTools } from "./builtin-tools.js";
import { dashboardSnapshot } from "./dashboard.js";

describe("dashboard tool", () => {
  it("keeps chart details on demand and validates every advertised example", () => {
    const tool = builtinAgentTools.find((candidate) => candidate.name === "dashboard")!;
    expect(tool.inputSchema.properties).toHaveProperty(
      "action.enum",
      expect.arrayContaining(["help"]),
    );
    expect(DashboardAction.safeParse({ action: "help" }).success).toBe(true);
    expect(DashboardAction.safeParse({ action: "help", publish: true }).success).toBe(false);
    const { examples, chartStyles, liveSources } = dashboardToolHelp();
    expect(chartStyles).toContain("sankey");
    expect(liveSources).toContain("completed_runs");
    expect(Object.keys(examples).sort()).toEqual(
      DashboardWrite.shape.content.options.map((schema) => schema.shape.kind.value).sort(),
    );
    for (const content of Object.values(examples)) {
      expect(DashboardAction.safeParse({ key: "week", title: "Week", content }).success).toBe(true);
    }
  });
  it("offers a bounded declarative input, with no execution or publishing fields", () => {
    expect(builtinAgentTools.find((tool) => tool.name === "dashboard")).toBeDefined();
    const item = {
      key: "week",
      title: "Week",
      content: { kind: "live", source: "messages" },
    };
    expect(DashboardWrite.safeParse(item).success).toBe(true);
    expect(DashboardWrite.safeParse({ ...item, publish: true }).success).toBe(false);
    expect(
      DashboardWrite.safeParse({
        ...item,
        content: { ...item.content, command: "ignored" },
      }).success,
    ).toBe(false);
    expect(DashboardWrite.safeParse({ ...item, key: "../foreign" }).success).toBe(false);
    expect(
      DashboardWrite.safeParse({
        ...item,
        content: { kind: "html", body: "x".repeat(256001) },
      }).success,
    ).toBe(false);
  });
  it("round trips reports without executing markup in the share document", () => {
    const entry = DashboardWrite.parse({
      key: "week",
      title: "Órbita </h1><script>",
      content: {
        kind: "html",
        body: "<script>void 0</script><h2>Resumen</h2>",
        choices: ["Sí", "No"],
      },
    });
    const bytes = dashboardSnapshot(entry);
    expect(bytes.toString()).toContain('iframe sandbox=""');
    expect(bytes.toString()).not.toContain("<script>");
    expect(readDashboardSnapshot(bytes.toString("base64"))).toEqual(entry);
    expect(() => readDashboardSnapshot(btoa("<html></html>"))).toThrow();
  });
});

describe("dashboard visualizations", () => {
  const points = [
    { label: "A", value: 2 },
    { label: "B", value: 5 },
    { label: "C", value: 4 },
  ];
  const entry = (style: string, rows: unknown = points) => ({
    key: "week",
    title: "Week",
    content: { kind: "chart", style, points: rows },
  });
  it.each([
    "line",
    "area",
    "bar",
    "bars",
    "pie",
    "radar",
    "funnel",
    "scatter",
    "heatmap",
    "gauge",
    "mixed",
    "waterfall",
    "lollipop",
    "gain-loss",
    "rings",
    "radial",
  ])("renders %s without nonfinite coordinates", (style) => {
    const data = DashboardWrite.parse(
      entry(style, style === "scatter" ? points.map((p, x) => ({ ...p, x })) : points),
    );
    const html = dashboardSnapshot(data).toString();
    expect(html).toContain("<svg");
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    expect(html).toContain("<table");
  });
  it.each([
    ["box", { low: 1, q1: 2, q3: 6, high: 8 }],
    ["band", { low: 1, high: 8 }],
    ["candlestick", { open: 3, low: 1, high: 8 }],
    ["gantt", { start: 1, end: 4 }],
    ["sankey", { target: "D" }],
  ] as const)("renders %s and rejects incomplete rows", (style, extra) => {
    expect(DashboardWrite.safeParse(entry(style)).success).toBe(false);
    expect(
      dashboardSnapshot(
        DashboardWrite.parse(
          entry(
            style,
            points.map((p) => ({ ...p, ...extra })),
          ),
        ),
      ).toString(),
    ).toContain("<svg");
  });
  it("rejects circular flows and malformed ranges", () => {
    expect(
      DashboardWrite.safeParse(
        entry(
          "sankey",
          points.map((p, i) => ({ ...p, target: ["B", "C", "A"][i] })),
        ),
      ).success,
    ).toBe(false);
    expect(
      DashboardWrite.safeParse(
        entry(
          "gantt",
          points.map((p) => ({ ...p, start: 4, end: 1 })),
        ),
      ).success,
    ).toBe(false);
  });
  it("displays Markdown and an embedded chart safely", () => {
    const data = DashboardWrite.parse({
      key: "demo",
      title: "Demo",
      content: {
        kind: "markdown",
        body: "**Hi**\n\n## Week\n<script>bad()</script>",
        panels: [{ section: 1, chart: entry("line").content, choices: ["Yes"] }],
      },
    });
    const html = dashboardSnapshot(data).toString();
    expect(html).toContain("<strong>Hi</strong>");
    expect(html).toContain("<svg");
    expect(html).not.toContain("<script>");
  });
});

it("renders aligned series with gaps and refuses misaligned labels", () => {
  const points = [
    { label: "Jan", value: 2 },
    { label: "Feb", value: null },
    { label: "Mar", value: 5 },
  ];
  const entry = {
    key: "week",
    title: "Week",
    content: {
      kind: "chart",
      style: "mixed",
      points,
      series: [{ name: "Goal", points }],
    },
  };
  expect(dashboardSnapshot(DashboardWrite.parse(entry)).toString()).toContain("Goal");
  expect(
    DashboardWrite.safeParse({
      ...entry,
      content: { ...entry.content, points: points.slice(1) },
    }).success,
  ).toBe(false);
});

it("allows scoped list/read/show and validated full updates only", async () => {
  const pg = new PGlite();
  const scope = {
    spaceId: "s",
    userId: "u",
    threadId: "t",
    botId: "b",
    operationId: "op",
  };
  const entry = DashboardWrite.parse({
    title: "Private",
    key: "abc",
    content: { kind: "number", value: 3 },
  });
  expect(DashboardAction.safeParse({ ...entry, action: "update" }).success).toBe(true);
  expect(DashboardAction.safeParse({ action: "show", key: "abc", threadId: "other" }).success).toBe(
    false,
  );
  expect(DashboardAction.safeParse({ action: "publish", key: "abc" }).success).toBe(false);
  try {
    const name =
      "panel-abc-" +
      createHash("sha256")
        .update(JSON.stringify(["t", "abc"]))
        .digest("hex") +
      ".html";
    await pg.exec(`
 CREATE TABLE artifacts(id text,name text,description text,version int,"storageKey" text,"rootArtifactId" text,"createdAt" timestamptz,"runId" text,"spaceId" text,"botId" text,"userId" text,"memberUserId" text,"groupId" text,"clientNonce" text);
 CREATE TABLE runs(id text,"spaceId" text,"botId" text,"userId" text,"threadId" text);
 INSERT INTO runs VALUES ('r','s','b','u','t');
 INSERT INTO artifacts VALUES('version','${name}','Private',2,'store','family',now(),'r','s','b','u',null,null,'mico-panel:static:version');`);
    const deps = {
      prisma: {
        $queryRaw: async (sql: Prisma.Sql) => (await pg.query(sql.text, sql.values)).rows,
      },
      artifacts: { get: async () => dashboardSnapshot(entry) },
    } as unknown as Parameters<typeof lookupDashboard>[0];
    expect(await lookupDashboard(deps, scope)).toEqual({
      items: [{ title: "Private", key: "abc", version: 2 }],
    });
    expect(await lookupDashboard(deps, scope, "abc")).toEqual({
      entry,
      version: 2,
      open: "/app/b?view=dashboard&card=family",
    });
    for (const field of ["threadId", "spaceId", "botId", "userId"]) {
      expect(await lookupDashboard(deps, { ...scope, [field]: "other" })).toEqual({ items: [] });
    }
  } finally {
    await pg.close();
  }
});

it("saves a complete interactive board in one version and escapes the static export", () => {
  const content = dashboardToolHelp().board.example;
  content.board.datasets[0]!.rows[0]![0] = "<img src=x>";
  const entry = DashboardWrite.parse({ key: "sales", title: "Sales", content });
  const bytes = dashboardSnapshot(entry);
  expect(readDashboardSnapshot(bytes.toString("base64"))).toEqual(entry);
  expect(bytes.toString()).toContain("60 / 80");
  expect(bytes.toString()).toContain("&lt;img src=x&gt;");
  expect(bytes.toString()).not.toContain("<img src=x>");
});

it("prints the author's table view and comparisons independently of the viewer's filters", () => {
  const shared = { dataset: "sales", field: "Amount" };
  const entry = DashboardWrite.parse({
    key: "results",
    title: "Regional review",
    content: {
      kind: "markdown",
      body: "## Next steps\nReview targets.",
      board: {
        datasets: [
          {
            name: "sales",
            columns: ["Region", "Amount", "Plan", "Internal"],
            rows: [
              ["East", 24, 20, "hidden-a"],
              ["West", 36, 30, "hidden-b"],
            ],
          },
        ],
        filters: ["Region"],
        filterOptions: [{ field: "Region", initial: "East" }],
        widgets: [
          {
            ...shared,
            kind: "metric",
            title: "Revenue",
            compareField: "Plan",
            changeLabel: "vs <plan>",
            decimals: 1,
          },
          { ...shared, kind: "progress", title: "Pace", targetField: "Plan", labelField: "Region" },
          {
            kind: "text",
            dataset: "sales",
            title: "Notes",
            body: "<b>Private & safe</b>",
            caption: "<summary>",
          },
          {
            kind: "table",
            dataset: "sales",
            title: "Highest",
            columns: ["Amount", "Region"],
            sortBy: "Amount",
            descending: true,
            limit: 1,
          },
        ],
      },
    },
  });
  const snapshot = dashboardSnapshot(entry);
  const html = snapshot.toString().split("-->")[1]!;
  expect(html).toContain("60.0");
  expect(html).toContain("vs &lt;plan&gt; · +10.0 (20%)");
  expect(html).toContain("East · 24 / 20");
  expect(html).toContain("West · 36 / 30");
  expect(html).toContain("&lt;b&gt;Private &amp; safe&lt;/b&gt;");
  expect(html).toContain("&lt;summary&gt;");
  expect(html).toContain("<th>Amount</th><th>Region</th>");
  expect(html).toContain("<tbody><tr><td>36</td><td>West</td></tr></tbody>");
  expect(html).not.toMatch(/Internal|hidden-[ab]|<summary>|<b>/);
  expect(readDashboardSnapshot(snapshot.toString("base64"))).toEqual(entry);
});

it("keeps gaps and zero baselines distinct in a shared multi-series report", () => {
  const entry = DashboardWrite.parse({
    key: "volume",
    title: "Orders",
    content: {
      kind: "markdown",
      body: "Volumes",
      board: {
        datasets: [
          {
            name: "orders",
            columns: ["Day", "Online", "Local"],
            rows: [
              ["Mon", 0, 5],
              ["Tue", 6, null],
            ],
          },
        ],
        filters: [],
        widgets: [
          {
            kind: "metric",
            dataset: "orders",
            title: "Online",
            field: "Online",
            compare: "previous",
          },
          {
            kind: "chart",
            dataset: "orders",
            title: "Orders",
            field: "Online",
            groupBy: "Day",
            extraFields: ["Local"],
          },
        ],
      },
    },
  });
  const html = dashboardSnapshot(entry).toString().split("-->")[1]!;
  expect(html).toContain("<th>Local</th><td>Tue</td><td>—");
  expect(html).toContain("<th>Online</th><td>Mon</td><td>0");
  expect(html).toContain("<p>+6</p>");
  expect(html).not.toMatch(/NaN|Infinity|undefined/);
});

it("freezes grouped period totals across all regions when sharing a report", () => {
  const entry = DashboardWrite.parse({
    key: "monthly",
    title: "Monthly totals",
    content: {
      kind: "markdown",
      body: "Sales by period",
      board: {
        datasets: [
          {
            name: "sales",
            columns: ["Month", "Region", "Amount"],
            rows: [
              ["March", "North", 80],
              ["April", "North", 120],
              ["April", "South", 40],
            ],
          },
        ],
        filters: ["Region"],
        filterOptions: [{ field: "Region", initial: "North" }],
        widgets: [
          {
            kind: "metric",
            dataset: "sales",
            field: "Amount",
            title: "Latest month",
            groupBy: "Month",
            compare: "previous",
            changeLabel: "Last month",
          },
        ],
      },
    },
  });
  const snapshot = dashboardSnapshot(entry);
  const html = snapshot.toString().split("-->")[1]!;
  expect(html).toContain("<h2>Latest month</h2>160<p>Last month · +80 (100%)</p>");
  expect(readDashboardSnapshot(snapshot.toString("base64"))).toEqual(entry);
});

it("freezes formatted totals, deltas, targets and chart values without viewer filters", () => {
  const sales = { dataset: "sales", field: "Amount" };
  const entry = DashboardWrite.parse({
    key: "formatted",
    title: "Sales",
    content: {
      kind: "markdown",
      body: "Summary",
      board: {
        theme: "indigo",
        datasets: [
          {
            name: "sales",
            columns: ["Region", "Amount", "Rate", "Internal"],
            rows: [
              ["East", 1000, 0.1, "hidden-a"],
              ["<West>", 1250, 0.12, "hidden-b"],
            ],
          },
        ],
        filters: ["Region"],
        filterOptions: [{ field: "Region", label: "Viewer only", initial: "East" }],
        widgets: [
          {
            ...sales,
            kind: "metric",
            title: "Revenue",
            format: "currency",
            currency: "USD",
            compare: "previous",
          },
          {
            kind: "progress",
            dataset: "sales",
            field: "Rate",
            title: "Conversion",
            aggregate: "last",
            format: "percent",
            decimals: 1,
            target: 0.15,
          },
          {
            ...sales,
            kind: "chart",
            title: "Regions",
            groupBy: "Region",
            format: "compact",
            unit: "<kg>",
          },
          { ...sales, kind: "metric", title: "Grouped", format: "number" },
          { ...sales, kind: "metric", title: "Legacy" },
          { kind: "table", title: "Visible", dataset: "sales", columns: ["Region"] },
        ],
      },
    },
  });
  const snapshot = dashboardSnapshot(entry);
  const html = snapshot.toString().split("-->")[1]!;
  expect(html).toContain("<h2>Revenue</h2>$1,250.00<p>+$250.00 (25%)</p>");
  expect(html).toContain("<p>12.0% / 15.0%</p>");
  expect(html).toContain("<td>&lt;West&gt;</td><td>1.3K &lt;kg&gt;</td>");
  expect(html).toContain("<h2>Grouped</h2>2,250<h2>Legacy</h2>2250");
  expect(html).not.toMatch(/Viewer only|Internal|hidden-[ab]|<West>|<kg>|indigo/);
  expect(readDashboardSnapshot(snapshot.toString("base64"))).toEqual(entry);
});
