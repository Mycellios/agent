import { describe, expect, it } from "vitest";
import { requestsTimedFollowup } from "./finish-check.js";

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
