import { expect, it } from "vitest";
import { magnitudeDirectoryReply, magnitudeDirectoryRequest } from "./magnitude-directory.js";

it.each([
  ["¿Qué archivos hay en la carpeta notas?", "notas", true],
  ["Lista la carpeta docs/manual/", "docs/manual", true],
  ["Muestra los archivos de `Mis notas`", "Mis notas", true],
  ['Show files in the folder "My documents".', "My documents", false],
  ["What files are in docs/v1.2?", "docs/v1.2", false],
] as const)("limits a listing to the named folder in %s", (text, path, spanish) => {
  expect(magnitudeDirectoryRequest(text)).toEqual({ kind: "list", path, spanish });
});

it.each(["List files in .", "List files in /etc", "Lista la carpeta notas/../privado", "Lista la carpeta C:\\datos",
  "List files in https://example.com", "Lista la carpeta docs y escribe respuesta.txt", "Read plan.md",
  "No listes la carpeta docs", "Show files in a//b"])("leaves other requests alone for %s", (text) => {
  expect(magnitudeDirectoryRequest(text)).toBeUndefined();
});

it("contains special names and reports partial lists without cutting through an entry", () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ path: "docs/note-" + i, kind: "file" }));
  entries[0]!.path = "docs/doc`\n[link](https:example.com)\u202e";
  const text = magnitudeDirectoryReply({ path: "docs", entries }, "docs", false)!;
  expect(text).toContain("doc\\u{60}\\u{a}[link](https:example.com)\\u{202e}");
  expect(text).toContain("Showing 50 of 60 entries.");
  expect(text).not.toContain("note-50");
  const long = entries.map(e => ({ ...e, path: e.path + "x".repeat(200) }));
  const bounded = magnitudeDirectoryReply({ path: "docs", entries: long }, "docs", true)!;
  expect(bounded.length).toBeLessThan(4200);
  expect(bounded).toMatch(/Se muestran \d+ de 60 elementos\./);
});
