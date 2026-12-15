import { createRouterClient } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";
import { assertSpaceRoleAllows } from "./routes/context.js";

const adapters = vi.hoisted(() => ({ collectNeedsYou: vi.fn() }));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  collectNeedsYou: adapters.collectNeedsYou,
}));

const actor = { userId: "owner", spaceId: "space", email: "owner@example.test" };
const item = (key: string, level: "now" | "today") => ({
  key, kind: level === "now" ? "question" : "forgotten", level, botId: "bot1", botName: "Ana", botColor: "green",
  detail: null, count: 1, since: "2026-12-15T08:00:00.000Z", threadId: null,
});

function fixture() {
  const deps = { prisma: {}, jobs: { enqueue: vi.fn(), cancel: vi.fn() }, events: {} } as unknown as RouterDeps;
  return createRouterClient(createRouter(deps), { context: { actor, requestHeaders: new Headers() } as never });
}

beforeEach(() => adapters.collectNeedsYou.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe("needsYou.list", () => {
  it("answers not available and reads nothing while the operator switch is off", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "");
    expect(await fixture().needsYou.list({})).toEqual({ available: false, items: [], counts: { now: 0, today: 0 }, nextCursor: null });
    expect(adapters.collectNeedsYou).not.toHaveBeenCalled();
  });

  it("reads the caller's own scope and pages the ranked list", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "true");
    adapters.collectNeedsYou.mockResolvedValue([item("a", "now"), item("b", "now"), item("c", "today")]);
    const client = fixture();
    const first = await client.needsYou.list({ limit: 2 });
    expect(adapters.collectNeedsYou).toHaveBeenCalledWith(expect.anything(), { spaceId: "space", userId: "owner" });
    expect(first).toMatchObject({ available: true, counts: { now: 2, today: 1 }, nextCursor: "2" });
    expect(first.items.map((entry) => entry.key)).toEqual(["a", "b"]);
    const second = await client.needsYou.list({ limit: 2, cursor: "2" });
    expect(second.items.map((entry) => entry.key)).toEqual(["c"]);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses an unbounded page", async () => {
    vi.stubEnv("MYCELLIOS_CHIEF_OF_STAFF", "1");
    adapters.collectNeedsYou.mockResolvedValue([]);
    await expect(fixture().needsYou.list({ limit: 1000 })).rejects.toBeTruthy();
    expect(adapters.collectNeedsYou).not.toHaveBeenCalled();
  });

  it("is not reachable for a Space member, who only sees their own work in their own Space", () => {
    expect(() => assertSpaceRoleAllows("member", ["needsYou", "list"])).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertSpaceRoleAllows("owner", ["needsYou", "list"])).not.toThrow();
  });
});
