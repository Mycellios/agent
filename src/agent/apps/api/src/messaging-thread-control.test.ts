import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ resetThreadContext: vi.fn() }));
const threads = vi.hoisted(() => ({
  resolveThreadTarget: vi.fn(
    async (_prisma: unknown, _actor: unknown, input: { botId: string }) => ({
      kind: "bot",
      botId: input.botId,
      threadId: "thread-1",
    }),
  ),
  stopThreadRuns: vi.fn(async () => undefined),
  stopWorkForThread: vi.fn(async () => undefined),
}));
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<typeof import("@mycellios/db")>()),
  resetThreadContext: db.resetThreadContext,
}));
vi.mock("./thread-target.js", () => ({
  resolveThreadTarget: threads.resolveThreadTarget,
  stopThreadRuns: threads.stopThreadRuns,
}));
vi.mock("./work-controls.js", () => ({ stopWorkForThread: threads.stopWorkForThread }));

import { ThreadContextBusyError } from "@mycellios/db";
import { createMessagingThreadControl } from "./messaging-thread-control.js";

const prisma = {
  user: { findUnique: vi.fn(async () => ({ email: "owner@example.test" })) },
  bot: { findFirst: vi.fn(async () => ({ id: "mico-a", name: "Chief" })) },
};
const events = { notify: vi.fn(async () => undefined) };
const control = createMessagingThreadControl({
  prisma: prisma as never,
  sandbox: {} as never,
  events: events as never,
  jobs: { enqueue: vi.fn() } as never,
});
const identity = { userId: "user-a", spaceId: "space-a", botId: "mico-a" };
const actor = {
  userId: "user-a",
  spaceId: "space-a",
  email: "owner@example.test",
  isDeploymentOwner: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.bot.findFirst.mockResolvedValue({ id: "mico-a", name: "Chief" });
});

it("stops the linked Mico's runs and work, like the Stop button", async () => {
  expect(await control(identity, "stop")).toBe('Stopped "Chief".');
  expect(threads.resolveThreadTarget).toHaveBeenCalledWith(prisma, actor, { botId: "mico-a" });
  expect(threads.stopThreadRuns).toHaveBeenCalledWith(
    expect.anything(),
    actor,
    expect.objectContaining({ threadId: "thread-1" }),
  );
  expect(threads.stopWorkForThread).toHaveBeenCalledWith(expect.anything(), actor, "thread-1");
});

it("starts a new conversation, or says to stop a busy one first", async () => {
  db.resetThreadContext.mockResolvedValue({ eventSeq: 7 });
  expect(await control(identity, "new")).toBe('Started a new conversation with "Chief".');
  expect(events.notify).toHaveBeenCalledWith("thread-1", 7);
  db.resetThreadContext.mockRejectedValue(new ThreadContextBusyError());
  expect(await control(identity, "new")).toContain("Run /stop first");
});

it("does nothing for a Mico that is gone", async () => {
  prisma.bot.findFirst.mockResolvedValue(null as never);
  expect(await control(identity, "stop")).toContain("not available");
  expect(threads.stopThreadRuns).not.toHaveBeenCalled();
});
