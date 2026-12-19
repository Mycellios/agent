export function isNotePath(path: string) {
  return path.length <= 200 &&
    /^(?:[\p{L}\d_-]+\/)*[\p{L}\d_-][\p{L}\d_.-]*\.(?:md|txt)$/iu.test(path) &&
    !/^(?:group|project)\//i.test(path) &&
    !/(?:^|\/)(?:con|nul|aux|prn|com\d|lpt\d)(?:[./]|$)/i.test(path);
}

// Only literal, one-line notes. Recognize invalid destinations too, so a
// failed match cannot turn this command into an ordinary overwrite.
export function magnitudeNoteRequest(text: string) {
  const match = /^(?:crea (.+?) con el texto|create (.+?) with the text) (.+)$/isu.exec(text.trim());
  if (!match) return;
  const spanish = Boolean(match[1]);
  const path = match[1] ?? match[2]!;
  if (!/[.\/\\]/.test(path)) return;
  const quoted = /^"([^"\p{Cc}\p{Zl}\p{Zp}]{1,1000})"\.?$/u.exec(match[3]!);
  if (!quoted || !quoted[1]!.trim() || !isNotePath(path)) {
    return { kind: "invalid-note", spanish } as const;
  }
  return { kind: "note", spanish, path, content: quoted[1]! } as const;
}

export function magnitudeNoteReply(result: unknown, path: string, spanish: boolean) {
  if (!result || typeof result !== "object" || !("path" in result) || result.path !== path) return;
  if ("created" in result && result.created === true && "ok" in result && result.ok === true &&
    !("error" in result) && !("exists" in result)) {
    return spanish ? "He creado " + path + "." : "I created " + path + ".";
  }
  if ("exists" in result && result.exists === true && !("created" in result) && !("ok" in result)) {
    return spanish ? path + " ya existe. No lo he modificado." : path + " already exists. I left it unchanged.";
  }
}
