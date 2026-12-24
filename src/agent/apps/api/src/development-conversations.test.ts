import { beforeEach, expect, it, vi } from "vitest";
const { getBot } = vi.hoisted(() => ({ getBot: vi.fn() }));
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<object>()),
  createRepos: () => ({ getBot }),
}));
import { resolveThreadTarget } from "./thread-target.js";
import { developmentRoutes } from "./routes/development.js";
const actor = { userId: "owner", spaceId: "space" } as never;
beforeEach(() => {
  getBot.mockReset();
  getBot.mockResolvedValue({ id: "mico", thread: { id: "primary" } });
});
it("resolves the same Mico with an owned task thread and keeps its primary conversation", async () => {
  const findFirst = vi.fn().mockResolvedValue({ id: "task-thread" });
  const target = await resolveThreadTarget({ thread: { findFirst } } as never, actor, {
    botId: "mico",
    taskThreadId: "task-thread",
  });
  expect(target).toMatchObject({
    botId: "mico",
    threadId: "task-thread",
    projectSessionId: "task-thread",
    bot: { thread: { id: "primary" } },
  });
  expect(findFirst).toHaveBeenCalledWith({
    where: { id: "task-thread", taskBotId: "mico", userId: "owner", spaceId: "space" },
  });
});
it("never substitutes the main chat for another owner's or Mico's task", async () => {
  await expect(
    resolveThreadTarget(
      { thread: { findFirst: vi.fn().mockResolvedValue(null) } } as never,
      actor,
      { botId: "mico", taskThreadId: "foreign" },
    ),
  ).rejects.toThrow();
});
it("keeps ordinary Mico chat targets unchanged", async () => {
  const target = await resolveThreadTarget({} as never, actor, { botId: "mico" });
  expect(target.threadId).toBe("primary");
});
const ROUTES = ["directList", "directRead", "directModels", "directSend", "open", "rename", "list", "requests", "status", "projects", "saveProject", "removeProject", "projectTask", "primaryRun", "archive", "restore", "remove", "branch"];
function routesFor(prisma: object) {
  const handler = { handler: (fn: unknown) => fn };
  const routes = developmentRoutes({
    deps: { prisma },
    authed: { development: Object.fromEntries(ROUTES.map((name) => [name, handler])) },
  } as never);
  return routes.development as unknown as Record<string, (v: unknown) => Promise<any>>;
}
function fixture(row: object) {
  const prisma = { thread: {
    createMany: vi.fn(),
    findUniqueOrThrow: vi.fn().mockResolvedValue(row),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  } };
  const routes = routesFor(prisma);
  return { prisma, open: routes.open!, rename: routes.rename! };
}
it("opens an idempotent separate thread on the existing Mico without copying its configuration", async () => {
  const f = fixture({ id: "task-thread", taskBotId: "mico", projectKey: "project" });
  await expect(
    f.open({
      context: { actor },
      input: { botId: "mico", projectKey: "project", taskKey: "task", title: "Change" },
    }),
  ).resolves.toEqual({ threadId: "task-thread" });
  expect(getBot).toHaveBeenCalledWith(actor, "mico");
  expect(f.prisma.thread.createMany).toHaveBeenCalledWith({
    data: [{
      spaceId: "space",
      userId: "owner",
      taskBotId: "mico",
      projectKey: "project",
      taskKey: "task",
      title: "Change",
      titleSource: "user",
      startedBy: "user",
    }],
    skipDuplicates: true,
  });
  expect(f.prisma.thread.findUniqueOrThrow).toHaveBeenCalledWith({
    where: { spaceId_userId_taskKey: { spaceId: "space", userId: "owner", taskKey: "task" } },
    select: { id: true, taskBotId: true, projectKey: true },
  });
});
it("does not reassign an existing task to a different Mico or project", async () => {
  const f = fixture({ id: "task-thread", taskBotId: "other", projectKey: "project" });
  await expect(
    f.open({
      context: { actor },
      input: { botId: "mico", projectKey: "project", taskKey: "task", title: "Change" },
    }),
  ).rejects.toThrow("different Mico");
});

it("does not create conversations after removing a project and keeps exact retries addressable", async () => {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ archivedAt: new Date() }]),
    thread: { createMany: vi.fn(), findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "existing" }) },
  };
  const prisma = { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  const open = routesFor(prisma).open!;
  const input = { botId: "mico", taskKey: "task", projectKey: "project:app" };

  await expect(open({ context: { actor }, input })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(open({ context: { actor }, input })).resolves.toEqual({ threadId: "existing" });
  expect(tx.$queryRaw.mock.calls[0]!.slice(1)).toEqual(["app", "owner", "space"]);
  expect(tx.thread.findFirst).toHaveBeenCalledWith({
    where: { userId: "owner", spaceId: "space", projectKey: "project:app", taskKey: "task", taskBotId: "mico" },
    select: { id: true },
  });
  expect(tx.thread.createMany).not.toHaveBeenCalled();
});

