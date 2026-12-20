import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { LEGACY_HISTORY_WINDOW_SIZE } from "./history-compaction.js";
import { loadRunHistoryMessages, RUN_HISTORY_SELECT, runHistoryWhere } from "@mycellios/db";
import { enrichLogContext, getLogContext, getLogger } from "@mycellios/logging";

/**
 * Warm turn context (specs/warm-turn-context/spec.md): the worker keeps each recently active
 * conversation's decrypted history rows in memory so the next turn reads and decrypts only the
 * rows that are new or changed. The database stays the authority on every turn:
 *
 * - which rows belong to the window is read again with the same filter as a full read
 *   (ids only, no content);
 * - each row's version is its PostgreSQL row version (`xmin`), read before any content, for
 *   the row and for the message it replies to; any update, edit, re-encryption or delete
 *   gives a different version or no row, and that row is read again;
 * - a reset (`contextStartSeq`) or compaction generation change drops the thread's rows.
 *
 * Rows are keyed by Space, user and thread, never shared across them. A failed check falls
 * back to the ordinary full read, and nothing from a failed read is kept.
 */

export type RunHistoryRow = Awaited<ReturnType<typeof loadRunHistoryMessages>>[number];
export type MemoryDocumentRow = Awaited<ReturnType<PrismaClient["memoryDocument"]["findMany"]>>[number];

/** One memory read: the rows `findMany({ where, orderBy })` returns for this Space and user. */
export interface MemoryDocumentQuery {
  where: Prisma.MemoryDocumentWhereInput;
  orderBy: Prisma.MemoryDocumentOrderByWithRelationInput[];
  spaceId: string;
  userId: string;
}

/** How a turn's built tool list and stable instructions compare with the conversation's last turn. */
export type TurnShapeState = "off" | "cold" | "same" | "changed";

export interface WarmTurnContextOptions {
  enabled?: boolean;
  /** A conversation untouched for this long is forgotten (default 30 minutes). */
  idleMs?: number;
  /** At most this many conversations are kept (least recently used leave first). */
  maxThreads?: number;
  /** Bound on the kept rows' content, estimated from their JSON size (default 32 MiB). */
  maxBytes?: number;
  now?: () => number;
}

export interface WarmHistoryResult {
  rows: RunHistoryRow[];
  /** "off" (disabled or unsupported), "cold" (nothing kept), "warm" (some rows reused). */
  state: "off" | "cold" | "warm";
  reused: number;
  read: number;
}

interface KeptRow {
  version: string;
  row: RunHistoryRow;
  bytes: number;
}

interface ThreadEntry {
  rows: Map<string, KeptRow>;
  contextStartSeq: number;
  generation: number;
  usedAt: number;
  bytes: number;
}

export const WARM_TURN_CONTEXT_IDLE_MS = 30 * 60_000;
const DEFAULT_MAX_THREADS = 128;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value?.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** `MYCELLIOS_WARM_TURN_CONTEXT=off` turns it off; the limits have their own variables. */
export function warmTurnContextOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): WarmTurnContextOptions {
  const flag = env.MYCELLIOS_WARM_TURN_CONTEXT?.trim().toLowerCase();
  return {
    enabled: !(flag === "off" || flag === "0" || flag === "false"),
    idleMs: positiveInteger(env.MYCELLIOS_WARM_TURN_CONTEXT_IDLE_MS, WARM_TURN_CONTEXT_IDLE_MS),
    maxThreads: positiveInteger(env.MYCELLIOS_WARM_TURN_CONTEXT_MAX_THREADS, DEFAULT_MAX_THREADS),
    maxBytes: positiveInteger(env.MYCELLIOS_WARM_TURN_CONTEXT_MAX_BYTES, DEFAULT_MAX_BYTES),
  };
}

type HistoryPrisma = Pick<PrismaClient, "message"> & { $queryRaw?: PrismaClient["$queryRaw"] };

interface KeptNote {
  version: string;
  row: MemoryDocumentRow;
  bytes: number;
  usedAt: number;
}

interface TurnShape {
  tools: string;
  instructions: string;
  usedAt: number;
}

export class WarmTurnContext {
  private readonly threads = new Map<string, ThreadEntry>();
  private bytes = 0;
  /** Decrypted memory notes by Space, user and note id, each with its row version. */
  private readonly notes = new Map<string, KeptNote>();
  private noteBytes = 0;
  /** Digests of each conversation's last built tool list and stable instructions. */
  private readonly layouts = new Map<string, {
    usedAt: number;
    boundary: string;
    sections: Partial<Record<"instructions" | "recall", string[]>>;
  }>();
  private readonly shapes = new Map<string, TurnShape>();
  private readonly enabled: boolean;
  private readonly idleMs: number;
  private readonly maxThreads: number;
  private readonly maxBytes: number;
  private readonly now: () => number;

