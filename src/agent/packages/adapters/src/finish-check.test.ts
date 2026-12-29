import { describe, expect, it } from "vitest";
import {
  FINISH_REVIEW_VERSION,
  finishCheckGap,
  finishCheckInput,
  promisesLaterReport,
  requestsTimedFollowup,
} from "./finish-check.js";

describe("completion review of a proposed question", () => {
  it("requires both a concrete gap and an explicit independent step, never an inferred user answer", () => {
    const next = { verdict: "continue", gap: "Read the existing report." };
    expect(finishCheckGap(JSON.stringify(next), "question")).toBeUndefined();
    expect(
      finishCheckGap(JSON.stringify({ ...next, canProceedWithoutUser: true }), "question"),
    ).toBe(next.gap);
    expect(
      finishCheckGap(
        JSON.stringify({ ...next, canProceedWithoutUser: true, asksApproval: true }),
        "question",
      ),
    ).toBeUndefined();
    for (const canProceedWithoutUser of [false, "true", 1, null]) {
      expect(
        finishCheckGap(JSON.stringify({ ...next, canProceedWithoutUser }), "question"),
      ).toBeUndefined();
    }
    for (const verdict of ["done", "user", "blocked", "waiting", "unknown"]) {
      expect(
        finishCheckGap(
          JSON.stringify({ ...next, verdict, canProceedWithoutUser: true }),
          "question",
        ),
      ).toBeUndefined();
    }
    for (const gap of ["", "   ", "x".repeat(501), false]) {
      expect(
        finishCheckGap(JSON.stringify({ ...next, gap, canProceedWithoutUser: true }), "question"),
      ).toBeUndefined();
    }
    expect(finishCheckGap("unreadable", "question")).toBeUndefined();
  });

  it("requires a bare acknowledgement and a concrete step before continuing a peer assignment", () => {
    const next = { verdict: "continue", gap: "Read the report." };
    expect(finishCheckGap(JSON.stringify(next), "acknowledgement")).toBeUndefined();
    expect(
      finishCheckGap(JSON.stringify({ ...next, onlyAcknowledgesRequest: true }), "acknowledgement"),
    ).toBe(next.gap);
    for (const proof of [
      { onlyAcknowledgesRequest: false },
      { onlyAcknowledgesRequest: "true" },
      { onlyAcknowledgesRequest: true, waitsForUser: true },
      { canProceedWithoutUser: true },
    ]) {
      expect(
        finishCheckGap(JSON.stringify({ ...next, ...proof }), "acknowledgement"),
      ).toBeUndefined();
    }
  });

  it("provides bounded evidence and the latest steering without giving the reviewer any tools", () => {
    const input = finishCheckInput({
      request: "Read the report.",
      answer: "Which file?",
      history: [],
      tools: [],
      plan: [],
      mode: "question",
      availableTools: Array.from({ length: 200 }, (_, index) => `file_${index}`),
      followUps: ["old", "one", "two", "three", "Stop here."],
    });
    const evidence = JSON.parse(input.prompt);
    expect(evidence.version).toBe(FINISH_REVIEW_VERSION);
    expect(evidence.availableTools).toHaveLength(96);
    expect(evidence.followUps).toEqual(["one", "two", "three", "Stop here."]);
    expect(evidence.tools).toEqual([]);
  });
});

describe("requestsTimedFollowup", () => {
  it.each([
    "Dentro de un minuto, avísame en esta misma conversación.",
    "Retoma el encargo cuando termine la comprobación.",
    "Remind me in one minute.",
    "Come back after 10 minutes.",
    "Usa await_event para guardar la espera.",
  ])("recognizes an action requested for later: %s", (prompt) => {
    expect(requestsTimedFollowup(prompt)).toBe(true);
  });

  it.each([
    "Explícame cómo funciona el temporizador.",
    "What is the forecast for tomorrow?",
    "Avísame si ya tienes el informe.",
  ])("leaves an ordinary response to the current turn: %s", (prompt) => {
    expect(requestsTimedFollowup(prompt)).toBe(false);
  });
});

describe("promisesLaterReport", () => {
  it.each([
    "Lo he encargado a Investigadora. Te aviso cuando termine.",
    "Te avisaré en cuanto esté listo.",
    "Cuando acaben los tests te mando el resumen.",
    "Ya está en marcha; te escribo luego con el resultado.",
    "I'll let you know once it's merged.",
    "When the build is done I'll send you the link.",
    "I will report back after the scan.",
  ])("recognizes a promise of a later report: %s", (answer) => {
    expect(promisesLaterReport(answer)).toBe(true);
  });

  it.each([
    "Te cuento lo que encontré: dos errores en el login.",
    "Te informo de que el servidor ya responde.",
    "Cuando termine la instalación, te pedirá reiniciar.",
    "Let me know if you want more detail.",
    "The report is attached.",
  ])("leaves a present-tense statement alone: %s", (answer) => {
    expect(promisesLaterReport(answer)).toBe(false);
  });
});
