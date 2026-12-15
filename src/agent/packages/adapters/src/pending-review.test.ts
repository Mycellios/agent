import { PENDING_REVIEW_PROMPT, PENDING_REVIEW_ROUTINE_NAME } from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensurePendingReviewRoutine } from "./pending-review.js";
import { createScheduleFromTool } from "./schedule-tools.js";

vi.mock("./schedule-tools.js", () => ({ createScheduleFromTool: vi.fn() }));

const input = { spaceId: "s1", botId: "b1", userId: "u1", threadId: "t1" };
const on = { MYCELLIOS_PENDING_REVIEW: "1" };

function deps(existing: { id: string } | null = null) {
  const findFirst = vi.fn(async () => existing);
  return { deps: { prisma: { routine: { findFirst } } } as never, findFirst };
}

describe("ensurePendingReviewRoutine", () => {
  beforeEach(() => vi.mocked(createScheduleFromTool).mockReset());

  it("does nothing while the operator switch is off", async () => {
    const { deps: d, findFirst } = deps();
    expect(await ensurePendingReviewRoutine(d, input, {})).toBe("off");
    expect(findFirst).not.toHaveBeenCalled();
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("stays out of group chats", async () => {
    expect(await ensurePendingReviewRoutine(deps().deps, { ...input, inGroup: true }, on)).toBe("skipped");
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("never recreates a routine the owner paused or kept", async () => {
    const { deps: d, findFirst } = deps({ id: "r1" });
    expect(await ensurePendingReviewRoutine(d, input, on)).toBe("exists");
    // Any state counts: a paused routine is the owner's choice.
    expect(findFirst).toHaveBeenCalledWith({
      where: { spaceId: "s1", botId: "b1", name: PENDING_REVIEW_ROUTINE_NAME },
      select: { id: true },
    });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates one daily pending watch that runs in the main chat", async () => {
    vi.mocked(createScheduleFromTool).mockResolvedValue({ ok: true, routineId: "r1" } as never);
    expect(await ensurePendingReviewRoutine(deps().deps, input, on)).toBe("created");
    expect(createScheduleFromTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...input,
        runIn: "chat",
        name: PENDING_REVIEW_ROUTINE_NAME,
        prompt: PENDING_REVIEW_PROMPT,
        schedule: { watch: { kind: "pending", everyMinutes: 1440 } },
      }),
    );
  });

  it("reports a refused creation without throwing", async () => {
    vi.mocked(createScheduleFromTool).mockResolvedValue({ error: "no main chat" } as never);
    expect(await ensurePendingReviewRoutine(deps().deps, input, on)).toBe("skipped");
  });
});