it("creates an untitled conversation without inventing a permanent title", async () => {
  const f=fixture({id:"task-thread",taskBotId:"mico",projectKey:"mico:mico"});
  await f.open({context:{actor},input:{botId:"mico",projectKey:"mico:mico",taskKey:"mico-task:mico:new"}});
  expect(f.prisma.thread.createMany).toHaveBeenCalledWith({
    data: [expect.objectContaining({ title: null, titleSource: null, startedBy: "user" })],
    skipDuplicates: true,
  });
});

it("lists each side thread's kind, archive, live state, outcome and who opened it", async () => {
  const at = (iso: string) => new Date(iso);
  const base = { taskBotId: "mico", titleSource: null, startedBy: null, outcome: null, lastError: null, archivedAt: null,
    deleteAfter: null, createdAt: at("2026-11-20T10:00:00Z"), updatedAt: at("2026-11-21T10:00:00Z"), activeStatuses: null };
  const rows = [
    { ...base, id: "chat", projectKey: "mico:mico", taskKey: "mico-task:mico:one", title: "Plan", titleSource: "user", startedBy: "user", activeStatuses: ["running"] },
    { ...base, id: "daily", projectKey: "routine:r1", taskKey: "routine:r1", title: null, outcome: "failed", lastError: "Provider refused" },
    { ...base, id: "flow", projectKey: "workflow:f1", taskKey: "workflow:e1:mico", title: "Step", activeStatuses: ["queued", "waiting_input"] },
    { ...base, id: "helper", projectKey: "work:root", taskKey: "delegation:k1", title: "Check", outcome: "completed", titleSource: "auto" },
    { ...base, id: "old", projectKey: "mico:mico", taskKey: "mico-task:mico:two", title: "Done", archivedAt: at("2026-11-21T09:00:00Z"), outcome: "interrupted" },
    { ...base, id: "gone", projectKey: "mico:mico", taskKey: "mico-task:mico:three", title: "Bye", deleteAfter: at("2026-11-22T10:00:06Z"), outcome: "bogus" },
  ];
  const prisma = { $queryRaw: vi.fn().mockResolvedValue(rows) };
  const listed = await routesFor(prisma).list!({ context: { actor }, input: { botId: "mico" } });
  expect(listed.map((row: any) => [row.threadId, row.kind, row.archived, row.state, row.outcome, row.startedBy, row.titleSource])).toEqual([
    ["chat", "conversation", false, "running", null, "user", "user"],
    ["daily", "routine", false, "idle", "failed", "routine", null],
    ["flow", "workflow", false, "waiting", null, "routine", null],
    ["helper", "delegation", false, "idle", "completed", "delegation", "auto"],
    ["old", "conversation", true, "closed", "interrupted", "user", null],
    ["gone", "conversation", false, "closed", null, "user", null],
  ]);
  expect(listed[1]).toMatchObject({ title: "", lastError: "Provider refused", archivedAt: null, deleteAfter: null,
    createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-21T10:00:00.000Z" });
  expect(listed[4].archivedAt).toBe("2026-11-21T09:00:00.000Z");
  expect(listed[5].deleteAfter).toBe("2026-11-22T10:00:06.000Z");
  // The query is fenced by owner, Space and Mico.
  const sql = prisma.$queryRaw.mock.calls[0]!;
  expect(sql.slice(1)).toEqual(expect.arrayContaining(["space", "owner", "mico"]));
});

it("renames only a conversation owned by this account, Space and Mico, as a title of the person's", async () => {
  const f=fixture({});
  await expect(f.rename({context:{actor},input:{botId:"mico",taskThreadId:"task-thread",title:"  Mi título "}})).resolves.toEqual({threadId:"task-thread",title:"Mi título"});
  // The person's own conversations and the ones their Mico opened for them; never routine or delegated threads.
  expect(f.prisma.thread.updateMany).toHaveBeenCalledWith({where:{id:"task-thread",userId:"owner",spaceId:"space",taskBotId:"mico",deleteAfter:null,
    OR:[{projectKey:"mico:mico",taskKey:{startsWith:"mico-task:mico:"}},{startedBy:"agent"}]},data:{title:"Mi título",titleSource:"user"}});
  f.prisma.thread.updateMany.mockResolvedValue({count:0});
  await expect(f.rename({context:{actor},input:{botId:"mico",taskThreadId:"foreign",title:"No"}})).rejects.toThrow();
});

it.each(["", "   ", "x".repeat(121), "Dos\nlíneas"])("refuses the title %j with an explanation before touching the thread", async (title) => {
  const f=fixture({});
  await expect(f.rename({context:{actor},input:{botId:"mico",taskThreadId:"task-thread",title}}))
    .rejects.toMatchObject({code:"BAD_REQUEST",message:expect.stringContaining("1 to 120 characters")});
  expect(f.prisma.thread.updateMany).not.toHaveBeenCalled();
});

it("mirrors the pending requests of the Mico's open conversations, after checking the Mico", async () => {
  const at = new Date("2026-11-22T10:00:00.000Z");
  const queryRaw = vi.fn().mockResolvedValue([
    { threadId: "asks", title: "Choose a supplier", runId: "run-ask", status: "waiting_input", updatedAt: at },
    { threadId: "screen", title: "Fill the form", runId: "run-screen", status: "waiting_takeover", updatedAt: at },
    { threadId: "lost", title: null, runId: "run-lost", status: "waiting_input", updatedAt: at },
  ]);
  const ask = { kind: "ask", text: "Which supplier?", status: "pending" };
  const findMany = vi.fn().mockResolvedValue([
    { id: "m2", threadId: "asks", runId: "run-ask", createdAt: at, blocks: [{ kind: "text", text: "Two offers" }, ask] },
    { id: "m1", threadId: "asks", runId: "run-ask", createdAt: at, blocks: [{ kind: "ask", text: "Old", status: "answered" }] },
  ]);
  const routes = routesFor({ $queryRaw: queryRaw, message: { findMany } });
  const requests = await routes.requests!({ context: { actor }, input: { botId: "mico" } });
  expect(getBot).toHaveBeenCalledWith(actor, "mico");
  expect(requests).toEqual([
    { threadId: "asks", title: "Choose a supplier", runId: "run-ask", messageId: "m2", kind: "question", block: ask, createdAt: at.toISOString() },
    { threadId: "screen", title: "Fill the form", runId: "run-screen", messageId: null, kind: "takeover", block: null, createdAt: at.toISOString() },
    { threadId: "lost", title: "", runId: "run-lost", messageId: null, kind: "question", block: null, createdAt: at.toISOString() },
  ]);
  // Only the waiting runs' own bot messages are read, through the client that decrypts them.
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { threadId: { in: ["asks", "lost"] }, runId: { in: ["run-ask", "run-lost"] }, role: "bot" },
  }));
  getBot.mockRejectedValueOnce(new Error("not found"));
  await expect(routes.requests!({ context: { actor }, input: { botId: "someone-else" } })).rejects.toThrow("not found");
});

