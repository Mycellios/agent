import { expect, it } from "vitest";
import { defaultInterval, intervalStats, panInterval } from "./dashboard-interval";

it("opens the last third and keeps the width when panned against either end", () => {
  expect(defaultInterval(14)).toEqual([9, 13]);
  expect(defaultInterval(4)).toEqual([2, 3]);
  expect(panInterval([3, 6], -20, 10)).toEqual([0, 3]);
  expect(panInterval([3, 6], 20, 10)).toEqual([6, 9]);
});
it("measures only real observations in the inclusive window", () => {
  const points = [100, null, -5, null, 0, 2, 999].map((value) => ({ value }));
  expect(intervalStats(points, [1, 5])).toEqual([7, -1, 2]);
  expect(intervalStats(points, [1, 3])).toEqual([null, null, null]);
});
