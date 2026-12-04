import { describe, expect, it } from "vitest";
import {
  transcriptIsNearEnd,
  transcriptFollowIntent,
} from "./transcript-scroll.js";

describe("transcriptIsNearEnd", () => {
  it("follows only while the viewport is within 80px of the latest message", () => {
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 421, clientHeight: 500 })).toBe(
      true,
    );
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 420, clientHeight: 500 })).toBe(
      false,
    );
  });
});

describe("transcriptFollowIntent", () => {
  it("keeps the previous intent when the transcript grows without a scroll", () => {
    const grown = { scrollHeight: 1_300, scrollTop: 500, clientHeight: 500 };
    expect(transcriptFollowIntent(500, grown)).toBeUndefined();
    expect(transcriptFollowIntent(500.5, grown)).toBeUndefined();
    expect(transcriptFollowIntent(null, grown)).toBeUndefined();
  });

  it("pauses on an actual scroll up even close to the tail", () => {
    expect(transcriptFollowIntent(500, { scrollHeight: 1_000, scrollTop: 460, clientHeight: 500 })).toBe(false);
  });

  it("resumes on a downward scroll near the tail or when a resize moves the end upward", () => {
    expect(transcriptFollowIntent(430, { scrollHeight: 1_000, scrollTop: 460, clientHeight: 500 })).toBe(true);
    expect(transcriptFollowIntent(500, { scrollHeight: 900, scrollTop: 400, clientHeight: 500 })).toBe(true);
  });
});
