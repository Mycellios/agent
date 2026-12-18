import {
  PENDING_REVIEW_CLAIM_TTL_MS,
  PENDING_REVIEW_PROMPT,
  PENDING_REVIEW_ROUTINE_NAME,
  PENDING_REVIEW_SOURCE,
} from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensurePendingReviewRoutine, isPendingReviewRun } from "./pending-review.js";
import { createScheduleFromTool } from "./schedule-tools.js";

vi.mock("./schedule-tools.js", () => ({ createScheduleFromTool: vi.fn() }));

const input = { spaceId: "s1", botId: "b1", userId: "u1", threadId: "t1" };
const on = { MYCELLIOS_PENDING_REVIEW: "1" };
const NOW = new Date("2026-12-15T09:00:00.000Z");

type Row = { id: string; active: boolean; createdAt: Date; createdByTokenName: string | null };

/**
 * One in-memory Mico. Transactions only take turns through the row lock the code asks for with
 * `SELECT ... FOR UPDATE`: without that statement concurrent callers interleave and the
 * duplicate and lost-update tests fail, as they would on Postgres.
 */
function mico(start: { prefs?: Record<string, unknown>; routines?: Row[]; botMissing?: boolean } = {}) {
  const db = { prefs: structuredClone(start.prefs ?? {}), routines: [...(start.routines ?? [])] };
  let tail: Promise<void> = Promise.resolve();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      let release!: () => void;
      const mine = new Promise<void>((resolve) => (release = resolve));
      let locked = false;
      const tx = {
        $queryRaw: async (strings: TemplateStringsArray) => {
          expect(strings.join("?")).toMatch(/FROM bots WHERE id = \? FOR UPDATE/);
          const before = tail;
          tail = mine;
          await before;
          locked = true;
          return [];
        },
        bot: {
          findFirst: async () => {
            await tick();
            return start.botMissing ? null : { micoPreferences: structuredClone(db.prefs) };
          },
          update: async ({ data }: { data: { micoPreferences: Record<string, unknown> } }) => {
            expect(locked).toBe(true);
            await tick();
            db.prefs = structuredClone(data.micoPreferences);
          },
        },
        routine: {
          findFirst: async ({ where }: { where: { createdByTokenName: string } }) => {
            await tick();
            return db.routines.find((row) => row.createdByTokenName === where.createdByTokenName) ?? null;
          },
        },
      };
      try {
        return await fn(tx);
      } finally {
        release();
      }
    },
    routine: {
      deleteMany: vi.fn(async ({ where }: { where: { active: boolean; createdAt: { gte: Date } } }) => {
        const before = db.routines.length;
        db.routines = db.routines.filter((row) => !(row.active === where.active && row.createdAt >= where.createdAt.gte));
        return { count: before - db.routines.length };
      }),
    },
  };
  return { db, prisma, deps: { prisma } as never };
}

function routineMade(db: { routines: Row[] }, active = true) {
  vi.mocked(createScheduleFromTool).mockImplementation((async () => {
    db.routines.push({ id: `r${db.routines.length + 1}`, active, createdAt: new Date(), createdByTokenName: PENDING_REVIEW_SOURCE });
    return { ok: true, routineId: "r1" };
  }) as never);
}

