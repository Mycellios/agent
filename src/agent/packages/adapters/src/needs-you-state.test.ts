import type { NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_LEVELS, NEEDS_YOU_STATE_MAX, NEEDS_YOU_STATE_RETENTION_MS, NeedsYouItemChangedError } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { NeedsYouItemNotFoundError, NeedsYouStateLimitError, needsYouView, updateNeedsYouItem } from "./needs-you-state.js";

const now = new Date("2026-12-15T12:00:00.000Z");
const scope = { spaceId: "space", userId: "owner" };
const since = "2026-12-15T08:00:00.000Z";
const item = (key: string, kind: NeedsYouKind, botId = "bot1"): NeedsYouItem => ({
  key, kind, level: NEEDS_YOU_LEVELS[kind], botId, botName: "Ana", botColor: "green", detail: null, count: 1, since, threadId: null,
});

type Row = Record<string, unknown>;
/** A transaction that runs its callback on the same fake client; `count` is what the table holds after deletes. */
function fakePrisma(rows: Row[] = [], count = rows.length) {
  const findMany = vi.fn(async () => rows);
  const deleteMany = vi.fn(async () => ({ count: 0 }));
  const countRows = vi.fn(async () => count);
  const executeRaw = vi.fn(async () => 1);
  const queryRaw = vi.fn(async () => [{ pg_advisory_xact_lock: "" }]);
  const client = { needsYouItemState: { findMany, deleteMany, count: countRows }, $executeRaw: executeRaw, $queryRaw: queryRaw };
  const transaction = vi.fn(async (run: (tx: typeof client) => unknown) => run(client));
  const prisma = { ...client, $transaction: transaction } as unknown as PrismaClient;
  return { prisma, findMany, deleteMany, countRows, executeRaw, queryRaw, transaction };
}
const seen = (entry: NeedsYouItem) => ({ kind: entry.kind, count: entry.count });
const collectOf = (items: NeedsYouItem[], truncated = false) => vi.fn(async () => ({ items, truncated }));
const sqlText = (call: unknown[]) => {
  const sql = call[0] as { strings: string[]; values: unknown[] };
  return { text: sql.strings.join("?"), values: sql.values };
};