  constructor(options: WarmTurnContextOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.idleMs = options.idleMs ?? WARM_TURN_CONTEXT_IDLE_MS;
    this.maxThreads = options.maxThreads ?? DEFAULT_MAX_THREADS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.now = options.now ?? Date.now;
  }

  /**
   * Muse reuses only a contiguous prefix. Keep unchanged independent blocks in
   * their previous order and append the delta. Always send a self-contained
   * snapshot: another worker, slot eviction or a cold GPU must lose no context.
   * Never replay old text, even on a matching digest.
   */
  incrementalBlocks(
    scope: { spaceId: string; userId: string; threadId: string; botId: string; start: number; generation: number },
    section: "instructions" | "recall",
    blocks: readonly (string | undefined)[],
  ): string[] {
    const current = [...new Set(blocks.filter((s): s is string => Boolean(s)))];
    if (!this.enabled || this.maxThreads <= 0) return current;
    const now = this.now();
    const key = threadKey(scope);
    const boundary = JSON.stringify([scope.botId, scope.start, scope.generation]);
    const last = this.layouts.get(key);
    const sections = last && last.boundary === boundary && now - last.usedAt < this.idleMs
      ? last.sections : {};
    const previous = sections[section] ?? [];
    const ordered = current.map(text => {
      const hash = digest(text);
      const index = previous.indexOf(hash);
      return { text, hash, order: index < 0 ? previous.length : index };
    }).sort((a, b) => a.order - b.order);
    sections[section] = ordered.map(block => block.hash);
    this.layouts.delete(key);
    this.layouts.set(key, { usedAt: now, boundary, sections });
    if (this.layouts.size > this.maxThreads) this.layouts.delete(this.layouts.keys().next().value!);
    return ordered.map(block => block.text);
  }

  /** Conversations and rows kept now (tests and diagnostics). */
  size() {
    let rows = 0;
    for (const entry of this.threads.values()) rows += entry.rows.size;
    return { threads: this.threads.size, rows, bytes: this.bytes, notes: this.notes.size, noteBytes: this.noteBytes };
  }

  /** Forgets one conversation, e.g. after it was deleted in this process. */
  forget(scope: { spaceId: string; userId: string; threadId: string }) {
    this.drop(threadKey(scope));
    this.shapes.delete(threadKey(scope));
    this.layouts.delete(threadKey(scope));
  }

  /**
   * The same memory notes, in the same order, as `memoryDocument.findMany({ where, orderBy })`,
   * opening only the notes that are new or changed since this worker last read them. Which
   * notes match is read again every time with the caller's filter (ids only), and each note's
   * row version (`xmin`) is read before any content: an edit, a new revision, an inclusion
   * change, a re-encryption or a delete gives another version or no row, and that note is read
   * again. A failed check falls back to the plain read and keeps nothing from it.
   */
  async loadMemoryDocuments(
    prisma: Pick<PrismaClient, "memoryDocument"> & { $queryRaw?: PrismaClient["$queryRaw"] },
    query: MemoryDocumentQuery,
  ): Promise<MemoryDocumentRow[]> {
    const { where, orderBy } = query;
    if (!this.enabled || typeof prisma.$queryRaw !== "function") {
      return prisma.memoryDocument.findMany({ where, orderBy });
    }
    this.sweepNotes();
    try {
      const listed = await prisma.memoryDocument.findMany({ where, orderBy, select: { id: true } });
      const versions = await rowVersions(prisma.$queryRaw.bind(prisma), listed.map((row) => row.id), "memory_documents");
      const kept = new Map<string, MemoryDocumentRow>();
      const missing: string[] = [];
      for (const { id } of listed) {
        const version = versions.get(id);
        const key = noteKey(query, id);
        const cached = version ? this.notes.get(key) : undefined;
        if (cached && cached.version === version) {
          kept.set(id, cached.row);
          this.touchNote(key, cached);
        } else missing.push(id);
      }
      const reused = kept.size;
      if (missing.length) {
        // Same filter as the listing, so a note moved out of scope in between is not returned.
        const fetched = await prisma.memoryDocument.findMany({ where: { AND: [where, { id: { in: missing } }] } });
        for (const row of fetched) {
          kept.set(row.id, row);
          const version = versions.get(row.id);
          // The version was read before this content: a note changed in between is read again.
          if (version) this.storeNote(noteKey(query, row.id), { version, row, bytes: estimateBytes(row), usedAt: this.now() });
        }
      }
      recordWarmNotes(reused, kept.size - reused);
      // Callers own what they receive: the kept copy is never handed out.
      return structuredClone(listed.flatMap(({ id }) => {
        const row = kept.get(id);
        return row ? [row] : [];
      }));
    } catch (error) {
      getLogger().warn("warm.memory_fallback", { error: error instanceof Error ? error.name : "unknown" });
      return prisma.memoryDocument.findMany({ where, orderBy });
    }
  }

