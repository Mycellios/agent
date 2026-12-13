import { ORPCError } from "@orpc/server";
import { MODEL_REQUIRED_SEND_ERROR } from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A plain function, not a vi.fn: the spy's own bookkeeping reports a rejected call as unhandled.
const calls: unknown[][] = [];
let behavior: () => Promise<unknown> = async () => ({});
const start = (...args: unknown[]) => { calls.push(args); return behavior(); };
vi.mock("@mycellios/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/db")>()),
  runAsTenant: (_actor: unknown, run: () => unknown) => run(),
}));
let needsModel = false;
vi.mock("./routes/shared.js", () => ({ modelSetup: async () => ({ needsModel }) }));
vi.mock("./task-conversation.js", () => ({ startTaskConversation: (...args: unknown[]) => start(...args) }));
import { createBrowserXAgent, xClientNonce } from "./browser-x-agent.js";
import { BrowserXReceiveError } from "./browser-x-relay.js";

const actor = { userId: "user-1", spaceId: "space-1" } as never;
const ID = "11111111-1111-4111-8111-111111111111";

type Row = { id: string; createdAt: Date; archivedAt: Date | null; spawnKey: string; agentEngine?: string };
const xMico = (id: string, createdAt: string, agentEngine = "pi"): Row => ({ id, createdAt: new Date(createdAt), archivedAt: null, spawnKey: `template:x-replies:${id}`, agentEngine });
function deps(rows: Array<{ botId: string }>, bots: Row[] = [xMico("bot-x", "2026-01-01T00:00:00Z")]) {
  const findMany = vi.fn(async (_args: unknown) => bots);
  const queryRaw = vi.fn(async () => rows);
  return { findMany, queryRaw, deps: { prisma: { bot: { findMany }, $queryRaw: queryRaw } } as never };
}

beforeEach(() => { calls.length = 0; behavior = async () => ({}); needsModel = false; });

describe("the X Mico lookup", () => {
  it("looks only at the caller's own active Micos made from the X template, whoever owns the Space", async () => {
    const d = deps([]);
    expect(await createBrowserXAgent(d.deps).findXAgent(actor)).toEqual({ id: "bot-x", needsModel: false });
    expect(d.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { spaceId: "space-1", userId: "user-1", archivedAt: null, spawnKey: { startsWith: "template:x-replies:" } },
    }));
    const member = { userId: "member-2", spaceId: "space-1" } as never;
    await createBrowserXAgent(d.deps).findXAgent(member);
    expect(d.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "member-2" }) }));
  });

  it("reports nothing when the person has no X Mico", async () => {
    expect(await createBrowserXAgent(deps([], []).deps).findXAgent(actor)).toBeNull();
  });

  it("picks the oldest of several, as the app does", async () => {
    const d = deps([], [xMico("newer", "2026-03-01T00:00:00Z"), xMico("oldest", "2026-01-01T00:00:00Z"), xMico("middle", "2026-02-01T00:00:00Z")]);
    expect((await createBrowserXAgent(d.deps).findXAgent(actor))?.id).toBe("oldest");
  });

  it("needs a model on the built-in engine only while none is configured", async () => {
    needsModel = true;
    expect(await createBrowserXAgent(deps([]).deps).findXAgent(actor)).toEqual({ id: "bot-x", needsModel: true });
    expect(await createBrowserXAgent(deps([], [xMico("bot-x", "2026-01-01T00:00:00Z", "codex")]).deps).findXAgent(actor)).toEqual({ id: "bot-x", needsModel: false });
    needsModel = false;
    expect(await createBrowserXAgent(deps([]).deps).findXAgent(actor)).toEqual({ id: "bot-x", needsModel: false });
  });
});

describe("handing a post to the Mico", () => {
  it("starts the conversation under the id's retry key and reports a first receipt", async () => {
    const d = deps([]);
    expect(await createBrowserXAgent(d.deps).receive(actor, { botId: "bot-x", clientMessageId: ID, text: "hello" })).toEqual({ duplicate: false });
    expect(calls).toEqual([[d.deps, actor, { botId: "bot-x", text: "hello", clientNonce: xClientNonce(ID) }]]);
  });

  it("answers a repeat from the first receipt: the same retry key, marked as a duplicate", async () => {
    const d = deps([{ botId: "bot-x" }]);
    expect(await createBrowserXAgent(d.deps).receive(actor, { botId: "bot-x", clientMessageId: ID, text: "hello" })).toEqual({ duplicate: true });
    expect((calls[0]![2] as { clientNonce: string }).clientNonce).toBe(xClientNonce(ID));
  });

  it("names the setup problem and says whether the conversation already exists", async () => {
    const d = deps([{ botId: "bot-x" }]);
    behavior = async () => { throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR }); };
    const failure = await createBrowserXAgent(d.deps).receive(actor, { botId: "bot-x", clientMessageId: ID, text: "hello" }).catch((error) => error);
    expect(failure).toBeInstanceOf(BrowserXReceiveError);
    expect([failure.code, failure.reached]).toEqual(["model_required", false]);
    const none = deps([]);
    behavior = async () => { throw new Error("boom"); };
    const other = await createBrowserXAgent(none.deps).receive(actor, { botId: "bot-x", clientMessageId: ID, text: "x" }).catch((error) => error);
    expect([other.code, other.reached]).toEqual(["failed", false]);
  });
});
