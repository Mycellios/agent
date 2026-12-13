import { DESKTOP_RUN_INTERRUPTED_ERROR } from "@mycellios/core";
import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "./client.js";
import { INTERRUPTED_TURN_RECOVERY_DELAYS_MS, WORK_RECOVERY_MARKER } from "./event-waits.js";
import { queueUserTurnRecoveryInTransaction, USER_TURN_RECOVERY_NONCE_PREFIX } from "./user-turn-recovery.js";

const now = new Date("2026-12-13T10:00:00Z");
const baseRun = {
  id: "run-1", trigger: "user", status: "failed", spaceId: "s", userId: "u", botId: "b", threadId: "t",
  clientNonce: null as string | null, createdAt: new Date("2026-12-13T09:59:00Z"), task: { prompt: "Haz el informe" },
};

function tx(overrides: { run?: Partial<typeof baseRun> | null; newer?: number; attempts?: number; thread?: boolean; bot?: boolean } = {}) {
  const count = vi.fn(async (args: { where: Record<string, unknown> }) =>
    "clientNonce" in args.where ? (overrides.attempts ?? 0) : (overrides.newer ?? 0));
  const taskCreate = vi.fn(async (_args: { data: { prompt: string } }) => ({ id: "task-2" }));
  const runCreate = vi.fn(async (_args: { data: Record<string, unknown> }) => ({ id: "run-2" }));
  const client = {
    run: {
      findUnique: vi.fn(async () => (overrides.run === null ? null : { ...baseRun, ...overrides.run })),
      count, create: runCreate,
    },
    bot: { findFirst: vi.fn(async () => (overrides.bot === false ? null : { thread: { id: "t" } })) },
    thread: { findFirst: vi.fn(async () => (overrides.thread === false ? null : { id: "t" })) },
    task: { create: taskCreate },
  };
  return { client: client as unknown as Prisma.TransactionClient, taskCreate, runCreate };
}

describe("queueUserTurnRecoveryInTransaction", () => {
  it("restarts an interrupted chat turn once, after the first delay, without replaying it", async () => {
    const { client, taskCreate, runCreate } = tx();
    expect(await queueUserTurnRecoveryInTransaction(client, { runId: "run-1", error: DESKTOP_RUN_INTERRUPTED_ERROR, now })).toBe("run-2");
    expect(taskCreate.mock.calls[0]?.[0].data.prompt).toContain(`Haz el informe${WORK_RECOVERY_MARKER}`);
    expect(runCreate.mock.calls[0]?.[0].data).toMatchObject({
      trigger: "user", status: "queued", clientNonce: `${USER_TURN_RECOVERY_NONCE_PREFIX}run-1:1`,
      wakeAt: new Date(now.getTime() + INTERRUPTED_TURN_RECOVERY_DELAYS_MS[0]),
    });
  });

  it("keeps the same root and grows the delay when a recovery is cut off too", async () => {
    const { client, runCreate } = tx({
      run: { id: "run-2", clientNonce: `${USER_TURN_RECOVERY_NONCE_PREFIX}run-1:1`, task: { prompt: `Haz el informe${WORK_RECOVERY_MARKER} nota` } },
      attempts: 1,
    });
    await queueUserTurnRecoveryInTransaction(client, { runId: "run-2", error: DESKTOP_RUN_INTERRUPTED_ERROR, now });
    expect(runCreate.mock.calls[0]?.[0].data).toMatchObject({
      clientNonce: `${USER_TURN_RECOVERY_NONCE_PREFIX}run-1:2`,
      wakeAt: new Date(now.getTime() + INTERRUPTED_TURN_RECOVERY_DELAYS_MS[1]),
    });
  });

  it.each([
    ["an error a retry would repeat", { error: "The native agent account has reached its usage limit." }],
    ["the delays are exhausted", { attempts: INTERRUPTED_TURN_RECOVERY_DELAYS_MS.length }],
    ["the person already wrote again", { newer: 1 }],
    ["the run did not fail", { run: { status: "completed" } }],
    ["another trigger", { run: { trigger: "routine" } }],
    ["the conversation is gone", { thread: false }],
    ["the Mico is archived", { bot: false }],
  ] as const)("does nothing when %s", async (_name, change) => {
    const { client, runCreate } = tx(change as never);
    const error = "error" in change ? change.error : DESKTOP_RUN_INTERRUPTED_ERROR;
    expect(await queueUserTurnRecoveryInTransaction(client, { runId: "run-1", error, now })).toBeNull();
    expect(runCreate).not.toHaveBeenCalled();
  });
});
