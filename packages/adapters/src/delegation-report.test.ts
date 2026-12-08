import { describe, expect, it } from "vitest";
import { delegatedWorkFallbackReport, delegationAcknowledgement, requestReadsSpanish } from "./delegation-report.js";

describe("delegation fallbacks", () => {
  it("reads the person's language from their own request", () => {
    expect(requestReadsSpanish("Resuelve todo lo pendiente")).toBe(true);
    expect(requestReadsSpanish("¿Puedes revisar esto?")).toBe(true);
    expect(requestReadsSpanish("Fix the failing build and open a PR")).toBe(false);
  });

  it("names who got the work and promises the report that the return will bring", () => {
    expect(delegationAcknowledgement(["Investigadora"], true)).toBe("He encargado esto a Investigadora. Te aviso cuando termine.");
    expect(delegationAcknowledgement(["Ana", "Leo", "Ana"], false)).toBe("I've handed this to Ana and Leo. I'll report back when they finish.");
  });

  it("puts failures first, then stopped parts, then finished ones, without inventing results", () => {
    const report = delegatedWorkFallbackReport([
      { name: "Builder", state: "completed" },
      { name: "Docs", state: "paused" },
      { name: "Research", state: "failed" },
    ], false);
    const lines = report.split("\n");
    expect(lines[0]).toContain("I couldn't review the full result");
    expect(lines.slice(2)).toEqual([
      "- Research: couldn't finish their part.",
      "- Docs: stopped before finishing.",
      "- Builder: sent back their part.",
    ]);
    expect(delegatedWorkFallbackReport([], true)).toBe("No pude recuperar los resultados del encargo.");
  });
});
