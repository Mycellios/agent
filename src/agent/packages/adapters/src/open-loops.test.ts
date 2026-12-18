import { OPEN_LOOPS_DEFAULT_HOUR } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { collectOpenLoopThreads, openLoopsStatus, openLoopsWork } from "./open-loops.js";

/** A client whose every model and raw query is counted; none is expected in some tests. */
function countingPrisma(answers: { threads?: unknown[]; messages?: unknown[]; blocks?: Array<{ id: string; blocks: unknown }> } = {}) {
  const reads: string[] = [];
  const raw = vi.fn(async (strings: TemplateStringsArray) => {
    const sql = strings.join("?");
    reads.push(sql.includes("FROM threads t") ? "threads" : "messages");
    return sql.includes("FROM threads t") ? answers.threads ?? [] : answers.messages ?? [];
  });
  const model = (name: string) => new Proxy({}, {
    get: (_target, method) => vi.fn(async (query?: { where?: { id?: { in?: string[] } } }) => {
      reads.push(`${name}.${String(method)}`);
      if (name === "message" && method === "findMany") {
        const ids = query?.where?.id?.in ?? [];
        return (answers.blocks ?? []).filter((row) => ids.includes(row.id));
      }
      return null;
    }),
  });
  const prisma = new Proxy({ $queryRaw: raw } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : model(String(key))),
  });
  return { prisma: prisma as never, reads };
}

const scope = { spaceId: "space-1", userId: "user-1", botId: "bot-1" };

describe("open loops status with the switch off", () => {
  it("reads nothing at all: the settings answer without a single query", async () => {
    const { prisma, reads } = countingPrisma();
    const state = await openLoopsStatus(prisma, scope, { MYCELLIOS_OPEN_LOOPS: "false" });
    expect(reads).toEqual([]);
    expect(state).toEqual({
      available: false, enabled: false, hour: OPEN_LOOPS_DEFAULT_HOUR, timezone: null, pausedReason: null,
      routineId: null, nextRunAt: null, lastCheckAt: null, unreadable: false,
    });
  });
});

describe("the pre-filter with the switch off", () => {
  it("reads nothing and finds nothing to run", async () => {
    const { prisma, reads } = countingPrisma({ threads: [{ id: "t1", threadBotId: "bot-1", last: new Date() }] });
    const work = await openLoopsWork(prisma, scope, new Date("2026-12-16T19:15:00.000Z"), { MYCELLIOS_OPEN_LOOPS: "0" });
    expect(reads).toEqual([]);
    expect(work).toEqual({ threads: [], items: [], topics: [], gate: { run: false, reason: "nothing" } });
  });
});

describe("the pre-filter's reading of message blocks", () => {
  const now = new Date("2026-12-16T19:15:00.000Z");
  const ago = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const chat = (first: unknown) => countingPrisma({
    threads: [{ id: "t", threadBotId: "bot-1", last: ago }],
    messages: [
      { id: "q", threadId: "t", createdAt: ago, seq: 1, speaker: "mico" },
      { id: "r", threadId: "t", createdAt: ago, seq: 2, speaker: "person" },
      { id: "q2", threadId: "t", createdAt: ago, seq: 3, speaker: "mico" },
    ],
    blocks: [
      { id: "q", blocks: [{ kind: "text", text: "Shall I send the invoice?" }] },
      { id: "r", blocks: [first] },
      { id: "q2", blocks: [{ kind: "text", text: "Shall I book the venue?" }] },
    ],
  });

  it.each([
    ["a file block without its fields", { kind: "file" }],
    ["a block of an unknown kind", { kind: "unknown" }],
    ["an image block without its fields", { kind: "image" }],
    ["a text block without text", { kind: "text" }],
    ["a file block with a wrong field type", { kind: "file", name: 12, mimeType: "application/pdf", size: 1, artifactId: "a" }],
  ])("leaves out the whole chat with %s (fail closed)", async (_label, block) => {
    const { prisma } = chat(block);
    expect(await collectOpenLoopThreads(prisma, scope, now)).toEqual([]);
  });

  it("still reads a chat whose reply is a valid file", async () => {
    const { prisma } = chat({ kind: "file", name: "invoice.pdf", mimeType: "application/pdf", size: 1200, artifactId: "artifact-1" });
    const found = await collectOpenLoopThreads(prisma, scope, now);
    expect(found).toHaveLength(1);
    expect(found[0]!.messages.map((message) => message.text)).toEqual(["Shall I send the invoice?", "(sent a file)", "Shall I book the venue?"]);
  });
});

describe("the pre-filter's question test, through the collector", () => {
  const now = new Date("2026-12-16T19:15:00.000Z");
  const ago = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const lastMessage = (text: string) => countingPrisma({
    threads: [{ id: "t", threadBotId: "bot-1", last: ago }],
    messages: [{ id: "q", threadId: "t", createdAt: ago, seq: 1, speaker: "mico" }],
    blocks: [{ id: "q", blocks: [{ kind: "text", text }] }],
  });

  it.each([
    ["an indented code line", "    print('continue?')"],
    ["a whole Markdown link", "[Details?](https://example.org)"],
  ])("starts no paid check for %s", async (_label, text) => {
    const { prisma } = lastMessage(text);
    expect(await collectOpenLoopThreads(prisma, scope, now)).toEqual([]);
  });

  it("still finds a real question", async () => {
    const { prisma } = lastMessage("Shall I book the venue?");
    expect(await collectOpenLoopThreads(prisma, scope, now)).toHaveLength(1);
  });
});
