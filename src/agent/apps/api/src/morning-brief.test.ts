import { createRouterClient } from "@orpc/server";
import { MORNING_BRIEF_SOURCE } from "@mycellios/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";
import { assertSpaceRoleAllows } from "./routes/context.js";

const queued = vi.hoisted(() => ({ queueRoutineRun: vi.fn(), queueMorningBriefRun: vi.fn() }));
vi.mock("./routine-rerun.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routine-rerun.js")>()),
  queueRoutineRun: queued.queueRoutineRun,
  queueMorningBriefRun: queued.queueMorningBriefRun,
}));
const adapters = vi.hoisted(() => ({ updateMorningBrief: vi.fn() }));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  updateMorningBrief: adapters.updateMorningBrief,
}));

const actor = { userId: "owner", spaceId: "space", email: "owner@example.test" };

function fixture(options: { routine?: object | null; timezone?: string | null } = {}) {
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ timezone: options.timezone === undefined ? "Europe/Madrid" : options.timezone })) },
    bot: { findFirst: vi.fn(async () => ({ id: "bot1", thread: { id: "main" }, micoPreferences: { morningBrief: { enabled: true, hour: 8, days: "weekdays" } } })) },
    routine: {
      findFirst: vi.fn(async () => ({
        id: "r1", botId: "bot1", prompt: "brief", active: true, spaceId: "space", userId: "owner", watch: null, createdByTokenName: MORNING_BRIEF_SOURCE,
        createdByTokenId: null, name: "Morning brief", crons: ["7 8 * * 1-5"], timezone: "Europe/Madrid", notify: true, isolatedBrowser: false,
        whenPcAway: null, whenLimitReached: null, webhookEnabled: false, githubEnabled: false, messageProvider: null, modelProvider: null,
        modelId: null, thinkingLevel: null, watchState: null, lastRunAt: null, nextRunAt: null, createdAt: new Date("2026-11-01T00:00:00Z"),
        webhookEventType: null, webhookFilters: null, webhookSecrets: [], threadId: "main", thread: { botId: "bot1", groupId: null },
      })),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findMany: vi.fn(async () => (options.routine === null ? [] : [options.routine ?? { id: "r1", botId: "bot1", active: true, nextRunAt: null, timezone: "Europe/Madrid", crons: [] }])),
    },
    run: { findFirst: vi.fn(async () => ({ createdAt: new Date() })), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const deps = { prisma, jobs: { enqueue: vi.fn(), cancel: vi.fn() }, events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) } } as unknown as RouterDeps;
  const client = createRouterClient(createRouter(deps), { context: { actor, requestHeaders: new Headers() } as never });
  return { client, prisma };
}

