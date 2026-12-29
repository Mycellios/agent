import { afterEach, expect, it, vi } from "vitest";
import type { AdapterContext, AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolExecutionObserver } from "@mycellios/adapter-kit";
import { DEVICE_MODEL_OFFLINE_ERROR } from "@mycellios/contracts";
import { DESKTOP_HOME_OFFLINE_ERROR, DESKTOP_OWNER_UNRESOLVED_ERROR, isUncertainDesktopRun } from "@mycellios/core";
import { DesktopAgentRuntime } from "./desktop-agent-runtime.js";
import { desktopAgentSegmentId } from "./desktop-agent-segment.js";
import { DesktopUnreachableError } from "./computer-errors.js";
import { desktopAgentSelection, desktopRelayKey } from "./desktop-relay.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";
import { DesktopAgentRpc } from "./desktop-agent-rpc.js";
import { hostComputerDeadlineMs, hostComputerRequest, type HostComputerRequest } from "./host-computer-protocol.js";
import { desktopAgentFrames } from "./desktop-agent-stream.js";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { PiAgentRuntime } from "./pi-runtime.js";
import { createDesktopAgentEngine } from "./desktop-agent-engine.js";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

const context: AdapterContext = { userId: "owner", spaceId: "space", botId: "mico", runId: "run", traceId: "trace", operationId: "op", signal: new AbortController().signal };
const describe = () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: false, scripted: true } });
const hosts: Array<Awaited<ReturnType<typeof startHostComputerServer>>> = [];
afterEach(async () => { for (const host of hosts.splice(0)) await host.close(); });
const request = (): AgentRunRequest => ({ botId: "mico", threadId: "thread", runId: "run", instructions: "Owned Mico", prompt: "hello", history: [], tools: [], model: { provider: "openai", id: "gpt-4o", apiKey: "must-not-reach-desktop" } });

it.each([
  ["codex", "persistent", 26], ["codex", "high", 24], ["pi", "persistent", 24],
] as const)("sets the total Desktop deadline for %s with %s effort", async (agentEngine, thinkingLevel, hours) => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn(async (input: HostComputerRequest) => {
    expect(hostComputerDeadlineMs(hostComputerRequest.parse(input))).toBe(hours * 60 * 60_000);
    return new Response(JSON.stringify({
      value: { kind: "event", value: { kind: "object", value: [["type", "done"], ["text", "OK"]] } },
    }) + '\n{"done":true}\n');
  });
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run({ ...request(), agentEngine, nativeConfig: { thinkingLevel } }, context)) events.push(event);
  expect(events.at(-1)?.type).toBe("done");
  expect(transport).toHaveBeenCalledOnce();
});

it("gives a native sign-in backup its own stable Desktop receipt", () => {
  const backup = { nativeSignInBackup: true } as const;
  const segment = desktopAgentSegmentId(backup);
  expect(desktopAgentSegmentId({})).toBeUndefined();
  expect(segment).toMatch(/^[a-f0-9]{64}$/);
  expect(desktopAgentSegmentId({ ...backup })).toBe(segment);
  expect(desktopAgentSegmentId({ ...backup, turnCheckpoint: "approved" }))
    .toBe(desktopAgentSegmentId({ turnCheckpoint: "approved" }));
});

