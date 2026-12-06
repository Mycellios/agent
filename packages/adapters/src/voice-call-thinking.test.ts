import { describe, expect, it } from "vitest";
import { voiceCallThinkingLevel } from "./executor.js";

describe("voice-call reasoning", () => {
  it("caps a reasoning model at low and leaves lower choices and other models alone", () => {
    expect(voiceCallThinkingLevel("high", true)).toBe("low");
    expect(voiceCallThinkingLevel("max", true)).toBe("low");
    expect(voiceCallThinkingLevel(null, true)).toBe("low");
    expect(voiceCallThinkingLevel("minimal", true)).toBe("minimal");
    expect(voiceCallThinkingLevel("off", true)).toBe("off");
    expect(voiceCallThinkingLevel("high", false)).toBe("high");
    expect(voiceCallThinkingLevel(null, undefined)).toBeNull();
  });
});
