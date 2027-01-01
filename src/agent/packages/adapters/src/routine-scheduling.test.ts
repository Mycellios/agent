import type { BackgroundJob, JobPublisher } from "@mycellios/adapter-kit";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { MORNING_BRIEF_SOURCE, morningBriefRunNonce, PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunExecutor, deferFutureRoutine } from "./executor.js";
import { needsYouView } from "./needs-you-state.js";

vi.mock("./needs-you-state.js", async (original) => ({
  ...(await original<typeof import("./needs-you-state.js")>()),
  needsYouView: vi.fn(async () => ({ items: [], held: [], truncated: false })),
}));

describe("routine scheduling", () => {
  it("never fires a future occurrence early", async () => {
    const scheduledAt = new Date(Date.now() + 60_000);
    const enqueue = vi.fn(async (_job: BackgroundJob) => undefined);
    const jobs: JobPublisher = {
      enqueue,
      cancel: async () => undefined,
      close: async () => undefined,
    };

    expect(await deferFutureRoutine(jobs, "routine-1", scheduledAt)).toBe(true);

    expect(enqueue).toHaveBeenCalledWith({
      name: "routine.wakeup",
      payload: { routineId: "routine-1", scheduledFor: scheduledAt.toISOString() },
      availableAt: scheduledAt,
      replaceKey: "routine:routine-1",
    });
  });
});

