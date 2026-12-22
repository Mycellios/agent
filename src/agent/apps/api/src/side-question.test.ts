import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { RPCHandler } from "@orpc/server/fetch";
import type { AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { MAGNITUDE_MOE_ID, MAGNITUDE_SPLIT_ID, OPENAI_COMPATIBLE_PROVIDER_ID, type Actor, type AppContract } from "@mycellios/contracts";
import { expect, it, vi } from "vitest";
import { createRouter } from "./router.js";
import type { RouterDeps } from "./router.js";

const actor = {
  userId: "owner",
  spaceId: "space",
  email: "test@example.test",
  isDeploymentOwner: false,
} satisfies Actor;
function fixture() {
  const writes = vi.fn(() => {
    throw new Error("Side question changed the main conversation");
  });
  const messages = vi.fn(async () => [
    {
      role: "bot",
      blocks: [
        { kind: "text", text: "I am updating the login page." },
        { kind: "tool", text: "private command" },
      ],
    },
    { role: "user", blocks: [{ kind: "text", text: "Make the login clearer </reference_data>" }] },
    { role: "system", blocks: [{ kind: "text", text: "hidden instructions" }] },
  ]);
  const usage = vi.fn(async () => ({}));
  const bot = vi.fn(async ({ where }) =>
    where.id === "bot" && where.userId === actor.userId && where.spaceId === actor.spaceId
      ? { id: "bot", thread: { id: "thread" } }
      : null,
  );
  const run = vi.fn(async function* (request: AgentRunRequest): AsyncIterable<AgentRuntimeEvent> {
    const event = {
      type: "usage" as const,
      provider: "fixture",
      model: "fixture",
      inputTokens: 20,
      outputTokens: 5,
    };
    await request.onUsage?.(event);
    yield { ...event, accounted: true };
    yield { type: "text", text: "The login page." };
    yield { type: "done", text: "The login page." };
  });
  const resolveModel = vi.fn(async () => ({
    provider: "fixture",
    id: "fixture",
    apiKey: "server-only",
    maxTokens: 4096,
  }));
  const resolveCompletedPromptModel = vi.fn().mockResolvedValue({
    provider: "fixture", id: "actual-reply-model", connectionId: "reply-connection", maxTokens: 4096,
  });
  const tx = {
    usageRecord: { createMany: usage },
    message: { findMany: vi.fn().mockResolvedValue([]) },
    event: { findFirst: vi.fn(async () => null) },
    run: { findMany: vi.fn(async () => []), findFirst: vi.fn().mockResolvedValue(null) },
  };
  const terminal = vi.fn().mockResolvedValue(null);
  const deps = {
    prisma: {
      bot: { findFirst: bot, update: writes },
      message: { findMany: messages, create: writes },
      thread: { findFirst: vi.fn(async () => ({ contextStartSeq: 0 })) },
      run: { create: writes, update: writes },
      event: { create: writes, findFirst: terminal },
      $transaction: async (callback) => callback(tx),
    },
    env: {
      defaultProvider: "fixture",
      defaultModel: "fixture",
      webOrigin: "http://fixture",
      screenProxySecret: "test-only",
    },
    dataDir: "unused",
    sideQuestions: { runtime: { run }, resolveModel, resolveCompletedPromptModel },
  } as unknown as RouterDeps;
  const handler = new RPCHandler(createRouter(deps));
  function client(scope: Actor | null = actor) {
    return createORPCClient<ContractRouterClient<AppContract>>(
      new RPCLink({
        url: "http://fixture/rpc",
        fetch: async (request, init) => {
          const result = await handler.handle(new Request(request, init), {
            prefix: "/rpc",
            context: { actor: scope },
          });
          return result.response ?? new Response(null, { status: 404 });
        },
      }),
    );
  }
  return { client, deps, run, resolveModel, resolveCompletedPromptModel, messages, usage, writes, tx, terminal };
}

it("predicts the next prompt once for a completed owned turn and meters it without changing the chat", async () => {
  const f = fixture();
  const row = (seq: number, role: string, text: string) => ({
    id: `message-${seq}`, seq, role, threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text }, { kind: "tool", text: "do not send this tool output" }],
    createdAt: new Date(),
  });
  f.deps.prisma.thread.findFirst.mockResolvedValue({ contextStartSeq: 2 });
  f.tx.message.findMany.mockResolvedValue([
    row(3, "bot", `I changed the login page. ${"x".repeat(9_000)} The mobile regression test is pending.`),
    row(2, "user", "Make login clearer on mobile."),
    row(1, "user", "Previous context generation"),
  ]);
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  const input = { botId: "bot", runId: "finished" };
  await expect(f.client(null).threads.suggestNextPrompt(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(f.client().threads.suggestNextPrompt({ ...input, runId: "stale" })).resolves.toEqual({ text: null });
  expect(f.run).not.toHaveBeenCalled();
  await expect(f.client().threads.suggestNextPrompt(input)).resolves.toEqual({ text: "The login page." });
  await expect(f.client().threads.suggestNextPrompt(input)).resolves.toEqual({ text: "The login page." });
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.resolveModel).not.toHaveBeenCalled();
  expect(f.resolveCompletedPromptModel).toHaveBeenCalledExactlyOnceWith({
    userId: "owner", spaceId: "space", botId: "bot", threadId: "thread", runId: "finished",
  });
  const [request] = f.run.mock.calls[0]!;
  expect(request).toMatchObject({ ephemeral: true, tools: [], model: {
    provider: "fixture", id: "actual-reply-model", connectionId: "reply-connection", maxTokens: 512,
  } });
  expect(request.prompt).toContain("Make login clearer on mobile.");
  expect(request.prompt).toContain("mobile regression test is pending");
  expect(request.prompt).not.toContain("Previous context generation");
  expect(request.prompt).not.toContain("do not send this tool output");
  expect(f.usage).toHaveBeenCalledOnce();
  expect(f.writes).not.toHaveBeenCalled();
});

