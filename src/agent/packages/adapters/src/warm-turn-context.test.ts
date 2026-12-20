import { describe, expect, it, vi } from "vitest";
import {
  boundedLateInput,
  recallDeadlineMsFromEnv,
  ttlMemo,
  WarmTurnContext,
  warmTurnContextOptionsFromEnv,
} from "./warm-turn-context.js";

interface Row {
  id: string;
  threadId: string;
  seq: number;
  role: string;
  botId: string | null;
  runId: string | null;
  blocks: Array<{ kind: string; text?: string }>;
  createdAt: Date;
  replyToMessageId: string | null;
  replyQuote: string | null;
  clientNonce: string | null;
  version: number;
}

/** A thread store with PostgreSQL-like row versions: every write bumps the row's version. */
function store(threadId = "thread-1", count = 5) {
  const rows: Row[] = Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    threadId,
    seq: index,
    role: index % 2 ? "bot" : "user",
    botId: null,
    runId: null,
    blocks: [{ kind: "text", text: `message ${index}` }],
    createdAt: new Date(2026, 10, 28, 12, index),
    replyToMessageId: null,
    replyQuote: null,
    clientNonce: null,
    version: 1,
  }));
  const contentReads: string[][] = [];
  const shape = (row: Row) => {
    const { version: _version, ...rest } = row;
    const target = row.replyToMessageId ? rows.find((candidate) => candidate.id === row.replyToMessageId) : undefined;
    return {
      ...structuredClone(rest),
      replyTo: target ? { id: target.id, threadId: target.threadId, role: target.role, botId: target.botId, blocks: structuredClone(target.blocks) } : null,
    };
  };
  const findMany = vi.fn(async (args: {
    where: { threadId?: string; seq?: { gte: number }; id?: { in: string[] } };
    take?: number;
    select: Record<string, unknown>;
  }) => {
    if (args.where.id?.in) {
      const ids = args.where.id.in;
      contentReads.push([...ids]);
      return rows.filter((row) => ids.includes(row.id) && row.threadId === args.where.threadId).map(shape);
    }
    const window = rows
      .filter((row) => row.threadId === args.where.threadId && row.seq >= (args.where.seq?.gte ?? 0))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, args.take ?? 200);
    if (!("blocks" in args.select)) return window.map((row) => ({ id: row.id, replyToMessageId: row.replyToMessageId }));
    contentReads.push(window.map((row) => row.id));
    return window.map(shape);
  });
  const queryRaw = vi.fn(async (_strings: TemplateStringsArray, ids: string[]) =>
    rows.filter((row) => ids.includes(row.id)).map((row) => ({ id: row.id, version: String(row.version) })));
  const prisma = { message: { findMany }, $queryRaw: queryRaw } as never;
  return {
    rows,
    prisma,
    findMany,
    queryRaw,
    contentReads,
    add(text: string) {
      const seq = rows.length ? Math.max(...rows.map((row) => row.seq)) + 1 : 0;
      const row: Row = { ...rows[0]!, id: `m${seq}`, seq, blocks: [{ kind: "text", text }], version: 1 };
      rows.push(row);
      return row;
    },
    edit(id: string, text: string) {
      const row = rows.find((candidate) => candidate.id === id)!;
      row.blocks = [{ kind: "text", text }];
      row.version += 1;
    },
    remove(id: string) {
      rows.splice(rows.findIndex((row) => row.id === id), 1);
    },
  };
}

const input = (overrides: Partial<{ userId: string; spaceId: string; contextStartSeq: number; generation: number }> = {}) => ({
  run: { id: "run-1", threadId: "thread-1", spaceId: overrides.spaceId ?? "space-1", userId: overrides.userId ?? "user-1" },
  limit: 200,
  contextStartSeq: overrides.contextStartSeq ?? 0,
  historyCompactionGeneration: overrides.generation ?? 0,
});

const texts = (rows: Array<{ blocks: unknown }>) => rows.map((row) => (row.blocks as Array<{ text?: string }>)[0]?.text);

