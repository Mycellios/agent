import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MARKETING_INTEGRATIONS } from "../../../../../../contracts/marketing-integrations";
import { UI_LOCALES } from "../../lib/ui-locale";

/** Every sentence of the shared contract the Agent shows, plus the labels of the detail page. */
function agentStrings(): string[] {
  const out = new Set<string>();
  for (const item of MARKETING_INTEGRATIONS) {
    out.add(item.summary);
    for (const use of item.uses) { out.add(use.title); out.add(use.text); }
    for (const entry of item.faq) { out.add(entry.question); out.add(entry.answer); }
    for (const source of item.sources) out.add(source.label);
    for (const prompt of item.prompts) out.add(prompt);
  }
  for (const label of [
    "Website", "Privacy policy", "Terms", "Accounts", "Account name", "Connect another account",
    "{micoName} can use {accountName}", "{micoName} can use {name}", "Mico access",
    "Connect {name} to choose which Micos may use it.", "You have no Micos yet.", "{name} website",
  ]) out.add(label);
  return [...out];
}

function catalog(locale: string): Map<string, string> {
  const text = readFileSync(fileURLToPath(new URL(`../../locales/${locale}/messages.po`, import.meta.url)), "utf8").replace(/\r\n?/g, "\n");
  const map = new Map<string, string>();
  for (const block of text.split("\n\n")) {
    const id = block.match(/^msgid ((?:"(?:[^"\\]|\\.)*"\n?)+)/m);
    const str = block.match(/^msgstr ((?:"(?:[^"\\]|\\.)*"\n?)+)/m);
    if (!id || !str) continue;
    const join = (raw: string) => raw.trim().split("\n").map(line => JSON.parse(line.replace(/^(?:msgid|msgstr) /, ""))).join("");
    map.set(join(id[1]!), join(str[1]!));
  }
  return map;
}

describe("integration catalog strings", () => {
  const strings = agentStrings();
  it.each(UI_LOCALES.map(locale => [locale]))("has every contract and detail-page string in %s", locale => {
    const messages = catalog(locale);
    const missing = strings.filter(text => !messages.get(text));
    expect(missing).toEqual([]);
  });

  it("keeps the placeholders of each translation", () => {
    for (const locale of UI_LOCALES) {
      const messages = catalog(locale);
      for (const text of strings) {
        const placeholders = text.match(/\{\w+\}/g) ?? [];
        const translated = messages.get(text) ?? "";
        for (const placeholder of placeholders) expect(translated, `${locale}: ${text}`).toContain(placeholder);
      }
    }
  });
});
