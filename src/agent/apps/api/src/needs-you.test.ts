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
    expect(await fixture().needsYou.list({})).toEqual({ available: false, items: [], counts: { now: 0, today: 0 }, nextCursor: null, truncated: false });
    expect(adapters.collectNeedsYou).not.toHaveBeenCalled();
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
