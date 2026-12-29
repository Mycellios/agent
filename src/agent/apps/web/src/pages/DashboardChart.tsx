import { useLingui } from "@lingui/react/macro";
import type {
  BoardWidget,
  DashboardBoardSpec,
  DashboardChart as Chart,
} from "@mycellios/contracts";
import { boardNumberOptions, chartSeries } from "@mycellios/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  RangeSlider,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from "@mycellios/ui-web";
import { ChartColumn, Maximize2, Table2, ZoomIn, ZoomOut } from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { DashboardBars } from "./DashboardBars";
import { DashboardPlot, ink } from "./DashboardPlot";

import { defaultInterval, type Interval, intervalStats, panInterval } from "./dashboard-interval";

export function ChartToggle({ table, toggle }: { table: boolean; toggle: () => void }) {
  const { t } = useLingui();
  const label = table ? t`View chart` : t`View data`;
  return (
    <Button size="icon" variant="ghost" title={label} aria-label={label} onClick={toggle}>
      {table ? <ChartColumn /> : <Table2 />}
    </Button>
  );
}
type BoardChartOptions = Pick<
  BoardWidget,
  "horizontal" | "stacked" | "decimals" | "format" | "currency"
>;

export function ChartExplorer({
  chart,
  title,
  options,
  theme,
}: Pick<ChartProps, "chart" | "title" | "options" | "theme">) {
  const { t } = useLingui();
  const [origin, setOrigin] = useState("inset(15% 15% 15% 15% round 24px)");
  const [table, setTable] = useState(false);
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="panel-expand"
            aria-label={t`Expand chart`}
            title={t`Expand chart`}
          />
        }
        onClick={(e) => {
          setTable(false);
          const rect = e.currentTarget.closest(".panel-card,figure")?.getBoundingClientRect();
          if (!rect) return;
          const w = innerWidth < 640 ? innerWidth : Math.min(1240, innerWidth - 48);
          const h = innerWidth < 640 ? innerHeight : Math.min(780, innerHeight - 48);
          const left = (innerWidth - w) / 2,
            top = (innerHeight - h) / 2;
          setOrigin(
            "inset(" +
              [rect.top - top, left + w - rect.right, top + h - rect.bottom, rect.left - left]
                .map((v) => Math.max(0, v) + "px")
                .join(" ") +
              " round 24px)",
          );
        }}
      >
        <Maximize2 />
      </DialogTrigger>
      <DialogContent className="panel-explorer" style={{ "--origin": origin } as CSSProperties}>
        <div className="mico-panel panel-explorer-body" data-board-theme={theme}>
          <header>
            <DialogTitle>{title}</DialogTitle>
            <ChartToggle table={table} toggle={() => setTable(!table)} />
          </header>
          <DashboardChart
            chart={chart}
            title={title}
            options={options}
            theme={theme}
            table={table}
            feature
            expanded
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
type ChartProps = {
  chart: Chart;
  table?: boolean;
  title: string;
  feature?: boolean;
  expanded?: boolean;
  options?: BoardChartOptions;
  theme?: DashboardBoardSpec["theme"];
};
function useSelection(count: number, initialIndex: number) {
  const [index, setIndex] = useState(initialIndex);
  const [range, setRange] = useState<Interval>(() => defaultInterval(count));
  return { index, setIndex, range, setRange };
}
const Selection = createContext<ReturnType<typeof useSelection> | null>(null);
export function ChartSelection({
  count,
  initialIndex = count - 1,
  children,
}: {
  count: number;
  initialIndex?: number;
  children: ReactNode;
}) {
  return (
    <Selection.Provider value={useSelection(count, initialIndex)}>{children}</Selection.Provider>
  );
}
export function DashboardChart(props: ChartProps) {
  const selection = useContext(Selection);
  if (selection) return <ChartFigure {...props} />;
  return (
    <ChartSelection
      count={props.chart.points.length}
      initialIndex={props.chart.style === "bars" && props.options?.horizontal ? 0 : undefined}
    >
      <ChartFigure {...props} />
    </ChartSelection>
  );
}
function ChartFigure({
  chart,
  table,
  title,
  feature = false,
  expanded = false,
  options,
  theme,
}: ChartProps) {
  const { t, i18n } = useLingui();
  const [shown, setShown] = useState(false);
  const [zoom, setZoom] = useState(1);
  const { index, setIndex, range, setRange } = useContext(Selection)!;
  const rows = chartSeries(chart);
  const horizontal = chart.style === "bars" && Boolean(options?.horizontal);
  const stacked = chart.style === "bars" && Boolean(options?.stacked);
  const current = Math.min(index, chart.points.length - 1);
  const locale = i18n.locale || "en";
  const format = new Intl.NumberFormat(
    locale,
    options ? boardNumberOptions(options) : { maximumSignificantDigits: 15 },
  );
  const percentage =
    options?.format && chart.style === "pie"
      ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 })
      : undefined;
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
  const categorical = ["pie", "gantt", "sankey", "rings", "radial", "gauge", "funnel"].includes(
    chart.style,
  );
  const intervalStyle = ["area", "line", "bar", "bars", "mixed", "band"].includes(chart.style);
  const windowed = feature && chart.points.length >= 4 && intervalStyle;
  const [category, setCategory] = useState<number>();
  const [announcement, announce] = useState("");
  const [statsSeries, setStatsSeries] = useState(0);
  const expandedSeries = Boolean(options) && expanded && rows.length > 1 && intervalStyle;
  const multiStats = expandedSeries && windowed;
  const palette = (i: number) => (expandedSeries && i === 0 ? "var(--lime)" : ink(i, !!theme));
  const visibleSeries = Math.min(statsSeries, rows.length - 1);
  const interval = range[1] < chart.points.length ? range : defaultInterval(chart.points.length);
  const statNames = [t`Interval change`, t`Average`, t`Maximum`];
  const measure = (bounds: Interval, points = chart.points) =>
    intervalStats(points, bounds).map((v) =>
      v === null ? "—" : [format.format(v), chart.unit].filter(Boolean).join(" "),
    );
  const measurements = windowed
    ? (multiStats ? rows : rows.slice(0, 1)).map((row) => measure(interval, row.points))
    : [];
  function describeStats(values: string[]) {
    return values.map((v, i) => statNames[i] + " " + v).join(", ");
  }
  function commit(bounds: Interval) {
    setRange(bounds);
    const row = rows[multiStats ? visibleSeries : 0]!;
    announce(describeStats(measure(bounds, row.points)));
  }
  const reset = () => commit(defaultInterval(chart.points.length));
  const cursor: HTMLAttributes<HTMLDivElement> = {
    role: "slider",
    tabIndex: 0,
    "aria-label": title,
    "aria-orientation": horizontal ? "vertical" : undefined,
    "aria-valuemin": 1,
    "aria-valuemax": chart.points.length,
    "aria-valuenow": current + 1,
    "aria-valuetext": [
      chart.points[current]!.label,
      ...rows.map((r) => r.name + " " + value(r.points[current]!)),
    ].join(", "),
    onKeyDown: (e) => {
      const delta = e.currentTarget.matches(":dir(rtl)") ? -1 : 1;
      const next: Record<string, number> = {
        ArrowLeft: current - delta,
        ArrowRight: current + delta,
        ArrowDown: current + (horizontal ? 1 : -1),
        ArrowUp: current + (horizontal ? -1 : 1),
        Home: 0,
        End: chart.points.length - 1,
        Escape: horizontal ? 0 : chart.points.length - 1,
      };
      if (Object.hasOwn(next, e.key)) {
        e.preventDefault();
        setIndex(Math.max(0, Math.min(chart.points.length - 1, next[e.key]!)));
        if (e.key === "Escape") {
          reset();
          setZoom(1);
        }
      }
    },
  };
  const rail = windowed && (
    <RangeSlider
      value={interval}
      max={chart.points.length - 1}
      labels={[t`Interval start`, t`Interval end`]}
      describe={(i) => chart.points[i]!.label + ", " + value(chart.points[i]!)}
      onChange={setRange}
      onCommit={commit}
      onReset={reset}
      pan={panInterval}
    />
  );
  return (
    <figure
      className="panel-body panel-figure"
      data-style={chart.style}
      data-feature={feature}
      data-windowed={windowed}
      data-board-format={options?.format}
      data-board-bars={horizontal ? "horizontal" : stacked ? "stacked" : undefined}
      data-board-series-stats={multiStats || undefined}
    >
      {table === undefined && (
        <div className="flex justify-end">
          <ChartExplorer chart={chart} title={title} options={options} theme={theme} />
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
              {(windowed && !multiStats) ||
              (rows.length === 1 &&
                !chart.points[current]?.annotation &&
                ["area", "line", "bars", "bar"].includes(chart.style)) ? (
                <div
                  className="panel-reading"
                  data-long={format.format(chart.points[current]!.value ?? 0).length > 6}
                >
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
            {!horizontal && chart.points.length > 24 && (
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
          {windowed && (
            <div
              className={multiStats ? "panel-stats board-series-stats" : "panel-stats"}
              data-long={measurements.some((values) => values.some((v) => v.length > 12))}
            >
              {multiStats && (
                <div className="board-series-picker">
                  <Select
                    value={String(visibleSeries)}
                    onValueChange={(next) => {
                      if (next === null) return;
                      const index = Number(next);
                      setStatsSeries(index);
                      announce(describeStats(measurements[index]!));
                    }}
                  >
                    <SelectTrigger aria-label={t`Series for interval statistics`}>
                      <SelectValue>{rows[visibleSeries]!.name || title}</SelectValue>
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false}>
                      {rows.map((row, i) => (
                        <SelectItem key={i} value={String(i)}>
                          {row.name || title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {measurements.map((values, series) => (
                <div
                  key={series}
                  className={multiStats ? "board-series-stat-group" : undefined}
                  data-selected={multiStats ? series === visibleSeries : undefined}
                >
                  {rows.length > 1 && (
                    <p>
                      {multiStats && (
                        <i aria-hidden="true" style={{ backgroundColor: palette(series) }} />
                      )}
                      {rows[series]!.name || title}
                    </p>
                  )}
                  <dl aria-label={multiStats ? rows[series]!.name || title : undefined}>
                    {values.map((v, i) => (
                      <div key={i}>
                        <dt>{statNames[i]}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
              <span className="sr-only" role="status">
                {announcement}
              </span>
            </div>
          )}
          <div className="panel-plot">
            {horizontal ? (
              <DashboardBars
                chart={chart}
                themed={Boolean(theme)}
                stacked={stacked}
                feature={feature}
                current={current}
                select={setIndex}
                fmt={format}
                interval={windowed ? interval : undefined}
                cursor={cursor}
                rail={rail}
              />
            ) : (
              <DashboardPlot
                board={Boolean(options)}
                themed={Boolean(theme)}
                formattedAxis={Boolean(options?.format)}
                percentage={percentage}
                chart={chart}
                stacked={stacked}
                feature={feature}
                zoom={zoom}
                current={current}
                select={setIndex}
                fmt={format}
                interval={windowed ? interval : undefined}
                category={category}
                cursor={cursor}
                rail={rail}
              />
            )}
          </div>
          {expanded && categorical && (
            <ToggleGroup
              className="panel-categories"
              aria-label={title}
              value={category === undefined ? [] : [String(category)]}
              onValueChange={(v) => {
                const i = v.length ? Number(v[0]) : undefined;
                setCategory(i);
                if (i !== undefined) setIndex(i);
              }}
            >
              {chart.points.map((p, i) => (
                <ToggleGroupItem key={i} value={String(i)}>
                  {p.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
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
