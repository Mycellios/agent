import { useLingui } from "@lingui/react/macro";
import { type DashboardChart as Chart, chartSeries } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { ChartColumn, Table2, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { DashboardPlot, ink } from "./DashboardPlot";

export function ChartToggle({ table, toggle }: { table: boolean; toggle: () => void }) {
  const { t } = useLingui();
  const label = table ? t`View chart` : t`View data`;
  return (
    <Button size="icon" variant="ghost" title={label} aria-label={label} onClick={toggle}>
      {table ? <ChartColumn /> : <Table2 />}
    </Button>
  );
}
export function DashboardChart({
  chart,
  table,
  title,
  feature = false,
}: {
  chart: Chart;
  table?: boolean;
  title: string;
  feature?: boolean;
}) {
  const { t, i18n } = useLingui();
  const [shown, setShown] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [index, setIndex] = useState(chart.points.length - 1);
  const rows = chartSeries(chart);

  const current = Math.min(index, chart.points.length - 1);
  const format = new Intl.NumberFormat(i18n.locale || "en", {
    maximumSignificantDigits: 15,
  });
  const labels = {
    x: "x",
    low: t`Low`,
    high: t`High`,
    open: t`Open`,
    q1: "Q1",
    q3: "Q3",
    start: t`Start`,
    end: t`End`,
    target: "→",
    annotation: "",
  };
  function value(p: Chart["points"][number]) {
    return [
      p.value == null ? "—" : format.format(p.value) + " " + (chart.unit ?? ""),
      ...Object.entries(labels).flatMap(([k, label]) => {
        const v = p[k as keyof typeof labels];
        return v == null ? [] : [label + " " + (typeof v === "number" ? format.format(v) : v)];
      }),
    ].join(" · ");
  }
  const palette = (i: number) => ink(i);
  const categorical = ["pie", "gantt", "sankey", "rings", "radial", "gauge", "funnel"].includes(
    chart.style,
  );
  return (
    <figure className="panel-body panel-figure" data-style={chart.style} data-feature={feature}>
      {table === undefined && (
        <div className="flex justify-end">
          <ChartToggle table={shown} toggle={() => setShown(!shown)} />
        </div>
      )}
      {(table ?? shown) ? (
        <table aria-label={title}>
          <thead>
            <tr>
              <th>{t`Label`}</th>
              {rows.map((r, i) => (
                <th key={i}>{r.name || title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chart.points.map((p, i) => (
              <tr key={i}>
                <th scope="row">{p.label}</th>
                {rows.map((r, j) => (
                  <td key={j}>{value(r.points[i]!)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <>
          <figcaption className="flex items-center gap-1 text-xs tabular-nums">
            <div className="me-auto" aria-live="polite">
              {rows.length === 1 &&
              !chart.points[current]?.annotation &&
              ["area", "line", "bars", "bar"].includes(chart.style) ? (
                <div className="panel-reading">
                  <strong>
                    {chart.points[current]!.value == null
                      ? "—"
                      : format.format(chart.points[current]!.value!)}
                  </strong>{" "}
                  {chart.unit} <span>{chart.points[current]!.label}</span>
                </div>
              ) : (
                <>
                  <strong>{chart.points[current]!.label}</strong>{" "}
                  {rows.map((r, j) => (
                    <span key={j} className="me-2">
                      <i
                        style={{
                          backgroundColor: palette(
                            chart.style === "heatmap" ? 0 : categorical ? current : j,
                          ),
                        }}
                      />
                      {r.name} {value(r.points[current]!)}
                    </span>
                  ))}
                </>
              )}
            </div>
            {chart.points.length > 24 && (
              <>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Zoom out`}
                  disabled={zoom === 1}
                  onClick={() => setZoom(zoom - 1)}
                >
                  <ZoomOut />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Zoom in`}
                  disabled={zoom === 4}
                  onClick={() => setZoom(zoom + 1)}
                >
                  <ZoomIn />
                </Button>
              </>
            )}{" "}
          </figcaption>
          <div
            className="panel-plot"
            role="slider"
            tabIndex={0}
            aria-label={title}
            aria-valuemin={1}
            aria-valuemax={chart.points.length}
            aria-valuenow={current + 1}
            aria-valuetext={[
              chart.points[current]!.label,
              ...rows.map((r) => r.name + " " + value(r.points[current]!)),
            ].join(", ")}
            onKeyDown={(e) => {
              const delta = e.currentTarget.matches(":dir(rtl)") ? -1 : 1;
              const next: Record<string, number> = {
                ArrowLeft: current - delta,
                ArrowRight: current + delta,
                ArrowDown: current - 1,
                ArrowUp: current + 1,
                Home: 0,
                End: chart.points.length - 1,
                Escape: chart.points.length - 1,
              };
              if (Object.hasOwn(next, e.key)) {
                e.preventDefault();
                setIndex(Math.max(0, Math.min(chart.points.length - 1, next[e.key]!)));
                if (e.key === "Escape") setZoom(1);
              }
            }}
          >
            <DashboardPlot
              chart={chart}
              feature={feature}
              zoom={zoom}
              current={current}
              select={setIndex}
              fmt={format}
            />
          </div>
          {chart.style !== "pie" && (
            <div className="panel-legend text-xs text-muted-foreground">
              {chart.points.map((p, i) =>
                categorical ||
                p.annotation ||
                (!["line", "area", "bars", "bar", "mixed", "band", "radar", "heatmap"].includes(
                  chart.style,
                ) &&
                  (i === 0 || i === chart.points.length - 1)) ? (
                  <span key={i}>
                    {categorical && <i style={{ backgroundColor: palette(i) }} />}
                    {p.label}
                    {chart.style === "funnel" && chart.points[0]!.value
                      ? " " +
                        format.format(
                          Number(((100 * p.value!) / chart.points[0]!.value).toFixed(1)),
                        ) +
                        "%"
                      : ""}
                    {p.annotation ? " · " + p.annotation : ""}
                  </span>
                ) : null,
              )}
            </div>
          )}
        </>
      )}
    </figure>
  );
}
