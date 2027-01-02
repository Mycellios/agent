import { i18n } from "@lingui/core";
import { MODEL_OUTPUT_CUT_ERROR, modelFallbackFailure } from "@mycellios/core";
import { afterEach, expect, it, vi } from "vitest";
import { normalizeRunError, translateRunError } from "./run-error";

afterEach(() => {
  i18n.activate("en");
});

it("uses the active Lingui catalog for shared run errors", () => {
  i18n.load("de", {
    "Your model provider": "Dein Modellanbieter",
    "{provider} is rate limiting requests. Try again shortly.":
      "{provider} drosselt Anfragen. Versuche es gleich noch einmal.",
  });
  i18n.activate("de");
  expect(
    normalizeRunError(
      '429: {"message":"API key rate limit exceeded"}',
      translateRunError,
      i18n.locale,
    ).summary,
  ).toBe("Dein Modellanbieter drosselt Anfragen. Versuche es gleich noch einmal.");
});

it("translates the summary of a reply cut off at the output limit", () => {
  i18n.load("de", {
    [MODEL_OUTPUT_CUT_ERROR]:
      "Das Modell hat sein Ausgabelimit erreicht, bevor es die Antwort fertig geschrieben hat.",
  });
  i18n.activate("de");
  expect(normalizeRunError(MODEL_OUTPUT_CUT_ERROR, translateRunError, i18n.locale)).toMatchObject({
    summary:
      "Das Modell hat sein Ausgabelimit erreicht, bevor es die Antwort fertig geschrieben hat.",
    recovery: "model",
  });
});

it("does not direct store users to a hidden billing option", () => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubEnv("VITE_STORE_PACKAGE", "android");
  try {
    expect(translateRunError("Connect your own API key in Models or choose Mycellios credits in Billing.", {}))
      .toBe("Connect a model in Settings before running bots.");
  } finally { vi.unstubAllEnvs(); }
});

const insufficient = "You do not have enough Credits for this request. Add Credits or choose the free model.";
const funding = "Not enough model credits. Add credits in Billing or connect your own API key.";

it.each([insufficient, funding, modelFallbackFailure(insufficient, [
  { provider: "backup", modelId: "other", status: "failed", reason: funding },
])])("filters recharge prompts after normalization without changing web diagnostics: %s", raw => {
  i18n.load("en", {});
  i18n.activate("en");
  const web = normalizeRunError(raw, translateRunError);
  expect(web.summary).toMatch(/add credits/i);
  vi.stubEnv("VITE_STORE_PACKAGE", "android");
  try {
    const store = normalizeRunError(raw, translateRunError);
    expect(store.summary).toMatch(/not (?:have )?enough/i);
    expect(store.summary + store.details).not.toMatch(/add credits|in billing/i);
    expect(store.recovery).toEqual(web.recovery);
    if (raw !== insufficient && raw !== funding) expect(store.details).toContain("backup other:");
  } finally { vi.unstubAllEnvs(); }
});