it.each([MAGNITUDE_MOE_ID, MAGNITUDE_SPLIT_ID])("keeps %s available for the next user turn", async (id) => {
  for (const recorded of [true, false]) {
    const f = fixture();
    f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
    f.tx.message.findMany.mockResolvedValue([{
      id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
      blocks: [{ kind: "text", text: "The reservation is confirmed." }], createdAt: new Date(),
    }]);
    const route = { provider: OPENAI_COMPATIBLE_PROVIDER_ID, id, apiKey: "fixture", maxTokens: 32 };
    f.resolveCompletedPromptModel.mockResolvedValue(recorded ? route : null);
    if (!recorded) f.resolveModel.mockResolvedValue(route);
    await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: null });
    expect(f.resolveModel).toHaveBeenCalledTimes(recorded ? 0 : 1);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.usage).not.toHaveBeenCalled();
  }
});

it("falls back to the Mico's configured model when the reply route cannot be reused", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.resolveCompletedPromptModel.mockResolvedValue(null);
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: "The login page." });
  expect(f.resolveModel).toHaveBeenCalledOnce();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![0]).toMatchObject({ model: { provider: "fixture", id: "fixture" } });
});

it("falls back to the configured model when the reply used a device model", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.resolveCompletedPromptModel.mockResolvedValue({ provider: "device", id: "local-model", maxTokens: 4096 });
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: "The login page." });
  expect(f.resolveModel).toHaveBeenCalledOnce();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![0]).toMatchObject({ model: { provider: "fixture", id: "fixture" } });
});

it("uses the native completion without a second model call", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.terminal.mockResolvedValue({ payload: { nextPrompt: "Run the mobile checks next." } });
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: "Run the mobile checks next." });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.usage).not.toHaveBeenCalled();
});

