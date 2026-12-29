import { dashboardMarkdownHtml } from "@mycellios/core/message-quote";
import { Prisma } from "@mycellios/db";
import { createHash } from "node:crypto";
import {
  type DashboardWrite,
  type DashboardBoardSpec,
  type BoardWidget,
  boardChart,
  boardComparison,
  boardNumberOptions,
  boardProgress,
  boardTable,
  boardValue,
  dashboardChartStyles,
  dashboardLiveSources,
  type DashboardChart,
  chartSeries,
  dashboardSections,
  dashboardPlot,
  readDashboardSnapshot,
} from "@mycellios/contracts";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

/** Return one small example per format only when the model requests the guide. */
export function dashboardToolHelp() {
  const examples = {
    number: { kind: "number", value: 42, unit: "kg", delta: 2, trend: [40, 42] },
    group: {
      kind: "group",
      style: "bars",
      metrics: [
        { label: "A", value: 2 },
        { label: "B", value: 3 },
      ],
    },
    note: { kind: "note", body: "Text" },
    chart: {
      kind: "chart",
      style: "line",
      points: [
        { label: "Mon", value: 2 },
        { label: "Tue", value: 3 },
      ],
    },
    live: { kind: "live", source: "messages", refreshSeconds: 60 },
    markdown: {
      kind: "markdown",
      body: "## Plan\nReview",
      panels: [{ section: 1, choices: ["Approve", "Revise"] }],
    },
    html: { kind: "html", body: "<p>Report</p>" },
  } satisfies Record<DashboardWrite["content"]["kind"], DashboardWrite["content"]>;
  return {
    examples,
    board: {
      usage:
        "For a complete interactive dashboard, save ONE markdown report with a board and concise analysis in body. Use only authorized, verified data. Ask for missing inputs. Do not duplicate datasets in prose. Filters affect all datasets with the same column. Search, sortable tables and CSV are built in. Update the same key to refresh.",
      limits:
        "Up to 6 named datasets, each with 1-24 unique columns, 1-1000 rows of text, numbers or null. Up to 6 filter column names and 24 widgets. Keep content below 100000 JSON characters. Use numeric cells, never formatted strings for measures.",
      widgets:
        "Each widget needs title and dataset. Optional caption and width (quarter/half/full). For measurements: field and aggregate (sum by default, avg, min, max, first, last or count to count rows without field), optional unit and decimals (0-6). Use text with a plain body for narrative. Never sum ratios or identifiers.",
      formatting:
        "Optional board.theme: forest (green/ochre) or indigo (blue/violet). Metric, progress and chart widgets accept format: number (default), compact, currency or percent. Only currency requires currency (3 uppercase letters, e.g. EUR). Omit unit and count for currency or percent. Use fractions for percent (0.12 = 12%), with an explicit aggregate such as last or avg, never sum.",
      filters:
        "filters is an array of column names. Optional filterOptions entries: {field, label?, mode?: select/search, initial?}. Filters apply to the viewer only. Shared reports contain the unfiltered saved version, so exclude private columns and rows from the data itself.",
      metrics:
        "metric: compareField compares the same aggregate with another column. Or set compare to previous to compare the last two rows. When several rows belong to each period, also set groupBy to its column (e.g. Month) to compare the last two period aggregates. Order periods oldest to newest. Optional changeLabel, lowerIsBetter. progress: target is a positive number or use targetField for a column. Add labelField for one progress bar per row. Never invent goals.",
      charts:
        "chart: groupBy with up to 120 categories; style bars/line/area/pie. For up to 6 aligned series use extraFields (other numeric columns) or seriesBy (split by category), except pie. For bars only, set horizontal: true for long category labels, stacked: true to stack additive series in the same units (sum or count). table: optional columns in display order, sortBy, descending and limit.",
      example: {
        kind: "markdown",
        body: "## Review\nCompare the regions.",
        board: {
          theme: "forest",
          datasets: [
            {
              name: "orders",
              columns: ["Region", "Revenue", "Previous"],
              rows: [
                ["East", 24, 18],
                ["West", 36, 32],
              ],
            },
          ],
          filters: ["Region"],
          widgets: [
            {
              kind: "metric",
              title: "Revenue",
              dataset: "orders",
              field: "Revenue",
              format: "currency",
              currency: "EUR",
              compareField: "Previous",
            },
            { kind: "progress", title: "Goal", dataset: "orders", field: "Revenue", target: 80 },
            {
              kind: "chart",
              title: "By region",
              dataset: "orders",
              groupBy: "Region",
              field: "Revenue",
              style: "bars",
              extraFields: ["Previous"],
            },
            { kind: "table", title: "Orders", dataset: "orders" },
          ],
        },
      } satisfies DashboardWrite["content"],
    },
    chartStyles: dashboardChartStyles,
    liveSources: dashboardLiveSources,
    usage:
      "Use real data, never sample values. Omit action to save or use update for an existing key. Give a full replacement with a stable lowercase slug key (max 48), title and one content object. Link the returned open URL. Never publish.",
    charts:
      "Use up to 120 points with label and value (null for a gap). Optional series: [{name, points, style}] with matching labels, style bar/line/area. Sankey: label is source, target destination. Gantt: start/end. Scatter: x. Box: low/q1/value/q3/high. Candlestick: open/low/high, value is close. Band: low/high. Group styles: bars or rings.",
    reports:
      "Prefer Markdown. Section 0 is the introduction, 1 the first ## heading. Panels can include a chart and choices. Owner choices return in chat. HTML must be static without scripts or external resources.",
    live: "model_usage counts model calls in this chat. open_tasks counts this Mico's open task chats.",
  };
}

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function snapshotFormatter(widget?: BoardWidget) {
  const formatter = widget?.format ? new Intl.NumberFormat("en", boardNumberOptions(widget)) : null;
  return (value: number | null) => {
    if (value === null) return "—";
    if (formatter) return formatter.format(value);
    if (widget?.decimals != null) return value.toFixed(widget.decimals);
    // Preserve legacy chart precision and suppress arithmetic noise in totals.
    return widget && widget.kind !== "chart"
      ? String(Number(value.toPrecision(15)))
      : String(value);
  };
}

