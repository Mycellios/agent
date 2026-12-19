import { createHash } from "node:crypto";
import type { AdapterContext, ComputerRef, SandboxProvider } from "@mycellios/adapter-kit";
import { isNotePath } from "./magnitude-note.js";
import { isMissingWorkspaceFile } from "./workspace-file-search.js";

type Replacement = { old_string: string; new_string: string };
export type MagnitudeEdit = {
  kind: "edit"; spanish: boolean; path: string; changes: Replacement[];
};

// The user, never file contents or the model, supplies every literal in the plan.
export function magnitudeEditRequest(text: string): MagnitudeEdit | { kind: "invalid-edit"; spanish: boolean } | undefined {
  const command = text.trim();
  const match = /^(?:en (.+?) (?:cambia|reemplaza)|in (.+?) replace) (.*)$/isu.exec(command);
  if (!match) {
    const trailing = /^(?:(?:cambia|reemplaza) (".*") en |replace (".*") in )(.+?)\.?$/isu.exec(command);
    if (!trailing) return;
    return magnitudeEditRequest(trailing[1] ? "En " + trailing[3] + " cambia " + trailing[1]
      : "In " + trailing[3] + " replace " + trailing[2]);
  }
  const spanish = Boolean(match[1]);
  const path = match[1] ?? match[2]!;
  if (!/[.\/\\]/.test(path)) return;
  const invalid = { kind: "invalid-edit", spanish } as const;
  if (!isNotePath(path) || text.length > 2500) return invalid;
  let rest = match[3]!.replace(/\.$/, "");
  const changes: Replacement[] = [];
  const pair = spanish
    ? /^"([^"\p{C}\p{Zl}\p{Zp}]{1,500})" por "([^"\p{C}\p{Zl}\p{Zp}]{1,500})"/iu
    : /^"([^"\p{C}\p{Zl}\p{Zp}]{1,500})" with "([^"\p{C}\p{Zl}\p{Zp}]{1,500})"/iu;
  const separator = spanish ? " y " : " and ";
  for (;;) {
    const m = pair.exec(rest);
    if (!m || changes.length === 5 || m[1] === m[2] || !m[1]!.trim() || !m[2]!.trim()) return invalid;
    changes.push({ old_string: m[1]!, new_string: m[2]! });
    rest = rest.slice(m[0].length);
    if (!rest) return { kind: "edit", spanish, path, changes };
    if (!rest.startsWith(separator)) return invalid;
    rest = rest.slice(separator.length);
  }
}

export function magnitudeEditArgs(edit: MagnitudeEdit) {
  return { path: edit.path, ...edit.changes[0]!,
    ...(edit.changes.length > 1 ? { additional_edits: edit.changes.slice(1) } : {}) };
}

// Resolve all offsets against the same snapshot. Never cascade a second
// replacement into text inserted by the first one, or save a partial plan.
export function planNoteEdit(text: string, changes: Replacement[]) {
  const spans = [];
  for (const { old_string, new_string } of changes) {
    const start = text.indexOf(old_string);
    if (start < 0) return { error: "missing_text" } as const;
    if (text.indexOf(old_string, start + 1) >= 0) return { error: "ambiguous" } as const;
    spans.push({ start, end: start + old_string.length, value: new_string });
  }
  let boundary = text.length;
  let output = text;
  for (const span of spans.sort((a, b) => b.start - a.start)) {
    if (span.end > boundary) return { error: "ambiguous" } as const;
    output = output.slice(0, span.start) + span.value + output.slice(span.end);
    boundary = span.start;
  }
  return output === text ? { error: "unchanged" } as const : { output };
}

/** One approved edit_file effect. The model never receives the rest of the file. */
export async function executeMagnitudeEdit(edit: MagnitudeEdit, sandbox: SandboxProvider, computer: ComputerRef,
  storedPath: string, context: AdapterContext, maxBytes: number, markDirty: () => void) {
  const { path, changes } = edit;
  if (!sandbox.replaceFile || computer.kind !== "desktop") return { path, error: "unavailable" };
  const read = () => sandbox.readFile(computer, storedPath, context, { maxBytes });
  let original: Uint8Array;
  try {
    original = await read();
  } catch (error) {
    if (isMissingWorkspaceFile(error)) return { path, error: "missing_file" };
    throw error;
  }
  if (original.length > maxBytes || original.includes(0)) return { path, error: "invalid_text" };
  let text: string;
  try {
    // Preserve the BOM as a character so unaffected bytes round-trip.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original);
  } catch {
    return { path, error: "invalid_text" };
  }
  const result = planNoteEdit(text, changes);
  if ("error" in result) return { path, error: result.error };
  const content = Buffer.from(result.output);
  if (content.length > maxBytes) return { path, error: "too_large" };
  const expectedSha256 = createHash("sha256").update(original).digest("hex");
  context.signal.throwIfAborted();
  markDirty();
  const status = await sandbox.replaceFile(computer, { path: storedPath, content, expectedSha256 }, context);
  if (status !== "replaced") return { path, error: status === "conflict" ? "conflict" : "unverified" };
  const verified = await read().then(bytes => content.equals(bytes), () => false);
  if (!verified) return { path, error: "unverified" };
  return { path, ok: true, verified: true, replacements: changes.length, bytes: content.length };
}

export function magnitudeEditReply(edit: MagnitudeEdit, result: unknown) {
  const { path, changes, spanish } = edit;
  if (!result || typeof result !== "object" || !("path" in result) || result.path !== path) return;
  if ("error" in result) {
    if (result.error === "conflict") return spanish
      ? "El archivo cambió durante la edición. No lo he sobrescrito." : "The file changed during editing. I left it unchanged.";
    if (result.error === "ambiguous") return spanish
      ? "Hay coincidencias repetidas o solapadas. No he guardado cambios." : "Matches repeat or overlap. No changes saved.";
    if (result.error === "missing_text") return spanish
      ? "No encontré todo el texto solicitado. No he guardado cambios." : "Some requested text was missing. No changes saved.";
    if (result.error === "missing_file") return spanish
      ? "No encontré el archivo solicitado." : "I couldn't find the requested file.";
    return;
  }
  if ("ok" in result && result.ok === true && "verified" in result && result.verified === true &&
      "replacements" in result && result.replacements === changes.length)
    return spanish ? "He editado y verificado " + path + "." : "I edited and verified " + path + ".";
}