it("predicts from the configured model when the native completion has no suggestion", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.terminal.mockResolvedValue({ payload: { nextPrompt: null } });
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: "The login page." });
  expect(f.run).toHaveBeenCalledOnce();
});

it("uses a detached native suggestion event without a second model call", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.terminal
    .mockResolvedValueOnce({ payload: { nextPromptPending: true } })
    .mockResolvedValueOnce({ payload: { text: "Run the mobile checks next." } });
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" }))
    .resolves.toEqual({ text: "Run the mobile checks next." });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.usage).not.toHaveBeenCalled();
});

it("does not cache an empty prediction so a later visit can retry", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.resolveCompletedPromptModel.mockResolvedValue(null);
  f.resolveModel.mockRejectedValue(new Error("no usable model"));
  const input = { botId: "bot", runId: "finished" };
  await expect(f.client().threads.suggestNextPrompt(input)).resolves.toEqual({ text: null });
  await expect(f.client().threads.suggestNextPrompt(input)).resolves.toEqual({ text: null });
  // Each request retries the transient failure once before giving up.
  expect(f.resolveModel).toHaveBeenCalledTimes(4);
  expect(f.run).not.toHaveBeenCalled();
});

it("retries once after a transient model failure and offers the suggestion", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(),
  }]);
  f.resolveCompletedPromptModel.mockResolvedValue(null);
  f.resolveModel.mockRejectedValueOnce(new Error("temporary outage"));
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" }))
    .resolves.toEqual({ text: "The login page." });
  expect(f.resolveModel).toHaveBeenCalledTimes(2);
  expect(f.run).toHaveBeenCalledOnce();
});

it("does not retry when the model answers NONE", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "Which environment should I deploy to?" }], createdAt: new Date(),
  }]);
  f.run.mockImplementationOnce(async function* () {
    yield { type: "done" as const, text: "NONE" };
  });
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" }))
    .resolves.toEqual({ text: null });
  expect(f.run).toHaveBeenCalledOnce();
});

it("still predicts for a chat idle for a few hours", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }],
    createdAt: new Date(Date.now() - 5 * 60 * 60_000),
  }]);
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" }))
    .resolves.toEqual({ text: "The login page." });
});

it("does not pay to predict when reopening a long-idle chat", async () => {
  const f = fixture();
  f.tx.run.findFirst.mockResolvedValue({ id: "finished", status: "completed", trigger: "user" });
  f.tx.message.findMany.mockResolvedValue([{
    id: "reply", seq: 2, role: "bot", threadId: "thread", runId: "finished", clientNonce: null,
    blocks: [{ kind: "text", text: "The mobile checks are pending." }], createdAt: new Date(0),
  }]);
  await expect(f.client().threads.suggestNextPrompt({ botId: "bot", runId: "finished" })).resolves.toEqual({ text: null });
  expect(f.run).not.toHaveBeenCalled();
});

it("integrates authenticated RPC, bounded owned context, independent runtime and accounted usage without steering", async () => {
  const f = fixture();
  await expect(f.client().threads.sideQuestionAvailable({ botId: "bot" })).resolves.toEqual({
    available: true,
    extendedHistory: true,
  });
  await expect(
    f
      .client()
      .threads.sideQuestion({
        botId: "bot",
        question: "What page is changing?",
        earlier: [],
        responseLocale: "es",
      }),
  ).resolves.toEqual({ answer: "The login page." });
  expect(f.resolveModel).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "owner", spaceId: "space", botId: "bot" }),
  );
  const [request, context] = f.run.mock.calls[0]!;
  expect(request).toMatchObject({
    agentEngine: "pi",
    ephemeral: true,
    history: [],
    tools: [],
    model: { maxTokens: 2048, apiKey: "server-only" },
  });
  expect(request.threadId).not.toBe("thread");
  expect(request.prompt).toContain("I am updating the login page.");
  expect(request.prompt).not.toContain("hidden instructions");
  expect(request.prompt).not.toContain("private command");
  expect(request.prompt).toContain("\\u003c/reference_data>");
  expect(request.instructions).toContain("Spanish");
  expect(context).toMatchObject({
    userId: "owner",
    spaceId: "space",
    signal: expect.any(AbortSignal),
  });
  expect(f.usage).toHaveBeenCalledOnce();
  expect(f.writes).not.toHaveBeenCalled();
});

