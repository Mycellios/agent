import { describe, expect, it } from "vitest";
import { codexQuotaWakeAt } from "./provider-quota-wake.js";

describe("Codex quota wake", () => {
  it("waits until after the reset time provided by Codex", () => {
    const now = Date.UTC(2026, 10, 29);
    expect(codexQuotaWakeAt("You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min.", now))
      .toEqual(new Date(now + 159 * 60_000));
  });

  it.each([
    "429 Too many requests. Try again in 5 minutes.",
    "You have hit your ChatGPT usage limit. Try again later.",
    "Your credit balance is too low to continue.",
  ])("keeps manual recovery when no quota reset is known: %s", (message) => {
    expect(codexQuotaWakeAt(message, 0)).toBeNull();
  });
});