function printChart(chart: DashboardChart, widget?: BoardWidget) {
  const format = snapshotFormatter(widget);
  const paths = dashboardPlot(chart, widget)
    .map(
      (m) =>
        `<path d="${m.d}" fill="${m.fill ? m.color : "none"}" stroke="${m.fill ? "none" : m.color}" stroke-width="${m.width}" stroke-linecap="round" opacity="${m.opacity}"/>`,
    )
    .join("");
  const rows = chartSeries(chart)
    .map((row) =>
      row.points
        .map(
          (p) =>
            "<tr><th>" +
            escapeHtml(row.name) +
            "</th><td>" +
            escapeHtml(p.label) +
            "</td><td>" +
            escapeHtml(format(p.value) + " " + (chart.unit ?? "")) +
            "</td><td>" +
            escapeHtml(
              Object.entries(p)
                .filter(([key]) => key !== "label" && key !== "value")
                .map(([key, v]) => key + " " + v)
                .join(" · "),
            ) +
            "</td></tr>",
        )
        .join(""),
    )
    .join("");
  return '<svg viewBox="0 0 600 280" width="100%">' + paths + "</svg><table>" + rows + "</table>";
}

// A share is a fixed version. Apply the author's column projection, sort order
// and row limit, but never include a viewer's transient search or filters.
function printBoard(board: DashboardBoardSpec) {
  return board.widgets
    .map((widget) => {
      const data = board.datasets.find((d) => d.name === widget.dataset)!;
      const heading =
        "<h2>" +
        escapeHtml(widget.title) +
        "</h2>" +
        (widget.caption ? "<p>" + escapeHtml(widget.caption) + "</p>" : "");
      if (widget.kind === "text") {
        return heading + "<pre>" + escapeHtml(widget.body ?? "") + "</pre>";
      }
      if (widget.kind === "chart") {
        const chart = boardChart(data, widget);
        return heading + (chart ? printChart(chart, widget) : "—");
      }
      if (widget.kind === "table") {
        const table = boardTable(data, widget);
        const header = table.columns.map((c) => "<th>" + escapeHtml(c) + "</th>").join("");
        const rows = table.rows.map((row) => {
          const cells = row.map((c) => {
            const value =
              typeof c === "number" && widget.decimals !== undefined
                ? c.toFixed(widget.decimals)
                : String(c ?? "—");
            return "<td>" + escapeHtml(value) + "</td>";
          });
          return "<tr>" + cells.join("") + "</tr>";
        });
        return (
          heading +
          "<table><thead><tr>" +
          header +
          "</tr></thead><tbody>" +
          rows.join("") +
          "</tbody></table>"
        );
      }
      const format = snapshotFormatter(widget);
      const suffix = widget.unit ? " " + escapeHtml(widget.unit) : "";
      if (widget.kind === "progress") {
        const bars = boardProgress(data, widget).map(({ label, value, target }) => {
          const text =
            (label ? escapeHtml(label) + " · " : "") +
            escapeHtml(format(value)) +
            " / " +
            escapeHtml(format(target)) +
            suffix;
          return "<p>" + text + "</p>";
        });
        return heading + bars.join("");
      }
      const value = boardValue(data, widget);
      const change = boardComparison(data, widget);
      const total = escapeHtml(format(value)) + (value == null ? "" : suffix);
      if (!change) return heading + total;
      const percent = change.percent == null ? "" : " (" + Number(change.percent.toFixed(2)) + "%)";
      const label = widget.changeLabel ?? widget.compareField ?? "";
      return (
        heading +
        total +
        "<p>" +
        (label ? escapeHtml(label) + " · " : "") +
        (change.delta > 0 ? "+" : "") +
        escapeHtml(format(change.delta)) +
        suffix +
        percent +
        "</p>"
      );
    })
    .join("");
}

