import { isOpenLoopItem, OPEN_LOOP_MARKER, openLoopsEnabled, withOpenLoopMarker } from "@mycellios/core";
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
export type ScratchpadWriteLimit = { openLoopOnly?: boolean };

const OPEN_LOOP_ONLY_ERROR = "In the evening check of open loops you can only add one-line open loops and reword or park existing open loops; no notes, no other items and nothing marked done.";
const OPEN_LOOP_EMPTY_ERROR = "An open loop needs a title that says what is waiting.";
const OPEN_LOOP_CHANGED_ERROR = "This item changed since it was read, so it was left as it is.";
const multiLine = (value: string) => /[\r\n\u2028\u2029]/.test(value);
/** Whether a title says something once the marker and the spaces around it are taken away. */
const saysSomething = (title: string) => title.trim().replace(new RegExp(`^${OPEN_LOOP_MARKER}`), "").trim().length > 0;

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
    if (multiLine(input.title) || (input.notes !== undefined && input.notes.trim() !== "") ||
      (input.status !== undefined && input.status !== "open")) {
      return { error: OPEN_LOOP_ONLY_ERROR };
    }
    if (!saysSomething(input.title)) return { error: OPEN_LOOP_EMPTY_ERROR };
    const marked = withOpenLoopMarker(input.title);
    if (marked.length > TITLE_MAX) return { error: `title must be at most ${TITLE_MAX} characters.` };
    input = { ...input, title: marked, status: "open", notes: "" };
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
  if (limit.openLoopOnly && (input.notes !== undefined || (input.status !== undefined && input.status !== "open" && input.status !== "parked") ||
    (input.title !== undefined && multiLine(input.title)))) {
    return { error: OPEN_LOOP_ONLY_ERROR };
  }

  const existing = await deps.prisma.scratchpadItem.findFirst({
    where: scratchpadItemScope(input, itemId),
  });
  if (!existing) return { error: "Scratchpad item not found." };
  if (limit.openLoopOnly && !isOpenLoopItem(existing)) return { error: OPEN_LOOP_ONLY_ERROR };

  const data: { title?: string; status?: string; notes?: string } = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) return { error: "title cannot be empty." };
    if (title.length > TITLE_MAX)
      return { error: `title must be at most ${TITLE_MAX} characters.` };
    // An open loop keeps its marker when the Mico rewords it (phase 5, while its switch is on), so
    // a new wording never turns it back into an ordinary item with the slower reminder. A wording
    // that is only the marker says nothing: refused.
    const keepsMarker = (limit.openLoopOnly || openLoopsEnabled()) && isOpenLoopItem(existing);
    if (keepsMarker && !saysSomething(title)) return { error: OPEN_LOOP_EMPTY_ERROR };
    data.title = keepsMarker ? withOpenLoopMarker(title).slice(0, TITLE_MAX) : title;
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
  // evening check the write also carries the version it read (one compare-and-set statement): if the
  // owner renamed, completed or otherwise touched the item in between, their edit wins.
  const [row] = await deps.prisma.scratchpadItem.updateManyAndReturn({
    where: limit.openLoopOnly
      ? { ...scratchpadItemScope(input, existing.id), title: existing.title, status: existing.status, updatedAt: existing.updatedAt }
      : scratchpadItemScope(input, existing.id),
    data,
  });
  if (!row) return { error: limit.openLoopOnly ? OPEN_LOOP_CHANGED_ERROR : "Scratchpad item not found." };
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
