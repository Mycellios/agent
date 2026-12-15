import {
  PENDING_REVIEW_NOTICE,
  PENDING_REVIEW_PROMPT,
  PENDING_REVIEW_ROUTINE_NAME,
} from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensurePendingReviewRoutine, isPendingReviewRun } from "./pending-review.js";
import { createScheduleFromTool } from "./schedule-tools.js";

vi.mock("./schedule-tools.js", () => ({ createScheduleFromTool: vi.fn() }));
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<object>()),
  appendEventInTransaction: vi.fn(async () => ({ id: "marker-1" })),
}));

const input = { spaceId: "s1", botId: "b1", userId: "u1", threadId: "t1" };
const on = { MYCELLIOS_PENDING_REVIEW: "1" };

/** One in-memory Mico: a main thread, an optional marker and routines, with a real lock order. */
function mico(state: { marked?: boolean; routine?: boolean; main?: boolean } = {}) {
  const store = { marked: Boolean(state.marked), routine: Boolean(state.routine) };
  let lock: Promise<unknown> = Promise.resolve();
  const tx = {
    $queryRaw: vi.fn(async () => []),
    event: {
      findFirst: vi.fn(async () => (store.marked ? { id: "marker-1" } : null)),
      deleteMany: vi.fn(async () => {
        store.marked = false;
        return { count: 1 };
      }),
    },
    routine: { findFirst: vi.fn(async () => (store.routine ? { id: "r1" } : null)) },
  };
  const prisma = {
    thread: { findFirst: vi.fn(async () => (state.main === false ? null : { id: "main" })) },
    // The thread row lock: transactions run one after another.
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
      const run = lock.then(() => fn(tx));
      lock = run.catch(() => undefined);
      return run;
    }),
    event: tx.event,
  };
  // appendEventInTransaction is mocked, so record the claim the way the real one would.
  tx.$queryRaw.mockImplementation(async () => []);
  return { store, tx, prisma, deps: { prisma } as never };
}

describe("ensurePendingReviewRoutine", () => {
  beforeEach(async () => {
    vi.mocked(createScheduleFromTool).mockReset();
    const db = await import("@mycellios/db");
    vi.mocked(db.appendEventInTransaction).mockReset();
  });

  async function claimsOnAppend(store: { marked: boolean }) {
    const db = await import("@mycellios/db");
    vi.mocked(db.appendEventInTransaction).mockImplementation((async () => {
      store.marked = true;
      return { id: "marker-1" };
    }) as never);
  }

  it("does nothing while the operator switch is off", async () => {
    const m = mico();
    expect(await ensurePendingReviewRoutine(m.deps, input, {})).toBe("off");
    expect(m.prisma.thread.findFirst).not.toHaveBeenCalled();
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("stays out of group chats and out of a Mico without a main chat", async () => {
    expect(await ensurePendingReviewRoutine(mico().deps, { ...input, inGroup: true }, on)).toBe("skipped");
    expect(await ensurePendingReviewRoutine(mico({ main: false }).deps, input, on)).toBe("skipped");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates one daily-checked pending watch that runs in the main chat", async () => {
    const m = mico();
    await claimsOnAppend(m.store);
    vi.mocked(createScheduleFromTool).mockResolvedValue({ ok: true, routineId: "r1" } as never);
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("created");
    expect(createScheduleFromTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...input,
        runIn: "chat",
        name: PENDING_REVIEW_ROUTINE_NAME,
        prompt: PENDING_REVIEW_PROMPT,
        schedule: { watch: { kind: "pending", everyMinutes: 720 } },
      }),
    );
    const db = await import("@mycellios/db");
    expect(db.appendEventInTransaction).toHaveBeenCalledWith(
      m.tx,
      expect.objectContaining({ threadId: "main", type: "thread.meta", payload: { notice: PENDING_REVIEW_NOTICE } }),
    );
  });

  it("never remakes a routine the owner deleted: the claim outlives the routine", async () => {
    const m = mico({ marked: true, routine: false });
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("exists");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("never duplicates a routine that exists in any state", async () => {
    const m = mico({ routine: true });
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("exists");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates exactly one routine when two items are added at once", async () => {
    const m = mico();
    await claimsOnAppend(m.store);
    vi.mocked(createScheduleFromTool).mockImplementation((async () => {
      m.store.routine = true;
      return { ok: true, routineId: "r1" };
    }) as never);
    const results = await Promise.all([
      ensurePendingReviewRoutine(m.deps, input, on),
      ensurePendingReviewRoutine(m.deps, input, on),
      ensurePendingReviewRoutine(m.deps, input, on),
    ]);
    expect(results.filter((result) => result === "created")).toHaveLength(1);
    expect(createScheduleFromTool).toHaveBeenCalledTimes(1);
  });

  it("forgets its claim when the routine could not be made, so a later item retries", async () => {
    const m = mico();
    await claimsOnAppend(m.store);
    vi.mocked(createScheduleFromTool).mockResolvedValue({ error: "no main chat" } as never);
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("skipped");
    expect(m.store.marked).toBe(false);
    vi.mocked(createScheduleFromTool).mockResolvedValue({ ok: true, routineId: "r2" } as never);
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("created");
  });

  it("forgets its claim when creation throws", async () => {
    const m = mico();
    await claimsOnAppend(m.store);
    vi.mocked(createScheduleFromTool).mockRejectedValue(new Error("boom"));
    expect(await ensurePendingReviewRoutine(m.deps, input, on)).toBe("skipped");
    expect(m.store.marked).toBe(false);
  });
});

describe("isPendingReviewRun", () => {
  const run = { routineId: "r1", spaceId: "s1", userId: "u1", botId: "b1" };
  const row = { spaceId: "s1", userId: "u1", botId: "b1", name: PENDING_REVIEW_ROUTINE_NAME, watch: { kind: "pending" } };
  const prismaWith = (value: object | null) => ({ routine: { findUnique: vi.fn(async () => value) } }) as never;

  it("matches only this Mico's own pending-watch review routine", async () => {
    expect(await isPendingReviewRun(prismaWith(row), run)).toBe(true);
  });

  it("is false for another routine, another owner, another watch or no routine", async () => {
    expect(await isPendingReviewRun(prismaWith({ ...row, name: "Daily summary" }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, userId: "u2" }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, botId: "b2" }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, watch: { kind: "files" } }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, watch: null }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith(null), run)).toBe(false);
    expect(await isPendingReviewRun({} as never, { ...run, routineId: null })).toBe(false);
  });
});