  /**
   * Compares this turn's built tool list and stable instructions with the conversation's
   * previous turn on this worker, by digest only. Nothing is reused from it: both are built
   * for every turn from that turn's own reads. The answer measures how often the provider's
   * cached prefix (tool definitions, then the system prompt) can be reused unchanged.
   */
  compareTurnShape(
    scope: { spaceId: string; userId: string; threadId: string },
    shape: { tools: unknown; instructions: string },
  ): { tools: TurnShapeState; instructions: TurnShapeState } {
    if (!this.enabled) return { tools: "off", instructions: "off" };
    const cutoff = this.now() - this.idleMs;
    for (const [key, entry] of this.shapes) if (entry.usedAt < cutoff) this.shapes.delete(key);
    let tools: string;
    try {
      tools = digest(JSON.stringify(shape.tools) ?? "");
    } catch {
      return { tools: "off", instructions: "off" };
    }
    const instructions = digest(shape.instructions);
    const key = threadKey(scope);
    const previous = this.shapes.get(key);
    this.shapes.delete(key);
    this.shapes.set(key, { tools, instructions, usedAt: this.now() });
    while (this.shapes.size > this.maxThreads) {
      const oldest = this.shapes.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      this.shapes.delete(oldest);
    }
    if (!previous) return { tools: "cold", instructions: "cold" };
    return {
      tools: previous.tools === tools ? "same" : "changed",
      instructions: previous.instructions === instructions ? "same" : "changed",
    };
  }

  /**
   * The same rows, in the same order, as
   * `loadRunHistoryMessages(prisma, run, limit, channelId, contextStartSeq, hiddenRunIds)`.
   */
  async loadHistory(
    prisma: HistoryPrisma,
    input: {
      run: { id: string; threadId: string; spaceId: string; userId: string };
      limit: number;
      channelId?: string;
      contextStartSeq: number;
      historyCompactionGeneration: number;
      hiddenRunIds?: readonly string[];
    },
  ): Promise<WarmHistoryResult> {
    const { run, limit, channelId, contextStartSeq, hiddenRunIds = [] } = input;
    const full = async (): Promise<WarmHistoryResult> => {
      const rows = await loadRunHistoryMessages(prisma as PrismaClient, run, limit, channelId, contextStartSeq, hiddenRunIds);
      return { rows, state: "off", reused: 0, read: rows.length };
    };
    if (!this.enabled || typeof prisma.$queryRaw !== "function") return full();
    this.sweep();
    const key = threadKey({ spaceId: run.spaceId, userId: run.userId, threadId: run.threadId });
    let entry = this.threads.get(key);
    if (entry && (entry.contextStartSeq !== contextStartSeq || entry.generation !== input.historyCompactionGeneration)) {
      this.drop(key);
      entry = undefined;
    }
    try {
      // 1. Which rows the window holds now, by the same filter as a full read, without content.
      const window = await prisma.message.findMany({
        where: runHistoryWhere(run, channelId, contextStartSeq, hiddenRunIds),
        orderBy: { seq: "desc" },
        take: limit,
        select: { id: true, replyToMessageId: true },
      });
      // 2. Their row versions (and the replied messages'), read before any content, so a row
      // that changes after this read is at worst read again next turn, never kept stale.
      const versionIds = [...new Set(window.flatMap((row) => row.replyToMessageId ? [row.id, row.replyToMessageId] : [row.id]))];
      const versions = await rowVersions(prisma.$queryRaw.bind(prisma), versionIds);
      const versionOf = (row: { id: string; replyToMessageId: string | null }) => {
        const own = versions.get(row.id);
        if (!own) return undefined;
        return `${own}:${row.replyToMessageId ? versions.get(row.replyToMessageId) ?? "gone" : "-"}`;
      };
      // 3. Content only for rows that are new or changed.
      const kept = new Map<string, KeptRow>();
      const missing: string[] = [];
      for (const row of window) {
        const version = versionOf(row);
        const cached = version ? entry?.rows.get(row.id) : undefined;
        if (cached && cached.version === version) kept.set(row.id, cached);
        else missing.push(row.id);
      }
      const reused = kept.size;
      if (missing.length) {
        const fetched = await prisma.message.findMany({
          where: { id: { in: missing }, threadId: run.threadId },
          select: RUN_HISTORY_SELECT,
        });
        const fetchedById = new Map(fetched.map((row) => [row.id, row]));
        for (const row of window) {
          if (kept.has(row.id)) continue;
          const value = fetchedById.get(row.id);
          const version = versionOf(row);
          // A row deleted after the window read is simply absent, as in a later full read.
          if (!value) continue;
          kept.set(row.id, { version: version ?? "unknown", row: value, bytes: estimateBytes(value) });
        }
      }
      const rows = window.flatMap((row) => {
        const value = kept.get(row.id);
        return value ? [value.row] : [];
      });
      this.store(key, {
        rows: new Map([...kept].filter(([, value]) => value.version !== "unknown")),
        contextStartSeq,
        generation: input.historyCompactionGeneration,
      });
      // Callers own what they receive: the kept copy is never handed out.
      return { rows: structuredClone(rows), state: entry ? "warm" : "cold", reused, read: rows.length - reused };
    } catch (error) {
      this.drop(key);
      getLogger().warn("warm.history_fallback", { error: error instanceof Error ? error.name : "unknown" });
      return full();
    }
  }

