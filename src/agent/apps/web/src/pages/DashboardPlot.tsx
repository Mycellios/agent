import {
  type DashboardChart as Chart,
  boardBarGeometry,
  chartSeries,
  dashboardColors,
  dashboardPlot,
} from "@mycellios/contracts";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SporeField } from "./DashboardMotion";

export const ink = (i: number, themed = false) =>
  themed ? `var(--board-series-${i % 6})` : `var(--ink-${i % 6})`;
type Points = Chart["points"];
// Piecewise cubic Hermite interpolation with sign-limited harmonic tangents.
export function monotone(values: (number | null)[], x: (i: number) => number) {
  const slope = (i: number) => {
    const a = values[i],
      b = values[i + 1];
    return a == null || b == null ? undefined : b - a;
  };
  const tangents = values.map((_, i) => {
    const a = slope(i - 1),
      b = slope(i);
    return a == null ? (b ?? 0) : b == null ? a : a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  const dx = x(1) - x(0);
  const path = values
    .map((value, i) => {
      if (value == null) return "";
      const prev = values[i - 1];
      return prev == null
        ? "M" + x(i) + " " + value
        : "C" +
            (x(i - 1) + dx / 3) +
            " " +
            (prev + tangents[i - 1]! / 3) +
            " " +
            (x(i) - dx / 3) +
            " " +
            (value - tangents[i]! / 3) +
            " " +
            x(i) +
            " " +
            value;
    })
    .join("");
  function at(px: number) {
    const f = (px - x(0)) / dx,
      i = Math.floor(f),
      t = f - i;
    const a = values[i],
      b = values[i + 1];
    if (a == null || b == null) return undefined;
    return (
      a +
      (b - a) * t * t * (3 - 2 * t) +
      t * (1 - t) * ((1 - t) * tangents[i]! - t * tangents[i + 1]!)
    );
  }
  return { path, at };
}

type Props = {
  chart: Chart;
  feature: boolean;
  board?: boolean;
  themed?: boolean;
  formattedAxis?: boolean;
  percentage?: Intl.NumberFormat;
  stacked?: boolean;
  current: number;
  select: (index: number) => void;
  zoom: number;
  fmt: Intl.NumberFormat;
  interval?: [number, number];
  cursor: React.HTMLAttributes<HTMLDivElement>;
  rail?: React.ReactNode;
  category?: number;
};
export function DashboardPlot({
  chart,
  feature,
  board = false,
  themed = false,
  formattedAxis = false,
  percentage,
  stacked = false,
  current,
  select,
  zoom,
  fmt,
  interval,
  cursor,
  rail,
  category,
}: Props) {
  const shapeId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setBox({
          width: Math.floor(entry.contentRect.width),
          height: Math.floor(entry.contentRect.height),
        });
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const w = box.width,
    h = box.height - (rail ? 44 : 0);
  const rows = chartSeries(chart),
    { style, points } = chart,
    n = points.length;
  const series = ["bars", "bar", "area", "line", "mixed", "band"].includes(style);
  const expandedSeries = board && feature && series && rows.length > 1;
  const tintedInterval = themed || expandedSeries;
  const bars = style === "bars" || style === "bar" || style === "mixed";
  const geometry = useMemo(
    () => (style === "bars" && stacked ? boardBarGeometry(chart, true) : undefined),
    [chart, style, stacked],
  );
  const segments = useMemo(() => {
    const bySeries = new Map<number, NonNullable<typeof geometry>["bars"]>();
    for (const bar of geometry?.bars ?? []) {
      const existing = bySeries.get(bar.series);
      if (existing) existing.push(bar);
      else bySeries.set(bar.series, [bar]);
    }
    return bySeries;
  }, [geometry]);
  const vals = geometry
    ? []
    : rows.flatMap((row) =>
        row.points.flatMap((p) =>
          p.value == null ? [] : [p.value, p.high ?? p.value, p.low ?? p.value],
        ),
      );
  const min = geometry?.min ?? Math.min(...vals, 0),
    max = geometry?.max ?? Math.max(...vals, 0);
  const unit = 10 ** Math.floor(Math.log10(max - min || 1));
  const step = unit / (max - min < unit * 3 ? 4 : 1);
  const low = geometry ? (min === max ? -1 : min) : Math.floor(min / step) * step;
  const high = geometry ? (min === max ? 1 : max) : Math.ceil(max / step) * step || (!low ? 1 : 0);
  const axisTicks = geometry ? [...new Set([0, min, max])] : [low, (low + high) / 2, high];
  const axisLabels = axisTicks.map((v) => {
    if (formattedAxis) return fmt.format(v);
    const label = fmt.format(Number(v.toPrecision(5)));
    return board && label.length > 10 ? v.toExponential(3) : label;
  });
  const axisWidth = Math.max(...axisLabels.map((label) => label.length * 8));
  const left = board
      ? Math.min(w * 0.25, 88, Math.max(28, axisWidth + 8))
      : Math.min(
          w * 0.16,
          Math.max(
            28,
            Math.min(64, Math.max(fmt.format(high).length, fmt.format(low).length) * 7 + 7),
          ),
        ),
    right = w - 10;
  const top = 16,
    bottom = h - 28;
  const y = (value: number) => bottom - ((value - low) / (high - low)) * (bottom - top);
  const x = (i: number) =>
    n === 1 ? w / 2 + i : left + ((right - left) * (i + (bars ? 0.5 : 0))) / (bars ? n : n - 1);
  const windowLeft = interval ? x(interval[0]) : 0;
  const windowRight = interval ? x(interval[1]) : 0;
  const selected = points[current]!;
  const axisCount = Math.min(n, 6, Math.max(2, Math.floor(w / 74)));
  const color = (i: number) =>
    feature && !i ? (board ? "var(--lime)" : "#c8ee6e") : ink(i, themed);
  const marks = useMemo(() => (series ? [] : dashboardPlot(chart)), [chart, series]);
  const total = points.reduce((sum, p) => sum + (p.value ?? 0), 0);
  const donut = style === "pie";
  const heat = style === "heatmap";
  const cellWidth = (w - 42) / n,
    cellHeight = (h - 20) / rows.length;
  const radar = style === "radar";
  const circle = radar || ["rings", "radial", "gauge"].includes(style);
  const plotWidth = donut ? Math.min(w * 0.51, h) : w;
  const radius = Math.max(2, Math.min(plotWidth, h) / 2 - 16);
  const angle = (i: number) => (2 * Math.PI * i) / n;
  const position = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!series) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) * w) / rect.width;
    select(
      Math.max(
        0,
        Math.min(
          n - 1,
          Math.round(((px - left) / (right - left)) * (bars ? n : n - 1) - (bars ? 0.5 : 0)),
        ),
      ),
    );
  };
  const curve = (points: Points) =>
    monotone(
      points.map((p) => (p.value == null ? null : y(p.value))),
      x,
    );
  const main = curve(points);
  const revealId = shapeId + "-reveal";
  const moving = feature && !bars && points.length > 1 && points.every((p) => p.value !== null);
  const charWidth = board ? 8 : 6;
  const pill = Math.min(w, Math.max(42, selected.label.length * charWidth + 18));
  const center = Math.max(pill / 2, Math.min(w - pill / 2, x(current)));
  const ticks = Array.from({ length: axisCount }, (_, i) =>
    Math.round((i * (n - 1)) / Math.max(1, axisCount - 1)),
  );
  const tickSpace = (right - left) / Math.max(1, axisCount - 1);
  const tickLimit = board ? Math.max(2, Math.floor((tickSpace - 8) / charWidth)) : 6;
  const short = (label: string, limit: number) =>
    label.length <= limit ? label : label.slice(0, limit - 1) + "…";
  return (
    <div
      ref={ref}
      className="panel-drawing"
      style={{
        width: zoom * 100 + "%",
        height: (series ? 1 : zoom) * 100 + "%",
      }}
    >
      {w > 40 && h > 50 && (
        <>
          <div
            className="panel-cursor"
            {...cursor}
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              width: w,
              height: h,
            }}
          >
            {interval && (
              <div
                className="panel-window"
                data-board-series={tintedInterval || undefined}
                aria-hidden="true"
                style={{
                  left: windowLeft,
                  width: windowRight - windowLeft,
                  top,
                  bottom: h - bottom,
                }}
              />
            )}
            {series && feature && !bars && !tintedInterval && (
              <SporeField
                key={JSON.stringify(points)}
                width={w}
                height={h}
                selection={interval ? [windowLeft, windowRight] : undefined}
                baseline={y(0)}
                curve={main.at}
              />
            )}
            <svg
              className="panel-chart"
              viewBox={`0 0 ${plotWidth} ${h}`}
              style={{ width: plotWidth }}
              aria-hidden="true"
              onPointerMove={position}
              onPointerDown={position}
            >
              {series ? (
                <>
                  {axisTicks.map((v, i) => (
                    <g key={i} className="panel-axis">
                      <path
                        d={`M${left} ${y(v)}H${w}`}
                        stroke="currentColor"
                        strokeDasharray={i ? "3 5" : undefined}
                        opacity=".22"
                      />
                      <text
                        x={left - (board ? 8 : 7)}
                        textAnchor="end"
                        y={y(v) + 4}
                        textLength={
                          board && axisLabels[i]!.length * 8 > left - 8 ? left - 8 : undefined
                        }
                        lengthAdjust="spacingAndGlyphs"
                      >
                        {axisLabels[i]}
                      </text>
                    </g>
                  ))}
                  <g id={shapeId}>
                    {rows.map((row, j) => {
                      const kind = style === "mixed" ? (row.style ?? (j ? "line" : "bar")) : style;
                      const line = j ? curve(row.points) : main;
                      const dashed = expandedSeries && j === 1;
                      const barRows = rows.filter(
                        (r, k) => style !== "mixed" || (r.style ?? (k ? "line" : "bar")) === "bar",
                      );
                      const barWidth =
                        (((right - left) / n) * 0.72) /
                        (geometry ? 1 : Math.max(1, barRows.length));
                      return (
                        <g key={j}>
                          {geometry ? (
                            segments
                              .get(j)
                              ?.map(({ index, from, to }) => (
                                <rect
                                  key={index}
                                  data-board-bar=""
                                  data-category={index}
                                  data-series={j}
                                  x={x(index) - barWidth / 2}
                                  y={y(Math.max(from, to))}
                                  width={barWidth}
                                  height={Math.abs(y(to) - y(from))}
                                  fill={color(j)}
                                  opacity={index === current ? 1 : 0.62}
                                />
                              ))
                          ) : kind === "bar" || kind === "bars" ? (
                            row.points.map((p, i) => {
                              if (p.value == null) return null;
                              const height = Math.abs(y(0) - y(p.value)),
                                r = Math.min(9, barWidth / 2, height / 2);
                              return (
                                <g
                                  key={i}
                                  transform={`translate(${x(i) + (barRows.indexOf(row) - barRows.length / 2) * barWidth},${y(0)}) scale(1,${p.value < 0 ? -1 : 1})`}
                                >
                                  <path
                                    className="panel-bar"
                                    style={{
                                      animationDelay: Math.min(i, 12) * 38 + "ms",
                                    }}
                                    fill={
                                      feature || themed || rows.length > 1 ? color(j) : "var(--ink)"
                                    }
                                    opacity={i === current ? 1 : 0.62}
                                    d={`M0 0V${-height + r}q0 ${-r} ${r} ${-r}h${barWidth - 2 * r}q${r} 0 ${r} ${r}V0Z`}
                                  />
                                </g>
                              );
                            })
                          ) : (
                            <>
                              {kind === "band" &&
                                row.points.map((p, i) => {
                                  const prev = row.points[i - 1];
                                  return p.value != null && prev?.value != null ? (
                                    <path
                                      key={i}
                                      fill={color(j)}
                                      opacity=".18"
                                      d={`M${x(i - 1)} ${y(prev.low!)}V${y(prev.high!)}L${x(i)} ${y(p.high!)}V${y(p.low!)}Z`}
                                    />
                                  ) : null;
                                })}
                              {kind === "area" && !feature && (
                                <path
                                  d={line.path.replace(/M([^M]+)/g, (_, segment: string) => {
                                    const coords = segment.split(/[ C]/);
                                    return "M" + segment + "V" + y(0) + "H" + coords[0] + "Z";
                                  })}
                                  fill={color(j)}
                                  opacity=".13"
                                />
                              )}
                              {/* Animate the reveal separately so the dash spacing stays in pixels. */}
                              {dashed && (
                                <mask
                                  id={revealId}
                                  maskUnits="userSpaceOnUse"
                                  x="0"
                                  y="0"
                                  width={w}
                                  height={h}
                                >
                                  <path
                                    className="panel-line"
                                    pathLength="1"
                                    d={line.path}
                                    stroke="white"
                                    strokeWidth="6"
                                    strokeLinecap="round"
                                    fill="none"
                                  />
                                </mask>
                              )}
                              <path
                                className={dashed ? "board-line-dashed" : "panel-line"}
                                pathLength={dashed ? undefined : 1}
                                mask={dashed ? "url(#" + revealId + ")" : undefined}
                                strokeDasharray={dashed ? "8 6" : undefined}
                                d={line.path}
                                stroke={color(j)}
                                strokeLinecap="round"
                                strokeWidth="2.5"
                                fill="none"
                              />
                              {moving && j === 0 && (
                                <circle
                                  className="panel-tracer"
                                  style={{
                                    offsetPath: 'path("' + line.path + '")',
                                  }}
                                  r="4"
                                  fill={color(j)}
                                />
                              )}
                              <g className="panel-tip">
                                {row.points.map((p, i) =>
                                  p.value !== null &&
                                  (i === current ||
                                    (row.points[i - 1]?.value == null &&
                                      row.points[i + 1]?.value == null)) ? (
                                    <circle
                                      key={i}
                                      cx={x(i)}
                                      cy={y(p.value)}
                                      r="5"
                                      stroke={feature ? "var(--moss)" : "var(--popover)"}
                                      strokeWidth="2"
                                      fill={color(j)}
                                    />
                                  ) : null,
                                )}
                              </g>
                            </>
                          )}
                        </g>
                      );
                    })}
                  </g>
                  {interval && !geometry && !tintedInterval && (
                    <>
                      <defs>
                        <clipPath id={shapeId + "-clip"}>
                          <rect
                            x={windowLeft}
                            y={top - 4}
                            width={windowRight - windowLeft}
                            height={bottom - top + 8}
                          />
                        </clipPath>
                        <filter id={shapeId + "-ink"} colorInterpolationFilters="sRGB">
                          <feColorMatrix
                            type="matrix"
                            values="0 0 0 0 .09  0 0 0 0 .16  0 0 0 0 .11  0 0 0 1 0"
                          />
                        </filter>
                      </defs>
                      <use
                        href={"#" + shapeId}
                        filter={"url(#" + shapeId + "-ink)"}
                        clipPath={"url(#" + shapeId + "-clip)"}
                        pointerEvents="none"
                      />
                    </>
                  )}
                  {feature && (
                    <>
                      <line
                        x1={x(current)}
                        x2={x(current)}
                        y1={top}
                        y2={bottom}
                        stroke="currentColor"
                        opacity=".38"
                      />
                      {selected.value != null && !bars && (
                        <circle
                          className="panel-tip"
                          cx={x(current)}
                          cy={y(selected.value)}
                          r="8"
                          stroke={color(0)}
                          fill="none"
                        />
                      )}
                      <g transform={`translate(${center},${h - 11})`}>
                        <rect
                          x={-pill / 2}
                          y="-11"
                          width={pill}
                          height="22"
                          rx="11"
                          fill={color(0)}
                        />
                        <text fill="var(--moss)" textAnchor="middle" y="4">
                          {short(selected.label, Math.floor((pill - 12) / charWidth))}
                        </text>
                      </g>
                    </>
                  )}
                  {(bars && n <= Math.floor(w / 22) && points.every((p) => p.label.length < 3)
                    ? points.map((_, i) => i)
                    : ticks
                  ).map((i) => {
                    const label = short(points[i]!.label, tickLimit);
                    const half = board ? Math.min(w / 2, (label.length * charWidth) / 2 + 4) : 18;
                    const labelX = Math.min(w - half, Math.max(half, x(i)));
                    const overlaps = board
                      ? Math.abs(labelX - center) < pill / 2 + half
                      : Math.abs(x(i) - center) < pill / 2 + 30;
                    if (feature && overlaps) return null;
                    return (
                      <text key={i} className="panel-axis" x={labelX} y={h - 7} textAnchor="middle">
                        {label}
                      </text>
                    );
                  })}
                </>
              ) : donut ? (
                <g transform={`translate(${plotWidth / 2},${h / 2})`}>
                  {points.map((p, i) => {
                    const start = points.slice(0, i).reduce((s, p) => s + p.value!, 0) / total;
                    const length = 2 * Math.PI * radius;
                    return (
                      <circle
                        key={i}
                        className="panel-arc"
                        opacity={category != null && i !== category ? 0.2 : 1}
                        r={radius}
                        transform={`rotate(${start * 360 - 90})`}
                        fill="none"
                        stroke={ink(i, themed)}
                        strokeWidth={Math.min(26, radius * 0.48)}
                        pathLength={length}
                        strokeDasharray={
                          (p.value ? Math.max(0.1, (p.value / total) * length - 2) : 0) +
                          " " +
                          length
                        }
                        onPointerEnter={() => select(i)}
                        onPointerDown={() => select(i)}
                      />
                    );
                  })}
                  <text
                    textAnchor="middle"
                    dy=".34em"
                    fill="currentColor"
                    fontSize={Math.min(32, (radius * 1.6) / fmt.format(total).length)}
                    fontWeight="600"
                  >
                    {fmt.format(total)}
                  </text>
                </g>
              ) : heat ? (
                <>
                  {rows.map((row, j) => (
                    <g key={j}>
                      <text
                        className="panel-axis"
                        textAnchor="end"
                        x="34"
                        y={(j + 0.5) * cellHeight + 3}
                      >
                        {short(row.name, 5)}
                      </text>
                      {row.points.map((p, i) => (
                        <rect
                          key={i}
                          x={42 + i * cellWidth}
                          y={j * cellHeight}
                          width={Math.max(1, cellWidth - 4)}
                          height={cellHeight - 4}
                          rx={6}
                          fill={ink(0)}
                          opacity={
                            p.value === null ? 0 : 0.12 + (0.88 * (p.value - low)) / (high - low)
                          }
                          onPointerEnter={() => select(i)}
                          onPointerDown={() => select(i)}
                        />
                      ))}
                    </g>
                  ))}
                  {points.map(
                    (p, i) =>
                      i % Math.max(1, Math.ceil(34 / cellWidth)) === 0 && (
                        <text
                          className="panel-axis"
                          key={i}
                          textAnchor="middle"
                          x={40 + (i + 0.5) * cellWidth}
                          y={h - 4}
                        >
                          {short(p.label, 5)}
                        </text>
                      ),
                  )}
                </>
              ) : (
                <svg
                  width={w}
                  height={h}
                  viewBox={circle ? "115 -20 370 320" : "0 0 600 280"}
                  preserveAspectRatio={circle ? "xMidYMid meet" : "none"}
                >
                  {marks.map((m, k) => {
                    const index = dashboardColors.indexOf(m.color),
                      paint =
                        index < 0
                          ? m.color
                          : ink(
                              ["gain-loss", "waterfall", "candlestick"].includes(style) &&
                                index === 4
                                ? 5
                                : index,
                            );
                    return (
                      <path
                        key={k}
                        d={m.d}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill={m.fill ? paint : "none"}
                        stroke={m.fill ? "none" : paint}
                        strokeWidth={m.width}
                        opacity={
                          category != null && m.i >= 0 && m.i !== category
                            ? 0.2
                            : m.i === current
                              ? 1
                              : m.opacity
                        }
                        onPointerEnter={() => {
                          if (m.i >= 0) select(m.i);
                        }}
                        onPointerDown={() => {
                          if (m.i >= 0) select(m.i);
                        }}
                      />
                    );
                  })}
                  {radar &&
                    n <= 12 &&
                    points.map((p, i) => (
                      <text
                        key={i}
                        x={300 + 146 * Math.sin(angle(i))}
                        y={145 - 138 * Math.cos(angle(i))}
                        fill="currentColor"
                        textAnchor="middle"
                        fontSize="12"
                      >
                        {short(p.label, 10)}
                      </text>
                    ))}
                </svg>
              )}
            </svg>
            {donut && (
              <div className="panel-slices">
                {points.map((p, i) => (
                  <div key={i} data-current={i === current} onPointerEnter={() => select(i)}>
                    <i style={{ background: ink(i, themed) }} />
                    {p.label}
                    <strong>
                      {percentage
                        ? percentage.format(p.value! / total)
                        : fmt.format(Number(((100 * p.value!) / total).toFixed(1))) + "%"}
                    </strong>
                  </div>
                ))}
              </div>
            )}
          </div>
          {rail && (
            <div className="panel-rail" style={{ left: x(0), right: w - x(n - 1) }}>
              {rail}
            </div>
          )}
        </>
      )}
    </div>
  );
}
