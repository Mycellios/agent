import { describe, expect, it } from "vitest";
import { promisesLaterReport, requestsTimedFollowup } from "./finish-check.js";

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
