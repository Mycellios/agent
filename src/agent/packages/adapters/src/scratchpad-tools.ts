import { isOpenLoopItem, isTopicLoopItem, keepOpenLoopKind, OPEN_LOOP_MARKER, OPEN_LOOP_TOPIC_MARKER, OPEN_LOOP_TOPIC_NOTES_MAX, openLoopsEnabled, openLoopToolNotes, topicLoopStillEligible, withOpenLoopMarker, withOpenLoopReminder } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";

export const SCRATCHPAD_STATUSES = ["open", "parked", "done"] as const;
export type ScratchpadStatus = (typeof SCRATCHPAD_STATUSES)[number];

export const OPEN_SCRATCHPAD_STATUSES: ScratchpadStatus[] = ["open", "parked"];

const TITLE_MAX = 200;
const NOTES_MAX = 4_000;

/**
 * The most items scratchpad_list returns (most recently updated first). Longer lists are cut and
 * marked `truncated`, so one call can neither read a whole huge list nor return megabytes.
 */
export const SCRATCHPAD_TOOL_LIST_MAX = 100;

/**
 * During the evening check of open loops (phase 5) the Mico may only write open loops down: add a
 * one-line item that always carries the marker, and reword or park an item that already carries it.
 * Never notes (they could copy a private chat), never an ordinary item, never done here.
 */
export type ScratchpadWriteLimit = {
  openLoopOnly?: boolean;
  /**
   * The evening check's own view of the item (what its model saw: handed, listed or written by this
   * turn). An update compares with exactly this version in one conditional statement; never with a
   * fresh read, which could hand it a completed or renamed item as its baseline.
   */
  expected?: { id: string; title: string; status: string; updatedAt: Date; notes?: string };
};

const OPEN_LOOP_ONLY_ERROR = "In the evening check of open loops you can only add one-line open loops and reword or park existing open loops; no notes, no other items and nothing marked done.";
const OPEN_LOOP_EMPTY_ERROR = "An open loop needs a title that says what is waiting.";
const OPEN_LOOP_CHANGED_ERROR = "This item changed since it was read, so it was left as it is.";
const OPEN_LOOP_UNSEEN_ERROR = "List your open loops with scratchpad_list before changing one; it was left as it is.";
const OPEN_LOOP_TOPIC_ADD_ERROR = "In the evening check you can add questions and tasks only; topics are written down during the conversation.";
const TOPIC_NOTES_ERROR = `notes of a topic left open must be at most ${OPEN_LOOP_TOPIC_NOTES_MAX} characters.`;
const multiLine = (value: string) => /[\r\n\u2028\u2029]/.test(value);
/** Whether a title says something once the marker and the spaces around it are taken away. */
const saysSomething = (title: string) => title.trim().replace(new RegExp(`^${OPEN_LOOP_MARKER}~?`), "").trim().length > 0;

export type ScratchpadToolDeps = {
  prisma: PrismaClient;
};

export type ScratchpadRow = {
  id: string;
  botId: string;
  title: string;
  status: string;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
};