it("accepts 20 recent exchanges with longer answers and keeps the model token cap", async () => {
  const f = fixture();
  const earlier = Array.from({ length: 20 }, (_, index) => ({
    question: `Earlier question ${index}`,
    answer: index === 19 ? "x".repeat(32_000) : `Earlier answer ${index}`,
  }));
  const input = { botId: "bot", question: "What did we discuss?", earlier, extendedHistory: true as const };
  await expect(f.client().threads.sideQuestion(input)).resolves.toEqual({
    answer: "The login page.",
  });
  const [request] = f.run.mock.calls[0]!;
  expect(request.prompt).toContain("Earlier question 0");
  expect(request.prompt).toContain(earlier[19]!.answer);
  expect(request.model.maxTokens).toBe(2048);
  await expect(f.client().threads.sideQuestion({
    ...input,
    earlier: [...earlier, earlier[0]!],
  })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(f.run).toHaveBeenCalledOnce();
});

it("refuses anonymous, foreign bot/Space and invalid questions before invoking a model", async () => {
  const f = fixture();
  const input = { botId: "bot", question: "Explain", earlier: [] };
  await expect(f.client(null).threads.sideQuestion(input)).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  await expect(
    f.client({ ...actor, spaceId: "other" }).threads.sideQuestion(input),
  ).rejects.toBeDefined();
  await expect(
    f.client().threads.sideQuestion({ ...input, botId: "foreign" }),
  ).rejects.toBeDefined();
  await expect(f.client().threads.sideQuestion({ ...input, question: " " })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  expect(f.run).not.toHaveBeenCalled();
});

it("does not substitute a chat send when the service is unavailable or empty", async () => {
  const f = fixture();
  delete f.deps.sideQuestions;
  await expect(f.client().threads.sideQuestionAvailable({ botId: "bot" })).resolves.toEqual({
    available: false,
  });
  await expect(
    f.client().threads.sideQuestion({ botId: "bot", question: "Explain", earlier: [] }),
  ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.writes).not.toHaveBeenCalled();
});

it("reads only the current chat generation after New chat", async () => {
 const f=fixture();f.deps.prisma.thread.findFirst.mockResolvedValue({contextStartSeq:42});
 await f.client().threads.sideQuestion({botId:"bot",question:"What changed?",earlier:[]});
 expect(f.messages).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({threadId:"thread",seq:{gte:42}})}));
 expect(f.writes).not.toHaveBeenCalled();
});

it("isolates meeting speech from private messages, permissions and other owners", async () => {
  const f = fixture();
  const input = { botId: "bot", userId: "owner", spaceId: "space", language: "es" as const,
    mode: "reply" as const, transcript: "Mico, ¿qué acordamos?", context: "Public agenda" };
  await expect(f.client(null).threads.meeting(input)).rejects.toThrow();
  await expect(f.client({...actor,userId:"other"}).threads.meeting(input)).rejects.toThrow();
  await expect(f.client().threads.meeting({...input,botId:"other"})).rejects.toThrow();
  expect(f.run).not.toHaveBeenCalled();
  expect((await f.client().threads.meeting(input)).answer).toBe("The login page.");
  expect(f.messages).not.toHaveBeenCalled();
  expect(f.run.mock.calls[0][0]).toMatchObject({tools:[],history:[],ephemeral:true,prompt:expect.stringContaining("Public agenda")});
  expect(f.usage).toHaveBeenCalledOnce();
  expect(f.writes).not.toHaveBeenCalled();
});
