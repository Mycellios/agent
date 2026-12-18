import { createRouterClient } from "@orpc/server";
import { OPEN_LOOPS_SOURCE } from "@mycellios/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managedRoutineEditRefusal } from "./managed-routine-edit.js";
import { createRouter, type RouterDeps } from "./router.js";
import { assertSpaceRoleAllows } from "./routes/context.js";

const queued = vi.hoisted(() => ({ queueRoutineRun: vi.fn(), queueOpenLoopsRun: vi.fn() }));
vi.mock("./routine-rerun.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routine-rerun.js")>()),
  queueRoutineRun: queued.queueRoutineRun,
  queueOpenLoopsRun: queued.queueOpenLoopsRun,
}));
const adapters = vi.hoisted(() => ({ updateOpenLoops: vi.fn(), openLoopsStatus: vi.fn(), ensureOpenLoopsRoutine: vi.fn() }));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  updateOpenLoops: adapters.updateOpenLoops,
  openLoopsStatus: adapters.openLoopsStatus,
  ensureOpenLoopsRoutine: adapters.ensureOpenLoopsRoutine,
}));

const actor = { userId: "owner", spaceId: "space", email: "owner@example.test" };
const STATE = {
  available: true, enabled: true, hour: 19, timezone: "Europe/Madrid", pausedReason: null,
  routineId: "r1", nextRunAt: null, lastCheckAt: null, unreadable: false,
};
const ROUTINE = {
  id: "r1", botId: "bot1", prompt: "check", active: true, spaceId: "space", userId: "owner", watch: null, createdByTokenName: OPEN_LOOPS_SOURCE,
  createdByTokenId: null, name: "Open loops", crons: ["7 19 * * *"], timezone: "Europe/Madrid", notify: true, isolatedBrowser: false,
  whenPcAway: null, whenLimitReached: null, webhookEnabled: false, githubEnabled: false, messageProvider: null, modelProvider: null,
  modelId: null, thinkingLevel: null, watchState: null, lastRunAt: null, nextRunAt: null, createdAt: new Date("2026-11-01T00:00:00Z"),
  webhookEventType: null, webhookFilters: null, webhookSecrets: [], threadId: "main", thread: { botId: "bot1", groupId: null },
};

function fixture(options: { routine?: object | null } = {}) {
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ timezone: "Europe/Madrid" })) },
    bot: { findFirst: vi.fn(async () => ({ id: "bot1", thread: { id: "main" }, micoPreferences: null })) },
    routine: {
      findFirst: vi.fn(async () => (options.routine === null ? null : options.routine ?? ROUTINE)),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...ROUTINE, ...(options.routine ?? {}), ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) })),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findMany: vi.fn(async () => []),
    },
    run: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const jobs = { enqueue: vi.fn(async () => undefined), cancel: vi.fn() };
  const deps = { prisma, jobs, events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) } } as unknown as RouterDeps;
  const client = createRouterClient(createRouter(deps), { context: { actor, requestHeaders: new Headers() } as never });
  return { client, prisma, jobs };
}

