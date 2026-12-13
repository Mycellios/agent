import { describe, expect, it } from "vitest";
import { isSnowSeason } from "./ComposerSnow";

describe("isSnowSeason", () => {
  it("runs from December 1 through January 6", () => {
    expect(isSnowSeason(new Date(2026, 10, 30))).toBe(false);
    expect(isSnowSeason(new Date(2026, 11, 1))).toBe(true);
    expect(isSnowSeason(new Date(2026, 11, 31))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 6))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 7))).toBe(false);
  });
});