beforeEach(() => {
  adapters.updateMorningBrief.mockReset();
  queued.queueRoutineRun.mockReset();
  queued.queueMorningBriefRun.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("morning brief API", () => {
  it("reports unavailable unless both switches are on, reading only the caller's own brief", async () => {
    const f = fixture();
    // Both unset: the Chief of Staff is on by default, the brief stays off.
    expect(await f.client.morningBrief.status()).toMatchObject({ available: false, enabled: true, botId: "bot1", timezone: "Europe/Madrid" });
    vi.stubEnv("MYCELLIOS_MORNING_BRIEF", "true");
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "false");
    expect(await f.client.morningBrief.status()).toMatchObject({ available: false });
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    expect(await f.client.morningBrief.status()).toMatchObject({ available: true });
    expect(f.prisma.routine.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { spaceId: "space", userId: "owner", createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
    }));
  });

  it("is not reachable for a Space member", () => {
    expect(() => assertSpaceRoleAllows("member", ["morningBrief", "status"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("admin", ["morningBrief", "update"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("owner", ["morningBrief", "update"])).not.toThrow();
  });

  it("updates with the caller's scope and a bounded patch, never the stored record", async () => {
    adapters.updateMorningBrief.mockResolvedValue({ ok: true });
    const f = fixture();
    await f.client.morningBrief.update({ botId: "bot1", enabled: true, hour: 9, days: "every_day" });
    expect(adapters.updateMorningBrief).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner" }, { botId: "bot1", enabled: true, hour: 9, days: "every_day" });
    await expect(f.client.morningBrief.update({ hour: 3 })).rejects.toBeTruthy();
    await expect(f.client.morningBrief.update({ hour: 12 })).rejects.toBeTruthy();
    await expect(f.client.morningBrief.update({ lastDate: "2026-12-14" } as never)).rejects.toBeTruthy();
    await expect(f.client.morningBrief.update({} as never)).rejects.toBeTruthy();
    expect(adapters.updateMorningBrief).toHaveBeenCalledTimes(1);
  });

  it("refuses a test run of the brief routine while either switch is off", async () => {
    vi.stubEnv("MYCELLIOS_MORNING_BRIEF", "true");
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "false");
    const f = fixture();
    await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(queued.queueRoutineRun).not.toHaveBeenCalled();
  });

  it.each([
    ["same_day", "CONFLICT"],
    ["nothing", "BAD_REQUEST"],
    ["no_timezone", "BAD_REQUEST"],
    ["paused", "BAD_REQUEST"],
    ["not_owner", "FORBIDDEN"],
    ["engine", "BAD_REQUEST"],
  ])("sends a test run of the brief through the person's daily admission, refusing %s with %s", async (code, expected) => {
    // Before: with both switches on, a test run went straight to an ordinary routine run, any number of times a day.
    vi.stubEnv("MYCELLIOS_MORNING_BRIEF", "true");
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    queued.queueMorningBriefRun.mockResolvedValueOnce({ ok: false, code });
    const f = fixture();
    await expect(f.client.routines.testRun({ routineId: "r1" })).rejects.toMatchObject({ code: expected });
    expect(queued.queueMorningBriefRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "owner", spaceId: "space" }), expect.objectContaining({ id: "r1", botId: "bot1" }));
    expect(queued.queueRoutineRun).not.toHaveBeenCalled();
  });

  it.each([
    ["off", "BAD_REQUEST"],
    ["not_found", "NOT_FOUND"],
    ["no_timezone", "BAD_REQUEST"],
    ["unreadable", "CONFLICT"],
    ["engine", "BAD_REQUEST"],
    ["failed", "BAD_REQUEST"],
  ])("answers a refusal (%s) with %s", async (code, expected) => {
    adapters.updateMorningBrief.mockResolvedValue({ ok: false, code });
    const f = fixture();
    await expect(f.client.morningBrief.update({ enabled: true })).rejects.toMatchObject({ code: expected });
  });

  it("turns the brief on or off from the routine list only through the brief's own change, under the person's lock", async () => {
    // Before: the list's toggle wrote the routine row directly, a second switch a move of the brief
    // could lose or undo (the move made the destination from the record it read).
    adapters.updateMorningBrief.mockResolvedValue({ ok: true });
    const f = fixture();
    await f.client.routines.update({ routineId: "r1", active: false });
    expect(adapters.updateMorningBrief).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner" }, { routineId: "r1", enabled: false });
    expect(f.prisma.routine.update).not.toHaveBeenCalled();
    // Its refusals are the brief's own (switches, time zone, engine).
    adapters.updateMorningBrief.mockResolvedValue({ ok: false, code: "engine" });
    const paused = { ...(await f.prisma.routine.findFirst()), active: false };
    f.prisma.routine.findFirst.mockResolvedValueOnce(paused);
    await expect(f.client.routines.update({ routineId: "r1", active: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(adapters.updateMorningBrief).toHaveBeenLastCalledWith(expect.anything(), { spaceId: "space", userId: "owner" }, { routineId: "r1", enabled: true });
  });

  it("sends the whole edit (routine read, on/off, name, notifications) as one change, and a refused one changes nothing", async () => {
    // Before: on/off went first without the routine it read, then the name and notifications in their own
    // write: after a move the other Mico's brief was turned off while the edit answered NOT_FOUND.
    adapters.updateMorningBrief.mockResolvedValue({ ok: true });
    const f = fixture();
    await f.client.routines.update({ routineId: "r1", active: false, name: "Buenos días", notify: false });
    expect(adapters.updateMorningBrief).toHaveBeenCalledTimes(1);
    expect(adapters.updateMorningBrief).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner" },
      { routineId: "r1", enabled: false, name: "Buenos días", notify: false });
    expect(f.prisma.routine.updateMany).not.toHaveBeenCalled();
    expect(f.prisma.routine.update).not.toHaveBeenCalled();
    adapters.updateMorningBrief.mockClear();
    adapters.updateMorningBrief.mockResolvedValue({ ok: false, code: "not_found" });
    await expect(f.client.routines.update({ routineId: "r1", active: false, notify: false })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(adapters.updateMorningBrief).toHaveBeenCalledTimes(1);
    expect(f.prisma.routine.updateMany).not.toHaveBeenCalled();
  });
});
