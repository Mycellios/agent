import { createRouterClient } from "@orpc/server";
import { PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiJobRuntime } from "./app.js";
import { createRouter, type RouterDeps } from "./router.js";
import { assertSpaceRoleAllows } from "./routes/context.js";

const adapters = vi.hoisted(() => ({
  updateProactiveLook: vi.fn(),
  createRunExecutor: vi.fn(),
  createBackgroundJobHandlers: vi.fn(),
}));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  ...adapters,
}));
const queued = vi.hoisted(() => ({ queueRoutineRun: vi.fn() }));
vi.mock("./routine-rerun.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routine-rerun.js")>()),
  queueRoutineRun: queued.queueRoutineRun,
}));

const actor = { userId: "owner", spaceId: "space", email: "owner@example.test" };
const look = { id: "r1", botId: "bot1", prompt: "look", active: true, nextRunAt: new Date("2026-12-16T08:00:00.000Z") };

function fixture(options: { prefs?: unknown; bot?: boolean; routine?: object | null } = {}) {
  const prisma = {
    bot: {
      findFirst: vi.fn(async () => (options.bot === false ? null : { thread: { id: "main" }, micoPreferences: options.prefs ?? { proactive: { enabled: true, every: "daily", since: "2026-12-15T00:00:00.000Z" } } })),
    },
    routine: {
      findFirst: vi.fn(async () => (options.routine === undefined ? look : options.routine)),
    },
    run: { findMany: vi.fn(async () => []) },
  };
  const enqueue = vi.fn(async () => undefined);
  const deps = { prisma, jobs: { enqueue, cancel: vi.fn() }, events: {} } as unknown as RouterDeps;
  const client = createRouterClient(createRouter(deps), { context: { actor, requestHeaders: new Headers() } as never });
  return { client, prisma, enqueue };
}

beforeEach(() => {
  adapters.updateProactiveLook.mockReset();
  queued.queueRoutineRun.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("proactive look API", () => {
  it("shares the API's MCP connection between in-memory wake-ups and reply verification", () => {
    const mcp = { listServerTools: vi.fn(), callServerTool: vi.fn() };
    const executor = { continueRun: vi.fn() };
    adapters.createRunExecutor.mockReturnValueOnce(executor);
    const jobs = { workerId: "api" };
    createApiJobRuntime(mcp as never, {} as never, jobs as never);
    expect(adapters.createRunExecutor.mock.calls.at(-1)?.[0].mcp).toBe(mcp);
    const handlers = adapters.createBackgroundJobHandlers.mock.calls.at(-1)?.[0];
    expect(handlers.mcp).toBe(mcp);
    expect(handlers.executor).toBe(executor);
    expect(handlers.workerId).toBe("api");
  });

  it("reports unavailable while the operator switch is off, so the screen can say why", async () => {
    const f = fixture();
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "false");
    expect(await f.client.proactive.status({ botId: "bot1" })).toMatchObject({ available: false, enabled: true, every: "daily", dailyLimit: 24 });
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "1");
    expect(await f.client.proactive.status({ botId: "bot1" })).toMatchObject({ available: true });
    // Unset is on by default.
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", undefined);
    expect(await f.client.proactive.status({ botId: "bot1" })).toMatchObject({ available: true });
  });

  it("only reads the caller's own Mico", async () => {
    const f = fixture({ bot: false });
    await expect(f.client.proactive.status({ botId: "someone-elses" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.prisma.bot.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "someone-elses", spaceId: "space", userId: "owner" }) }));
  });

  it("is not reachable for a Space member, who is not the Mico's owner", () => {
    expect(() => assertSpaceRoleAllows("member", ["proactive", "update"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("member", ["proactive", "runNow"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("owner", ["proactive", "update"])).not.toThrow();
  });

  it("updates with the caller's own scope and the bounded patch, never the stored record", async () => {
    adapters.updateProactiveLook.mockResolvedValue({ ok: true });
    const f = fixture();
    await f.client.proactive.update({ botId: "bot1", enabled: true, every: "hourly", focus: "my inbox" });
    expect(adapters.updateProactiveLook).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" }, { enabled: true, every: "hourly", focus: "my inbox" });
    await expect(f.client.proactive.update({ botId: "bot1", enabled: true, focus: "x".repeat(201) })).rejects.toBeTruthy();
    await expect(f.client.proactive.update({ botId: "bot1", enabled: true, pausedReason: "inactive" } as never)).rejects.toBeTruthy();
    expect(adapters.updateProactiveLook).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["off", "BAD_REQUEST"],
    ["not_found", "NOT_FOUND"],
    ["unreadable", "CONFLICT"],
    ["busy", "CONFLICT"],
    ["failed", "BAD_REQUEST"],
  ])("answers a refusal (%s) with %s and nothing else", async (code, expected) => {
    adapters.updateProactiveLook.mockResolvedValue({ ok: false, code });
    await expect(fixture().client.proactive.update({ botId: "bot1", enabled: true })).rejects.toMatchObject({ code: expected });
  });

  describe("run now", () => {
    it("is refused while the operator switch is off", async () => {
      vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "off");
      await expect(fixture().client.proactive.runNow({ botId: "bot1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(queued.queueRoutineRun).not.toHaveBeenCalled();
    });

    it("needs the person's own look, found by its provenance", async () => {
      vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "1");
      const none = fixture({ routine: null });
      await expect(none.client.proactive.runNow({ botId: "bot1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(none.prisma.routine.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        // Managed means the source AND no credential behind it, as on every other path: an older routine
        // a credential made under this name is never chosen as the look (it would then run as ordinary).
        where: expect.objectContaining({ spaceId: "space", userId: "owner", botId: "bot1", createdByTokenName: PROACTIVE_LOOK_SOURCE, createdByTokenId: null }),
      }));
    });
  });

  it("run now queues a run the person asked for, without reading or spending the daily limit", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "1");
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS_PER_DAY", "1");
    queued.queueRoutineRun.mockResolvedValue({ run: { id: "run1" }, created: true });
    const f = fixture();
    expect(await f.client.proactive.runNow({ botId: "bot1", clientNonce: "abc" })).toEqual({ runId: "run1" });
    expect(queued.queueRoutineRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "owner" }), look, "abc");
    expect(f.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "run.continue" }));
    // The limit counts runs without the test prefix; run now never reads them.
    expect(f.prisma.run.findMany).not.toHaveBeenCalled();
  });

  it("a test run of a look is refused while the switch is off, like the review's", async () => {
    vi.stubEnv("MYCELLIOS_PROACTIVE_LOOKS", "0");
    const f = fixture({ routine: { ...look, spaceId: "space", userId: "owner", watch: null, createdByTokenName: PROACTIVE_LOOK_SOURCE } });
    await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(queued.queueRoutineRun).not.toHaveBeenCalled();
  });
});