export function mapScratchpadItem(row: ScratchpadRow) {
  return {
    id: row.id,
    botId: row.botId,
    title: row.title,
    status: coerceScratchpadStatus(row.status),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function isScratchpadStatus(value: unknown): value is ScratchpadStatus {
  return typeof value === "string" && (SCRATCHPAD_STATUSES as readonly string[]).includes(value);
}

export function coerceScratchpadStatus(value: unknown): ScratchpadStatus {
  return isScratchpadStatus(value) ? value : "open";
}

export async function listScratchpadItems(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    status?: ScratchpadStatus;
    includeDone?: boolean;
    /** At most this many rows (the most recently updated); omitted reads every item. */
    take?: number;
  },
) {
  const statusFilter = input.status
    ? { status: input.status }
    : input.includeDone
      ? {}
      : { status: { in: OPEN_SCRATCHPAD_STATUSES } };
  const rows = await deps.prisma.scratchpadItem.findMany({
    where: {
      spaceId: input.spaceId,
      botId: input.botId,
      ...statusFilter,
    },
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
    ...(input.take !== undefined ? { take: input.take } : {}),
  });
  return rows.map(mapScratchpadItem);
}

/**
 * Why the evening check may not add this item, decided from the request alone (before any lock,
 * read or write): only a one-line open loop with something to say, no notes, never another status.
 */
export function openLoopAddRefusal(input: { title: string; status?: string; notes?: string }): { error: string } | null {
  if (multiLine(input.title) || (input.notes !== undefined && input.notes.trim() !== "") ||
    (input.status !== undefined && input.status !== "open")) {
    return { error: OPEN_LOOP_ONLY_ERROR };
  }
  if (!saysSomething(input.title)) return { error: OPEN_LOOP_EMPTY_ERROR };
  // The check decides about the topics it was handed; it never writes a new one (phase 5 topics).
  if (input.title.trim().startsWith(OPEN_LOOP_TOPIC_MARKER)) return { error: OPEN_LOOP_TOPIC_ADD_ERROR };
  if (withOpenLoopMarker(input.title).length > TITLE_MAX) return { error: `title must be at most ${TITLE_MAX} characters.` };
  return null;
}

/** Why the evening check may not change an item, from the request alone: no notes, only open or parked, one line. */
export function openLoopUpdateRefusal(input: { title?: string; status?: string; notes?: string }): { error: string } | null {
  if (input.notes !== undefined || (input.status !== undefined && input.status !== "open" && input.status !== "parked") ||
    (input.title !== undefined && multiLine(input.title))) {
    return { error: OPEN_LOOP_ONLY_ERROR };
  }
  return null;
}

export async function addScratchpadItemFromTool(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    title: string;
    status?: string;
    notes?: string;
  },
  limit: ScratchpadWriteLimit = {},
) {
  if (limit.openLoopOnly) {
    const refused = openLoopAddRefusal(input);
    if (refused) return refused;
    input = { ...input, title: withOpenLoopMarker(input.title), status: "open", notes: "" };
  }
  const title = input.title.trim();
  if (!title) return { error: "title is required." };
  if (title.length > TITLE_MAX) return { error: `title must be at most ${TITLE_MAX} characters.` };
  // While open loops are on, a reminder record is the server's alone: a Mico never writes one, and a
  // topic's notes leave room for it.
  const notes = openLoopsEnabled() ? openLoopToolNotes(input.notes ?? "", null, new Date()) : (input.notes ?? "").trim();
  if (notes.length > NOTES_MAX) return { error: `notes must be at most ${NOTES_MAX} characters.` };
  if (openLoopsEnabled() && isTopicLoopItem({ title }) && notes.length > OPEN_LOOP_TOPIC_NOTES_MAX) return { error: TOPIC_NOTES_ERROR };

  let status: ScratchpadStatus = "open";
  if (input.status !== undefined) {
    if (!isScratchpadStatus(input.status)) {
      return { error: "status must be open, parked, or done." };
    }
    status = input.status;
  }

  const row = await deps.prisma.scratchpadItem.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      userId: input.userId,
      title,
      status,
      notes,
    },
  });
  return { item: mapScratchpadItem(row) };
}

function scratchpadItemScope(
  input: { spaceId: string; botId: string; userId: string },
  id: string,
) {
  return { id, spaceId: input.spaceId, botId: input.botId, userId: input.userId };
}

