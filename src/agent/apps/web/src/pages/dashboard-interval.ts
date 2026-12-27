export type Interval = [start: number, end: number];
export function defaultInterval(count: number): Interval {
  return [Math.max(0, count - Math.max(2, Math.ceil(count / 3))), count - 1];
}
export function panInterval([start, end]: Interval, steps: number, count: number): Interval {
  const shift = Math.max(-start, Math.min(count - 1 - end, steps));
  return [start + shift, end + shift];
}
export function intervalStats(points: { value: number | null }[], [start, end]: Interval) {
  const values = points.slice(start, end + 1).flatMap((p) => (p.value === null ? [] : [p.value]));
  if (values.length < 2) return [null, null, null];
  return [
    values.at(-1)! - values[0]!,
    values.reduce((sum, v) => sum + v, 0) / values.length,
    Math.max(...values),
  ];
}
