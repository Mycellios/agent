import { i18n, type Messages } from "@lingui/core";
import { afterAll, expect, it } from "vitest";
import { MARKETING_INTEGRATIONS } from "../../../../../../contracts/marketing-integrations";
import { messages as spanish } from "../../locales/es/messages.po";
import { guideFromContract, promptsFromContract } from "./integration-guide";

const previousLocale = i18n.locale;
afterAll(() => {
  if (previousLocale) i18n.activate(previousLocale);
});

it("translates contract guides and example requests through the active catalog", () => {
  i18n.load("es", spanish as Messages);
  i18n.activate("es");
  const composio = MARKETING_INTEGRATIONS.find((item) => item.slug === "composio-connect")!;
  const guide = guideFromContract(composio);
  expect(guide.summary).toContain("Conecta tu Mico con Gmail");
  expect(guide.summary).not.toContain("Connects your Mico");
  expect(guide.faq[0]!.question).toBe("¿Necesito una clave?");
  expect(guide.sources[0]!.label).toBe("Guía de Composio Connect");
  expect(promptsFromContract(composio)[0]).toBe(
    "Resume mi correo sin leer y redacta respuestas a los urgentes.",
  );
});
