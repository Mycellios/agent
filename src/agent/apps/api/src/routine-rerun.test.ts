import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ ensureRoutineThread: vi.fn(async () => ({ id: "thread-r" })) }));
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<object>()),
  ensureRoutineThread: mocks.ensureRoutineThread,
}));

import { rerunRoutinesAfterReconnect } from "./routine-rerun.js";

const actor = { spaceId: "space-1", userId: "user-1" } as never;
const NOW = Date.parse("2026-12-14T18:00:00.000Z");
const CONNECT = "Google Calendar needs to be connected again. Open Integrations and reconnect it.";
const calendar = { connectorId: "composio", provider: "googlecalendar", displayName: "Google Calendar" };

type FailedRun = { id: string; routineId: string; error: string | null; completedAt: Date };

function setup(options: { failed: FailedRun[]; newer?: boolean; routine?: boolean; provenance?: { createdByTokenName: string | null; createdByTokenId: string | null } }) {
  const created: Array<Record<string, unknown>> = [];
  const tx = {
    run: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: `rerun-${created.length}`, threadId: "thread-r", thread: { taskBotId: null, groupId: null } };
      }),
    },
    task: { create: vi.fn(async () => ({ id: "task-1" })) },
    routine: { findUnique: vi.fn(async () => ({ modelProvider: null, modelId: null, thinkingLevel: null })) },
  };
  const prisma = {
    run: {
      findMany: vi.fn(async () => options.failed),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.clientNonce ? null : options.newer ? { id: "later" } : null,
      ),
    },
    routine: {
      findFirst: vi.fn(async () =>
        options.routine === false ? null : { id: "routine-1", botId: "bot-1", prompt: "Check my calendar", ...(options.provenance ?? { createdByTokenName: null, createdByTokenId: null }) },
      ),
    },
    $transaction: vi.fn(async (fn: (tx: typeof tx) => unknown) => fn(tx)),
  };
  const enqueue = vi.fn(async () => undefined);
  const ctx = {
    deps: { prisma, jobs: { enqueue } },
    agentSkills: { listWithContent: vi.fn(async () => []) },
  } as never;
  return { ctx, enqueue, created, prisma };
}

const failedAt = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);

beforeEach(() => vi.clearAllMocks());

describe("rerunRoutinesAfterReconnect", () => {
  it("runs a routine again that failed for want of this connection, once, as the person's own run", async () => {
    const { ctx, enqueue, created } = setup({
      failed: [{ id: "run-failed", routineId: "routine-1", error: CONNECT, completedAt: failedAt(30) }],
    });
    const rerun = await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW);
    expect(rerun).toEqual(["rerun-1"]);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      routineId: "routine-1",
      trigger: "routine",
      status: "queued",
      clientNonce: "routine-test:reconnect:run-failed",
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("leaves alone a failure of another service, another cause or no notice", async () => {
    const { ctx, enqueue } = setup({
      failed: [
        { id: "a", routineId: "routine-gmail", error: "Gmail needs to be connected again. Open Integrations and reconnect it.", completedAt: failedAt(5) },
        { id: "b", routineId: "routine-data", error: "The routine could not find the information it needs.", completedAt: failedAt(6) },
        { id: "c", routineId: "routine-free", error: "I could not read the page.", completedAt: failedAt(7) },
        { id: "d", routineId: "routine-null", error: null, completedAt: failedAt(8) },
      ],
    });
    expect(await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW)).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("repairs a failure that names no service with any new connection", async () => {
    const { ctx } = setup({
      failed: [
        {
          id: "run-any",
          routineId: "routine-1",
          error: "A connection this routine uses needs to be connected again. Open Integrations and reconnect it.",
          completedAt: failedAt(10),
        },
      ],
    });
    expect(await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW)).toEqual(["rerun-1"]);
  });

  it("never reruns a managed routine (look, pending review, brief) on its own, as no other path retries them", async () => {
    for (const source of ["mycellios:proactive-look", "mycellios:pending-review", "mycellios:morning-brief"]) {
      const { ctx, created } = setup({
        failed: [{ id: "run-failed", routineId: "routine-1", error: CONNECT, completedAt: failedAt(30) }],
        provenance: { createdByTokenName: source, createdByTokenId: null },
      });
      expect(await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW)).toEqual([]);
      expect(created).toHaveLength(0);
    }
    // An older routine a credential made under such a name is ordinary: it is rerun like any other.
    const { ctx, created } = setup({
      failed: [{ id: "run-failed", routineId: "routine-1", error: CONNECT, completedAt: failedAt(30) }],
      provenance: { createdByTokenName: "mycellios:proactive-look", createdByTokenId: "tok-1" },
    });
    expect(await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW)).toEqual(["rerun-1"]);
    expect(created).toHaveLength(1);
  });

  it("does nothing when a later run already happened or the routine is gone", async () => {
    const failed = [{ id: "run-failed", routineId: "routine-1", error: CONNECT, completedAt: failedAt(30) }];
    const later = setup({ failed, newer: true });
    expect(await rerunRoutinesAfterReconnect(later.ctx, actor, calendar, NOW)).toEqual([]);
    const gone = setup({ failed, routine: false });
    expect(await rerunRoutinesAfterReconnect(gone.ctx, actor, calendar, NOW)).toEqual([]);
  });

  it("looks only at recent failures of routines that are on, newest per routine", async () => {
    const { ctx, prisma } = setup({
      failed: [
        { id: "new", routineId: "routine-1", error: CONNECT, completedAt: failedAt(5) },
        { id: "old", routineId: "routine-1", error: CONNECT, completedAt: failedAt(90) },
      ],
    });
    const rerun = await rerunRoutinesAfterReconnect(ctx, actor, calendar, NOW);
    expect(rerun).toHaveLength(1);
    const where = (prisma.run.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ status: "failed", trigger: "routine", routine: { active: true } });
    expect((where.completedAt as { gte: Date }).gte.getTime()).toBe(NOW - 24 * 60 * 60 * 1000);
  });
});