it("keeps a Desktop sign-in backup off the server if the PC disconnects", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({
    fallback,
    transport,
    select: async () => ({ available: false, preferred: false }),
  });
  const events = runtime.run({ ...request(), nativeSignInBackup: true }, context);
  await expect(events[Symbol.asyncIterator]().next()).rejects.toThrow("Your Desktop is offline");
  expect(fallback.run).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("resumes an approved tool through the real native host once without replaying the original turn", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "desktop-approval-flow-"));
  const scope = "a".repeat(64), token = "b".repeat(64);
  const engine = createDesktopAgentEngine(profile, () => scope, () => ({
    describe, abort: vi.fn(), async *run(input) {
      const result = await input.executeTool!("web_fetch", {}, "same-effect") as { approved?: boolean };
      if (result.approved) yield { type: "text", text: "Approved result" };
      yield { type: "done" };
    },
  }));
  const host = await startHostComputerServer({ root: profile, token, hostname: "127.0.0.1", agentRuntime: engine });
  host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn((input: HostComputerRequest, ctx: AdapterContext) => fetch(`http://127.0.0.1:${host.port}/computer`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(input), signal: ctx.signal,
  }));
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const tool = vi.fn(async () => ({ approved: false }));
  const input = { ...request(), executeTool: tool };
  try {
    for await (const _ of runtime.run(input, context)) {}
    tool.mockResolvedValue({ approved: true });
    const resumed = { ...input, turnCheckpoint: "durable-approved-effect-checkpoint" };
    const events: AgentRuntimeEvent[] = [];
    for await (const event of runtime.run(resumed, context)) events.push(event);
    expect(events).toContainEqual({ type: "text", text: "Approved result" });
    expect(events.at(-1)?.type).toBe("done");
    expect(tool).toHaveBeenCalledTimes(2);
    const starts = transport.mock.calls.map(([input]) => input).filter(input => input.method === "agentRun");
    expect(starts).toMatchObject([{ runId: input.runId, segmentId: undefined }, { runId: input.runId, segmentId: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    await expect(async () => { for await (const _ of runtime.run(resumed, context)) {} }).rejects.toThrow("already finished");
    expect(tool).toHaveBeenCalledTimes(2);
    expect(fallback.run).not.toHaveBeenCalled();
  } finally { await host.close(); await rm(profile, { recursive: true, force: true }); }
});

it("ends the run with the PC sentence, not as uncertain or updating, when no PC took the start", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const onComputerUpdate = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, select: async () => ({ available: true, preferred: true }),
    transport: async () => new Response(JSON.stringify({ error: "Desktop disconnected. Check results before retrying.", code: "desktop_disconnected", dispatched: false }) + "\n") });
  const failure = await (async () => { for await (const _ of runtime.run(request(), { ...context, onComputerUpdate })) {} })()
    .then(() => { throw new Error("Expected the run to fail"); }, (e: unknown) => e as Error);
  expect(failure).toBeInstanceOf(DesktopUnreachableError);
  expect(isUncertainDesktopRun(failure.message)).toBe(false);
  expect(onComputerUpdate).not.toHaveBeenCalled();
  expect(fallback.run).not.toHaveBeenCalled();
});

it("still pauses for the PC while it updates", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const onComputerUpdate = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, select: async () => ({ available: true, preferred: true }),
    transport: async () => new Response(JSON.stringify({ error: "The PC is updating.", code: "desktop_updating", dispatched: false }) + "\n") });
  const failure = await (async () => { for await (const _ of runtime.run(request(), { ...context, onComputerUpdate })) {} })()
    .then(() => { throw new Error("Expected the run to pause"); }, (e: unknown) => e as Error);
  expect(failure.name).toBe("ComputerUpdatingError");
  expect(onComputerUpdate).toHaveBeenCalledWith(false);
});

it("runs the engine on Desktop while awaiting account callbacks, checkpoints and nested shell observations", async () => {
  const observed: string[] = [];
  const engine: AgentRuntime = { describe, abort: vi.fn(), async *run(input) {
    observed.push("desktop-engine");
    expect(input.model.apiKey).toBeUndefined(); expect(input.model.oauth).toBeUndefined(); expect(input.model.callObserver).toBeUndefined();
    await input.onCheckpoint!(() => "exact-checkpoint", "call-1");
    const completion = new Promise<void>(resolve => {
      void input.executeTool!("shell", {}, "call-1", undefined, { onShellStillRunning: promise => { void promise.then(value => { observed.push(`shell:${value.code}`); resolve(); }); } });
    });
    await completion;
    await input.onUsage!({ type: "usage", provider: "existing", model: "existing-model", inputTokens: 1, outputTokens: 1, costUsd: null });
    yield { type: "text", text: "OK" }; yield { type: "done" };
  } };
  const host = await startHostComputerServer({ root: tmpdir(), token: "a".repeat(64), hostname: "127.0.0.1", agentRuntime: engine }); hosts.push(host); host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const runtime = new DesktopAgentRuntime({ fallback, select: async () => ({ available: true, preferred: true }), transport: (input, ctx) => fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${"a".repeat(64)}` }, body: JSON.stringify(input), signal: ctx.signal }) });
  const input = request();
  input.model.callObserver = { beforeCall: async () => { observed.push("reserve"); return "reservation"; }, afterCall: async () => { observed.push("settle"); } };
  input.onCheckpoint = async (capture, id) => { expect(capture()).toBe("exact-checkpoint"); expect(id).toBe("call-1"); observed.push("checkpoint"); };
  input.executeTool = async (_name, _args, _id, _route, observer) => { observer!.onShellStillRunning!(Promise.resolve({ code: 0, stdout: "OK", stderr: "" })); return { running: true }; };
  input.onUsage = async () => { observed.push("usage"); };
  const events: AgentRuntimeEvent[] = []; for await (const event of runtime.run(input, context)) events.push(event);
  expect(events).toEqual([{ type: "text", text: "OK" }, { type: "done" }]);
  expect(observed).toEqual(["desktop-engine", "checkpoint", "shell:0"]);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("starts a tool without waiting for the checkpoint reply, after the server holds the checkpoint", async () => {
  const order: string[] = [];
  const engine: AgentRuntime = { describe, abort: vi.fn(), async *run(input) {
    await input.onCheckpoint!(() => "before-tool", "call-1");
    await input.executeTool!("shell", {}, "call-1");
    yield { type: "done" };
  } };
  const host = await startHostComputerServer({ root: tmpdir(), token: "c".repeat(64), hostname: "127.0.0.1", agentRuntime: engine }); hosts.push(host); host.setEnabled(true);
  const runtime = new DesktopAgentRuntime({ fallback: { describe, abort: vi.fn(), run: vi.fn() }, select: async () => ({ available: true, preferred: true }), transport: (input, ctx) => fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${"c".repeat(64)}` }, body: JSON.stringify(input), signal: ctx.signal }) });
  let toolStarted!: () => void;
  const started = new Promise<void>(resolve => { toolStarted = resolve; });
  const input = request();
  // The server's checkpoint reply waits for the tool: a Desktop that waited for it would never start the tool.
  input.onCheckpoint = async (capture) => { order.push(`checkpoint:${capture()}`); await started; };
  input.executeTool = async () => { order.push("tool"); toolStarted(); return { ok: true }; };
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(input, context)) events.push(event);
  expect(order).toEqual(["checkpoint:before-tool", "tool"]);
  expect(events.at(-1)).toEqual({ type: "done" });
});

