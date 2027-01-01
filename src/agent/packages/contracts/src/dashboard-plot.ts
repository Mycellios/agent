import { chartSeries, type DashboardChart } from "./dashboard-input.js";

// Both the interactive plot and the frozen report use these same signed ranges.
// A missing value stays a gap and never changes the next segment's baseline.
export function boardBarGeometry(chart: DashboardChart, stacked: boolean) {
  const bars: { index: number; series: number; from: number; to: number }[] = [];
  const positive = chart.points.map(() => 0);
  const negative = chart.points.map(() => 0);
  let min = 0;
  let max = 0;
  chartSeries(chart).forEach(({ points }, series) => {
    points.forEach(({ value }, index) => {
      if (value === null) return;
      const totals = value < 0 ? negative : positive;
      const from = stacked ? totals[index]! : 0;
      const to = from + value;
      totals[index] = to;
      min = Math.min(min, to);
      max = Math.max(max, to);
      bars.push({ index, series, from, to });
    });
  });
  return { min, max, bars };
}

// Only numeric geometry and fixed colors cross the SVG boundary. Labels stay text.
export const dashboardColors = ["#248568", "#537dcc", "#c77b32", "#a46ab4", "#bb5658", "#318da1"];
export function dashboardPlot(
  c: DashboardChart,
  options?: { horizontal?: boolean; stacked?: boolean },
) {
  const rows = chartSeries(c),
    n = c.points.length,
    step = 540 / n;
  const marks: {
    d: string;
    color: string;
    fill: boolean;
    width: number;
    opacity: number;
    i: number;
    s: number;
  }[] = [];
  const mark = (
    d: string,
    i = -1,
    s = 0,
    fill = true,
    width = 2,
    opacity = 1,
    color = dashboardColors[s % 6]!,
  ) => marks.push({ d, color, fill, width, opacity, i, s });
  const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}Z`;
  if (c.style === "bars" && (options?.horizontal || options?.stacked)) {
    const { min, max, bars } = boardBarGeometry(c, !!options.stacked);
    const horizontal = !!options.horizontal;
    const band = (horizontal ? 232 : 540) / n;
    const size = (band * 0.78) / (options.stacked ? 1 : rows.length);
    const project = (v: number) => (v - min) / (max - min || 1);
    for (const { index, series, from, to } of bars) {
      if (from === to) continue;
      const offset = (index + 0.11) * band + (options.stacked ? 0 : series * size);
      const start = project(Math.min(from, to));
      const end = project(Math.max(from, to));
      const path = horizontal
        ? rect(30 + start * 540, 26 + offset, (end - start) * 540, size)
        : rect(30 + offset, 258 - end * 232, size, (end - start) * 232);
      mark(path, index, series);
    }
    return marks;
  }
  const circle = (x: number, y: number, r: number) =>
    `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  const polar = (a: number, r: number, cx = 300, cy = 140) =>
    [cx + r * Math.sin(a), cy - r * Math.cos(a)].join(" ");
  const arc = (a: number, b: number, r: number, cx = 300, cy = 140) =>
    `M${polar(a, r, cx, cy)}A${r} ${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${polar(Math.min(a + Math.PI * 2 - 0.00001, b), r, cx, cy)}`;
  const values = rows.flatMap((r) =>
    r.points.flatMap((p) =>
      p.value === null ? [] : [p.value, p.low ?? p.value, p.high ?? p.value],
    ),
  );
  const totals = [0];
  for (const p of c.points) totals.push(totals.at(-1)! + (p.value ?? 0));
  if (c.style === "waterfall") values.push(...totals);
  const lo = Math.min(...values, 0),
    hi = Math.max(...values, 0);
  const y = (v: number) => 258 - (232 * (v - lo)) / (hi - lo || 1);
  const x = (i: number) => 30 + (i + 0.5) * step;
  const xs = rows.flatMap((r) => r.points.flatMap((p) => [p.x ?? p.start ?? 0, p.x ?? p.end ?? 0]));
  const minX = Math.min(...xs),
    maxX = Math.max(...xs);
  const time = (v: number) => 34 + (532 * (v - minX)) / (maxX - minX || 1);
  const color = (i: number) => dashboardColors[i % 6]!;
  if (c.style === "sankey") {
    const depth = new Map<string, number>(),
      incoming = new Map<string, number>(),
      outgoing = new Map<string, number>();
    for (const p of c.points) {
      depth.set(p.label, 0);
      depth.set(p.target!, 0);
      outgoing.set(p.label, (outgoing.get(p.label) ?? 0) + p.value!);
      incoming.set(p.target!, (incoming.get(p.target!) ?? 0) + p.value!);
    }
    for (let k = 0; k < n; k++)
      for (const p of c.points)
        depth.set(p.target!, Math.max(depth.get(p.target!)!, depth.get(p.label)! + 1));
    const last = Math.max(...depth.values());
    const columns = Array.from({ length: last + 1 }, (_, j) =>
      [...depth.keys()].filter((id) => depth.get(id) === j),
    );
    const weight = (id: string) => Math.max(incoming.get(id) ?? 0, outgoing.get(id) ?? 0);
    const scale =
      200 / Math.max(...columns.map((col) => col.reduce((sum, id) => sum + weight(id), 0)));
    const nodes = new Map<string, { x: number; input: number; output: number }>();
    columns.forEach((col, j) => {
      let top = 12;
      for (const id of col) {
        const left = 20 + (j * 550) / last;
        nodes.set(id, { x: left, input: top, output: top });
        mark(rect(left, top, 8, weight(id) * scale), -1, j);
        top += weight(id) * scale + 50 / col.length;
      }
    });
    c.points.forEach((p, i) => {
      const a = nodes.get(p.label)!,
        b = nodes.get(p.target!)!,
        w = p.value! * scale,
        m = (a.x + b.x) / 2;
      const start = a.output + w / 2,
        end = b.input + w / 2;
      mark(
        `M${a.x + 8} ${start}C${m} ${start} ${m} ${end} ${b.x} ${end}`,
        i,
        0,
        false,
        w,
        0.55,
        color(i),
      );
      a.output += w;
      b.input += w;
    });
    return marks;
  }
  if (c.style === "radar") {
    for (const r of [40, 80, 120])
      mark(
        "M" + c.points.map((_, i) => polar((i * 2 * Math.PI) / n, r)).join("L") + "Z",
        -1,
        0,
        false,
        1,
        0.3,
        "currentColor",
      );
  } else if (!["pie", "rings", "radial", "gauge", "gantt", "heatmap", "funnel"].includes(c.style)) {
    mark(`M24 ${y(0)}H576`, -1, 0, false, 1, 0.4, "currentColor");
  }
  rows.forEach((row, s) => {
    const style = c.style === "mixed" ? (row.style ?? (s ? "line" : "bar")) : c.style;
    const w = (step * 0.76) / rows.length;
    const center = (i: number) => x(i) + (s - (rows.length - 1) / 2) * w;
    if (style === "radar") {
      const vertices = row.points.map((p, i) =>
        polar((i * 2 * Math.PI) / n, (120 * p.value!) / (hi || 1)),
      );
      const d = "M" + vertices.join("L") + "Z";
      mark(d, -1, s, true, 1, 0.15);
      mark(d, -1, s, false, 3);
      vertices.forEach((pt, i) => {
        mark("M" + pt + "h.1", i, s, false, 9);
      });
      return;
    }
    let angle = 0;
    row.points.forEach((p, i) => {
      if (p.value === null) return;
      const v = p.value,
        prev = row.points[i - 1],
        cx = center(i),
        cy = y(v),
        h = 244 / n;
      const gain = v >= (p.open ?? 0) ? color(0) : color(4);
      switch (style) {
        case "line":
        case "area":
        case "band": {
          if (prev?.value != null) {
            const segment = `M${x(i - 1)} ${y(prev.value)}L${x(i)} ${cy}`;
            if (style === "area") mark(segment + `V${y(0)}H${x(i - 1)}Z`, i, s, true, 1, 0.21);
            if (style === "band")
              mark(
                `M${x(i - 1)} ${y(prev.low!)}V${y(prev.high!)}L${x(i)} ${y(p.high!)}V${y(p.low!)}Z`,
                i,
                s,
                true,
                1,
                0.23,
              );
            mark(segment, i, s, false, 3);
          }
          mark(circle(x(i), cy, 4), i, s);
          break;
        }
        case "scatter":
          mark(circle(time(p.x!), cy, 6), i, s, true, 1, 0.8);
          break;
        case "pie": {
          const end = angle + (2 * Math.PI * v) / totals.at(-1)!;
          if (v) mark(arc(angle, end, 120) + "L300 140Z", i, s, true, 1, 1, color(i));
          angle = end;
          break;
        }
        case "funnel": {
          const a = (255 * v) / (hi || 1),
            b = (255 * (row.points[i + 1]?.value ?? v)) / (hi || 1);
          mark(
            `M${300 - a} ${16 + i * h}h${2 * a}l${b - a} ${h * 0.95}h${-2 * b}Z`,
            i,
            s,
            true,
            1,
            1,
            color(i),
          );
          break;
        }
        case "rings":
        case "radial":
        case "gauge": {
          const gauge = style === "gauge",
            radial = style === "radial",
            a = gauge ? -Math.PI / 2 : 0,
            b = gauge ? Math.PI : 2 * Math.PI;
          const r = 120 - ((i + 0.5) * 100) / n,
            thickness = 84 / n;
          const path = (fraction: number) => arc(a, a + b * fraction, r, 300, gauge ? 200 : 140);
          mark(path(1), i, s, false, thickness, 0.12, "currentColor");
          if (v)
            mark(
              radial
                ? arc((i * b) / n, ((i + 0.9) * b) / n, (120 * v) / (c.max ?? 100)) + "L300 140Z"
                : path(v / (c.max ?? 100)),
              i,
              s,
              radial,
              thickness,
              1,
              color(i),
            );
          break;
        }
        case "gantt":
          mark(
            rect(time(p.start!), 16 + i * h, time(p.end!) - time(p.start!), h * 0.75),
            i,
            s,
            true,
            1,
            1,
            color(i),
          );
          break;
        case "heatmap":
          mark(
            rect(x(i) - step * 0.48, 14 + (s * 250) / rows.length, step * 0.96, 240 / rows.length),
            i,
            s,
            true,
            1,
            0.12 + (0.88 * (v - lo)) / (hi - lo || 1),
            v < 0 ? color(4) : color(0),
          );
          break;
        case "candlestick":
        case "box": {
          const box = style === "box",
            a = y(box ? p.q1! : p.open!),
            b = y(box ? p.q3! : v),
            ink = box ? color(s) : gain;
          mark(`M${cx} ${y(p.low!)}V${y(p.high!)}`, i, s, false, 2, 1, ink);
          mark(
            rect(cx - w * 0.4, Math.min(a, b), w * 0.8, Math.max(2, Math.abs(b - a))),
            i,
            s,
            true,
            1,
            1,
            ink,
          );
          if (box) mark(`M${cx - w * 0.4} ${cy}h${w * 0.8}`, i, s, false, 3, 1, "white");
          break;
        }
        case "lollipop":
          mark(`M${cx} ${y(0)}V${cy}`, i, s, false, 3);
          mark(circle(cx, cy, 6), i, s);
          break;
        default: {
          const fall = style === "waterfall",
            base = fall ? totals[i]! : 0;
          mark(
            rect(cx - w / 2, y(base), w, y(base + v) - y(base)),
            i,
            s,
            true,
            1,
            0.94,
            fall || style === "gain-loss" ? gain : color(s),
          );
        }
      }
    });
  });
  return marks;
}