  /**
   * Reads the history of conversations with runs in the last `minutes`, one at a time, so the
   * first turns after a worker restart find them warm. Background and best effort.
   */
  async prewarm(
    prisma: Pick<PrismaClient, "message" | "run" | "thread"> & { $queryRaw?: PrismaClient["$queryRaw"] },
    options: { minutes: number; maxThreads?: number; pauseMs?: number; signal?: AbortSignal },
  ): Promise<number> {
    if (!this.enabled || typeof prisma.$queryRaw !== "function" || options.minutes <= 0) return 0;
    const since = new Date(this.now() - options.minutes * 60_000);
    const runs = await prisma.run.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      distinct: ["threadId"],
      take: Math.min(options.maxThreads ?? 32, this.maxThreads),
      select: { threadId: true, spaceId: true, userId: true },
    });
    const threads = new Map((await prisma.thread.findMany({
      where: { id: { in: runs.map((run) => run.threadId) }, deleteAfter: null },
      select: { id: true, contextStartSeq: true, historyCompactionGeneration: true },
    })).map((thread) => [thread.id, thread]));
    let warmed = 0;
    for (const run of runs) {
      if (options.signal?.aborted) break;
      const thread = threads.get(run.threadId);
      if (!thread) continue;
      // Any run id works: rows are kept by id and version, and each turn reads its own window.
      await this.loadHistory(prisma, {
        run: { id: "warm-prewarm", threadId: run.threadId, spaceId: run.spaceId, userId: run.userId },
        limit: LEGACY_HISTORY_WINDOW_SIZE,
        contextStartSeq: thread.contextStartSeq,
        historyCompactionGeneration: thread.historyCompactionGeneration,
      }).then(() => { warmed += 1; }, () => undefined);
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs ?? 50).unref?.());
    }
    return warmed;
  }

  private storeNote(key: string, note: KeptNote) {
    this.dropNote(key);
    // Notes get a quarter of the content budget; one note larger than that is not kept.
    const budget = Math.floor(this.maxBytes / 4);
    if (note.bytes > budget) return;
    this.notes.set(key, note);
    this.noteBytes += note.bytes;
    while (this.noteBytes > budget) {
      const oldest = this.notes.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      this.dropNote(oldest);
    }
  }

  private touchNote(key: string, note: KeptNote) {
    note.usedAt = this.now();
    this.notes.delete(key);
    this.notes.set(key, note);
  }

  private dropNote(key: string) {
    const note = this.notes.get(key);
    if (!note) return;
    this.notes.delete(key);
    this.noteBytes -= note.bytes;
  }

  private sweepNotes() {
    const cutoff = this.now() - this.idleMs;
    for (const [key, note] of this.notes) if (note.usedAt < cutoff) this.dropNote(key);
  }

  private store(key: string, value: Omit<ThreadEntry, "usedAt" | "bytes">) {
    this.drop(key);
    let bytes = 0;
    for (const row of value.rows.values()) bytes += row.bytes;
    // One conversation larger than the whole budget is not kept at all.
    if (bytes > this.maxBytes) return;
    this.threads.set(key, { ...value, usedAt: this.now(), bytes });
    this.bytes += bytes;
    while (this.threads.size > this.maxThreads || this.bytes > this.maxBytes) {
      const oldest = this.threads.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      this.drop(oldest);
    }
  }

  private drop(key: string) {
    const entry = this.threads.get(key);
    if (!entry) return;
    this.threads.delete(key);
    this.bytes -= entry.bytes;
  }

  private sweep() {
    const cutoff = this.now() - this.idleMs;
    for (const [key, entry] of this.threads) if (entry.usedAt < cutoff) this.drop(key);
  }
}