it("keeps the Desktop session open for an observer reply after the engine returns", async () => {
  const token = "d".repeat(64);
  const engine: AgentRuntime = {
    describe, abort: vi.fn(),
    async *run(input) {
      void input.onUsage!({ type: "usage", provider: "fixture", model: "fixture", inputTokens: 1, outputTokens: 1, costUsd: null });
      yield { type: "done", text: "Completed" };
    },
  };
  const host = await startHostComputerServer({ root: tmpdir(), token, hostname: "127.0.0.1", agentRuntime: engine });
  hosts.push(host);
  host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn(async (input: HostComputerRequest, ctx: AdapterContext) => {
    if (input.method === "agentMessage") await new Promise(resolve => setTimeout(resolve, 50));
    return fetch(`http://127.0.0.1:${host.port}/computer`, {
      method: "POST", headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(input), signal: ctx.signal,
    });
  });
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(request(), context)) events.push(event);
  expect(events).toEqual([{ type: "done", text: "Completed" }]);
  expect(transport.mock.calls.map(([input]) => input.method)).toEqual(["agentRun", "agentMessage"]);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("does not publish a completion if the Desktop stream loses its terminal frame", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn(async () => new Response(JSON.stringify({
    value: { kind: "event", value: { kind: "object", value: [["type", "done"], ["text", "Unconfirmed"]] } },
  }) + "\n"));
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const events: AgentRuntimeEvent[] = [];
  await expect(async () => {
    for await (const event of runtime.run(request(), context)) events.push(event);
  }).rejects.toThrow("stream_incomplete");
  expect(events).toEqual([]);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("runs new turns in cloud only when Desktop is not preferred and preserves bound work", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const transport = vi.fn();
  const old = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: false, preferred: false }) });
  for await (const _ of old.run(request(), context)) {}
  expect(fallback.run).toHaveBeenCalledTimes(1);
  const offline = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: false, preferred: true }) });
  const fresh = { ...request(), resumeToolResult: { content: [{ type: "text" as const, text: "hello" }] } };
  await expect(async () => { for await (const _ of offline.run(fresh, context)) {} }).rejects.toThrow(
    "did not move to the cloud",
  );
  expect(fallback.run).toHaveBeenCalledTimes(1);
  for (const [input, scope] of [
    [request(), { ...context, projectSessionId: "project" }],
    [{ ...request(), resumeFromCheckpoint: "checkpoint" }, context],
    [{ ...fresh, turnCheckpoint: "durable-checkpoint" }, context],
  ] as const) {
    await expect(async () => { for await (const _ of offline.run(input, scope)) {} }).rejects.toThrow("bound");
  }
  expect(fallback.run).toHaveBeenCalledTimes(1);
  expect(transport).not.toHaveBeenCalled();
});

