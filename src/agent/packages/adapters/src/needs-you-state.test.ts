import type { NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_LEVELS, NEEDS_YOU_STATE_MAX } from "@mycellios/core";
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
function fakePrisma(rows: Row[] = []) {
  const findMany = vi.fn(async () => rows);
  const deleteMany = vi.fn(async () => ({ count: 0 }));
  const executeRaw = vi.fn(async () => 1);
  const prisma = { needsYouItemState: { findMany, deleteMany }, $executeRaw: executeRaw } as unknown as PrismaClient;
  return { prisma, findMany, deleteMany, executeRaw };
}
const collectOf = (items: NeedsYouItem[], truncated = false) => vi.fn(async () => ({ items, truncated }));
const sqlText = (call: unknown[]) => {
  const sql = call[0] as { strings: string[]; values: unknown[] };
  return { text: sql.strings.join("?"), values: sql.values };
};

describe("updateNeedsYouItem", () => {
  it("refuses a key that is not in the caller's own list (another person's item included)", async () => {
    const fake = fakePrisma();
    const collect = collectOf([item("run:mine", "question")]);
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:theirs", since, action: "done" }, now, collect)).rejects.toBeInstanceOf(NeedsYouItemNotFoundError);
    // The same key at another time is another occurrence: refused too.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:mine", since: "2026-12-14T08:00:00.000Z", action: "done" }, now, collect)).rejects.toBeInstanceOf(NeedsYouItemNotFoundError);
    expect(collect).toHaveBeenCalledWith(fake.prisma, scope, now);
    expect(fake.executeRaw).not.toHaveBeenCalled();
    expect(fake.deleteMany).not.toHaveBeenCalled();
  });

  it("writes the item's own kind and Mico for the caller's Space and user", async () => {
    const fake = fakePrisma();
    const result = await updateNeedsYouItem(fake.prisma, scope, { key: "look:a", since, action: "not_useful" }, now, collectOf([item("look:a", "raised_look", "bot9")]));
    expect(result).toEqual({ changed: true });
    expect(fake.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: "space", userId: "owner" } }));
    const { text, values } = sqlText(fake.executeRaw.mock.calls[0]!);
    expect(text).toContain("ON CONFLICT (\"spaceId\", \"userId\", \"itemKey\", \"itemSince\")");
    expect(text).toContain("\"feedback\" =");
    expect(text).not.toContain("\"state\" = 'done'");
    expect(values).toEqual(expect.arrayContaining(["space", "owner", "bot9", "look:a", "raised_look", "not_useful"]));
  });

  it("changes nothing when the item already has that state", async () => {
    const fake = fakePrisma([{ id: "r1", itemKey: "run:a", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now }]);
    expect(await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done" }, now, collectOf([item("run:a", "question")]))).toEqual({ changed: false });
    expect(fake.executeRaw).not.toHaveBeenCalled();
  });

  it("deletes rows that can go on the same write, only the caller's own", async () => {
    const old = { id: "old", itemKey: "run:gone", itemSince: new Date(since), itemCount: 1, kind: "question", botId: "bot1",
      state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: new Date("2026-12-10T00:00:00.000Z") };
    const fake = fakePrisma([old]);
    await updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done" }, now, collectOf([item("run:a", "question")]));
    expect(fake.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["old"] }, spaceId: "space", userId: "owner" } });
  });

  it("refuses a new row past the per-person cap", async () => {
    const rows = Array.from({ length: NEEDS_YOU_STATE_MAX }, (_, index) => ({ id: `r${index}`, itemKey: `run:x${index}`, itemSince: new Date(since),
      itemCount: 1, kind: "question", botId: "bot1", state: "done", stateAt: now, feedback: null, feedbackAt: null, updatedAt: now }));
    const fake = fakePrisma(rows);
    // The list was cut, so absent items may still exist and no row can go.
    await expect(updateNeedsYouItem(fake.prisma, scope, { key: "run:a", since, action: "done" }, now, collectOf([item("run:a", "question")], true)))
      .rejects.toBeInstanceOf(NeedsYouStateLimitError);
    expect(fake.executeRaw).not.toHaveBeenCalled();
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
