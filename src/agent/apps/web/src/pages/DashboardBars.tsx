import { type DashboardChart as Chart, boardBarGeometry, chartSeries } from "@mycellios/contracts";
import {
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { ink } from "./DashboardPlot";
import { type Interval } from "./dashboard-interval";

type Props = {
  chart: Chart;
  themed?: boolean;
  stacked: boolean;
  feature: boolean;
  current: number;
  select: (index: number) => void;
  fmt: Intl.NumberFormat;
  interval?: Interval;
  cursor: HTMLAttributes<HTMLDivElement>;
  rail?: ReactNode;
};

export function DashboardBars({
  chart,
  themed,
  stacked,
  feature,
  current,
  select,
  fmt,
  interval,
  cursor,
  rail,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const { min, max, bars } = useMemo(() => boardBarGeometry(chart, stacked), [chart, stacked]);
  const seriesCount = chartSeries(chart).length;
  const lanes = stacked ? 1 : seriesCount;
  const byCategory = useMemo(() => {
    const groups = new Map<number, typeof bars>();
    for (const bar of bars) {
      const group = groups.get(bar.index);
      if (group) group.push(bar);
      else groups.set(bar.index, [bar]);
    }
    return groups;
  }, [bars]);

  useLayoutEffect(() => {
    const list = scroll.current;
    const selected = list?.querySelector('[data-current="true"]');
    if (!list || !selected) return;
    const row = selected.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [current]);

  const position = (value: number) => {
    if (min === max) return 50;
    const span = max - min;
    // Halve the operands when a domain that crosses zero would overflow.
    const fraction = Number.isFinite(span)
      ? (value - min) / span
      : (value / 2 - min / 2) / (max / 2 - min / 2);
    return 100 * fraction;
  };

  return (
    <div
      className="board-bars"
      data-stacked={stacked}
      style={{ "--bar-zero": position(0) + "%", "--bar-lanes": lanes } as CSSProperties}
    >
      <div ref={scroll} className="board-bar-rows" {...cursor}>
        {chart.points.map((point, i) => (
          <div
            key={i}
            className="board-bar-row"
            data-category={i}
            data-current={i === current}
            data-in-interval={interval ? i >= interval[0] && i <= interval[1] : undefined}
            aria-hidden="true"
            onClick={() => select(i)}
          >
            <span className="board-bar-label">{point.label}</span>
            <div className="board-bar-track">
              {byCategory.get(i)?.map(({ series, from, to }) => (
                <span
                  key={series}
                  data-board-bar=""
                  data-series={series}
                  style={{
                    left: position(Math.min(from, to)) + "%",
                    width: Math.abs(position(to) - position(from)) + "%",
                    top: 12 + ((stacked ? 0 : series) * 76) / lanes + "%",
                    height: (stacked ? 76 : 60 / lanes) + "%",
                    backgroundColor: feature && series === 0 ? "var(--lime)" : ink(series, themed),
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="board-bar-axis" aria-hidden="true">
        {min === max ? (
          <span className="board-bar-axis-zero">{fmt.format(0)}</span>
        ) : (
          <>
            <span>{fmt.format(min)}</span>
            <span>{fmt.format(max)}</span>
          </>
        )}
      </div>
      {rail && <div className="board-bar-rail">{rail}</div>}
    </div>
  );
}
