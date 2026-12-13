import { describe, expect, it } from "vitest";
import {
  importedBlocks,
  numberedCandidate,
  placeMemoryNote,
  planSkills,
  portableMessage,
  transferFileName,
  transferSpawnKey,
} from "./portable.js";

const at = new Date("2026-11-01T12:00:00.000Z");
const rename = (content: string, name: string) => content.replace(/^name: .*$/m, `name: ${name}`);

describe("portable messages", () => {
  it("keeps text and names attachments, dropping server-bound blocks", () => {
    const message = portableMessage({
      id: "m1",
      role: "bot",
      replyToMessageId: "m0",
      createdAt: at,
      blocks: [
        { kind: "text", text: "Here is the report." },
        {
          kind: "file",
          artifactId: "art-1",
          mimeType: "application/pdf",
          name: "report.pdf",
          size: 10,
        },
        { kind: "card", lines: [{ k: "Status", v: "done" }] },
      ],
    });
    expect(message).toEqual({
      ref: "m1",
      role: "bot",
      text: "Here is the report.",
      attachments: [{ name: "report.pdf", mimeType: "application/pdf" }],
      replyToRef: "m0",
      createdAt: at.toISOString(),
    });
    const blocks = importedBlocks(message!);
    expect(blocks[0]).toEqual({ kind: "text", text: "Here is the report." });
    expect(JSON.stringify(blocks)).not.toContain("art-1");
    expect(blocks[1]).toMatchObject({ kind: "text" });
  });

  it("skips system rows, unreadable blocks and messages with nothing portable", () => {
    expect(
      portableMessage({
        id: "s",
        role: "system",
        blocks: [{ kind: "text", text: "x" }],
        replyToMessageId: null,
        createdAt: at,
      }),
    ).toBeNull();
    expect(
      portableMessage({
        id: "b",
        role: "bot",
        blocks: { nope: true },
        replyToMessageId: null,
        createdAt: at,
      }),
    ).toBeNull();
    expect(
      portableMessage({
        id: "c",
        role: "bot",
        blocks: [{ kind: "context_reset" }],
        replyToMessageId: null,
        createdAt: at,
      }),
    ).toBeNull();
  });
});

describe("idempotency keys", () => {
  it("are stable per file and Mico and differ across them", () => {
    const a = transferSpawnKey("11111111-1111-4111-8111-111111111111", "bot-1");
    expect(a).toBe(transferSpawnKey("11111111-1111-4111-8111-111111111111", "bot-1"));
    expect(a).not.toBe(transferSpawnKey("11111111-1111-4111-8111-111111111111", "bot-2"));
    expect(a).not.toBe(transferSpawnKey("22222222-2222-4222-8222-222222222222", "bot-1"));
    expect(a).toMatch(/^transfer:[a-f0-9]{40}$/);
  });
});

describe("skill plans", () => {
  const incoming = [
    { ref: "s1", name: "garden", description: "d", content: "---\nname: garden\n---\nA" },
    { ref: "s2", name: "Notes", description: "d", content: "---\nname: Notes\n---\nB" },
    { ref: "s3", name: "fresh", description: "d", content: "---\nname: fresh\n---\nC" },
  ];

  it("reuses identical skills, renames clashes and creates the rest", () => {
    const plans = planSkills(
      incoming,
      [
        { id: "x1", name: "Garden", content: "---\nname: garden\n---\nA" },
        { id: "x2", name: "notes", content: "something else" },
      ],
      rename,
    );
    expect(plans).toEqual([
      { ref: "s1", action: "reuse", skillId: "x1", name: "Garden" },
      { ref: "s2", action: "create", name: "Notes-2", renamedFrom: "Notes" },
      { ref: "s3", action: "create", name: "fresh" },
    ]);
  });

  it("reuses the renamed copy a previous import made", () => {
    const plans = planSkills(
      [incoming[1]!],
      [
        { id: "x2", name: "notes", content: "something else" },
        { id: "x3", name: "Notes-2", content: rename(incoming[1]!.content, "Notes-2") },
      ],
      rename,
    );
    expect(plans).toEqual([{ ref: "s2", action: "reuse", skillId: "x3", name: "Notes-2" }]);
  });

  it("never plans one name twice", () => {
    const twins = [
      { ref: "a", name: "same", description: "d", content: "---\nname: same\n---\n1" },
      { ref: "b", name: "same", description: "d", content: "---\nname: same\n---\n2" },
    ];
    const names = planSkills(twins, [], rename).map((plan) => plan.name);
    expect(names).toEqual(["same", "same-2"]);
  });
});

describe("memory placement", () => {
  it("keeps a note already present and numbers clashing ones before the extension", () => {
    const used = new Map([
      ["notes.md", { content: "old" }],
      ["notes-2.md", { content: "new" }],
    ]);
    expect(placeMemoryNote("notes.md", "old", used)).toEqual({ kind: "same", path: "notes.md" });
    expect(placeMemoryNote("notes.md", "new", used)).toEqual({ kind: "same", path: "notes-2.md" });
    expect(placeMemoryNote("notes.md", "other", used)).toEqual({
      kind: "create",
      path: "notes-3.md",
    });
    expect(placeMemoryNote("free.md", "x", used)).toEqual({ kind: "create", path: "free.md" });
  });

  it("numbers within the length limit", () => {
    expect(numberedCandidate("a".repeat(80), 2, 80)).toHaveLength(80);
    expect(numberedCandidate("x.md", 3, 512, ".md")).toBe("x-3.md");
  });
});

describe("file names", () => {
  it("are portable and dated", () => {
    expect(transferFileName("mico", "Mi Asistente ñ!", at)).toBe(
      "mi-asistente-n-2026-11-01.mycellios-transfer",
    );
    expect(transferFileName("space", "***", at)).toBe("space-2026-11-01.mycellios-transfer");
  });
});