describe("warm turn context", () => {
  it("reads only new rows on the next turn and returns the same window as a full read", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    const first = await warm.loadHistory(db.prisma, input());
    expect(first).toMatchObject({ state: "cold", reused: 0, read: 5 });
    db.add("new question");
    const second = await warm.loadHistory(db.prisma, input());
    expect(second).toMatchObject({ state: "warm", reused: 5, read: 1 });
    expect(db.contentReads.at(-1)).toEqual(["m5"]);
    expect(second.rows.map((row) => row.id)).toEqual(["m5", "m4", "m3", "m2", "m1", "m0"]);
    expect(texts(second.rows)[0]).toBe("new question");
  });

  it("reads an edited row again", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    await warm.loadHistory(db.prisma, input());
    db.edit("m2", "edited");
    const next = await warm.loadHistory(db.prisma, input());
    expect(db.contentReads.at(-1)).toEqual(["m2"]);
    expect(texts(next.rows)).toContain("edited");
    expect(texts(next.rows)).not.toContain("message 2");
  });

  it("drops a deleted row", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    await warm.loadHistory(db.prisma, input());
    db.remove("m3");
    const next = await warm.loadHistory(db.prisma, input());
    expect(next.rows.map((row) => row.id)).toEqual(["m4", "m2", "m1", "m0"]);
    expect(next.read).toBe(0);
  });

  it("reads a reply again when the message it quotes changes", async () => {
    const db = store();
    db.rows[4]!.replyToMessageId = "m1";
    const warm = new WarmTurnContext();
    await warm.loadHistory(db.prisma, input());
    db.edit("m1", "quoted, edited");
    const next = await warm.loadHistory(db.prisma, input());
    expect(db.contentReads.at(-1)?.sort()).toEqual(["m1", "m4"]);
    const reply = next.rows.find((row) => row.id === "m4")!;
    expect((reply.replyTo!.blocks as Array<{ text?: string }>)[0]!.text).toBe("quoted, edited");
  });

  it("starts over after a reset or compaction", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    await warm.loadHistory(db.prisma, input());
    expect(await warm.loadHistory(db.prisma, input({ generation: 1 }))).toMatchObject({ state: "cold", reused: 0, read: 5 });
    const reset = await warm.loadHistory(db.prisma, input({ generation: 1, contextStartSeq: 3 }));
    expect(reset).toMatchObject({ state: "cold", reused: 0, read: 2 });
    expect(reset.rows.map((row) => row.id)).toEqual(["m4", "m3"]);
  });

  it("never shares rows across users or Spaces", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    await warm.loadHistory(db.prisma, input());
    expect(await warm.loadHistory(db.prisma, input({ userId: "user-2" }))).toMatchObject({ state: "cold", reused: 0 });
    expect(await warm.loadHistory(db.prisma, input({ spaceId: "space-2" }))).toMatchObject({ state: "cold", reused: 0 });
  });

  it("hands out copies, so a caller's change never reaches the next turn", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    const first = await warm.loadHistory(db.prisma, input());
    (first.rows[0]!.blocks as Array<{ text?: string }>)[0]!.text = "changed by the caller";
    const next = await warm.loadHistory(db.prisma, input());
    expect(texts(next.rows)[0]).toBe("message 4");
  });

  it("forgets a conversation after its idle time", async () => {
    let now = 0;
    const db = store();
    const warm = new WarmTurnContext({ idleMs: 1_000, now: () => now });
    await warm.loadHistory(db.prisma, input());
    now = 2_000;
    expect(await warm.loadHistory(db.prisma, input())).toMatchObject({ state: "cold", reused: 0 });
  });

  it("keeps within its bounds", async () => {
    const warm = new WarmTurnContext({ maxThreads: 2 });
    for (const thread of ["a", "b", "c"]) {
      const db = store(thread, 2);
      await warm.loadHistory(db.prisma, { ...input(), run: { ...input().run, threadId: thread } });
    }
    expect(warm.size().threads).toBe(2);
    const tiny = new WarmTurnContext({ maxBytes: 10 });
    const db = store();
    await tiny.loadHistory(db.prisma, input());
    expect(tiny.size()).toMatchObject({ threads: 0, bytes: 0 });
  });

  it("reads everything as before when disabled or without row versions", async () => {
    const db = store();
    const off = new WarmTurnContext({ enabled: false });
    expect(await off.loadHistory(db.prisma, input())).toMatchObject({ state: "off", read: 5 });
    const plain = store();
    const prisma = { message: { findMany: plain.findMany } } as never;
    const result = await new WarmTurnContext().loadHistory(prisma, input());
    expect(result).toMatchObject({ state: "off", read: 5 });
    expect(plain.findMany).toHaveBeenCalledTimes(1);
  });

  it("falls back to a full read and keeps nothing when a check fails", async () => {
    const db = store();
    const warm = new WarmTurnContext();
    db.queryRaw.mockRejectedValueOnce(new Error("lost connection"));
    const result = await warm.loadHistory(db.prisma, input());
    expect(result).toMatchObject({ state: "off", read: 5 });
    expect(warm.size().threads).toBe(0);
  });

  it("prewarms recently active conversations", async () => {
    const db = store();
    const prisma = {
      ...(db.prisma as object),
      run: { findMany: vi.fn(async () => [{ threadId: "thread-1", spaceId: "space-1", userId: "user-1" }]) },
      thread: { findMany: vi.fn(async () => [{ id: "thread-1", contextStartSeq: 0, historyCompactionGeneration: 0 }]) },
    } as never;
    const warm = new WarmTurnContext();
    expect(await warm.prewarm(prisma, { minutes: 30, pauseMs: 0 })).toBe(1);
    db.add("after restart");
    expect(await warm.loadHistory(db.prisma, input())).toMatchObject({ state: "warm", reused: 5, read: 1 });
  });

  it("reads its switches from the environment", () => {
    expect(warmTurnContextOptionsFromEnv({}).enabled).toBe(true);
    expect(warmTurnContextOptionsFromEnv({ MYCELLIOS_WARM_TURN_CONTEXT: "off" }).enabled).toBe(false);
    expect(recallDeadlineMsFromEnv({})).toBe(300);
    expect(recallDeadlineMsFromEnv({ MYCELLIOS_RECALL_DEADLINE_MS: "800" })).toBe(800);
    expect(recallDeadlineMsFromEnv({ MYCELLIOS_RECALL_DEADLINE_MS: "off" })).toBeUndefined();
  });
});

