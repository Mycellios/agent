import type { SpaceArchive, SpaceArchiveMico } from "@mycellios/contracts";
import {
  AGENT_IMPORT_MAX_FILE_LENGTH,
  isSpaceArchiveHeader,
  SpaceArchiveSchema,
} from "@mycellios/contracts";
import { parseSkillMd } from "./agent-skill.js";

/**
 * Reading a Space archive (specs/agent-space-export) on the importing side. Phase 1 brings one
 * Mico at a time through the existing agent import: its name, instructions, own memory notes
 * and the Space's skills become an agent document (the layout AGENT_IMPORT_PROMPT describes),
 * which the import previews and the person ticks as usual. Model choice, routines, workflows
 * and conversations stay in the archive until a whole-Space import exists.
 */

/** Large enough for a full archive with its bounded attachments. */
export const SPACE_ARCHIVE_MAX_FILE_BYTES = 96 * 1024 * 1024;

export type SpaceArchiveReadResult =
  | { kind: "archive"; archive: SpaceArchive }
  | { kind: "not_archive" }
  | { kind: "invalid" };

/** Tells a Space archive apart from other JSON, then checks it against the versioned schema. */
export function readSpaceArchive(text: string): SpaceArchiveReadResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "not_archive" };
  }
  if (!isSpaceArchiveHeader(value)) return { kind: "not_archive" };
  const parsed = SpaceArchiveSchema.safeParse(value);
  return parsed.success ? { kind: "archive", archive: parsed.data } : { kind: "invalid" };
}

/** Micos a person can bring over: archived ones last, children after their parent. */
export function spaceArchiveMicos(archive: SpaceArchive): SpaceArchiveMico[] {
  return [...archive.micos].sort((a, b) => Number(a.archived) - Number(b.archived));
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/**
 * Pushes `# ` (and, where asked, `## `) headings outside code fences one level below what the
 * agent document reads, so text inside a section can never open or split one.
 */
function demoteHeadings(text: string, level: 1 | 2): string {
  let fence: string | null = null;
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (marker) {
        if (fence === null) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        return line;
      }
      if (fence !== null) return line;
      const heading = /^(#{1,2})(\s+.*)$/.exec(line);
      if (!heading || heading[1]!.length > level) return line;
      return `${"#".repeat(level + 1)}${heading[2]}`;
    })
    .join("\n")
    .trim();
}

/** One line, so a name or heading stays a single heading. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The agent document for one Mico of the archive, within the import's single-file limit.
 * Memory notes, then skills, are left out from the end when it would not fit; `omitted`
 * counts them so the person is told.
 */
export function spaceArchiveMicoDocument(
  archive: SpaceArchive,
  micoId: string,
  maxLength: number = AGENT_IMPORT_MAX_FILE_LENGTH,
): { text: string; omitted: number } | null {
  const mico = archive.micos.find((item) => item.id === micoId);
  if (!mico) return null;
  const head = [
    "# Name",
    oneLine(mico.name),
    "",
    "# Instructions",
    demoteHeadings(mico.instructions, 1),
    "",
  ].join("\n");
  const notes = archive.memory
    .filter(
      (note) => note.micoId === mico.id && note.conversationId === null && note.content.trim(),
    )
    .map((note) => {
      const title = oneLine(note.path.replace(/\.md$/i, "")) || "note";
      return `## ${title}\n\n${demoteHeadings(note.content, 2)}\n`;
    });
  const skills = archive.skills.flatMap((skill) => {
    const parsed = parseSkillMd(skill.content);
    const body = "error" in parsed ? skill.content : parsed.body;
    const description = oneLine(skill.description) || oneLine(skill.name);
    if (!body.trim()) return [];
    return [`## ${oneLine(skill.name)}\n${description}\n\n${demoteHeadings(body, 2)}\n`];
  });
  let length = head.length + "# Memory\n\n# Skills\n".length;
  let omitted = 0;
  const keep = (items: string[]) =>
    items.filter((item) => {
      if (length + item.length + 1 > maxLength) {
        omitted += 1;
        return false;
      }
      length += item.length + 1;
      return true;
    });
  if (length > maxLength) return null;
  const keptNotes = keep(notes);
  const keptSkills = keep(skills);
  const text = [head, "# Memory", ...keptNotes, "", "# Skills", ...keptSkills].join("\n");
  return { text: `${text.trimEnd()}\n`, omitted };
}