export async function updateScratchpadItemFromTool(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    itemId: string;
    title?: string;
    status?: string;
    notes?: string;
  },
  limit: ScratchpadWriteLimit = {},
) {
  const itemId = input.itemId.trim();
  if (!itemId) return { error: "itemId is required." };
  if (limit.openLoopOnly) {
    const refused = openLoopUpdateRefusal(input);
    if (refused) return refused;
    // Only an item this turn's model saw, compared with what it saw (never a fresh read).
    if (!limit.expected || limit.expected.id !== itemId) return { error: OPEN_LOOP_UNSEEN_ERROR };
    if (limit.expected.status === "done") return { error: OPEN_LOOP_CHANGED_ERROR };
  }

  const read = () => deps.prisma.scratchpadItem.findFirst({ where: scratchpadItemScope(input, itemId) });
  const existing = limit.openLoopOnly ? limit.expected! : await read();
  if (!existing) return { error: "Scratchpad item not found." };
  if (limit.openLoopOnly && !isOpenLoopItem(existing)) return { error: OPEN_LOOP_ONLY_ERROR };

  // The scope is part of the write, so the item cannot change hands between the read and it. In the
  // evening check the write carries the version its model saw (one compare-and-set statement, still
  // open or parked): if the owner renamed, completed or otherwise touched the item since, their edit
  // wins and nothing is written.
  if (limit.openLoopOnly) {
    const built = scratchpadUpdateData(input, existing, limit);
    if ("error" in built) return built;
    const [row] = await deps.prisma.scratchpadItem.updateManyAndReturn({
      where: {
        ...scratchpadItemScope(input, existing.id),
        title: existing.title,
        status: { in: OPEN_SCRATCHPAD_STATUSES.filter((status) => status === existing.status) },
        updatedAt: existing.updatedAt,
        // A topic's notes as handed over: a reminder recorded since makes it another version.
        ...(limit.expected?.notes !== undefined ? { notes: limit.expected.notes } : {}),
      },
      data: built.data,
    });
    return row ? { item: mapScratchpadItem(row) } : { error: OPEN_LOOP_CHANGED_ERROR };
  }
  // While open loops are on, a write of notes or a title is a compare-and-set on the title and notes it
  // was built from: a reminder recorded (or any edit made) since the read makes it read the item again
  // and rebuild from the current line, so it never erases a reminder confirmed in between.
  if (openLoopsEnabled() && (input.title !== undefined || input.notes !== undefined)) {
    let current: ScratchpadRow | null = existing as ScratchpadRow;
    for (let attempt = 0; attempt < TOOL_WRITE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) current = await read();
      if (!current) return { error: "Scratchpad item not found." };
      const built = scratchpadUpdateData(input, current, limit);
      if ("error" in built) return built;
      const [row] = await deps.prisma.scratchpadItem.updateManyAndReturn({
        where: { ...scratchpadItemScope(input, current.id), title: current.title, notes: current.notes },
        data: built.data,
      });
      if (row) return { item: mapScratchpadItem(row) };
    }
    return { error: ITEM_CHANGED_WHILE_WRITING_ERROR };
  }
  const built = scratchpadUpdateData(input, existing, limit);
  if ("error" in built) return built;
  const [row] = await deps.prisma.scratchpadItem.updateManyAndReturn({
    where: scratchpadItemScope(input, existing.id),
    data: built.data,
  });
  if (!row) return { error: "Scratchpad item not found." };
  return { item: mapScratchpadItem(row) };
}

/** Times an ordinary tool write rebuilds itself from a fresh read when the item changed meanwhile. */
const TOOL_WRITE_ATTEMPTS = 3;
const ITEM_CHANGED_WHILE_WRITING_ERROR = "This item kept changing while it was being written, so it was left as it is; read it again.";

/** What one update writes, built from the item as it is (the version the write compares with). */
function scratchpadUpdateData(
  input: { title?: string; status?: string; notes?: string },
  existing: { title: string; notes?: string },
  limit: ScratchpadWriteLimit,
): { data: { title?: string; status?: string; notes?: string } } | { error: string } {
  const data: { title?: string; status?: string; notes?: string } = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) return { error: "title cannot be empty." };
    if (title.length > TITLE_MAX)
      return { error: `title must be at most ${TITLE_MAX} characters.` };
    // An open loop keeps its marker when the Mico rewords it (phase 5, while its switch is on), so
    // a new wording never turns it back into an ordinary item with the slower reminder, and keeps its
    // kind: a topic stays a topic, a question or task never becomes one. A wording that is only the
    // marker says nothing: refused.
    const keepsMarker = (limit.openLoopOnly || openLoopsEnabled()) && isOpenLoopItem(existing);
    if (keepsMarker && !saysSomething(title)) return { error: OPEN_LOOP_EMPTY_ERROR };
    data.title = keepsMarker ? keepOpenLoopKind(title, existing.title).slice(0, TITLE_MAX) : title;
  }
  if (input.status !== undefined) {
    if (!isScratchpadStatus(input.status)) {
      return { error: "status must be open, parked, or done." };
    }
    data.status = input.status;
  }
  if (input.notes !== undefined) {
    // While open loops are on, the Mico's new notes never carry a reminder line of its own, and a
    // topic's valid server line (as it is now) stays at their end: replacing the notes neither resets
    // nor forges it. An item the person renamed to another kind keeps no line, so every note stays
    // within the notes limit.
    const loops = limit.openLoopOnly || openLoopsEnabled();
    const own = loops ? openLoopToolNotes(input.notes, null, new Date()) : input.notes.trim();
    if (own.length > NOTES_MAX)
      return { error: `notes must be at most ${NOTES_MAX} characters.` };
    const title = data.title ?? existing.title;
    if (loops && isTopicLoopItem({ title }) && own.length > OPEN_LOOP_TOPIC_NOTES_MAX) return { error: TOPIC_NOTES_ERROR };
    data.notes = loops ? openLoopToolNotes(own, { title, notes: existing.notes ?? "" }, new Date()) : own;
  }
  if (Object.keys(data).length === 0) {
    return { error: "Provide title, status, and/or notes to update." };
  }
  return { data };
}