describe("bounded late inputs", () => {
  it("takes a value that is ready in time", async () => {
    const input = boundedLateInput(Promise.resolve("recalled"));
    expect(await input.take(300)).toEqual({ value: "recalled", late: false });
  });

  it("reports a value that misses the deadline as late without waiting longer", async () => {
    const started = performance.now();
    const input = boundedLateInput(new Promise<string>((resolve) => setTimeout(() => resolve("late"), 500)), started);
    const taken = await input.take(30);
    expect(taken).toEqual({ value: undefined, late: true });
    expect(performance.now() - started).toBeLessThan(400);
  });

  it("does not wait at all once the deadline has passed", async () => {
    const input = boundedLateInput(new Promise<string>(() => undefined), performance.now() - 1_000);
    expect(await input.take(300)).toEqual({ value: undefined, late: true });
  });

  it("throws a failure that arrived in time and ignores one that arrives late", async () => {
    await expect(boundedLateInput(Promise.reject(new Error("recall failed"))).take(300)).rejects.toThrow("recall failed");
    const late = boundedLateInput(new Promise((_, reject) => setTimeout(() => reject(new Error("late failure")), 50)));
    expect(await late.take(5)).toEqual({ value: undefined, late: true });
    await new Promise((resolve) => setTimeout(resolve, 80));
  });

  it("waits as before without a deadline", async () => {
    const input = boundedLateInput(new Promise<string>((resolve) => setTimeout(() => resolve("slow"), 20)));
    expect(await input.take(undefined)).toEqual({ value: "slow", late: false });
  });
});