beforeEach(() => {
  adapters.updateOpenLoops.mockReset();
  adapters.openLoopsStatus.mockReset();
  adapters.openLoopsStatus.mockResolvedValue(STATE);
  adapters.ensureOpenLoopsRoutine.mockReset();
  adapters.ensureOpenLoopsRoutine.mockResolvedValue({ ok: true });
  queued.queueRoutineRun.mockReset();
  queued.queueOpenLoopsRun.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("open loops API", () => {
  it("is reachable only by the Space's owner", () => {
    for (const procedure of ["status", "update", "runNow"]) {
      expect(() => assertSpaceRoleAllows("member", ["openLoops", procedure])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
      expect(() => assertSpaceRoleAllows("admin", ["openLoops", procedure])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
      expect(() => assertSpaceRoleAllows("owner", ["openLoops", procedure])).not.toThrow();
    }
  });

  it("reads the caller's own Mico and hides one that is not theirs", async () => {
    const f = fixture();
    expect(await f.client.openLoops.status({ botId: "bot1" })).toEqual(STATE);
    expect(adapters.openLoopsStatus).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" });
    adapters.openLoopsStatus.mockResolvedValueOnce(null);
    await expect(f.client.openLoops.status({ botId: "other" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("updates with the caller's scope and a bounded patch, never the stored record", async () => {
    adapters.updateOpenLoops.mockResolvedValue({ ok: true });
    const f = fixture();
    await f.client.openLoops.update({ botId: "bot1", enabled: true, hour: 20 });
    expect(adapters.updateOpenLoops).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" }, { enabled: true, hour: 20 });
    await expect(f.client.openLoops.update({ botId: "bot1", hour: 15 })).rejects.toBeTruthy();
    await expect(f.client.openLoops.update({ botId: "bot1", hour: 22 })).rejects.toBeTruthy();
    await expect(f.client.openLoops.update({ botId: "bot1", lastAt: "2026-12-14T19:00:00.000Z" } as never)).rejects.toBeTruthy();
    await expect(f.client.openLoops.update({ botId: "bot1" } as never)).rejects.toBeTruthy();
    expect(adapters.updateOpenLoops).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["off", "BAD_REQUEST"],
    ["not_found", "NOT_FOUND"],
    ["no_timezone", "BAD_REQUEST"],
    ["unreadable", "CONFLICT"],
    ["engine", "BAD_REQUEST"],
    ["failed", "BAD_REQUEST"],
  ])("answers a refusal (%s) with %s", async (code, expected) => {
    adapters.updateOpenLoops.mockResolvedValue({ ok: false, code });
    const f = fixture();
    await expect(f.client.openLoops.update({ botId: "bot1", enabled: true })).rejects.toMatchObject({ code: expected });
  });

  it("refuses a Run now while the server switch is off before reading anything", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
    const f = fixture();
    await expect(f.client.openLoops.runNow({ botId: "bot1" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "The evening check of open loops is turned off on this server.",
    });
    expect(f.prisma.routine.findFirst).not.toHaveBeenCalled();
    expect(f.prisma.bot.findFirst).not.toHaveBeenCalled();
    expect(f.prisma.run.findFirst).not.toHaveBeenCalled();
    expect(f.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(queued.queueOpenLoopsRun).not.toHaveBeenCalled();
    expect(adapters.ensureOpenLoopsRoutine).not.toHaveBeenCalled();
    expect(f.jobs.enqueue).not.toHaveBeenCalled();
  });

  it("runs now only through the check's own admission: nothing open starts nothing, a new run is queued once", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    const f = fixture();
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ nothing: true });
    expect(await f.client.openLoops.runNow({ botId: "bot1" })).toEqual({ runId: null, nothing: true });
    expect(f.jobs.enqueue).not.toHaveBeenCalled();
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ run: { id: "run-1" }, created: true });
    expect(await f.client.openLoops.runNow({ botId: "bot1" })).toEqual({ runId: "run-1", nothing: false });
    expect(f.jobs.enqueue).toHaveBeenCalledTimes(1);
    // A repeat press returns the unfinished run without queuing it again.
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ run: { id: "run-1" }, created: false });
    expect(await f.client.openLoops.runNow({ botId: "bot1" })).toEqual({ runId: "run-1", nothing: false });
    expect(f.jobs.enqueue).toHaveBeenCalledTimes(1);
    // The routine is looked up as the caller's managed one only.
    expect(f.prisma.routine.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ spaceId: "space", userId: "owner", botId: "bot1", createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null }),
    }));
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ code: "paused" });
    await expect(f.client.openLoops.runNow({ botId: "bot1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // No check routine and nothing it could make (a saved setting exists): refused, nothing queued.
    const none = fixture({ routine: null });
    await expect(none.client.openLoops.runNow({ botId: "bot1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(adapters.ensureOpenLoopsRoutine).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" });
    expect(queued.queueOpenLoopsRun).toHaveBeenCalledTimes(4);
  });

  it("dates a press before slow setup from either Run now entry point", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = new Date();
      const f = fixture();
      f.prisma.routine.findFirst.mockResolvedValueOnce(null as never);
      adapters.ensureOpenLoopsRoutine.mockImplementationOnce(async () => {
        vi.setSystemTime(start.getTime() + 11_000);
        return { ok: true };
      });
      queued.queueOpenLoopsRun.mockResolvedValueOnce({ nothing: true });
      await f.client.openLoops.runNow({ botId: "bot1" });
      expect(queued.queueOpenLoopsRun.mock.calls[0]?.[2].pressedAt).toEqual(start);
      const again = new Date();
      f.prisma.routine.findFirst.mockImplementationOnce(async () => {
        vi.setSystemTime(again.getTime() + 11_000);
        return ROUTINE as never;
      });
      queued.queueOpenLoopsRun.mockResolvedValueOnce({ code: "paused" });
      await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(queued.queueOpenLoopsRun.mock.calls[1]?.[2].pressedAt).toEqual(again);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes the default check of a Mico with nothing saved on Run now (switch unset), then runs it through its admission", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", undefined);
    const f = fixture();
    f.prisma.routine.findFirst.mockResolvedValueOnce(null as never);
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ nothing: true });
    expect(await f.client.openLoops.runNow({ botId: "bot1" })).toEqual({ runId: null, nothing: true });
    expect(adapters.ensureOpenLoopsRoutine).toHaveBeenCalledTimes(1);
    expect(queued.queueOpenLoopsRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "owner" }), expect.objectContaining({ id: "r1" }));
    expect(f.jobs.enqueue).not.toHaveBeenCalled();
    // Without a saved time zone it cannot be made: refused with that reason, nothing queued.
    const nowhere = fixture({ routine: null });
    adapters.ensureOpenLoopsRoutine.mockResolvedValueOnce({ ok: false, code: "no_timezone" });
    await expect(nowhere.client.openLoops.runNow({ botId: "bot1" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Save your time zone in your profile first." });
    expect(queued.queueOpenLoopsRun).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a Pi Mico whose model lives on its PC", { agentEngine: "pi", modelProvider: "device" }],
    ["a Mico on a CLI engine", { agentEngine: "claude", modelProvider: null }],
  ])("refuses Run now for %s before making a routine or queueing a run", async (_label, mico) => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", undefined);
    for (const routine of [null, undefined]) {
      const f = fixture(routine === null ? { routine: null } : {});
      f.prisma.bot.findFirst.mockResolvedValue({ id: "bot1", thread: { id: "main" }, micoPreferences: null, ...mico } as never);
      await expect(f.client.openLoops.runNow({ botId: "bot1" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "This Mico answers with a CLI engine or a model on its computer. The evening check needs a Mico that answers with a model on the server.",
      });
      expect(f.prisma.routine.findFirst).not.toHaveBeenCalled();
      expect(f.jobs.enqueue).not.toHaveBeenCalled();
    }
    expect(adapters.ensureOpenLoopsRoutine).not.toHaveBeenCalled();
    expect(queued.queueOpenLoopsRun).not.toHaveBeenCalled();
  });

  it("refuses a test run of the check routine while the switch is off, and sends it through the check's admission when on", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
    const f = fixture();
    await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(queued.queueOpenLoopsRun).not.toHaveBeenCalled();
    expect(queued.queueRoutineRun).not.toHaveBeenCalled();
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    queued.queueOpenLoopsRun.mockResolvedValueOnce({ nothing: true });
    await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(queued.queueOpenLoopsRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "owner", spaceId: "space" }), expect.objectContaining({ id: "r1", botId: "bot1" }));
    expect(queued.queueRoutineRun).not.toHaveBeenCalled();
  });

  it("changes only the check's notifications from the routine editor, never its schedule (no saved zone, no next time)", async () => {
    const f = fixture();
    f.prisma.user.findUnique.mockResolvedValue({ timezone: null } as never);
    await f.client.routines.update({ routineId: "r1", notify: false });
    const writes = [...f.prisma.routine.update.mock.calls, ...f.prisma.routine.updateMany.mock.calls].map((call) => (call as unknown as [{ data: Record<string, unknown> }])[0].data);
    expect(writes.length).toBeGreaterThan(0);
    for (const data of writes) {
      expect(data).not.toHaveProperty("nextRunAt");
      expect(data).not.toHaveProperty("timezone");
      expect(data).not.toHaveProperty("crons");
      expect(data).not.toHaveProperty("active");
    }
    expect(writes).toContainEqual(expect.objectContaining({ notify: false }));
    expect(f.jobs.enqueue).not.toHaveBeenCalled();
    expect(adapters.updateOpenLoops).not.toHaveBeenCalled();
  });

  it("turns the check on or off from the routine editor only through its own setting, switch and saved zone", async () => {
    const f = fixture({ routine: { ...ROUTINE, active: false } });
    adapters.updateOpenLoops.mockResolvedValueOnce({ ok: false, code: "off" });
    await expect(f.client.routines.update({ routineId: "r1", active: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(adapters.updateOpenLoops).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" }, { enabled: true });
    // The generic edit never switches it on behind the setting's back.
    for (const call of [...f.prisma.routine.update.mock.calls, ...f.prisma.routine.updateMany.mock.calls]) {
      expect((call as unknown as [{ data: Record<string, unknown> }])[0].data).not.toHaveProperty("active");
    }
    const on = fixture();
    adapters.updateOpenLoops.mockResolvedValueOnce({ ok: true });
    await on.client.routines.update({ routineId: "r1", active: false });
    expect(adapters.updateOpenLoops).toHaveBeenLastCalledWith(expect.anything(), { spaceId: "space", userId: "owner", botId: "bot1" }, { enabled: false });
  });

  it("never lets the routine editor change the check's schedule, trigger, place, instructions or model", () => {
    const existing = { ...ROUTINE, watch: null };
    const refuse = (input: Record<string, unknown>) => managedRoutineEditRefusal(OPEN_LOOPS_SOURCE as never, existing as never, "chat", input as never);
    for (const input of [
      { crons: ["0 8 * * *"] },
      { timezone: "UTC" },
      { webhookEnabled: true },
      { githubEnabled: true },
      { messageProvider: "telegram" },
      { watch: { kind: "url", url: "https://example.test" } },
      { runIn: "own" },
      { prompt: "Do something else" },
      { modelProvider: "openrouter", modelId: "x/y" },
      { thinkingLevel: "high" },
      { whenPcAway: "skip" },
    ]) {
      expect(refuse(input)).toEqual(expect.any(String));
    }
    // Its name, notifications and on/off, or the whole form sent unchanged, pass.
    expect(refuse({ name: "Bucles", notify: false, active: false })).toBeNull();
    expect(refuse({ crons: existing.crons, timezone: existing.timezone, prompt: existing.prompt })).toBeNull();
  });
});