export async function completeScratchpadItemFromTool(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    itemId: string;
  },
) {
  return updateScratchpadItemFromTool(deps, {
    ...input,
    status: "done",
  });
}

export async function removeScratchpadItemFromTool(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    itemId: string;
  },
) {
  const itemId = input.itemId.trim();
  if (!itemId) return { error: "itemId is required." };

  const existing = await deps.prisma.scratchpadItem.findFirst({
    where: scratchpadItemScope(input, itemId),
  });
  if (!existing) return { error: "Scratchpad item not found." };

  const { count } = await deps.prisma.scratchpadItem.deleteMany({
    where: scratchpadItemScope(input, existing.id),
  });
  if (count === 0) return { error: "Scratchpad item not found." };
  return { ok: true as const, itemId: existing.id, title: existing.title };
}

export async function listScratchpadItemsFromTool(
  deps: ScratchpadToolDeps,
  input: {
    spaceId: string;
    botId: string;
    includeDone?: boolean;
  },
) {
  const items = await listScratchpadItems(deps, {
    spaceId: input.spaceId,
    botId: input.botId,
    includeDone: input.includeDone,
    take: SCRATCHPAD_TOOL_LIST_MAX + 1,
  });
  // A short list keeps exactly its earlier output; a longer one says it was cut.
  if (items.length <= SCRATCHPAD_TOOL_LIST_MAX) return { items };
  return {
    items: items.slice(0, SCRATCHPAD_TOOL_LIST_MAX),
    truncated: true as const,
    note: `Showing the ${SCRATCHPAD_TOOL_LIST_MAX} most recently updated items; older ones are not listed.`,
  };
}

/**
 * After an evening message that named this topic was delivered (inside the publication's own
 * transaction): one content-free reminder line at the end of its notes, written by the server (never
 * a model tool) in ONE compare-and-set statement on the item exactly as the turn handed it over,
 * notes included, keeping its update time, so "changed since the reminder" stays readable and nobody's
 * edit is overwritten. The same delivery recorded again finds other notes and changes nothing; a topic
 * no longer eligible (closed, past 7 days, already reminded twice or not changed since its last
 * reminder) is left as it is (false).
 */
export async function recordOpenLoopReminder(
  deps: ScratchpadToolDeps,
  scope: { spaceId: string; botId: string; userId: string },
  expected: { id: string; title: string; status: string; updatedAt: Date; notes?: string },
  at: Date,
): Promise<boolean> {
  if (expected.notes === undefined) return false;
  if (!topicLoopStillEligible({ ...expected, notes: expected.notes }, at)) return false;
  const { count } = await deps.prisma.scratchpadItem.updateMany({
    where: { ...scratchpadItemScope(scope, expected.id), title: expected.title, status: expected.status, updatedAt: expected.updatedAt, notes: expected.notes },
    data: { notes: withOpenLoopReminder(expected.notes, at), updatedAt: expected.updatedAt },
  });
  return count === 1;
}
