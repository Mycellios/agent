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
      { name: "Builder", state: "completed", result: "Merged two fixes." },
      { name: "Docs", state: "paused" },
      { name: "Research", state: "failed", error: "No access to the repository" },
    ], false);
    const lines = report.split("\n");
    expect(lines[0]).toBe("The delegated work is back, but not all of it went well:");
    expect(lines[1]).toBe("- Research: failed — No access to the repository");
    expect(lines[2]).toBe("- Docs: stopped before finishing");
    expect(lines[3]).toBe("- Builder: finished — Merged two fixes.");
    expect(delegatedWorkFallbackReport([{ name: "Builder", state: "completed" }], true)).toContain("El trabajo delegado ha terminado:");
  });
});