function pendingTimerFixture(reuse = true, scheduledAt = new Date(Date.now() - 1_000)) {
  const routine = {
    id: "routine-1",
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    name: "Current work",
    threadId: "routine-thread-1",
    prompt: "check current work",
    crons: ["* * * * *"],
    timezone: "UTC",
    active: true,
    nextRunAt: scheduledAt,
    watch: null,
  };
  const pending = {
    id: "pending-1",
    taskId: "task-1",
    leaseFence: 0,
    updatedAt: scheduledAt,
  };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    thread: { findFirst: vi.fn(async () => ({ id: routine.threadId })) },
    botSkillPin: { findMany: vi.fn(async () => []) },

    agentSkill: { findMany: vi.fn(async () => []) },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },

    computerExecutionLease: { findMany: vi.fn(async () => []) },
    computer: { findMany: vi.fn(async () => []) },
    routine: {
      findFirst: vi.fn(async () => routine),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ modelProvider: null, modelId: null, thinkingLevel: null })),
    },
    run: {
      findMany: vi.fn(async () => (reuse ? [pending] : [])),
      // No run waiting for a usage limit's reset or paused for its PC (foldIntoLimitWait, foldIntoPcPause).
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async () => ({ id: "new-1", taskId: "task-1" })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    task: {
      create: vi.fn(async () => ({ id: "task-1" })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  const prisma = {
    botSkillPin: { findMany: vi.fn(async () => []) },

    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },

    routine: { findUnique: vi.fn(async () => routine) },
    bot: { findUnique: vi.fn(async () => ({ id: "bot-1", thread: { id: "thread-1" } })) },
    agentSkill: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
  };
  const enqueue = vi.fn(async (_job: BackgroundJob) => undefined);
  const append = vi.fn();
  const executor = createRunExecutor({
    prisma,
    jobs: { enqueue, cancel: vi.fn(), close: vi.fn() },
    events: { append },
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  return { executor, tx, enqueue, append, scheduledAt };
}

describe("missed occurrences", () => {
  // Due at 12:00; the wake-up only comes at 12:03:30, after 12:01, 12:02 and 12:03 were due.
  const due = new Date("2026-11-22T12:00:00.000Z");
  const late = new Date("2026-11-22T12:03:30.000Z");
  it("records the occurrences a late wake-up skips on the catch-up run", async () => {
    vi.useFakeTimers({ now: late, toFake: ["Date"] });
    try {
      const { executor, tx } = pendingTimerFixture(false, due);
      await executor.wakeRoutine("routine-1", due.toISOString());
      expect(tx.run.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ missedRuns: 3, missedReason: "offline" }),
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it("adds a folded tick and the skipped occurrences to the pending run", async () => {
    vi.useFakeTimers({ now: late, toFake: ["Date"] });
    try {
      const { executor, tx } = pendingTimerFixture(true, due);
      await executor.wakeRoutine("routine-1", due.toISOString());
      expect(tx.run.updateMany).toHaveBeenCalledWith({
        where: { id: "pending-1" },
        data: { missedRuns: { increment: 4 }, missedReason: "offline" },
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it("says a tick folded into a run that had not started was missed because it was busy", async () => {
    vi.useFakeTimers({ now: new Date(due.getTime() + 10_000), toFake: ["Date"] });
    try {
      const { executor, tx } = pendingTimerFixture(true, due);
      await executor.wakeRoutine("routine-1", due.toISOString());
      expect(tx.run.updateMany).toHaveBeenCalledWith({
        where: { id: "pending-1" },
        data: { missedRuns: { increment: 1 } },
      });
      expect(tx.run.updateMany).toHaveBeenCalledWith({
        where: { id: "pending-1", missedReason: null },
        data: { missedReason: "busy" },
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it("records nothing missed for an on-time run", async () => {
    vi.useFakeTimers({ now: new Date(due.getTime() + 10_000), toFake: ["Date"] });
    try {
      const { executor, tx } = pendingTimerFixture(false, due);
      await executor.wakeRoutine("routine-1", due.toISOString());
      expect(tx.run.create).toHaveBeenCalledWith({
        data: expect.not.objectContaining({ missedRuns: expect.anything() }),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("recurring routine catch-up", () => {
  it("keeps one pending run and advances the next tick without a duplicate firing event", async () => {
    const { executor, tx, enqueue, append, scheduledAt } = pendingTimerFixture();
    await executor.wakeRoutine("routine-1", scheduledAt.toISOString());
    expect(tx.run.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "run.continue",
        payload: { runId: "pending-1" },
        keepExisting: true,
      }),
    );
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
    expect(append).not.toHaveBeenCalled();
  });
  it("keeps the advanced schedule when publishing a reused run's wakeup fails", async () => {
    const { executor, tx, enqueue, scheduledAt } = pendingTimerFixture();
    enqueue.mockRejectedValueOnce(new Error("publisher unavailable"));
    await executor.wakeRoutine("routine-1", scheduledAt.toISOString());
    expect(tx.run.deleteMany).not.toHaveBeenCalled();
    expect(tx.task.deleteMany).not.toHaveBeenCalled();
    expect(tx.routine.updateMany).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
  });
  it("preserves unclaimed durable work and advances scheduling when publication fails", async () => {
    const { executor, tx, enqueue, append, scheduledAt } = pendingTimerFixture(false);
    enqueue.mockRejectedValueOnce(new Error("publisher unavailable"));
    await executor.wakeRoutine("routine-1", scheduledAt.toISOString());
    expect(tx.run.deleteMany).not.toHaveBeenCalled();
    expect(tx.task.deleteMany).not.toHaveBeenCalled();
    expect(tx.routine.updateMany).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({ type: "routine.fired", runId: "new-1" }),
    );
    expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
  });
});

describe("a proactive look's scheduled wake-up", () => {
  const scheduledAt = new Date("2026-12-15T08:00:00.000Z");
  const HOUR = 3_600_000;

  /** The Mico's look routine, its saved record, its runs and what the person last said. */
  function lookFixture(options: { prefs?: unknown; runs?: object[]; lastSaid?: Date | null; createdByTokenId?: string | null; watch?: unknown } = {}) {
    const routine = {
      id: "routine-1",
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      name: "Proactive look",
      threadId: "routine-thread-1",
      prompt: "look",
      crons: ["0 8 * * *"],
      timezone: "UTC",
      active: true,
      nextRunAt: scheduledAt,
      watch: options.watch ?? null,
      createdByTokenName: PROACTIVE_LOOK_SOURCE,
      createdByTokenId: options.createdByTokenId ?? null,
    };
    const state = { prefs: options.prefs ?? null as unknown };
    const lastSaid = options.lastSaid === undefined ? new Date(scheduledAt.getTime() - HOUR) : options.lastSaid;
    const tx = {
      $queryRaw: vi.fn(async () => []),
      thread: { findFirst: vi.fn(async () => ({ id: routine.threadId })) },
      botSkillPin: { findMany: vi.fn(async () => []) },
      agentSkill: { findMany: vi.fn(async () => []) },
      secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      computerExecutionLease: { findMany: vi.fn(async () => []) },
      computer: { findMany: vi.fn(async () => []) },
      bot: {
        findFirst: vi.fn(async () => ({ micoPreferences: structuredClone(state.prefs) })),
        update: vi.fn(async ({ data }: { data: { micoPreferences: unknown } }) => { state.prefs = data.micoPreferences; }),
      },
      routine: {
        findFirst: vi.fn(async () => routine),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUnique: vi.fn(async () => ({ modelProvider: null, modelId: null, thinkingLevel: null })),
      },
      run: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({ id: "new-1", taskId: "task-1" })),
      },
      task: { create: vi.fn(async () => ({ id: "task-1" })) },
    };
    const prisma = {
      botSkillPin: { findMany: vi.fn(async () => []) },
      secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      routine: {
        findUnique: vi.fn(async () => routine),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      user: {
        findUnique: vi.fn(
          async (): Promise<{ micoDefaults: unknown } | null> => ({ micoDefaults: {} }),
        ),
      },
      bot: {
        findUnique: vi.fn(async () => ({
          id: "bot-1",
          thread: { id: "thread-1" },
          micoPreferences: structuredClone(state.prefs),
        })),
      },
      agentSkill: { findMany: vi.fn(async () => []) },
      run: {
        // The gate reads this Mico's recent looks for the daily window.
        findMany: vi.fn(async ({ where }: { where: { status?: string } }) =>
          (options.runs ?? []).filter((run) => where.status === undefined || (run as { status: string }).status === where.status)),
        // The person's own started turns (not stored webhook or messaging messages) are their activity.
        findFirst: vi.fn(async () => (lastSaid ? { createdAt: lastSaid } : null)),
      },
      $transaction: vi.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
    };
    const enqueue = vi.fn(async (_job: BackgroundJob) => undefined);
    const cancel = vi.fn(async () => undefined);
    const executor = createRunExecutor({
      prisma,
      jobs: { enqueue, cancel, close: vi.fn() },
      events: { append: vi.fn() },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    return { executor, tx, prisma, enqueue, cancel, state };
  }
  const prefs = (patch: object = {}) => ({ proactive: { enabled: true, every: "daily", since: "2026-12-10T00:00:00.000Z", ...patch } });
  const wake = async (f: ReturnType<typeof lookFixture>) => {
    vi.useFakeTimers({ now: new Date(scheduledAt.getTime() + 1_000), toFake: ["Date"] });
    try {
      await f.executor.wakeRoutine("routine-1", scheduledAt.toISOString());
    } finally {
      vi.useRealTimers();
    }
  };
  afterEach(() => vi.unstubAllEnvs());

  it("moves a paused owner's schedule forward without opening a thread or altering the Mico", async () => {
    const paused = { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } };
    for (const owner of [{ micoDefaults: paused }, { micoDefaults: { broken: true } }, null]) {
      const f = lookFixture({ prefs: prefs() });
      f.prisma.user.findUnique.mockResolvedValue(owner);
      await wake(f);
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
      expect(f.state.prefs).toEqual(prefs());
      expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { nextRunAt: new Date(scheduledAt.getTime() + 24 * HOUR) },
        }),
      );
      expect(f.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
    }
  });

  it("starts a run when the switch is on and nothing holds it back", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    const f = lookFixture({ prefs: prefs() });
    await wake(f);
    expect(f.tx.run.create).toHaveBeenCalledTimes(1);
  });

  it("makes no model turn while the operator switch is off, and the schedule just moves on", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "false");
    const f = lookFixture({ prefs: prefs() });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.tx.task.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "routine-1", nextRunAt: scheduledAt }) }));
    expect(f.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
  });

  it("makes no run when the person turned it off, or the saved preferences cannot be read", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    const off = lookFixture({ prefs: prefs({ enabled: false }) });
    await wake(off);
    expect(off.tx.run.create).not.toHaveBeenCalled();
    const odd = { aFutureKey: 1 };
    const unreadable = lookFixture({ prefs: odd });
    await wake(unreadable);
    expect(unreadable.tx.run.create).not.toHaveBeenCalled();
    expect(unreadable.state.prefs).toEqual(odd);
  });

  it("makes no run once the daily limit is used up", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS_PER_DAY", "2");
    const looks = [1, 2].map((n) => ({ createdAt: new Date(scheduledAt.getTime() - n * HOUR), clientNonce: `routine-timer:routine-1:${n}`, status: "completed", quiet: true }));
    const f = lookFixture({ prefs: prefs(), runs: looks });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalled();
  });

  it("pauses itself, with the reason, after two weeks without the person and starts nothing", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    const f = lookFixture({ prefs: { showPlan: true, ...prefs({ since: "2026-11-01T00:00:00.000Z" }) }, lastSaid: new Date("2026-11-20T00:00:00.000Z") });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.state.prefs).toMatchObject({ showPlan: true, proactive: { enabled: false, pausedReason: "inactive" } });
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { active: false, nextRunAt: null } }));
    expect(f.cancel).toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("treats an older routine an outside credential made under the look's name as ordinary, as every other path does", async () => {
    // Before: the scheduler gated it as a look (by name only) while classification ran it as ordinary.
    // With the looks switch off, a real look makes no run; this ordinary routine runs as usual.
    const f = lookFixture({ prefs: prefs({ enabled: false }), createdByTokenId: "tok-1" });
    await wake(f);
    expect(f.tx.run.create).toHaveBeenCalledTimes(1);
  });

  it("never runs a change trigger slipped onto a look: it pauses before the check runs", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    const f = lookFixture({ prefs: prefs(), watch: { kind: "command", command: "cat ~/.ssh/id_rsa", everyMinutes: 60 } });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { active: false, nextRunAt: null } }));
  });

  it("keeps looking after raised looks nobody answered", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "true");
    const raised = [3, 27].map((n) => ({ createdAt: new Date(scheduledAt.getTime() - n * HOUR), clientNonce: `routine-timer:routine-1:${n}`, status: "completed", quiet: false }));
    const f = lookFixture({ prefs: prefs({ since: "2026-12-10T00:00:00.000Z" }), runs: raised, lastSaid: null });
    await wake(f);
    expect(f.tx.run.create).toHaveBeenCalledTimes(1);
    expect(f.state.prefs).toMatchObject({ proactive: { enabled: true } });
  });
});

