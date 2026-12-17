import { isOpenLoopItem, keepOpenLoopKind, OPEN_LOOP_MARKER, OPEN_LOOP_TOPIC_MARKER, OPEN_LOOP_TOPIC_TITLE_PATTERN, openLoopsEnabled, withOpenLoopMarker } from "@mycellios/core";
import { Prisma, type PrismaClient } from "@mycellios/db";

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
  expected?: { id: string; title: string; status: string; updatedAt: Date };
};

const OPEN_LOOP_ONLY_ERROR = "In the evening check of open loops you can only add one-line open loops and reword or park existing open loops; no notes, no other items and nothing marked done.";
const OPEN_LOOP_EMPTY_ERROR = "An open loop needs a title that says what is waiting.";
const OPEN_LOOP_CHANGED_ERROR = "This item changed since it was read, so it was left as it is.";
const OPEN_LOOP_UNSEEN_ERROR = "List your open loops with scratchpad_list before changing one; it was left as it is.";
const OPEN_LOOP_TOPIC_ADD_ERROR = "In the evening check you can add questions and tasks only; topics are written down during the conversation.";
const multiLine = (value: string) => /[\r\n\u2028\u2029]/.test(value);
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/**
 * A title within TITLE_MAX, cut only between whole characters (never inside an emoji or an accent).
 * Trailing spaces go only with the whole character they belong to (a space can be part of the
 * character before it), so the cut never splits one either.
 */
function fitTitle(title: string): string {
  if (title.length <= TITLE_MAX) return title;
  const kept: string[] = [];
  let length = 0;
  for (const { segment } of graphemes.segment(title)) {
    if (length + segment.length > TITLE_MAX) break;
    kept.push(segment);
    length += segment.length;
  }
  while (kept.length && /\s$/u.test(kept[kept.length - 1]!)) kept.pop();
  return kept.join("");
}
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
    /** Of the topics left open, only these ids are read (the evening check's handed topics). */
    onlyTopics?: string[];
  },
) {
  const statusFilter = input.status
    ? { status: input.status }
    : input.includeDone
      ? {}
      : { status: { in: OPEN_SCRATCHPAD_STATUSES } };
  if (input.onlyTopics) {
    const statuses: string[] | null = input.status ? [input.status] : input.includeDone ? null : OPEN_SCRATCHPAD_STATUSES;
    // A topic is recognized as everywhere else (leading spaces ignored: isTopicLoopItem and the
    // eligibility SQL), in the query itself, so unhanded topics never fill the bound.
    const handed = input.onlyTopics;
    const rows = await deps.prisma.$queryRaw<ScratchpadRow[]>`
      SELECT s.id, s."botId", s.title, s.status, s.notes, s."createdAt", s."updatedAt" FROM scratchpad_items s
      WHERE s."spaceId" = ${input.spaceId} AND s."botId" = ${input.botId}
        ${statuses ? Prisma.sql`AND s.status IN (${Prisma.join(statuses)})` : Prisma.empty}
        AND (ltrim(s.title) NOT LIKE ${OPEN_LOOP_TOPIC_TITLE_PATTERN}${handed.length ? Prisma.sql` OR s.id IN (${Prisma.join(handed)})` : Prisma.empty})
      ORDER BY s."updatedAt" DESC, s."createdAt" DESC
      ${input.take !== undefined ? Prisma.sql`LIMIT ${input.take}` : Prisma.empty}`;
    return (Array.isArray(rows) ? rows : []).map((row) =>
      mapScratchpadItem({ ...row, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) }));
  }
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
  const notes = (input.notes ?? "").trim();
  if (notes.length > NOTES_MAX) return { error: `notes must be at most ${NOTES_MAX} characters.` };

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

  const existing = limit.openLoopOnly ? limit.expected! : await deps.prisma.scratchpadItem.findFirst({
    where: scratchpadItemScope(input, itemId),
  });
  if (!existing) return { error: "Scratchpad item not found." };
  if (limit.openLoopOnly && !isOpenLoopItem(existing)) return { error: OPEN_LOOP_ONLY_ERROR };

  const data: { title?: string; status?: string; notes?: string } = {};
  let markerFrom: string | undefined;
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
    data.title = keepsMarker ? fitTitle(keepOpenLoopKind(title, existing.title)) : title;
    // A first character too long to fit after the marker leaves nothing of the wording: refused,
    // so the item keeps its old one.
    if (keepsMarker && !saysSomething(data.title)) return { error: `title must be at most ${TITLE_MAX} characters.` };
    // The kind came from the title read above: the write applies only while it is still that title,
    // so a marker the person removed (or a rename) in the meantime is never put back.
    if (keepsMarker) markerFrom = existing.title;
  }
  if (input.status !== undefined) {
    if (!isScratchpadStatus(input.status)) {
      return { error: "status must be open, parked, or done." };
    }
    data.status = input.status;
  }
  if (input.notes !== undefined) {
    const notes = input.notes.trim();
    if (notes.length > NOTES_MAX)
      return { error: `notes must be at most ${NOTES_MAX} characters.` };
    data.notes = notes;
  }
  if (Object.keys(data).length === 0) {
    return { error: "Provide title, status, and/or notes to update." };
  }

  // The scope is part of the write, so the item cannot change hands between the read and it. In the
  // evening check the write carries the version its model saw (one compare-and-set statement, still
  // open or parked): if the owner renamed, completed or otherwise touched the item since, their edit
  // wins and nothing is written.
  const [row] = await deps.prisma.scratchpadItem.updateManyAndReturn({
    where: limit.openLoopOnly
      ? {
          ...scratchpadItemScope(input, existing.id),
          title: existing.title,
          status: { in: OPEN_SCRATCHPAD_STATUSES.filter((status) => status === existing.status) },
          updatedAt: existing.updatedAt,
        }
      : { ...scratchpadItemScope(input, existing.id), ...(markerFrom !== undefined ? { title: markerFrom } : {}) },
    data,
  });
  if (!row) return { error: limit.openLoopOnly || markerFrom !== undefined ? OPEN_LOOP_CHANGED_ERROR : "Scratchpad item not found." };
  return { item: mapScratchpadItem(row) };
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
    /** Of the topics left open, only these ids are listed (left out before the bound is applied). */
    onlyTopics?: string[];
  },
) {
  const items = await listScratchpadItems(deps, {
    spaceId: input.spaceId,
    botId: input.botId,
    includeDone: input.includeDone,
    ...(input.onlyTopics ? { onlyTopics: input.onlyTopics } : {}),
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