it("keeps a Pi turn that started while its PC was away on the server, also once the PC is back", async () => {
  const fallback = {
    describe,
    abort: vi.fn(),
    run: vi.fn(async function* (_request: AgentRunRequest, _context?: Partial<AdapterContext>) { yield { type: "done" as const }; }),
  };
  const transport = vi.fn();
  const select = vi.fn(async () => ({ available: true, preferred: true }));
  const runtime = new DesktopAgentRuntime({ fallback, transport, select });
  const away = { ...context, serverLoop: true };
  for await (const _ of runtime.run(request(), away)) {}
  // The saved turn continues here after its pause; only its computer calls reach the PC.
  for await (const _ of runtime.run({ ...request(), turnCheckpoint: "paused-at-computer-call" }, away)) {}
  expect(fallback.run).toHaveBeenCalledTimes(2);
  expect(fallback.run.mock.calls[0]![0]).toEqual(request());
  expect(select).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
  const device = { ...request(), model: { ...request().model, provider: "device", id: "local-1" } };
  await expect(async () => { for await (const _ of runtime.run(device, away)) {} }).rejects.toThrow(DEVICE_MODEL_OFFLINE_ERROR);
  expect(fallback.run).toHaveBeenCalledTimes(2);
});

it("never replays or falls back after dispatch or a truncated native stream", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn(async () => new Response('{"value":{"kind":"event","value":{"kind":"object","value":[["type","text"],["text","partial"]]}}}\n'));
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  await expect(async () => { for await (const _ of runtime.run(request(), context)) {} }).rejects.toThrow("stream_incomplete");
  expect(transport).toHaveBeenCalledTimes(1); expect(fallback.run).not.toHaveBeenCalled();
});

it("continues a pinned cloud turn without probing a reconnected Desktop", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const select = vi.fn();
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, transport, select });
  const input = { ...request(), turnCheckpoint: "server-checkpoint" };
  const cloudWorkspace = { workerId: "worker", runFence: 3 };
  for await (const _ of runtime.run(input, { ...context, cloudWorkspace })) {}
  expect(fallback.run).toHaveBeenCalledWith(
    expect.objectContaining({ turnCheckpoint: "server-checkpoint" }),
    expect.objectContaining({ cloudWorkspace }),
  );
  expect(select).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([undefined, "pi", "opencode"] as const)("keeps an explicitly assigned isolated %s run on the server", async agentEngine => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const select = vi.fn(); const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, select, transport });
  const input = { ...request(), agentEngine, turnCheckpoint: "same-owned-checkpoint" };
  for await (const _ of runtime.run(input, { ...context, isolatedWorkspace: true, desktopWorkspace: false })) {}
  expect(fallback.run).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ model: input.model, turnCheckpoint: "same-owned-checkpoint" }),
    expect.objectContaining({ isolatedWorkspace: true, userId: context.userId, spaceId: context.spaceId }),
  );
  expect(select).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
});

it("keeps an explicitly selected native account from falling back to a paid API model", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: false, preferred: true }) });
  await expect(async () => {
    for await (const _ of runtime.run({ ...request(), agentEngine: "codex" }, { ...context, isolatedWorkspace: true })) {}
  }).rejects.toThrow("Desktop is offline");
  expect(fallback.run).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
});

it.each([true, false])("asks the owner to choose a PC instead of guessing or running on the server (preferred %s)", async preferred => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: false, preferred, unresolved: true }) });
  for (const agentEngine of [undefined, "codex"] as const) {
    await expect(async () => {
      for await (const _ of runtime.run({ ...request(), agentEngine }, context)) {}
    }).rejects.toThrow(DESKTOP_OWNER_UNRESOLVED_ERROR);
  }
  expect(fallback.run).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
});

it("says the Mico's own PC is offline instead of moving it to another online PC or the server", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: false, preferred: true, unresolved: true, homeOffline: true }) });
  await expect(async () => {
    for await (const _ of runtime.run({ ...request(), agentEngine: "codex" }, context)) {}
  }).rejects.toThrow(DESKTOP_HOME_OFFLINE_ERROR);
  expect(fallback.run).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
});

it("distinguishes a lost Desktop transport from a returned provider failure", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const providerFailure = '429: {"error":{"code":"quota_exhausted"}}';
  const transport = vi.fn()
    .mockRejectedValueOnce(new Error("fetch failed"))
    .mockResolvedValueOnce(new Response(JSON.stringify({
      value: { kind: "failure", value: { kind: "error", value: ["ModelAccountError", providerFailure] } },
    }) + "\n"));
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const run = async () => { for await (const _ of runtime.run(request(), context)) {} };
  const disconnected = await run().catch((error: Error) => error);
  expect(disconnected).toBeInstanceOf(Error);
  expect(isUncertainDesktopRun(disconnected?.message)).toBe(true);
  await expect(run()).rejects.toMatchObject({ name: "ModelAccountError", message: providerFailure });
  expect(fallback.run).not.toHaveBeenCalled();
});

it("preserves binary input and opaque marker-looking objects without interpreting them as callbacks", () => {
  const rpc = new DesktopAgentRpc(() => undefined);
  const input = { image: new Uint8Array([0, 255]), opaque: { kind: "function", value: "not-a-callback" } };
  expect(rpc.decode(rpc.encode(input))).toEqual(input); rpc.close();
});

