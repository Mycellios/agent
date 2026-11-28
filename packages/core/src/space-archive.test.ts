import type { SpaceArchive } from "@mycellios/contracts";
import { SPACE_ARCHIVE_NOT_EXPORTED } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { parseAgentDocument } from "./agent-import/document.js";
import { readSpaceArchive, spaceArchiveMicoDocument, spaceArchiveMicos } from "./space-archive.js";

function archive(overrides: Partial<SpaceArchive> = {}): SpaceArchive {
  return {
    format: "mycellios.space-archive",
    version: 1,
    exportedAt: "2026-11-28T10:00:00.000Z",
    space: { id: "space-1", name: "Work" },
    complete: true,
    omitted: {
      micos: 0,
      skills: 0,
      routines: 0,
      workflows: 0,
      memoryNotes: 0,
      conversations: 0,
      messages: 0,
      attachments: 0,
      attachmentBytes: 0,
      timedOut: false,
    },
    redactedCredentials: 0,
    notExported: [...SPACE_ARCHIVE_NOT_EXPORTED],
    micos: [
      {
        id: "bot-1",
        name: "Ada",
        title: "",
        description: "",
        instructions: "Be precise.\n\n# Memory\nThis heading must not open a section.",
        color: "#336699",
        archived: false,
        parentId: null,
        model: null,
        engine: "pi",
        taskConcurrency: 4,
        notifyOnFinish: true,
        autoSpeak: false,
        voiceId: null,
        selfUpdateInstructions: false,
        disabledBuiltinTools: [],
        teamChatRules: "",
        memoryScope: null,
        skills: [],
      },
      {
        id: "bot-2",
        name: "Old",
        title: "",
        description: "",
        instructions: "",
        color: "#000000",
        archived: true,
        parentId: null,
        model: null,
        engine: "pi",
        taskConcurrency: 4,
        notifyOnFinish: true,
        autoSpeak: false,
        voiceId: null,
        selfUpdateInstructions: false,
        disabledBuiltinTools: [],
        teamChatRules: "",
        memoryScope: null,
        skills: [],
      },
    ],
    skills: [
      {
        id: "skill-1",
        name: "triage",
        description: "Sort incoming issues",
        content:
          "---\nname: triage\ndescription: Sort incoming issues\n---\n1. Read.\n## Then\n2. Label.\n",
        revision: 1,
      },
    ],
    routines: [],
    workflows: [],
    memory: [
      {
        id: "note-1",
        micoId: "bot-1",
        conversationId: null,
        scope: "bot",
        path: "people.md",
        inclusion: "searchable",
        userControlled: false,
        content: "Alice likes tea.\n## Details\nGreen tea.",
        updatedAt: "2026-11-01T10:00:00.000Z",
      },
      {
        id: "note-2",
        micoId: "bot-2",
        conversationId: null,
        scope: "bot",
        path: "other.md",
        inclusion: "searchable",
        userControlled: false,
        content: "Not Ada's.",
        updatedAt: "2026-11-01T10:00:00.000Z",
      },
    ],
    groups: [],
    conversations: [],
    attachments: [],
    ...overrides,
  };
}

describe("readSpaceArchive", () => {
  it("tells archives, other JSON and damaged archives apart", () => {
    expect(readSpaceArchive(JSON.stringify(archive())).kind).toBe("archive");
    expect(readSpaceArchive('{"name":"something else"}').kind).toBe("not_archive");
    expect(readSpaceArchive("not json").kind).toBe("not_archive");
    expect(readSpaceArchive(JSON.stringify({ ...archive(), version: 2 })).kind).toBe("invalid");
    // Strict objects: an unknown field (say, a key someone added) is refused, not carried.
    const extra = archive();
    (extra.micos[0] as Record<string, unknown>).apiKey = "value";
    expect(readSpaceArchive(JSON.stringify(extra)).kind).toBe("invalid");
  });
});

describe("spaceArchiveMicoDocument", () => {
  it("brings one Mico through the agent document import", () => {
    const document = spaceArchiveMicoDocument(archive(), "bot-1");
    expect(document?.omitted).toBe(0);
    const parsed = parseAgentDocument(document!.text);
    expect(parsed.suggestedName).toBe("Ada");
    expect(parsed.instructions).toHaveLength(1);
    expect(parsed.instructions[0]!.content).toContain("Be precise.");
    expect(parsed.instructions[0]!.content).toContain("## Memory");
    expect(parsed.memory.map((item) => item.title)).toEqual(["people"]);
    expect(parsed.memory[0]!.content).toContain("Green tea.");
    expect(parsed.skills.map((item) => item.name)).toEqual(["triage"]);
    expect(parsed.skills[0]!.description).toBe("Sort incoming issues");
    expect(parsed.skills[0]!.content).toContain("2. Label.");
  });

  it("leaves out what does not fit in one import and says how much", () => {
    const document = spaceArchiveMicoDocument(archive(), "bot-1", 120);
    expect(document).not.toBeNull();
    expect(document!.text.length).toBeLessThanOrEqual(120);
    expect(document!.omitted).toBeGreaterThan(0);
  });

  it("returns nothing for an unknown Mico", () => {
    expect(spaceArchiveMicoDocument(archive(), "missing")).toBeNull();
  });

  it("lists archived Micos last", () => {
    expect(
      spaceArchiveMicos(archive({ micos: [...archive().micos].reverse() })).map((m) => m.id),
    ).toEqual(["bot-1", "bot-2"]);
  });
});
