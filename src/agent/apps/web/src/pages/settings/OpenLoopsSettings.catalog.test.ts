import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** The catalog id Lingui gives a t`` message: named placeholders for identifiers, numbered otherwise. */
function messageId(raw: string): string {
  let index = 0;
  return raw.replace(/\$\{\s*([^}]*?)\s*\}/g, (_, expression: string) => `{${/^[A-Za-z_$][\w$]*$/.test(expression) ? expression : index++}}`);
}

function catalog(locale: string): Map<string, string> {
  const source = readFileSync(new URL(`../../locales/${locale}/messages.po`, import.meta.url), "utf8");
  const decode = (value: string) => [...value.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((part) => JSON.parse(`"${part[1]}"`)).join("");
  const messages = new Map<string, string>();
  for (const block of source.split(/\n\n+/)) {
    const id = block.match(/msgid ((?:"(?:\\.|[^"\\])*"\n?)+)/);
    const text = block.match(/msgstr ((?:"(?:\\.|[^"\\])*"\n?)+)/);
    if (id && text) messages.set(decode(id[1]!), decode(text[1]!));
  }
  return messages;
}

it("has a translation of every evening check string in every language", () => {
  const source = readFileSync(new URL("./OpenLoopsSettings.tsx", import.meta.url), "utf8");
  const ids = [...new Set([...source.matchAll(/(?<![\w$.])t`((?:[^`\\]|\\.)*)`/g)].map((match) => messageId(match[1]!)))];
  expect(ids.length).toBeGreaterThan(10);
  const locales = readdirSync(new URL("../../locales/", import.meta.url), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  expect(locales).toHaveLength(13);
  const missing = locales.flatMap((locale) => {
    const messages = catalog(locale);
    return ids.filter((id) => !messages.get(id)?.trim()).map((id) => `${locale}: ${id}`);
  });
  expect(missing).toEqual([]);
  // Placeholders survive translation.
  for (const locale of locales) {
    expect(catalog(locale).get("Time zone: {timezone}")).toContain("{timezone}");
    expect(catalog(locale).get("Last evening check: {lastCheck}")).toContain("{lastCheck}");
  }
});
