import {
  type BoardWidget,
  type DashboardChart,
  chartSeries,
  dashboardPlot,
} from "@mycellios/contracts";
import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "./dashboard-board-print.css";

export function DashboardBoardPrint({
  title,
  date,
  children,
  onFinish,
}: {
  title: string;
  date: string;
  children: ReactNode;
  onFinish: (printing: false) => void;
}) {
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const finish = () => onFinish(false);
    const frame = requestAnimationFrame(() => {
      if (
        !sheet.current?.isConnected ||
        sheet.current.parentElement !== document.body ||
        !CSS.supports("selector(body:has(> .board-print))")
      ) {
        finish();
        return;
      }
      window.addEventListener("afterprint", finish);
      // Some webviews omit afterprint. Discard the copy on return to the app.
      window.addEventListener("pointerdown", finish, true);
      window.addEventListener("keydown", finish, true);
      try {
        window.print();
      } catch {
        finish();
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", finish);
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", finish, true);
    };
  }, [onFinish]);

  return createPortal(
    <article className="board-print" ref={sheet}>
      <header>
        <h1>{title}</h1>
        <p>{date}</p>
      </header>
      {children}
    </article>,
    document.body,
  );
}

// Native table flow lets the browser repeat headings across physical pages.
export function PrintTable({
  columns,
  rows,
  number,
  rowKey,
}: {
  columns: string[];
  rowKey?: (index: number) => ReactNode;
  rows: (string | number | null)[][];
  number: Intl.NumberFormat;
}) {
  return (
    <table>
      <thead>
        <tr>
          {columns.map((label, index) => (
            <th key={index} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            {row.map((value, column) => (
              <td key={column} data-number={typeof value === "number" || undefined}>
                {column === 0 && rowKey?.(index)}
                {typeof value === "number" ? number.format(value) : (value ?? "—")}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const tones = ["#202020", "#888", "#484848", "#bbb", "#666", "#999"];
const dashes = [undefined, "8 4", "2 3", "10 3 2 3", "5 3", "12 4 4 4"];
const tone = (index: number) => tones[index % tones.length];

export function PrintChart({
  chart,
  widget,
  number,
}: {
  chart: DashboardChart;
  widget: BoardWidget;
  number: Intl.NumberFormat;
}) {
  const series = chartSeries(chart);
  const pie = chart.style === "pie";
  const bars = chart.style === "bars";
  const marks = dashboardPlot(chart, widget);
  const count = chart.points.length;
  const stride = Math.ceil(count / (widget.horizontal ? 10 : 16));
  const swatch = (index: number) => (
    <svg width="24" height="12" aria-hidden="true">
      <path
        d="M0 6H24"
        stroke={tone(index)}
        strokeWidth={bars || pie ? 9 : 3}
        strokeDasharray={bars || pie ? undefined : dashes[index]}
      />
    </svg>
  );

  return (
    <>
      <figure>
        <svg viewBox="0 0 600 288" role="img" aria-label={widget.title}>
          {marks.map(({ d, fill, s, i, width, opacity, color }, index) => {
            const paint = color === "currentColor" ? color : tone(pie ? i : s);
            return (
              <path
                key={index}
                d={d}
                fill={fill ? paint : "none"}
                stroke={fill ? (pie || bars ? "white" : "none") : paint}
                strokeWidth={fill ? (pie ? 1 : 0.25) : width}
                strokeDasharray={fill ? undefined : dashes[s]}
                opacity={opacity}
              />
            );
          })}
          {!pie &&
            chart.points.map((_, index) =>
              index % stride === 0 ? (
                <text
                  key={index}
                  x={widget.horizontal ? 14 : 30 + ((index + 0.5) * 540) / count}
                  y={widget.horizontal ? 30 + ((index + 0.5) * 232) / count : 277}
                  textAnchor="middle"
                  fontSize="12"
                >
                  {index + 1}
                </text>
              ) : null,
            )}
        </svg>
        <figcaption>
          {series.map(({ name }, index) => (
            <span key={index}>
              {!pie && swatch(index)}
              {name}
            </span>
          ))}
          {chart.unit}
        </figcaption>
      </figure>
      <PrintTable
        columns={[
          widget.groupBy ?? "",
          ...series.map(({ name }) => (chart.unit ? name + " (" + chart.unit + ")" : name)),
        ]}
        rowKey={pie ? swatch : undefined}
        rows={chart.points.map(({ label }, index) => [
          String(index + 1) + " · " + label,
          ...series.map(({ points }) => points[index]?.value ?? null),
        ])}
        number={number}
      />
    </>
  );
}