// An immutable, self-contained snapshot. Never include the thread, model context,
// response drafts or the owner's identifiers in the shareable file.
export function dashboardSnapshot(entry: DashboardWrite) {
  const { content } = entry;
  const body = (() => {
    switch (content.kind) {
      case "html":
        return (
          '<iframe sandbox="" referrerpolicy="no-referrer" srcdoc="' +
          escapeHtml(
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\">" +
              content.body,
          ) +
          '"></iframe>'
        );
      case "markdown":
        return (
          (content.board ? printBoard(content.board) : "") +
          dashboardSections(content.body)
            .map((section, i) => {
              const chart = content.panels?.find((p) => p.section === i)?.chart;
              return (
                (section.title ? "<h2>" + escapeHtml(section.title) + "</h2>" : "") +
                dashboardMarkdownHtml(section.body) +
                (chart ? printChart(chart) : "")
              );
            })
            .join("")
        );
      case "group":
        return content.metrics
          .map((m) => "<p>" + escapeHtml(m.label + " · " + m.value + " " + (m.unit ?? "")) + "</p>")
          .join("");
      case "note":
        return "<pre>" + escapeHtml(content.body) + "</pre>";
      case "number":
        return escapeHtml(String(content.value) + " " + (content.unit ?? ""));
      case "chart":
        return printChart(content);
      case "live":
        return "—";
    }
  })();
  return Buffer.from(
    "<!doctype html><!--mico-panel:" +
      Buffer.from(JSON.stringify(entry)).toString("base64") +
      '--><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{max-width:60rem;margin:auto;padding:2rem;font:16px/1.6 system-ui;overflow-wrap:anywhere}pre{white-space:pre-wrap}table{border-collapse:collapse;width:100%;table-layout:fixed}td,th{text-align:start;border-bottom:1px solid #ddd;padding:.4rem}svg{max-height:24rem}iframe{width:100%;height:80vh;border:0}</style><h1>' +
      escapeHtml(entry.title) +
      "</h1>" +
      body,
  );
}

export function fileName(threadId: string, key: string) {
  const family = createHash("sha256")
    .update(JSON.stringify([threadId, key]))
    .digest("hex");
  return "panel-" + key + "-" + family + ".html";
}
export function dashboardLink(botId: string, familyId: string, content: DashboardWrite["content"]) {
  const report = content.kind === "html" || content.kind === "markdown";
  return (
    "/app/" +
    encodeURIComponent(botId) +
    "?view=dashboard&" +
    (report ? "report" : "card") +
    "=" +
    encodeURIComponent(familyId)
  );
}