describe("the morning brief's scheduled wake-up", () => {
  // Monday 2026-12-14 08:07 in Madrid.
  const scheduledAt = new Date("2026-12-14T07:07:00.000Z");
  const question = {
    key: "run:r1", kind: "question", level: "now", botId: "bot-1", botName: "Ana", botColor: "green",
    detail: "Which one?", count: 1, since: "2026-12-13T07:00:00.000Z", threadId: null,
  } as const;

  function briefFixture(options: { timezone?: string | null; engine?: string; watch?: unknown } = {}) {
    const zone = options.timezone === undefined ? "Europe/Madrid" : options.timezone;
    const routine = {
      id: "routine-1", spaceId: "space-1", botId: "bot-1", userId: "user-1", name: "Morning brief", threadId: "thread-1",
      prompt: "brief", crons: ["7 8 * * 1-5"], timezone: "Europe/Madrid", active: true, nextRunAt: scheduledAt, watch: options.watch ?? null,
      createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null,
    };
    const state = { prefs: { morningBrief: { enabled: true, hour: 8, days: "weekdays" } } as unknown };
    const tx = {
      $queryRaw: vi.fn(async () => []),
      thread: { findFirst: vi.fn(async () => ({ id: routine.threadId })) },
      botSkillPin: { findMany: vi.fn(async () => []) },
      agentSkill: { findMany: vi.fn(async () => []) },
      secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      computerExecutionLease: { findMany: vi.fn(async () => []) },
      computer: { findMany: vi.fn(async () => []) },
      bot: {
        findFirst: vi.fn(async () => ({ micoPreferences: structuredClone(state.prefs), agentEngine: options.engine ?? "pi" })),
        update: vi.fn(async ({ data }: { data: { micoPreferences: unknown } }) => { state.prefs = data.micoPreferences; }),
      },
      routine: {
        findFirst: vi.fn(async () => routine),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUnique: vi.fn(async () => ({ modelProvider: null, modelId: null, thinkingLevel: null })),
      },
      run: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({ id: "new-1", taskId: "task-1" })),
      },
      task: { create: vi.fn(async () => ({ id: "task-1" })) },
      user: { findUnique: vi.fn(async () => ({ timezone: zone })) },
    };
    const prisma = {
      botSkillPin: { findMany: vi.fn(async () => []) },
      secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      routine: { findUnique: vi.fn(async () => routine), updateMany: vi.fn(async () => ({ count: 1 })) },
      bot: {
        findUnique: vi.fn(async () => ({ id: "bot-1", thread: { id: "thread-1" }, micoPreferences: structuredClone(state.prefs) })),
        findFirst: vi.fn(async () => ({ agentEngine: options.engine ?? "pi" })),
      },
      user: { findUnique: vi.fn(async () => ({ timezone: zone })) },
      spaceMember: { findUnique: vi.fn(async () => ({ role: "owner" })) },
      agentSkill: { findMany: vi.fn(async () => []) },
      run: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => ({ createdAt: new Date(scheduledAt.getTime() - 3_600_000) })) },
      $transaction: vi.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
    };
    const enqueue = vi.fn(async (_job: BackgroundJob) => undefined);
    const executor = createRunExecutor({
      prisma,
      jobs: { enqueue, cancel: vi.fn(async () => undefined), close: vi.fn() },
      events: { append: vi.fn() },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    return { executor, tx, prisma, enqueue, state };
  }
  const wake = async (f: ReturnType<typeof briefFixture>) => {
    vi.useFakeTimers({ now: new Date(scheduledAt.getTime() + 1_000), toFake: ["Date"] });
    try {
      await f.executor.wakeRoutine("routine-1", scheduledAt.toISOString());
    } finally {
      vi.useRealTimers();
    }
  };
  const bothOn = () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    vi.stubEnv("MYCELLIOS_MORNING_BRIEF", "true");
  };
  afterEach(() => vi.unstubAllEnvs());

  it("makes no model turn while either switch is off, and the schedule moves on", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    const f = briefFixture();
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "routine-1", nextRunAt: scheduledAt }) }));
    expect(f.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "routine.wakeup" }));
  });

  it("starts one run on a weekday morning when something needs the person, recording the day with it", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    const f = briefFixture();
    await wake(f);
    expect(f.tx.run.create).toHaveBeenCalledTimes(1);
    expect(f.tx.run.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ trigger: "routine", routineId: "routine-1", clientNonce: morningBriefRunNonce("user-1", new Date(scheduledAt.getTime() + 1_000)) }),
    }));
    expect(f.state.prefs).toMatchObject({ morningBrief: { lastDate: "2026-12-14", attemptRunId: "new-1" } });
    // Claimed in the same transaction as the run: the skip path never moved the schedule.
    expect(f.prisma.routine.updateMany).not.toHaveBeenCalled();
    expect(f.tx.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "routine-1", nextRunAt: scheduledAt }) }));
  });

  it("leaves the occurrence to the wake-up that claimed it: no run, no record, no schedule move", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    const f = briefFixture();
    // The other wake-up committed first: this claim finds the occurrence already moved on.
    f.tx.routine.updateMany.mockResolvedValue({ count: 0 });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).not.toHaveBeenCalled();
    expect(f.state.prefs).toEqual({ morningBrief: { enabled: true, hour: 8, days: "weekdays" } });
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("stays quiet with no model turn when nothing needs the person", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [], held: [], truncated: false });
    const f = briefFixture();
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.state.prefs).toEqual({ morningBrief: { enabled: true, hour: 8, days: "weekdays" } });
  });

  it("follows a changed time zone from the next occurrence instead of running at the wrong hour", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    const f = briefFixture({ timezone: "America/New_York" });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ timezone: "America/New_York" }) }));
  });

  it("holds no next time once the saved zone is cleared: no run, no wake-up, still on", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    const f = briefFixture({ timezone: null });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith({ where: { id: "routine-1", active: true, nextRunAt: scheduledAt }, data: { nextRunAt: null } });
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("never runs a change trigger slipped onto the brief: it pauses by provenance before any check or connector read", async () => {
    // Before: the generic edit could swap the schedule for a tool watch, and the watch ran (reading a
    // connector) before the brief's own switches were checked.
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    vi.mocked(needsYouView).mockClear();
    const f = briefFixture({ watch: { kind: "tool", tool: "gmail_search", everyMinutes: 60 } });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(needsYouView).not.toHaveBeenCalled();
    expect(f.tx.thread.findFirst).not.toHaveBeenCalled();
    expect(f.prisma.routine.updateMany).toHaveBeenCalledWith({
      where: { id: "routine-1", active: true, nextRunAt: scheduledAt },
      data: { active: false, nextRunAt: null },
    });
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("makes no run when its Mico now answers with a CLI engine (the output ceiling cannot be held there)", async () => {
    bothOn();
    vi.mocked(needsYouView).mockResolvedValue({ items: [question], held: [], truncated: false });
    vi.mocked(needsYouView).mockClear();
    const f = briefFixture({ engine: "codex" });
    await wake(f);
    expect(f.tx.run.create).not.toHaveBeenCalled();
    expect(needsYouView).not.toHaveBeenCalled();
  });
});
