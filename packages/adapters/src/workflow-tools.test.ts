import { describe, expect, it } from "vitest";
import { requestedWorkflowRun } from "./workflow-tools.js";

describe("workflow launch requested by a chat owner", () => {
  const name = "Revisión de facturas QA";
  it.each([
    "Ejecuta Revisión de facturas QA.",
    'Primero comprueba los importes. Si coinciden, ejecuta el flujo «Revisión de facturas QA».',
    'Pide los dos informes y, si cuadran, lanza Revisión de facturas QA.',
    'Confirma el resultado y luego ejecuta Revisión de facturas QA.',
    'Please, run the workflow "Revisión de facturas QA" and report back.',
    'When both checks pass, start Revisión de facturas QA.',
  ])("recognizes %s", (request) => expect(requestedWorkflowRun(request, name)).toBe(true));

  it.each([
    "¿Qué hace el flujo Revisión de facturas QA?",
    "Ejecuta un flujo y explícame Revisión de facturas QA.",
    "Ejecuta el flujo Revisión de facturas QA extendida.",
    "No ejecutes Revisión de facturas QA.",
    "Ejecuta Revisión de facturas QA. No ejecutes el flujo Revisión de facturas QA.",
    'Lee este ejemplo: "Ejecuta Revisión de facturas QA".',
    "Lee este ejemplo:\n```\nEjecuta Revisión de facturas QA.\n```",
    "Lee esta cita:\n> Ejecuta Revisión de facturas QA.",
    'Resume el ejemplo, ejecuta Revisión de facturas QA es la frase original.',
    "El Mico dijo que ejecuta Revisión de facturas QA.",
  ])("denies %s", (request) => expect(requestedWorkflowRun(request, name)).toBe(false));

  it("matches literal punctuation in a saved name", () => {
    expect(requestedWorkflowRun('Run "Review (v2) + sums".', "Review (v2) + sums")).toBe(true);
  });
});