export async function lookupDashboard(
  deps: Parameters<typeof attachWorkspaceFileToThread>[0],
  scope: {
    spaceId: string;
    userId: string;
    botId: string;
    threadId: string;
    operationId: string;
  },
  key?: string,
) {
  const rows = await deps.prisma.$queryRaw<
    {
      name: string;
      description: string;
      version: number;
      familyId: string;
      storageKey: string;
    }[]
  >(Prisma.sql`
 SELECT * FROM (
 SELECT DISTINCT ON (a.name) a.name,a.description,a.version,a."storageKey",COALESCE(a."rootArtifactId",a.id) AS "familyId",a."createdAt"
 FROM artifacts a JOIN runs r ON a."runId"=r.id AND a."userId"=r."userId" AND a."spaceId"=r."spaceId" AND a."botId"=r."botId"
 WHERE a."spaceId"=${scope.spaceId} AND a."botId"=${scope.botId} AND a."userId"=${scope.userId}
 AND (r."threadId"=${scope.threadId} AND a."clientNonce" NOT LIKE 'mico-panel:routine:%'
   OR (a."clientNonce" LIKE 'mico-panel:routine:%' AND EXISTS (
     SELECT 1 FROM artifacts root JOIN runs origin ON origin.id=root."runId"
     WHERE root.id=a."rootArtifactId" AND root.name=a.name AND root."clientNonce" LIKE 'mico-panel:%'
       AND root."spaceId"=a."spaceId" AND root."botId"=a."botId" AND root."userId"=a."userId"
       AND origin."threadId"=${scope.threadId} AND origin."spaceId"=a."spaceId"
       AND origin."botId"=a."botId" AND origin."userId"=a."userId")))
 AND a."memberUserId" IS NULL AND a."groupId" IS NULL
 AND a."clientNonce" LIKE 'mico-panel:%' ${key ? Prisma.sql`AND a.name=${fileName(scope.threadId, key)}` : Prisma.empty}
 ORDER BY a.name,a.version DESC) AS items ORDER BY "createdAt" DESC LIMIT 60`);
  if (!key)
    return {
      items: rows.map((r) => ({
        title: r.description,
        key: r.name.slice(6, -70),
        version: r.version,
      })),
    };
  const row = rows[0];
  if (!row) return { error: "Dashboard item unavailable" };
  const bytes = await deps.artifacts.get(row.storageKey, {
    ...scope,
    traceId: scope.operationId,
    signal: new AbortController().signal,
  });
  const entry = readDashboardSnapshot(Buffer.from(bytes).toString("base64"));
  if (entry.key !== key) throw Error("Dashboard key mismatch");
  return {
    entry,
    version: row.version,
    open: dashboardLink(scope.botId, row.familyId, entry.content),
  };
}

export async function saveDashboardEntry(
  deps: Parameters<typeof attachWorkspaceFileToThread>[0],
  scope: {
    spaceId: string;
    userId: string;
    botId: string;
    threadId: string;
    runId: string;
    operationId: string;
  },
  entry: DashboardWrite,
) {
  const filePath = fileName(scope.threadId, entry.key);
  let familyId = "";
  const saved = await attachWorkspaceFileToThread(deps, {
    ...scope,
    filePath,
    bytes: dashboardSnapshot(entry),
    description: entry.title,
    onAttached: async (tx, row) => {
      familyId = row.rootArtifactId ?? row.id;
      // Only the tool marks a run-owned artifact. Owner uploads have no runId.
      if (row.rootArtifactId) {
        const root = await tx.artifact.findFirst({
          where: {
            id: row.rootArtifactId,
            spaceId: scope.spaceId,
            userId: scope.userId,
            botId: scope.botId,
            runId: { not: null },
            clientNonce: { startsWith: "mico-panel:" },
          },
        });
        if (!root) throw new Error("Dashboard family unavailable");
      }
      await tx.artifact.update({
        where: { id: row.id },
        data: {
          clientNonce:
            "mico-panel:" +
            (entry.content.kind === "live" ? entry.content.source : "static") +
            ":" +
            row.id,
        },
      });
    },
  });
  return {
    ...saved,
    open: dashboardLink(scope.botId, familyId, entry.content),
  };
}