describe("updateNeedsYouItem", () => {
  it("refuses a key that is not in the caller's own list (another person's item included)", async () => {
    const fake = fakePrisma();
    const collect = collectOf([item("run:mine", "question")]);
    const asked = { kind: "question" as const, count: 1 };
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:theirs", since, action: "done", ...asked }, now, collect)).rejects.toBeInstanceOf(NeedsYouItemNotFoundError);
    // The same key at another time is another occurrence of a listed item: refused as changed.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:mine", since: "2026-12-14T08:00:00.000Z", action: "done", ...asked }, now, collect)).rejects.toBeInstanceOf(NeedsYouItemChangedError);
    expect(collect).toHaveBeenCalledWith(fake.prisma, scope, now);
    expect(fake.transaction).not.toHaveBeenCalled();
    expect(fake.executeRaw).not.toHaveBeenCalled();
    expect(fake.deleteMany).not.toHaveBeenCalled();
  });

  it("writes the item's own kind and Mico for the caller's Space and user", async () => {
    const fake = fakePrisma();
    const look = item("look:a", "raised_look", "bot9");
    const result = await updateNeedsYouItem(fake.prisma, scope, { key: "look:a", since, action: "not_useful", ...seen(look) }, now, collectOf([look]));
    expect(result).toEqual({ changed: true });
    // The item's Mico first (the lock order), then one lock per person and Space, before the rows are read.
    const [mico, ...micoValues] = fake.queryRaw.mock.calls[0]! as unknown as [readonly string[], ...unknown[]];
    expect(mico.join("?")).toContain("FROM bots WHERE id = ? FOR KEY SHARE");
    expect(micoValues).toEqual(["bot9"]);
    const [strings, ...lockValues] = fake.queryRaw.mock.calls[1]! as unknown as [readonly string[], ...unknown[]];
    expect(strings.join("?")).toContain("pg_advisory_xact_lock");
    expect(lockValues).toEqual(["needs-you:space:owner"]);
    expect(fake.queryRaw.mock.invocationCallOrder[1]).toBeLessThan(fake.findMany.mock.invocationCallOrder.at(-1)!);
    // Rows untouched for 60 days are never read, so they decide nothing.
    expect(fake.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: "space", userId: "owner",
      updatedAt: { gte: new Date(now.getTime() - NEEDS_YOU_STATE_RETENTION_MS) } } }));
    const { text, values } = sqlText(fake.executeRaw.mock.calls[0]!);
    expect(text).toContain("ON CONFLICT (\"spaceId\", \"userId\", \"itemKey\", \"itemSince\")");
    expect(text).not.toContain("GREATEST");
    expect(values).toEqual(expect.arrayContaining(["space", "owner", "bot9", "look:a", "raised_look", "not_useful"]));
  });

  it("changes nothing when the item already has that state", async () => {
    const fake = fakePrisma([{ id: "r1", itemKey: "run:a", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now }]);
    expect(await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")]))).toEqual({ changed: false });
    expect(fake.executeRaw).not.toHaveBeenCalled();
    expect(fake.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses an action on an item that changed since the person saw it", async () => {
    const fake = fakePrisma();
    const grown = { ...item("forgotten:bot1", "forgotten"), count: 3 };
    // Shown as two things, now three: marking done would dismiss the new one.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: grown.key, since, action: "done", kind: "forgotten", count: 2 }, now, collectOf([grown])))
      .rejects.toBeInstanceOf(NeedsYouItemChangedError);
    // Shown as a question, now an approval: a done on the question must not hide the approval.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "approval")])))
      .rejects.toBeInstanceOf(NeedsYouItemChangedError);
    expect(fake.executeRaw).not.toHaveBeenCalled();
  });

  it("deletes rows that can go on the same write, only the caller's own", async () => {
    const old = { id: "old", itemKey: "run:gone", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: new Date("2026-12-10T00:00:00.000Z") };
    const fake = fakePrisma([old]);
    await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")]));
    // Rows untouched for 60 days go first, then rows of items that are gone; both only the caller's own.
    expect(fake.deleteMany).toHaveBeenNthCalledWith(1, { where: { spaceId: "space", userId: "owner", updatedAt: { lt: new Date(now.getTime() - NEEDS_YOU_STATE_RETENTION_MS) } } });
    expect(fake.deleteMany).toHaveBeenNthCalledWith(2, { where: { spaceId: "space", userId: "owner", id: { in: ["old"] } } });
  });

  // Review round 2, finding 1: a forgotten item whose set changed at the same count.
  it("refuses a click on a forgotten item whose set changed, even at the same count and time", async () => {
    const fake = fakePrisma();
    const now2 = { ...item("forgotten:bot1.bbbbbbbbbbbbbbbb", "forgotten"), count: 2 };
    for (const key of ["forgotten:bot1.aaaaaaaaaaaaaaaa", "forgotten:bot1"]) {
      await expect(updateNeedsYouItem(fake.prisma, scope, { key, since, action: "done", kind: "forgotten", count: 2 }, now, collectOf([now2])))
        .rejects.toBeInstanceOf(NeedsYouItemChangedError);
    }
    // Another Mico's forgotten item is not in the list at all.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "forgotten:bot2.aaaaaaaaaaaaaaaa", since, action: "done", kind: "forgotten", count: 2 }, now, collectOf([now2])))
      .rejects.toBeInstanceOf(NeedsYouItemNotFoundError);
    expect(fake.executeRaw).not.toHaveBeenCalled();
  });

  // Review round 2, finding 2: a row another write made after this one read its list is kept.
  it("never deletes a row that was written after this write read the rows and the list", async () => {
    const later = { id: "later", itemKey: "run:new", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now };
    const fake = fakePrisma([later]);
    // Before the list was read the row did not exist yet; under the lock it does, and its item is absent from this list.
    fake.findMany.mockResolvedValueOnce([]);
    await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")]));
    expect(fake.deleteMany).toHaveBeenCalledTimes(1);
    expect((fake.deleteMany.mock.calls[0] as unknown[])[0]).toMatchObject({ where: { updatedAt: expect.anything() } });
    // The row was read before the list and changed since: kept too.
    const fake2 = fakePrisma([later]);
    fake2.findMany.mockResolvedValueOnce([{ ...later, state: null, stateAt: null, updatedAt: new Date(now.getTime() - 1000) }]);
    await updateNeedsYouItem(fake2.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")]));
    expect(fake2.deleteMany).toHaveBeenCalledTimes(1);
  });

  // Review round 3, finding 1: the row of the same key and time but of another kind (an approval that
  // could be opened again) appeared or changed while this write read its list: refused, never overwritten.
  it("refuses a write over a row of another kind that appeared or changed while this write read its list", async () => {
    const approvalDone = { id: "r1", itemKey: "run:a", itemSince: new Date(since), itemCount: 1, kind: "approval", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now };
    const asked = { key: "run:a", since, action: "useful" as const, kind: "question" as const, count: 1 };
    // Appeared: not there before the list was read.
    const appeared = fakePrisma([approvalDone]);
    appeared.findMany.mockResolvedValueOnce([]);
    await expect(updateNeedsYouItem(appeared.prisma, scope, asked, now, collectOf([item("run:a", "question")]))).rejects.toBeInstanceOf(NeedsYouItemChangedError);
    expect(appeared.executeRaw).not.toHaveBeenCalled();
    expect(appeared.deleteMany).not.toHaveBeenCalled();
    // Changed: there before, marked done since.
    const changed = fakePrisma([approvalDone]);
    changed.findMany.mockResolvedValueOnce([{ ...approvalDone, state: null, stateAt: null, updatedAt: new Date(now.getTime() - 1000) }]);
    await expect(updateNeedsYouItem(changed.prisma, scope, asked, now, collectOf([item("run:a", "question")]))).rejects.toBeInstanceOf(NeedsYouItemChangedError);
    expect(changed.executeRaw).not.toHaveBeenCalled();
    // Unchanged since before the list: the item of the kind shown now takes the row over.
    const unchanged = fakePrisma([approvalDone]);
    expect(await updateNeedsYouItem(unchanged.prisma, scope, asked, now, collectOf([item("run:a", "question")]))).toEqual({ changed: true });
    expect(unchanged.executeRaw).toHaveBeenCalledTimes(1);
  });

  // Review round 3, finding 2: a done written after this write's instant (its item crossed 24 hours a
  // second later) is newer than this write's list, so the cleanup keeps it.
  it("never deletes a row updated after the instant this write read its list", async () => {
    const later = { id: "later", itemKey: "forgotten:bot1.0123456789abcdef", itemSince: new Date(since), itemCount: 1, kind: "forgotten", botId: "bot1",
      state: "done", stateAt: new Date(now.getTime() + 1000), feedback: null, feedbackAt: null, updatedAt: new Date(now.getTime() + 1000) };
    const fake = fakePrisma([later]);
    await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")]));
    expect(fake.deleteMany).toHaveBeenCalledTimes(1);
    expect((fake.deleteMany.mock.calls[0] as unknown[])[0]).toMatchObject({ where: { updatedAt: expect.anything() } });
  });

  it("refuses a new row past the per-person cap", async () => {
    const rows = Array.from({ length: NEEDS_YOU_STATE_MAX }, (_, index) => ({ id: `r${index}`, itemKey: `run:x${index}`, itemSince: new Date(since),
      itemCount: 1, kind: "question", botId: "bot1", state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now }));
    const fake = fakePrisma(rows);
    // The list was cut, so absent items may still exist and no row can go.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")], true)))
      .rejects.toBeInstanceOf(NeedsYouStateLimitError);
    expect(fake.executeRaw).not.toHaveBeenCalled();
    // The cap is counted after the cleanup, never before it.
    expect(fake.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(fake.countRows.mock.invocationCallOrder[0]!);
  });

  it("takes a new row once the cleanup made room, even when the read was full", async () => {
    const rows = Array.from({ length: NEEDS_YOU_STATE_MAX + 1 }, (_, index) => ({ id: `r${index}`, itemKey: `run:x${index}`, itemSince: new Date(since),
      itemCount: 1, kind: "question", botId: "bot1", state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now }));
    const fake = fakePrisma(rows, 10);
    expect(await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done", kind: "question", count: 1 }, now, collectOf([item("run:a", "question")], true)))
      .toEqual({ changed: true });
  });
});

describe("needsYouView", () => {
  it("leaves out done items and keeps approvals however they were rated", async () => {
    const fake = fakePrisma([
      { id: "r1", itemKey: "run:a", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1", state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now },
      { id: "r2", itemKey: "run:b", itemSince: new Date(since), itemCount: 1, kind: "approval", botId: "bot1", state: null, stateAt: null, feedback: "not_useful", feedbackAt: now, updatedAt: now },
    ]);
    const view = await needsYouView(fake.prisma, scope, now, collectOf([item("run:a", "question"), item("run:b", "approval")], true));
    expect(view.items.map((entry) => [entry.key, entry.feedback])).toEqual([["run:b", "not_useful"]]);
    expect(view).toMatchObject({ held: [], truncated: true });
  });
});
