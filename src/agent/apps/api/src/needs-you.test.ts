import { createRouterClient } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";
import { assertSpaceRoleAllows } from "./routes/context.js";
import { NEEDS_YOU_UPDATES_PER_MINUTE, resetNeedsYouRateLimit } from "./routes/needs-you.js";

// The list's reads are replaced; `update` runs the real adapter on a database with nothing in it.
const adapters = vi.hoisted(() => ({ collectNeedsYou: vi.fn() }));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  needsYouView: (_prisma: unknown, scope: unknown) =>
    adapters.collectNeedsYou(_prisma, scope).then((found: { items: unknown[]; truncated: boolean }) => ({ held: [], ...found })),
}));

const actor = { userId: "owner", spaceId: "space", email: "owner@example.test" };
const item = (key: string, level: "now" | "today") => ({
  key, kind: level === "now" ? "question" : "forgotten", level, botId: "bot1", botName: "Ana", botColor: "green",
  detail: null, count: 1, since: "2026-12-15T08:00:00.000Z", threadId: null,
});

/** A database with no rows: every read finds nothing and every write is counted. */
function emptyDatabase() {
  return {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 1),
    bot: { findMany: vi.fn(async () => []) },
    message: { findMany: vi.fn(async () => []) },
    needsYouItemState: { findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  };
}

function fixture(prisma: object = {}) {
  const deps = { prisma, jobs: { enqueue: vi.fn(), cancel: vi.fn() }, events: {} } as unknown as RouterDeps;
  return createRouterClient(createRouter(deps), { context: { actor, requestHeaders: new Headers() } as never });
}

beforeEach(() => {
  adapters.collectNeedsYou.mockReset();
  resetNeedsYouRateLimit();
});
afterEach(() => vi.unstubAllEnvs());

describe("needsYou.list", () => {
  it("answers not available and reads nothing while the operator switch is off", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "false");
    expect(await fixture().needsYou.list({})).toEqual({ available: false, items: [], counts: { now: 0, today: 0 }, nextCursor: null, truncated: false });
    expect(adapters.collectNeedsYou).not.toHaveBeenCalled();
  });

  it("offers the actions and the held-back items while on", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    adapters.collectNeedsYou.mockResolvedValue({ items: [item("a", "now")], truncated: false });
    expect(await fixture().needsYou.list({})).toMatchObject({ available: true, actions: true, held: [] });
  });

  it("reads the caller's own scope and pages the ranked list", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    adapters.collectNeedsYou.mockResolvedValue({ items: [item("a", "now"), item("b", "now"), item("c", "today")], truncated: false });
    const client = fixture();
    const first = await client.needsYou.list({ limit: 2 });
    expect(adapters.collectNeedsYou).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner" });
    expect(first).toMatchObject({ available: true, counts: { now: 2, today: 1 }, nextCursor: "question|1797321600000|b", truncated: false });
    expect(first.items.map((entry) => entry.key)).toEqual(["a", "b"]);
    const second = await client.needsYou.list({ limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((entry) => entry.key)).toEqual(["c"]);
    expect(second.nextCursor).toBeNull();
  });

  it("continues after the last item shown when the list changed between pages", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    adapters.collectNeedsYou.mockResolvedValue({ items: [item("a", "now"), item("b", "now"), item("c", "today")], truncated: false });
    const client = fixture();
    const first = await client.needsYou.list({ limit: 2 });
    // "a" was answered meanwhile: an index cursor would skip "c".
    adapters.collectNeedsYou.mockResolvedValue({ items: [item("b", "now"), item("c", "today")], truncated: false });
    const second = await client.needsYou.list({ limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((entry) => entry.key)).toEqual(["c"]);
  });

  it("says on every page when a source was cut", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    adapters.collectNeedsYou.mockResolvedValue({ items: [item("a", "now"), item("b", "today")], truncated: true });
    const client = fixture();
    const first = await client.needsYou.list({ limit: 1 });
    expect(first).toMatchObject({ truncated: true });
    expect(await client.needsYou.list({ limit: 1, cursor: first.nextCursor! })).toMatchObject({ truncated: true });
  });

  it("refuses an unbounded page or cursor", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "1");
    adapters.collectNeedsYou.mockResolvedValue({ items: [], truncated: false });
    const client = fixture();
    const outcomes = await Promise.allSettled([client.needsYou.list({ limit: 1000 }), client.needsYou.list({ cursor: "x".repeat(300) })]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
    expect(adapters.collectNeedsYou).not.toHaveBeenCalled();
  });

  it("is not reachable for a Space member, who only sees their own work in their own Space", () => {
    expect(() => assertSpaceRoleAllows("member", ["needsYou", "list"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("owner", ["needsYou", "list"])).not.toThrow();
  });
});

describe("needsYou.update", () => {
  const input = { key: "run:abc", since: "2026-12-15T08:00:00.000Z", action: "done" as const, kind: "question" as const, count: 1 };

  it("answers not available and touches nothing while the operator switch is off", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "0");
    const prisma = emptyDatabase();
    expect(await fixture(prisma).needsYou.update(input)).toEqual({ available: false, changed: false });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.needsYouItemState.findMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it("refuses an item the caller does not see now (another person's, gone or invented) without writing", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    const prisma = emptyDatabase();
    await expect(fixture(prisma).needsYou.update(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The caller's own list was read, after the caller's own saved choices (read first, so the cleanup only
    // judges rows older than that list); nothing was locked, written or deleted.
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.needsYouItemState.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.needsYouItemState.findMany.mock.invocationCallOrder[0]).toBeLessThan(prisma.$queryRaw.mock.invocationCallOrder[0]!);
    expect(prisma.$queryRaw.mock.calls.flat().join(" ")).not.toContain("pg_advisory_xact_lock");
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.needsYouItemState.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses malformed keys, times and actions before reading", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    const prisma = emptyDatabase();
    const client = fixture(prisma);
    const outcomes = await Promise.allSettled([
      client.needsYou.update({ ...input, key: "x".repeat(300) }),
      client.needsYou.update({ ...input, key: "secret:abc" }),
      client.needsYou.update({ ...input, since: "yesterday" }),
      client.needsYou.update({ ...input, action: "delete" as never }),
      client.needsYou.update({ ...input, kind: "secret" as never }),
      client.needsYou.update({ ...input, count: 0 }),
      client.needsYou.update({ key: input.key, since: input.since, action: input.action } as never),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(Array(7).fill("rejected"));
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("limits how often one person changes the list", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    const prisma = emptyDatabase();
    const client = fixture(prisma);
    for (let index = 0; index < NEEDS_YOU_UPDATES_PER_MINUTE; index += 1) {
      await expect(client.needsYou.update(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const reads = prisma.$queryRaw.mock.calls.length;
    await expect(client.needsYou.update(input)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(prisma.$queryRaw.mock.calls.length).toBe(reads);
  });

  it("is not reachable for a Space member", () => {
    expect(() => assertSpaceRoleAllows("member", ["needsYou", "update"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("owner", ["needsYou", "update"])).not.toThrow();
  });
});