it("requires native completion rather than treating EOF or abort as success", async () => {
  await expect(async () => { for await (const _ of desktopAgentFrames(new Response(""), context.signal)) {} }).rejects.toThrow("stream_incomplete");
  const controller = new AbortController(); controller.abort();
  await expect(async () => { for await (const _ of desktopAgentFrames(new Response(""), controller.signal)) {} }).rejects.toThrow();
});

it("Stop cancels only the owned local engine without replay or cloud substitution",async()=>{
 let finish!:()=>void;const stopped=new Promise<void>(resolve=>{finish=resolve;});
 const engine:AgentRuntime={describe,abort:vi.fn(),async *run(_input,owned){
  try{yield{type:"progress",text:"started"};await new Promise<void>(resolve=>{if(owned?.signal?.aborted)resolve();else owned?.signal?.addEventListener("abort",()=>resolve(),{once:true});});}
  finally{finish();}
 }};
 const host=await startHostComputerServer({root:tmpdir(),token:"c".repeat(64),hostname:"127.0.0.1",agentRuntime:engine});hosts.push(host);host.setEnabled(true);
 const fallback={describe,abort:vi.fn(),run:vi.fn()};
 const runtime=new DesktopAgentRuntime({fallback,select:async()=>({available:true,preferred:true}),transport:(input,ctx)=>fetch(`http://127.0.0.1:${host.port}/computer`,{method:"POST",headers:{authorization:`Bearer ${"c".repeat(64)}`},body:JSON.stringify(input),signal:ctx.signal})});
 const controller=new AbortController(),iterator=runtime.run(request(),{...context,signal:controller.signal})[Symbol.asyncIterator]();
 expect((await iterator.next()).value).toEqual({type:"progress",text:"started"});
 controller.abort();await expect(iterator.next()).rejects.toThrow();await stopped;
 expect(fallback.run).not.toHaveBeenCalled();
});

it("keeps actual provider credentials and producer-side billing in cloud while Pi runs on Desktop", async () => {
  const calls: string[] = [];
  const provider = createServer((req, res) => {
    expect(req.headers.authorization).toBe("Bearer cloud-only-provider-key"); calls.push("provider");
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null, usage?: object) => res.write(`data: ${JSON.stringify({ id: "request-1", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
    chunk({ role: "assistant", content: "OK" }, null);
    chunk({}, "stop", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address(); if (!address || typeof address === "string") throw Error("fixture");
  const host = await startHostComputerServer({ root: tmpdir(), token: "b".repeat(64), hostname: "127.0.0.1", agentRuntime: new PiAgentRuntime() }); hosts.push(host); host.setEnabled(true);
  const runtime = new DesktopAgentRuntime({ fallback: { describe, abort: vi.fn(), run: vi.fn() }, select: async () => ({ available: true, preferred: true }), transport: (input, ctx) => {
    expect(JSON.stringify(input)).not.toContain("cloud-only-provider-key");
    return fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${"b".repeat(64)}` }, body: JSON.stringify(input), signal: ctx.signal });
  } });
  const input = request();
  input.model = { provider: "openai-compatible", id: "fixture", apiKey: "cloud-only-provider-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, allowPrivateEndpoint: true, maxTokens: 128, contextWindow: 8192, callObserver: {
    beforeCall: async () => { calls.push("reserve"); return "reservation"; }, afterCall: async () => { calls.push("settle"); },
  } };
  input.onUsage = async () => { calls.push("usage"); };
  input.allowSilentEmpty = true;
  try {
    const events: AgentRuntimeEvent[] = []; for await (const event of runtime.run(input, context)) events.push(event);
    expect(events.filter(e => e.type === "text").map(e => e.type === "text" ? e.text : "").join("")).toBe("OK");
    expect(events.some(e => e.type === "usage" && e.accounted === true)).toBe(true);
    expect(calls).toEqual(["reserve", "provider", "settle", "usage"]);
  } finally { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});

