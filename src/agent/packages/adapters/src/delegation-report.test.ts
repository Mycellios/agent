import { describe, expect, it } from "vitest";
import type { MessageBlock } from "@mycellios/contracts";
import { compactDelegatedClosingReply, delegatedWorkFallbackReport, delegationAcknowledgement, localizeSpanishReportLabels, peerReplyRequestText, requestReadsSpanish } from "./delegation-report.js";

describe("delegation fallbacks", () => {
  it("reads the person's language from their own request", () => {
    expect(requestReadsSpanish("Resuelve todo lo pendiente")).toBe(true);
    expect(requestReadsSpanish("¿Puedes revisar esto?")).toBe(true);
    expect(requestReadsSpanish("Fix the failing build and open a PR")).toBe(false);
    expect(requestReadsSpanish("Review Café's plan")).toBe(false);
    expect(requestReadsSpanish("Revisa el pla i digues-me la data.")).toBe(false);
  });

  it("uses the person's language for links from the panel composer", () => {
    expect(requestReadsSpanish("Crea un panel completo con filtros, métricas y gráficos.")).toBe(true);
    expect(requestReadsSpanish("Actualiza el elemento «ventas» del panel con la herramienta dashboard.")).toBe(true);
    expect(requestReadsSpanish("Usa la herramienta dashboard para crear una tarjeta sobre ventas.")).toBe(true);
    expect(requestReadsSpanish("Create a complete dashboard with filters, metrics and charts.")).toBe(false);
    expect(requestReadsSpanish("Update dashboard item “Crea un panel” with the dashboard tool.")).toBe(false);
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

  it("takes the language from the original person, even when the teammate and intervening text are English", () => {
    const block = (text: string): MessageBlock => ({ kind: "text", text });
    const original = "Revisa el plan y dime la fecha.";
    const history = [
      { id: "person", role: "user", runId: "original", blocks: [block(original)] },
      { id: "intervening", role: "user", runId: "other", blocks: [block("Please check another task.")] },
      { id: "outbound", role: "bot", runId: "original", blocks: [block("Please review the plan.")] },
      { id: "peer", role: "user", replyToMessageId: "outbound", blocks: [block("The plan is dated 8 December.")] },
    ];
    expect(peerReplyRequestText(history, "peer")).toBe(original);
    expect(peerReplyRequestText(history, "unlinked")).toBe("");
  });
});

describe("delegated closing replies", () => {
  it("keeps field labels in quoted or preformatted teammate text", () => {
    const intro = "¿Quieres la cita original? Aquí está el texto del plan.";
    const quoted = "> Title: LIMON-417 Plan\n> Date: December 9\n> Target: 27 sign-ups";
    const literal = "```text\nTitle: LIMON-417 Plan\nDate: December 9\nTarget: 27 sign-ups\n```";
    const blocks: MessageBlock[] = [intro, quoted, literal].map(text => ({ kind: "text", text }));
    expect(localizeSpanishReportLabels(blocks, intro)).toEqual(blocks);
  });

  it("keeps the result and removes the repeated completion chatter observed in production", () => {
    const evidence = "Fecha: 8 de diciembre.\nTítulo: «Biblioteca de semillas».\nMeta: 250 variedades.";
    const reply = [
      "SEMILLA-843 ya está completa; no quedan pasos pendientes.",
      "La fecha, el título y la meta numérica de SEMILLA-843 ya se comunicaron en la respuesta con los tres datos. No queda nada pendiente.",
      evidence,
      "No queda nada pendiente.",
    ].join("\n\n");
    expect(compactDelegatedClosingReply([{ kind: "text", text: reply }])).toEqual([{ kind: "text", text: evidence }]);
  });

  it("preserves a lone confirmation, an explicit blocker and literal text", () => {
    for (const text of [
      "No queda nada pendiente.",
      "No pude abrir el plan. ¿Puedes compartirlo?",
      "```text\nNo queda nada pendiente.\n```",
    ]) {
      expect(compactDelegatedClosingReply([{ kind: "text", text }])).toEqual([{ kind: "text", text }]);
    }
  });
});