describe("ensurePendingReviewRoutine", () => {
  beforeEach(() => vi.mocked(createScheduleFromTool).mockReset());

  it("does nothing while the operator switch is off, in groups, or for a missing Mico", async () => {
    const m = mico();
    expect(await ensurePendingReviewRoutine(m.deps, input, { MYCELLIOS_PENDING_REVIEW: "false" }, NOW)).toBe("off");
    expect(await ensurePendingReviewRoutine(m.deps, input, { MYCELLIOS_PENDING_REVIEW: "0" }, NOW)).toBe("off");
    expect(await ensurePendingReviewRoutine(m.deps, { ...input, inGroup: true }, on, NOW)).toBe("skipped");
    expect(await ensurePendingReviewRoutine(mico({ botMissing: true }).deps, input, on, NOW)).toBe("skipped");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("sets the review up by default, with the switch unset", async () => {
    const m = mico();
    routineMade(m.db);
    expect(await ensurePendingReviewRoutine(m.deps, input, {}, NOW)).toBe("created");
    expect(createScheduleFromTool).toHaveBeenCalledTimes(1);
    expect(m.db.prefs).toEqual({ pendingReview: { state: "created", at: NOW.toISOString() } });
  });

  it("leaves preferences it cannot read untouched and sets nothing up", async () => {
    const odd = { showPlan: false, aFutureKey: 1 };
    const m = mico({ prefs: odd });
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("skipped");
    expect(m.db.prefs).toEqual(odd);
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates one pending watch marked in its provenance and records it", async () => {
    const m = mico({ prefs: { showPlan: false } });
    routineMade(m.db);
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("created");
    expect(createScheduleFromTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...input,
        runIn: "chat",
        name: PENDING_REVIEW_ROUTINE_NAME,
        prompt: PENDING_REVIEW_PROMPT,
        schedule: { watch: { kind: "pending", everyMinutes: 720 } },
        provenance: { createdByTokenName: PENDING_REVIEW_SOURCE },
      }),
    );
    // Other preferences survive, and the record says it was made.
    expect(m.db.prefs).toEqual({ showPlan: false, pendingReview: { state: "created", at: NOW.toISOString() } });
  });

  it("never remakes a routine the owner deleted, even after the chat history is cleared", async () => {
    const m = mico({ prefs: { pendingReview: { state: "created", at: "2026-12-01T00:00:00.000Z" } } });
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("exists");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("treats an existing marked routine as made, whatever state it is in or was renamed to", async () => {
    const row = { id: "r9", active: false, createdAt: new Date("2026-12-01"), createdByTokenName: PENDING_REVIEW_SOURCE };
    const m = mico({ routines: [row] });
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("exists");
    expect(m.db.prefs).toEqual({ pendingReview: { state: "created", at: NOW.toISOString() } });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates exactly one routine when several items are added at once", async () => {
    const m = mico();
    routineMade(m.db);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => ensurePendingReviewRoutine(m.deps, input, on, NOW)),
    );
    expect(results.filter((result) => result === "created")).toHaveLength(1);
    expect(m.db.routines).toHaveLength(1);
    expect(createScheduleFromTool).toHaveBeenCalledTimes(1);
  });

  it("waits while another caller is creating it, then takes over an abandoned claim", async () => {
    const claimed = { pendingReview: { state: "creating", at: NOW.toISOString() } };
    const busy = mico({ prefs: claimed });
    expect(await ensurePendingReviewRoutine(busy.deps, input, on, new Date(NOW.getTime() + 60_000))).toBe("exists");
    expect(createScheduleFromTool).not.toHaveBeenCalled();

    const stale = mico({ prefs: claimed });
    routineMade(stale.db);
    const later = new Date(NOW.getTime() + PENDING_REVIEW_CLAIM_TTL_MS + 1);
    expect(await ensurePendingReviewRoutine(stale.deps, input, on, later)).toBe("created");
    expect(stale.db.routines).toHaveLength(1);
  });

  it("releases the claim and drops a half-made row when creation fails, so a later item retries", async () => {
    const m = mico();
    vi.mocked(createScheduleFromTool).mockImplementationOnce((async () => {
      m.db.routines.push({ id: "half", active: false, createdAt: NOW, createdByTokenName: PENDING_REVIEW_SOURCE });
      return { error: "Could not start the watch. Try again." };
    }) as never);
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("skipped");
    expect(m.db.routines).toHaveLength(0);
    expect(m.db.prefs).toEqual({});
    routineMade(m.db);
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("created");
  });

  it("never deletes an older paused routine while cleaning up a failed attempt", async () => {
    const older = { id: "old", active: false, createdAt: new Date("2026-12-01"), createdByTokenName: PENDING_REVIEW_SOURCE };
    const m = mico({ routines: [older], prefs: { pendingReview: { state: "creating", at: "2026-12-14T00:00:00.000Z" } } });
    // The stale claim finds the marked routine and settles without creating anything.
    expect(await ensurePendingReviewRoutine(m.deps, input, on, NOW)).toBe("exists");
    expect(m.db.routines).toEqual([older]);
  });
});

describe("isPendingReviewRun", () => {
  const run = { routineId: "r1", spaceId: "s1", userId: "u1", botId: "b1" };
  const row = { spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: PENDING_REVIEW_SOURCE, watch: { kind: "pending" } };
  const prismaWith = (value: object | null) => ({ routine: { findUnique: vi.fn(async () => value) } }) as never;

  it("recognises the managed routine by its provenance, so a rename changes nothing", async () => {
    expect(await isPendingReviewRun(prismaWith(row), run)).toBe(true);
    expect(await isPendingReviewRun(prismaWith({ ...row, name: "Revisión" }), run)).toBe(true);
  });

  it("is false for a routine that only shares the name, another owner or another Mico", async () => {
    expect(await isPendingReviewRun(prismaWith({ ...row, createdByTokenName: null, name: PENDING_REVIEW_ROUTINE_NAME }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, userId: "u2" }), run)).toBe(false);
    expect(await isPendingReviewRun(prismaWith({ ...row, botId: "b2" }), run)).toBe(false);
  });

  it("stays restricted when the owner changes its trigger or deletes it before the run starts", async () => {
    expect(await isPendingReviewRun(prismaWith({ ...row, watch: { kind: "files" } }), run)).toBe(true);
    expect(await isPendingReviewRun(prismaWith(null), run)).toBe(true);
    expect(await isPendingReviewRun({} as never, { ...run, routineId: null })).toBe(true);
  });
});