it("hands the local model only to an owned shell process and redacts its temporary key", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "desktop-tool-model-"));
  const token = "e".repeat(64);
  const wallet = { beforeCall: vi.fn(() => "wallet-fixture"), afterCall: vi.fn() };
  const observed: string[] = [];
  const provider = createServer((req, res) => {
    observed.push(req.headers.authorization ?? "");
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null, usage?: object) =>
      res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
        choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
    chunk({ role: "assistant", content: "from-owned-model" }, null);
    chunk({}, "stop", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("Provider fixture did not listen");
  const host = await startHostComputerServer({
    root: profile, token, hostname: "127.0.0.1",
    agentRuntime: { describe, abort: vi.fn(), async *run(input) {
      expect(input.desktopToolGrant).toBeUndefined();
      expect(input.desktopToolModel).toBeUndefined();
      await input.executeTool!("shell", { use_local_model: true }, "model-shell");
      yield { type: "done" };
    } },
  });
  hosts.push(host);
  host.setEnabled(true);
  try {
    const url = `http://127.0.0.1:${host.port}`;
    const client = new HostComputerSandbox(url, token);
    const computer = await client.provision({ botId: "mico", homePath: "/unused" }, context);
    const runtime = new DesktopAgentRuntime({
      fallback: { describe, abort: vi.fn(), run: vi.fn() },
      select: async () => ({ available: true, preferred: true }),
      transport: (input, ctx) => {
        expect(JSON.stringify(input)).not.toContain("fixture-model-key");
        return fetch(`${url}/computer`, { method: "POST", headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify(input), signal: ctx.signal });
      },
    });
    const input = request();
    input.desktopToolGrant = {
      provider: "openai-compatible", id: "fixture", apiKey: "fixture-model-key",
      baseUrl: `http://127.0.0.1:${address.port}/v1`, allowPrivateEndpoint: true, callObserver: wallet,
      maxTokens: 128, contextWindow: 8192,
    };
    let output = "";
    input.executeTool = async () => {
      const script = `
        (async () => {
          const key = process.env.OPENAI_API_KEY;
          if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("No local tool key");
          const url = process.env.OPENAI_BASE_URL;
          const res = await fetch(url + "/chat/completions", { method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + key },
            body: JSON.stringify({ model: process.env.MYCELLIOS_MODEL,
              messages: [{ role: "user", content: "fixture" }], max_tokens: 32 }) });
          if (!res.ok) throw new Error("Local tool returned " + res.status);
          const data = await res.json();
          console.log(url, data.choices[0].message.content, key);
        })().catch(error => { console.error(error.message); process.exitCode = 1; });
      `;
      for await (const event of client.execute(computer, {
        argv: [process.execPath, "-e", script], commandId: "run:model-shell", useLocalModel: true,
        ...(process.versions.electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
      }, context)) {
        if (event.type === "exit") expect(event.code, output).toBe(0);
        else output += event.data;
      }
      return { ok: true };
    };
    for await (const _ of runtime.run(input, context)) {}
    expect(output).toContain("from-owned-model");
    expect(output).not.toMatch(/[a-f0-9]{64}/);
    expect(observed).toEqual(["Bearer fixture-model-key"]);
    expect(wallet.beforeCall).toHaveBeenCalledOnce();
    expect(wallet.afterCall).toHaveBeenCalledOnce();
    const closed = output.match(/http:\/\/127\.0\.0\.1:[0-9]+\/v1/)?.[0];
    expect(closed).toBeDefined();
    await expect(fetch(closed!)).rejects.toThrow();
  } finally {
    await host.close();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20_000);

it("runs a Pi tool call on Desktop while the server can take a person's message into the turn", async () => {
  let requests = 0;
  const provider = createServer((req, res) => {
    requests += 1; req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null, usage?: object) => res.write(`data: ${JSON.stringify({ id: `request-${requests}`, object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
    if (requests === 1) {
      chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "shell", arguments: JSON.stringify({ command: "echo hello" }) } }] }, null);
      chunk({}, "tool_calls", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    } else {
      chunk({ role: "assistant", content: "Done." }, null);
      chunk({}, "stop", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address(); if (!address || typeof address === "string") throw Error("fixture");
  const host = await startHostComputerServer({ root: tmpdir(), token: "c".repeat(64), hostname: "127.0.0.1", agentRuntime: new PiAgentRuntime() }); hosts.push(host); host.setEnabled(true);
  const runtime = new DesktopAgentRuntime({ fallback: { describe, abort: vi.fn(), run: vi.fn() }, select: async () => ({ available: true, preferred: true }), transport: (input, ctx) =>
    fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${"c".repeat(64)}` }, body: JSON.stringify(input), signal: ctx.signal }) });
  const calls: Array<{ name: string; args: unknown; observer: AgentToolExecutionObserver | undefined }> = [];
  const input = request();
  input.model = { provider: "openai-compatible", id: "fixture", apiKey: "cloud-only-provider-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, allowPrivateEndpoint: true, maxTokens: 128, contextWindow: 8192 };
  input.allowSilentEmpty = true;
  input.tools = [{ name: "shell", description: "Run a command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }];
  input.steeringPending = async () => false;
  input.executeTool = async (name, args, _id, _route, observer) => { calls.push({ name, args, observer }); return { code: 0, stdout: "hello\n", stderr: "" }; };
  try {
    const events: AgentRuntimeEvent[] = []; for await (const event of runtime.run(input, context)) events.push(event);
    expect(calls).toMatchObject([{ name: "shell", args: { command: "echo hello" } }]);
    expect(calls[0]!.observer?.yieldSignal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.observer?.onShellStillRunning).toBeTypeOf("function");
    expect(events.filter(e => e.type === "text").map(e => e.type === "text" ? e.text : "").join("")).toBe("Done.");
  } finally { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});

it("watches for steering on the server for main-turn Desktop tools only", async () => {
  let desktopSteering: unknown = "not run";
  const engine: AgentRuntime = { describe, abort: vi.fn(), async *run(input) {
    desktopSteering = input.steeringPending;
    await input.executeTool!("shell", {}, JSON.stringify(["pi-tool", "helper-call", "call-1"]));
    await input.executeTool!("shell", {}, JSON.stringify(["pi-tool", "main", "call-2"]));
    yield { type: "done" };
  } };
  const host = await startHostComputerServer({ root: tmpdir(), token: "d".repeat(64), hostname: "127.0.0.1", agentRuntime: engine }); hosts.push(host); host.setEnabled(true);
  const runtime = new DesktopAgentRuntime({ fallback: { describe, abort: vi.fn(), run: vi.fn() }, select: async () => ({ available: true, preferred: true }), transport: (input, ctx) =>
    fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${"d".repeat(64)}` }, body: JSON.stringify(input), signal: ctx.signal }) });
  const yields: Record<string, boolean> = {};
  const input = request();
  input.steeringPending = async () => true;
  input.executeTool = async (_name, _args, id, _route, observer) => {
    const yieldSignal = observer?.yieldSignal;
    yields[id] = Boolean(yieldSignal);
    // The waiting message moves the main-turn command to the background.
    if (yieldSignal) await new Promise(resolve => yieldSignal.addEventListener("abort", resolve, { once: true }));
    return { code: 0, stdout: "", stderr: "" };
  };
  for await (const _ of runtime.run(input, context)) { /* drain */ }
  expect(desktopSteering).toBeUndefined();
  expect(yields).toEqual({ [JSON.stringify(["pi-tool", "helper-call", "call-1"])]: false, [JSON.stringify(["pi-tool", "main", "call-2"])]: true });
}, 15_000);

it("redelivers a completed tool result when its acknowledgement is lost", async () => {
  const token = "e".repeat(64);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let toolCalls = 0;
  const engine: AgentRuntime = {
    describe, abort: vi.fn(),
    async *run(input) {
      const value = await input.executeTool!("shell", { command: "echo hi" }, "call-1") as { stdout?: string };
      yield { type: "text", text: String(value.stdout) };
      await hold;
      yield { type: "done" };
    },
  };
  const host = await startHostComputerServer({ root: tmpdir(), token, hostname: "127.0.0.1", agentRuntime: engine });
  hosts.push(host);
  host.setEnabled(true);
  let acknowledgements = 0;
  const transport = vi.fn(async (input: HostComputerRequest, ctx: AdapterContext) => {
    const response = await fetch(`http://127.0.0.1:${host.port}/computer`, {
      method: "POST", headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(input), signal: ctx.signal,
    });
    if (input.method !== "agentMessage") return response;
    acknowledgements += 1;
    if (acknowledgements === 1) {
      await response.body?.cancel();
      return new Response(`${JSON.stringify({ value: { accepted: true } })}\n`);
    }
    release();
    return response;
  });
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const input = request();
  input.executeTool = async () => { toolCalls += 1; return { code: 0, stdout: "ok", stderr: "" }; };
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(input, context)) events.push(event);
  expect(events).toEqual([{ type: "text", text: "ok" }, { type: "done" }]);
  expect(toolCalls).toBe(1);
  expect(acknowledgements).toBe(2);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("delivers a finished command result when the executor heartbeat marks the PC unavailable", async () => {
  const token = "f".repeat(64);
  const engine: AgentRuntime = {
    describe, abort: vi.fn(),
    async *run(input) {
      const value = await input.executeTool!("shell", { command: "echo hi" }, "call-1") as { stdout?: string };
      yield { type: "text", text: String(value.stdout) };
      yield { type: "done" };
    },
  };
  const host = await startHostComputerServer({ root: tmpdir(), token, hostname: "127.0.0.1", agentRuntime: engine });
  hosts.push(host);
  host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const runtime = new DesktopAgentRuntime({
    fallback,
    select: async () => ({ available: true, preferred: true }),
    transport: (input, ctx) => fetch(`http://127.0.0.1:${host.port}/computer`, {
      method: "POST", headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(input), signal: ctx.signal,
    }),
  });
  const input = request();
  input.executeTool = async () => {
    host.setEnabled(false, false);
    return { code: 0, stdout: "ok", stderr: "" };
  };
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(input, context)) events.push(event);
  expect(events).toEqual([{ type: "text", text: "ok" }, { type: "done" }]);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("leaves a turn retryable when the Desktop check times out before anything is sent", async () => {
  const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(timeout));
  try {
    const fallback = { describe, abort: vi.fn(), run: vi.fn() };
    const transport = vi.fn();
    const onDesktopRunDispatched = vi.fn();
    const runtime = new DesktopAgentRuntime({
      fallback, transport, select: desktopAgentSelection("http://relay.invalid/internal", desktopRelayKey("fixture")),
    });
    const failure = await (async () => {
      for await (const _ of runtime.run(request(), { ...context, onDesktopRunDispatched })) { /* no events */ }
    })().catch((error: unknown) => error);
    // No answer is neither "offline" (no cloud fallback) nor an uncertain dispatch.
    expect(failure).toBeInstanceOf(DesktopUnreachableError);
    expect((failure as Error).cause).toBe(timeout);
    expect(isUncertainDesktopRun((failure as Error).message)).toBe(false);
    expect(onDesktopRunDispatched).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(fallback.run).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("runs a routine's tools and its failure report on Desktop when the engine adds a steering yield signal", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "desktop-routine-tools-"));
  const scope = "c".repeat(64), token = "d".repeat(64);
  const seenOnDesktop: unknown[] = [];
  const engine = createDesktopAgentEngine(profile, () => scope, () => ({
    describe, abort: vi.fn(), async *run(input) {
      // The cloud keeps steering detection, so a Desktop engine never polls across the bridge.
      seenOnDesktop.push(input.steeringPending);
      // Desktop 0.17.0's engines put an AbortSignal in every tool observer.
      const yieldSignal = new AbortController().signal;
      const shell = await input.executeTool!("shell", { command: "echo ok" }, "call-shell", undefined, { onShellStillRunning: () => undefined, yieldSignal });
      const fetched = await input.executeTool!("web_fetch", { url: "https://example.com" }, "call-fetch", undefined, { yieldSignal });
      const failed = await input.executeTool!("routine_report_failure", { reason: "source down" }, "call-fail", undefined, { yieldSignal });
      yield { type: "text", text: JSON.stringify([shell, fetched, failed]) };
      yield { type: "done" };
    },
  }));
  const host = await startHostComputerServer({ root: profile, token, hostname: "127.0.0.1", agentRuntime: engine });
  host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = (input: HostComputerRequest, ctx: AdapterContext) => fetch(`http://127.0.0.1:${host.port}/computer`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(input), signal: ctx.signal,
  });
  const runtime = new DesktopAgentRuntime({ fallback, transport, select: async () => ({ available: true, preferred: true }) });
  const observers: Array<{ yieldSignal?: unknown }> = [];
  const tool = vi.fn(async (name: string, _args: unknown, _id: string, _route: unknown, observer?: { yieldSignal?: unknown }) => {
    observers.push(observer ?? {});
    return { ok: name, at: new Date("2026-11-22T21:30:00.000Z") };
  });
  const steeringPending = vi.fn(async () => false);
  const input: AgentRunRequest = { ...request(), routineId: "routine", allowSilentEmpty: true, executeTool: tool, steeringPending };
  try {
    const events: AgentRuntimeEvent[] = [];
    for await (const event of runtime.run(input, context)) events.push(event);
    expect(tool.mock.calls.map(([name]) => name)).toEqual(["shell", "web_fetch", "routine_report_failure"]);
    expect(events).toContainEqual({ type: "text", text: JSON.stringify(["shell", "web_fetch", "routine_report_failure"].map(ok => ({ ok, at: "2026-11-22T21:30:00.000Z" }))) });
    expect(events.at(-1)?.type).toBe("done");
    expect(seenOnDesktop).toEqual([undefined]);
    // The cloud gives each tool its own yield signal for the person's waiting message.
    for (const observer of observers) expect(observer.yieldSignal).toBeInstanceOf(AbortSignal);
  } finally { await host.close(); await rm(profile, { recursive: true, force: true }); }
});


it("never runs an explicitly assigned Desktop coding engine on the server, even with lost relay preference", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const transport = vi.fn();
  const runtime = new DesktopAgentRuntime({
    fallback, transport, select: async () => ({ available: false, preferred: false }),
  });
  await expect(async () => {
    for await (const _ of runtime.run({ ...request(), agentEngine: "opencode" }, { ...context, desktopWorkspace: true })) {}
  }).rejects.toThrow("Your Desktop is offline");
  expect(fallback.run).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});
