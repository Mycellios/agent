import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { asksTaskFeedback, saveTaskFeedback } from "./task-feedback.js";

const DAY = 86_400_000;
const now = Date.parse("2026-12-31T12:00:00Z");
const ago = (days: number) => new Date(now - days * DAY);

describe("asksTaskFeedback", () => {
  it("asks only accounts created in the last 30 days", () => {
    expect(asksTaskFeedback(ago(1), [], now)).toBe(true);
    expect(asksTaskFeedback(ago(30), [], now)).toBe(false);
  });

  it("stops after a yes, and otherwise asks once a day and three times in all", () => {
    expect(asksTaskFeedback(ago(9), [{ useful: true, createdAt: ago(5) }], now)).toBe(false);
    expect(asksTaskFeedback(ago(9), [{ useful: false, createdAt: ago(0.5) }], now)).toBe(false);
    expect(asksTaskFeedback(ago(9), [{ useful: null, createdAt: ago(1) }], now)).toBe(true);
    const answers = [1, 2, 3].map((day) => ({ useful: false, createdAt: ago(day) }));
    expect(asksTaskFeedback(ago(9), answers, now)).toBe(false);
  });
});

describe("saveTaskFeedback", () => {
  function database(run: { id: string } | null) {
    const findFirst = vi.fn().mockResolvedValue(run);
    const upsert = vi.fn().mockResolvedValue({});
    const prisma = { run: { findFirst }, taskFeedback: { upsert } } as unknown as PrismaClient;
    return { prisma, findFirst, upsert };
  }

  it("ties the answer to the person's own finished task", async () => {
    const { prisma, findFirst, upsert } = database({ id: "run-1" });
    await saveTaskFeedback(prisma, "user-1", "run-1", true);
    expect(findFirst.mock.calls[0]?.[0].where).toEqual({
      id: "run-1",
      OR: [{ requestedByUserId: "user-1" }, { userId: "user-1", requestedByUserId: null }],
      trigger: "user",
      status: "completed",
      firstResponseAt: { not: null },
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { runId: "run-1" },
      create: { runId: "run-1", userId: "user-1", useful: true },
      update: { useful: true },
    });
  });

  it("never takes a yes back", async () => {
    const { prisma, upsert } = database({ id: "run-1" });
    await saveTaskFeedback(prisma, "user-1", "run-1", null);
    expect(upsert.mock.calls[0]?.[0].update).toEqual({});
  });

  it("refuses an answer without a finished task", async () => {
    const { prisma, upsert } = database(null);
    await expect(saveTaskFeedback(prisma, "user-1", "run-1", true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(upsert).not.toHaveBeenCalled();
  });
});
