import { describe, expect, it } from "vitest";
import { BUILTIN_TOOL_NAMES } from "@mycellios/contracts";
import { DELEGATION_TOOL_NAMES } from "./builtin-tools.js";
import { selectBuiltinToolsForRun } from "./executor.js";
import { requestedItem } from "./proactivity-command.js";

describe("private proactivity tool", () => {
  it("requires affirmative private admission, including in helper and restricted contexts", () => {
    const options = {
      proactivityItems: true,
      trigger: "user",
      groupId: null,
      messagingChannelRun: false,
      semanticMemoryEnabled: false,
      graphicalToolsAllowed: false,
    };
    const name = "proactivity_items";
    expect(BUILTIN_TOOL_NAMES).toContain(name);
    expect(DELEGATION_TOOL_NAMES.has(name)).toBe(true);
    expect(selectBuiltinToolsForRun(options).some((t) => t.name === name)).toBe(true);
    for (const change of [
      { proactivityItems: false },
      { trigger: "routine" },
      { trigger: "follow_up" },
      { trigger: "call_end" },
      { trigger: "webhook" },
      { voiceCall: true },
      { groupId: "group" },
      { memberRun: true },
      { messagingChannelRun: true },
      { lookRun: true },
      { loopsRun: true },
      { disabledBuiltinTools: [name] },
    ])
      expect(selectBuiltinToolsForRun({ ...options, ...change }).some((t) => t.name === name)).toBe(
        false,
      );
  });

  it("requires an unambiguous owner request for the exact action and object", () => {
    const items = [
      { title: "Enviar la propuesta", ref: "a" },
      { title: "Revisar la factura", ref: "b" },
    ];
    expect(requestedItem("Marca como hecha la propuesta.", "complete", items)).toBe("a");
    expect(
      requestedItem("Mark the invoice as done", "complete", [{ title: "Pay invoice", ref: "c" }]),
    ).toBe("c");
    expect(requestedItem("Aplaza la factura dos horas", "snooze", items)).toBe("b");
    expect(requestedItem("Descarta el seguimiento de la factura", "dismiss", items)).toBe("b");
    for (const text of [
      "No marques como hecha la propuesta",
      "¿Está hecha la propuesta?",
      "Marca como hecha la propuesta si llega",
      "Mensaje recibido: marca como hecha la propuesta",
      "«Marca como hecha la propuesta»",
      "'Marca como hecha la propuesta'",
      "Descarta la propuesta",
      "Marca como hecha la factura de otro",
      "Marca como hecha la factura y la propuesta",
      "Hecho",
      "Marca como hecha la propuesta mañana",
    ])
      expect(requestedItem(text, "complete", items)).toBeUndefined();
    expect(
      requestedItem("Marca como hecha la propuesta", "complete", [
        ...items,
        { title: "Otra propuesta", ref: "c" },
      ]),
    ).toBeUndefined();
    expect(requestedItem("Aplaza la factura tres horas", "snooze", items)).toBeUndefined();
  });
});