function threadKey(scope: { spaceId: string; userId: string; threadId: string }) {
  return JSON.stringify([scope.spaceId, scope.userId, scope.threadId]);
}

function noteKey(scope: { spaceId: string; userId: string }, id: string) {
  return JSON.stringify([scope.spaceId, scope.userId, id]);
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

/**
 * Adds the memory notes reused and read to the current job's log context (counts only), so
 * `run.prepared` shows them as `memory.warm_reused` and `memory.warm_read`.
 */
function recordWarmNotes(reused: number, read: number) {
  const context = getLogContext();
  enrichLogContext({
    "memory.warm_reused": (Number(context["memory.warm_reused"]) || 0) + reused,
    "memory.warm_read": (Number(context["memory.warm_read"]) || 0) + read,
  });
}

function estimateBytes(row: unknown) {
  try {
    return JSON.stringify(row).length * 2;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

async function rowVersions(
  queryRaw: PrismaClient["$queryRaw"],
  ids: string[],
  table: "messages" | "memory_documents" = "messages",
): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  // xmin changes with every update of the row (a new row version), which covers edits,
  // status changes, re-encryption and a replied message set to null by a delete.
  const rows = table === "messages"
    ? await queryRaw<Array<{ id: string; version: string }>>`
        SELECT id, xmin::text AS version FROM messages WHERE id = ANY(${ids})`
    : await queryRaw<Array<{ id: string; version: string }>>`
        SELECT id, xmin::text AS version FROM memory_documents WHERE id = ANY(${ids})`;
  return new Map(rows.map((row) => [row.id, row.version]));
}

/** How long automatic recall may hold a turn back from when it started (milliseconds). */
export const RECALL_DEADLINE_MS = 300;

/**
 * `MYCELLIOS_RECALL_DEADLINE_MS`: a positive number of milliseconds, or `off` (or 0) to wait
 * for recall as before. Undefined means unbounded.
 */
export function recallDeadlineMsFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.MYCELLIOS_RECALL_DEADLINE_MS?.trim().toLowerCase();
  if (!raw) return RECALL_DEADLINE_MS;
  if (raw === "off" || raw === "0" || raw === "false") return undefined;
  return positiveInteger(raw, RECALL_DEADLINE_MS);
}

/**
 * An input the turn uses only if it is ready in time (specs/warm-turn-context). `take` waits
 * at most until `startedAt + deadlineMs`; a value that is not back by then is reported late
 * and keeps running behind the turn, its result unused. A failure that arrived in time is
 * thrown where it is taken, as an awaited input would be. No deadline waits as before.
 */
export function boundedLateInput<T>(pending: Promise<T>, startedAt: number = performance.now()) {
  let settled = false;
  const watched = pending.then(
    (value) => { settled = true; return value; },
    (error: unknown) => { settled = true; throw error; },
  );
  watched.catch(() => undefined);
  return {
    async take(deadlineMs: number | undefined): Promise<{ value: T | undefined; late: boolean }> {
      if (deadlineMs === undefined) return { value: await watched, late: false };
      const remaining = startedAt + deadlineMs - performance.now();
      if (!settled && remaining > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          watched.then(() => undefined, () => undefined),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); }),
        ]);
        clearTimeout(timer);
      }
      // A promise already settled is taken in this same tick, never reported late.
      if (!settled) await Promise.resolve();
      if (!settled) return { value: undefined, late: true };
      return { value: await watched, late: false };
    },
  };
}

/**
 * A value read again only after `ttlMs`, shared by concurrent callers; a failed read is
 * never kept. Used for deployment-wide flags read several times per turn.
 */
export function ttlMemo<T>(ttlMs: number, read: () => Promise<T>, now: () => number = Date.now): () => Promise<T> {
  let entry: { at: number; value: Promise<T> } | undefined;
  return () => {
    if (entry && now() - entry.at < ttlMs) return entry.value;
    const value = read();
    const current = { at: now(), value };
    entry = current;
    value.catch(() => {
      if (entry === current) entry = undefined;
    });
    return value;
  };
}
