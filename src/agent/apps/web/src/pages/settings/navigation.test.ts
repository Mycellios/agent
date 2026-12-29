import { expect, it } from "vitest";
import { settingsKeywords, settingsMatch } from "./navigation";

it("indexes theme and fonts separately from language and shortcuts", () => {
  const appearance = { label: "Appearance", keywords: settingsKeywords.appearance };
  const general = { label: "General", keywords: settingsKeywords.general };
  for (const query of ["tema oscuro", "interface size", "fuente código", "fondo chat"]) {
    expect(settingsMatch(appearance, query)).toBe(true);
    expect(settingsMatch(general, query)).toBe(false);
  }
  expect(settingsMatch(general, "idioma")).toBe(true);
  expect(settingsMatch(appearance, "idioma")).toBe(false);
});

it("finds the owner section from translated field names, accents and multiple terms", () => {
  expect(
    settingsMatch({ label: "Models", keywords: settingsKeywords.models }, "LÍMITES tokens"),
  ).toBe(true);
  expect(
    settingsMatch({ label: "Profile", keywords: settingsKeywords.profile }, "contraseña"),
  ).toBe(true);
  expect(
    settingsMatch({ label: "General", keywords: settingsKeywords.general }, "zona horaria"),
  ).toBe(true);
  expect(settingsMatch({ label: "Voice", keywords: settingsKeywords.voice }, "microfono")).toBe(
    true,
  );
  expect(settingsMatch({ label: "Models", keywords: settingsKeywords.models }, "microfono")).toBe(
    false,
  );
  expect(settingsMatch({ label: "Updates" }, "   ")).toBe(true);
  expect(
    settingsMatch({ label: "Profile", keywords: settingsKeywords.profile }, "uso costes"),
  ).toBe(true);
});

it("finds proactivity by follow-up topics in English and Spanish", () => {
  const item = { label: "Proactivity", keywords: settingsKeywords.proactivity };
  for (const query of ["follow-up limit", "Gmail drafts", "limite créditos", "proactividad"]) {
    expect(settingsMatch(item, query)).toBe(true);
  }
  expect(settingsMatch(item, "gmail contraseña")).toBe(false);
});

it("routes daily summaries and open loops to the Micos that send them", () => {
  for (const query of ["morning brief", "RESUMEN matinal", "informe matinal", "open loops"]) {
    expect(settingsMatch({ label: "Micos", keywords: settingsKeywords.agents }, query)).toBe(true);
    expect(
      settingsMatch({ label: "Proactivity", keywords: settingsKeywords.proactivity }, query),
    ).toBe(false);
  }
});
