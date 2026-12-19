// Only a direct request for a single relative folder. Spaces require quotes
// so a second instruction is not interpreted as part of a path.
export function magnitudeDirectoryRequest(text: string) {
  const es = /^(?:(?:¿?qu[eé] archivos hay en|(?:lista|muestra) (?:los )?archivos (?:de|en)) (?:(?:la )?carpeta )?|(?:¿?qu[eé] hay en|lista|muestra) la carpeta )(.+?)[?.]?$/iu.exec(text);
  const en = /^(?:(?:list|show) (?:the )?files in|what files are in) (?:(?:the )?folder )?(.+?)[?.]?$/iu.exec(text);
  const raw = es?.[1] ?? en?.[1];
  if (raw) {
    const quoted = /^(["\x60])(.+)\1$/u.exec(raw);
    const path = (quoted?.[2] ?? raw).replace(/\/$/, "");
    if (!quoted && path.includes(" ")) return;
    if (path.split("/").some(part => !/^[\p{L}\d_-][\p{L}\d_. -]*$/u.test(part) || /[ .]$/.test(part))) return;
    return { kind: "list", path, spanish: Boolean(es) } as const;
  }
}

// The executor returns workspace-relative children. Only render the requested
// directory, never a missing-path hint or a listing from a different directory.
export function magnitudeDirectoryReply(result: unknown, path: string, spanish: boolean): string | undefined {
  if (!result || typeof result !== "object" || "error" in result || !("path" in result) ||
    result.path !== path || !("entries" in result) || !Array.isArray(result.entries)) return;

  const label = "`" + path + "`";
  const total = result.entries.length;
  if (!total) return spanish ? `La carpeta ${label} está vacía.` : `The folder ${label} is empty.`;

  const lines: string[] = [];
  const prefix = path + "/";
  let length = 0;
  for (const entry of result.entries) {
    if (lines.length >= 50) break;
    if (!entry || (entry.kind !== "dir" && entry.kind !== "file") ||
      typeof entry.path !== "string" || !entry.path.startsWith(prefix)) return;
    const name = entry.path.slice(prefix.length);
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) return;
    // File names are untrusted. Keep them inside inline code, including names
    // with backticks, bidi overrides or line breaks that could inject Markdown.
    const safe = name.replace(/[\x60\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
      (char: string) => "\\u{" + char.codePointAt(0)!.toString(16) + "}");
    const line = "- `" + safe + (entry.kind === "dir" ? "/" : "") + "`";
    if (length + line.length > 4000) break;
    lines.push(line);
    length += line.length + 1;
  }
  const title = spanish ? `Contenido de ${label}` : `Contents of ${label}`;
  const more = lines.length === total ? "" : spanish
    ? `\n\nSe muestran ${lines.length} de ${total} elementos.`
    : `\n\nShowing ${lines.length} of ${total} entries.`;
  return title + "\n\n" + lines.join("\n") + more;
}