it("lists the source of a branch, and nothing of the kind for other conversations", async () => {
  const base = { taskBotId: "mico", projectKey: "mico:mico", titleSource: "auto", outcome: null, lastError: null, archivedAt: null,
    deleteAfter: null, createdAt: new Date(0), updatedAt: new Date(0), activeStatuses: null, branchedFromThreadId: null };
  const prisma = { $queryRaw: vi.fn().mockResolvedValue([
    { ...base, id: "copy", taskKey: "mico-task:mico:branch:r1", title: "Plan #2", startedBy: "branch", branchedFromThreadId: "plan" },
    { ...base, id: "orphan", taskKey: "mico-task:mico:branch:r2", title: "Plan #3", startedBy: "branch" },
    { ...base, id: "plan", taskKey: "mico-task:mico:one", title: "Plan", startedBy: "user" },
  ]) };
  const listed = await routesFor(prisma).list!({ context: { actor }, input: { botId: "mico" } });
  expect(listed.map((row: any) => [row.threadId, row.kind, row.startedBy, row.branchedFromThreadId])).toEqual([
    ["copy", "conversation", "branch", "plan"],
    ["orphan", "conversation", "branch", null],
    ["plan", "conversation", "user", undefined],
  ]);
});

it("explains a refused branch with a status that says whose move it is, after checking the Mico", async () => {
  const { ConversationBranchError } = await import("@mycellios/db");
  const { branchErrorToRpc } = await import("./conversation-branch.js");
  const status = (code: ConstructorParameters<typeof ConversationBranchError>[0]) =>
    (branchErrorToRpc(new ConversationBranchError(code, `refused ${code}`)) as { code: string; message: string });
  expect([status("not_found").code, status("busy").code, status("deleting").code, status("changed").code]).toEqual(["NOT_FOUND", "CONFLICT", "CONFLICT", "CONFLICT"]);
  expect([status("message").code, status("source").code, status("too_large").code]).toEqual(["BAD_REQUEST", "BAD_REQUEST", "BAD_REQUEST"]);
  expect(status("busy").message).toBe("refused busy");
  const other = new Error("boom");
  expect(branchErrorToRpc(other)).toBe(other);
  getBot.mockRejectedValueOnce(new Error("not found"));
  await expect(routesFor({}).branch!({ context: { actor }, input: { botId: "someone-else", messageId: "m", requestId: "00000000-0000-4000-8000-000000000000" } }))
    .rejects.toThrow("not found");
});
