import { describe, expect, it } from "vitest";
import { deliveredCompletion } from "./follow-up-result.js";

const fit = (report: string, plan: string) => deliveredCompletion(report)?.(plan);

describe("delivered result paraphrases", () => {
  it.each([
    ["Tengo que enviar la propuesta", "Ya envié la propuesta."],
    ["Tengo que enviar la propuesta", "He mandado la propuesta"],
    ["Tengo que enviar la propuesta", "La propuesta ya quedó enviada."],
    ["Tengo que enviar la propuesta", "Hecho: propuesta enviada correctamente."],
    ["Tengo que enviar la propuesta mañana a las 10", "La propuesta ya la mandé"],
    ["Debo pagar la factura el viernes", "La factura ha sido abonada esta mañana"],
    ["I need to send the proposal", "The proposal has been emailed."],
    ["I have to send the proposal by Friday", "Done — I've just sent the proposal"],
    ["I must pay the invoice", "Invoice paid successfully"],
    ["Book the room", "We reserved the room today"],
    ["Tengo que responder a Ana", "Contesté a Ana"],
    ["I will reply to Ana", "I replied to Ana."],
  ])("%s <- %s", (plan, report) => {
    expect(fit(report, plan)).toBe("exact");
  });

  it.each([
    "No envié la propuesta",
    "La propuesta no ha sido enviada",
    "I haven't sent the proposal",
    "Voy a enviar la propuesta",
    "Enviaré la propuesta",
    "La propuesta será enviada",
    "La propuesta se envía mañana",
    "Envié la propuesta mañana",
    "The proposal will be sent",
    "The proposal is being sent",
    "Envía la propuesta",
    "Cancelé la propuesta",
    "The proposal sending failed",
    "Intenté enviar la propuesta",
    "Creo que envié la propuesta",
    "Casi he enviado la propuesta",
    "¿Envié la propuesta?",
    "Envié la propuesta, pero rebotó",
    "Envié la propuesta. Rebotó",
    "Envié la propuesta y rebotó",
    "Ana dice que envié la propuesta",
    "Revisé la propuesta",
    "Envié la factura",
    "Hecho",
  ])("keeps the plan open: %s", (report) => {
    expect(fit(report, "Tengo que enviar la propuesta")).not.toBe("exact");
  });

  it.each([
    ["I need to pay Ana", "Ana paid"],
    ["I need to email Ana", "Ana emailed"],
    ["Email the team", "The team emailed"],
    ["I need to call the client", "The client called"],
    ["Tengo que responder a Ana", "Ana contestada"],
  ])("does not turn the other person's action into completion: %s <- %s", (plan, report) => {
    expect(fit(report, plan)).toBeUndefined();
  });

  it("flags a narrower or broader object as ambiguous", () => {
    expect(fit("Sent the report", "I need to send the report to Ana")).toBe("near");
    expect(fit("Sent the report to Ana", "I need to send the report")).toBe("near");
  });
});