describe("short-lived memos", () => {
  it("shares one read within its lifetime and never keeps a failure", async () => {
    let now = 0;
    const read = vi.fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("database"))
      .mockResolvedValue(true);
    const memo = ttlMemo(1_000, read, () => now);
    await expect(memo()).rejects.toThrow("database");
    expect(await memo()).toBe(true);
    expect(await memo()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    now = 1_500;
    await memo();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

interface Note {
  id: string;
  spaceId: string;
  userId: string;
  scope: string;
  botId: string | null;
  path: string;
  content: string;
  inclusion: string;
  revision: number;
  updatedAt: Date;
  version: number;
}

type NoteWhere = { spaceId?: string; userId?: string; botId?: string; id?: { in: string[] }; AND?: NoteWhere[] };

/** Memory notes with PostgreSQL-like row versions: every write bumps the row's version. */
function noteStore() {
  const notes: Note[] = [
    { id: "n1", spaceId: "space-1", userId: "user-1", scope: "bot", botId: "bot-1", path: "essential.md", content: "Always answer in Spanish", inclusion: "essential", revision: 1, updatedAt: new Date(2026, 10, 28, 10), version: 1 },
    { id: "n2", spaceId: "space-1", userId: "user-1", scope: "bot", botId: "bot-1", path: "project.md", content: "The project ships Friday", inclusion: "searchable", revision: 1, updatedAt: new Date(2026, 10, 28, 9), version: 1 },
  ];
  const contentReads: string[][] = [];
  const matches = (note: Note, where: NoteWhere): boolean =>
    (where.spaceId === undefined || note.spaceId === where.spaceId) &&
    (where.userId === undefined || note.userId === where.userId) &&
    (where.botId === undefined || note.botId === where.botId) &&
    (where.id === undefined || where.id.in.includes(note.id)) &&
    (where.AND ?? []).every((part) => matches(note, part));
  const shape = ({ version: _version, ...note }: Note) => structuredClone(note);
  const findMany = vi.fn(async (args: { where: NoteWhere; select?: { id: true } }) => {
    const found = notes.filter((note) => matches(note, args.where)).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    if (args.select) return found.map((note) => ({ id: note.id }));
    contentReads.push(found.map((note) => note.id));
    return found.map(shape);
  });
  const queryRaw = vi.fn(async (_strings: TemplateStringsArray, ids: string[]) =>
    notes.filter((note) => ids.includes(note.id)).map((note) => ({ id: note.id, version: String(note.version) })));
  return {
    notes,
    contentReads,
    findMany,
    prisma: { memoryDocument: { findMany }, $queryRaw: queryRaw } as never,
    edit(id: string, change: Partial<Note>) {
      const note = notes.find((candidate) => candidate.id === id)!;
      Object.assign(note, change, { version: note.version + 1 });
    },
  };
}

const noteQuery = (overrides: Partial<{ spaceId: string; userId: string }> = {}) => {
  const spaceId = overrides.spaceId ?? "space-1";
  const userId = overrides.userId ?? "user-1";
  return {
    where: { spaceId, userId, botId: "bot-1" },
    orderBy: [{ updatedAt: "desc" as const }, { path: "asc" as const }],
    spaceId,
    userId,
  };
};

describe("warm memory notes", () => {
  it("opens only new or changed notes and returns what a plain read returns", async () => {
    const db = noteStore();
    const warm = new WarmTurnContext();
    const first = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(first.map((note) => note.id)).toEqual(["n1", "n2"]);
    expect(db.contentReads).toEqual([["n1", "n2"]]);
    const second = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(second).toEqual(first);
    expect(db.contentReads).toHaveLength(1);
    db.edit("n2", { content: "The project ships Monday", revision: 2 });
    const edited = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(db.contentReads.at(-1)).toEqual(["n2"]);
    expect(edited.find((note) => note.id === "n2")).toMatchObject({ content: "The project ships Monday", revision: 2 });
    // Marking a note essential (or not) is a row update like any other.
    db.edit("n2", { inclusion: "essential" });
    const promoted = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(promoted.find((note) => note.id === "n2")?.inclusion).toBe("essential");
  });

  it("drops a deleted note and never shares notes across Spaces or users", async () => {
    const db = noteStore();
    const warm = new WarmTurnContext();
    await warm.loadMemoryDocuments(db.prisma, noteQuery());
    db.notes.splice(1, 1);
    expect((await warm.loadMemoryDocuments(db.prisma, noteQuery())).map((note) => note.id)).toEqual(["n1"]);
    expect(await warm.loadMemoryDocuments(db.prisma, noteQuery({ userId: "user-2" }))).toEqual([]);
    expect(await warm.loadMemoryDocuments(db.prisma, noteQuery({ spaceId: "space-2" }))).toEqual([]);
  });

  it("hands out copies and forgets notes after the idle time", async () => {
    const db = noteStore();
    let now = 0;
    const warm = new WarmTurnContext({ idleMs: 1_000, now: () => now });
    const first = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    first[0]!.content = "changed by a caller";
    const second = await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(second[0]!.content).toBe("Always answer in Spanish");
    now = 5_000;
    await warm.loadMemoryDocuments(db.prisma, noteQuery());
    expect(db.contentReads).toHaveLength(2);
  });

  it("reads as before when disabled or when the version check fails", async () => {
    const db = noteStore();
    const off = new WarmTurnContext({ enabled: false });
    await off.loadMemoryDocuments(db.prisma, noteQuery());
    await off.loadMemoryDocuments(db.prisma, noteQuery());
    expect(db.contentReads).toHaveLength(2);
    const failing = { memoryDocument: { findMany: db.findMany }, $queryRaw: vi.fn(async () => { throw new Error("down"); }) } as never;
    const warm = new WarmTurnContext();
    expect((await warm.loadMemoryDocuments(failing, noteQuery())).map((note) => note.id)).toEqual(["n1", "n2"]);
    expect(warm.size().notes).toBe(0);
  });
});

describe("turn shape", () => {
  const scope = { spaceId: "space-1", userId: "user-1", threadId: "thread-1" };
  it("reports whether tools and stable instructions match the conversation's previous turn", () => {
    const warm = new WarmTurnContext();
    const shell = ["shell", "Run a command", {}];
    expect(warm.compareTurnShape(scope, { tools: [shell], instructions: "Be brief." })).toEqual({ tools: "cold", instructions: "cold" });
    expect(warm.compareTurnShape(scope, { tools: [shell], instructions: "Be brief." })).toEqual({ tools: "same", instructions: "same" });
    expect(warm.compareTurnShape(scope, { tools: [shell, ["web_search", "Search", {}]], instructions: "Be brief." }))
      .toEqual({ tools: "changed", instructions: "same" });
    expect(warm.compareTurnShape(scope, { tools: [shell], instructions: "Be detailed." }).instructions).toBe("changed");
    expect(warm.compareTurnShape({ ...scope, userId: "user-2" }, { tools: [], instructions: "" })).toEqual({ tools: "cold", instructions: "cold" });
    warm.forget(scope);
    expect(warm.compareTurnShape(scope, { tools: [], instructions: "" }).tools).toBe("cold");
    expect(new WarmTurnContext({ enabled: false }).compareTurnShape(scope, { tools: [], instructions: "" }))
      .toEqual({ tools: "off", instructions: "off" });
  });
});

describe("incremental Muse context", () => {
  const scope = { spaceId: "a", userId: "b", threadId: "c", botId: "d", start: 0, generation: 0 };

  it("keeps an unchanged prefix, appends edits once and never resurrects removed blocks", () => {
    const warm = new WarmTurnContext();
    const render = (...blocks: string[]) => warm.incrementalBlocks(scope, "recall", blocks);
    expect(render("old", "keep", "gone")).toEqual(["old", "keep", "gone"]);
    expect(render("new", "keep", "new")).toEqual(["keep", "new"]);
    expect(render("new", "keep")).toEqual(["keep", "new"]);
    expect(render()).toEqual([]);
    expect(render("new", "keep")).toEqual(["new", "keep"]);
    warm.forget(scope);
    expect(render("keep", "new")).toEqual(["keep", "new"]);
  });

  it("starts fresh on scope, section, boundary, expiry and eviction changes", () => {
    for (const change of [{ spaceId: "x" }, { userId: "x" }, { threadId: "x" }, { botId: "x" },
      { start: 1 }, { generation: 1 }]) {
      const warm = new WarmTurnContext();
      warm.incrementalBlocks(scope, "instructions", ["a", "b"]);
      expect(warm.incrementalBlocks(scope, "recall", ["b", "a"])).toEqual(["b", "a"]);
      expect(warm.incrementalBlocks({ ...scope, ...change }, "instructions", ["b", "a"])).toEqual(["b", "a"]);
    }
    let now = 0;
    const warm = new WarmTurnContext({ now: () => now, idleMs: 100, maxThreads: 1 });
    warm.incrementalBlocks(scope, "recall", ["a", "b"]);
    now = 100;
    expect(warm.incrementalBlocks(scope, "recall", ["b", "a"])).toEqual(["b", "a"]);
    warm.incrementalBlocks({ ...scope, threadId: "x" }, "recall", ["b", "a"]);
    expect(warm.incrementalBlocks(scope, "recall", ["a", "b"])).toEqual(["a", "b"]);
  });
});
