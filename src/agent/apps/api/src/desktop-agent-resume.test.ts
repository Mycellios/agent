import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { AdapterContext, AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { isUncertainDesktopRun } from "@mycellios/core";
import { DesktopAgentRuntime } from "../../../packages/adapters/src/desktop-agent-runtime.js";
import { createDesktopAgentEngine } from "../../../packages/adapters/src/desktop-agent-engine.js";
import { desktopRelayKey, signDesktopRelay } from "../../../packages/adapters/src/desktop-relay.js";
import { startHostComputerServer } from "../../../packages/adapters/src/host-computer-server.js";
import type { DesktopAgentResume } from "../../../../contracts/desktop-executor.js";
import { DesktopRelayClient } from "../../desktop/src/desktop-relay.js";
import { mountDesktopRelay } from "./desktop-relay.js";

// specs/desktop-relay-resume/spec.md: an API restart in the middle of a Desktop turn, through
// the real relay routes, Desktop relay client, native host and worker runtime.
const actor = { userId: "owner", spaceId: "space", email: "fixture@example.invalid", isDeploymentOwner: false };
const describeEngine = () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: false, scripted: true } });
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** One API process: a fresh relay with nothing in memory, as after a deploy. */
function apiProcess() {
  const app = new Hono();
  const close = mountDesktopRelay(app, {
    enabled: true, secret: "fixture-secret",
    authenticate: async () => ({ actor, sessionId: "session" }),
    ownsBot: async (scope, id) => scope.userId === actor.userId && scope.spaceId === actor.spaceId && id === "mico",
    desktopExecution: async () => true,
  });
  return { app, close };
}

async function harness(engine: AgentRuntime, options: { workerResumes?: boolean } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "mc-agent-resume-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  let api = apiProcess();
  cleanups.push(() => api.close());
  // Requests reach whichever process runs now; the stopped one no longer answers.
  const route = (pathname: string, init?: RequestInit) => api.app.request(pathname, init);
  const host = await startHostComputerServer({ root, token: "d".repeat(64), hostname: "127.0.0.1", agentRuntime: createDesktopAgentEngine(root, () => "a".repeat(64), () => engine) });
  host.setEnabled(true);
  cleanups.push(() => host.close());
  const native = new DesktopRelayClient({ base: "http://fixture", fetch: async (url, init) => route(new URL(url).pathname, init),
    localUrl: `http://127.0.0.1:${host.port}`, localToken: "d".repeat(64), agentExecution: 1, revoked: () => host.setEnabled(false) });
  cleanups.push(() => native.stop());
  const internal = async (value: unknown, signal: AbortSignal) => {
    const body = JSON.stringify(value), time = String(Date.now());
    return route("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("fixture-secret"), time, body) }, body, signal });
  };
  const scope = (context: AdapterContext) => ({ userId: context.userId, spaceId: context.spaceId });
  const fallback = { describe: describeEngine, run: vi.fn(), abort: vi.fn() };
  const resumes: DesktopAgentResume[] = [];
  const runtime = new DesktopAgentRuntime({
    fallback,
    select: async context => (await internal({ probe: context.botId, agentExecution: 1, nonce: randomUUID(), scope: scope(context) }, context.signal)).json(),
    transport: (request, context) => internal({ request, nonce: randomUUID(), scope: scope(context) }, context.signal),
    ...(options.workerResumes === false ? {} : { resume: (resume: DesktopAgentResume, context: AdapterContext) => { resumes.push(resume); return internal({ resume, nonce: randomUUID(), scope: scope(context) }, context.signal); } }),
    resumeGraceMs: 30_000,
  });
  await native.registerAccount(await native.identity());
  // A second poll learns that the server keeps resumable runs and offers to resend.
  await vi.waitFor(async () => {
    const state = await (await internal({ probe: "mico", agentExecution: 1, nonce: randomUUID(), scope: { userId: actor.userId, spaceId: actor.spaceId } }, new AbortController().signal)).json();
    expect(state.available).toBe(true);
    expect((native as unknown as { resumeOffered: boolean }).resumeOffered).toBe(true);
  }, { timeout: 20_000, interval: 100 });
  // Let the PC register once more so the relay knows it can resend by sequence.
  await new Promise(resolve => setTimeout(resolve, 50));
  /** A deploy: the old process stops and a new one, with an empty relay, takes the traffic. */
  const restart = () => { const old = api; api = apiProcess(); old.close(); };
  const context: AdapterContext = { userId: actor.userId, spaceId: actor.spaceId, botId: "mico", runId: "run", traceId: "trace", operationId: "operation", signal: new AbortController().signal };
  const request = (): AgentRunRequest => ({ botId: "mico", threadId: "thread", runId: "run", prompt: "go", instructions: "fixture", history: [], tools: [], model: { provider: "openai", id: "gpt-4o", apiKey: "cloud-only" } });
  return { runtime, restart, context, request, fallback, resumes };
}


it("finishes a turn after the API restarts while a tool runs, without running anything twice", async () => {
  let engineRuns = 0;
  const engine: AgentRuntime = { describe: describeEngine, abort: vi.fn(), async *run(input) {
    engineRuns += 1;
    yield { type: "text", text: "before " };
    const value = await input.executeTool!("shell", { command: "fixture" }, "call-1") as { stdout: string };
    yield { type: "text", text: value.stdout };
    yield { type: "done" };
  } };
  const turn = await harness(engine);
  let toolCalls = 0;
  const input = { ...turn.request(), executeTool: async () => {
    toolCalls += 1;
    // The deploy happens while the tool runs on the worker.
    turn.restart();
    return { code: 0, stdout: "after", stderr: "" };
  } };
  const events: AgentRuntimeEvent[] = [];
  for await (const event of turn.runtime.run(input, turn.context)) events.push(event);
  expect(events.filter(event => event.type === "text").map(event => event.type === "text" ? event.text : "").join("")).toBe("before after");
  expect(events.at(-1)?.type).toBe("done");
  expect(toolCalls).toBe(1);
  expect(engineRuns).toBe(1);
  // The worker reattached to the same PC run on the new process; it never started another.
  expect(turn.resumes.length).toBeGreaterThan(0);
  expect(turn.resumes.every(resume => !resume.cancel && resume.fromSeq > 0)).toBe(true);
  expect(turn.fallback.run).not.toHaveBeenCalled();
}, 90_000);

it("finishes a turn after the API restarts in the middle of its stream", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let engineRuns = 0;
  const engine: AgentRuntime = { describe: describeEngine, abort: vi.fn(), async *run() {
    engineRuns += 1;
    yield { type: "text", text: "one " };
    await hold;
    yield { type: "text", text: "two" };
    yield { type: "done" };
  } };
  const turn = await harness(engine);
  const events: AgentRuntimeEvent[] = [];
  for await (const event of turn.runtime.run(turn.request(), turn.context)) {
    events.push(event);
    if (event.type === "text" && event.text === "one ") { turn.restart(); release(); }
  }
  expect(events.filter(event => event.type === "text").map(event => event.type === "text" ? event.text : "")).toEqual(["one ", "two"]);
  expect(events.at(-1)?.type).toBe("done");
  expect(engineRuns).toBe(1);
  // The worker reattached to the same PC run on the new process; it never started another.
  expect(turn.resumes.length).toBeGreaterThan(0);
  expect(turn.resumes.every(resume => !resume.cancel && resume.fromSeq > 0)).toBe(true);
}, 90_000);

it("still fails an older worker's turn as uncertain when the API restarts, never replaying it", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let engineRuns = 0;
  const engine: AgentRuntime = { describe: describeEngine, abort: vi.fn(), async *run() {
    engineRuns += 1;
    yield { type: "text", text: "one" };
    await hold;
    yield { type: "done" };
  } };
  const turn = await harness(engine, { workerResumes: false });
  const failure = await (async () => {
    for await (const event of turn.runtime.run(turn.request(), turn.context)) if (event.type === "text") { turn.restart(); release(); }
  })().catch((error: unknown) => error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect(isUncertainDesktopRun((failure as Error).message)).toBe(true);
  expect(engineRuns).toBe(1);
  expect(turn.resumes).toEqual([]);
  expect(turn.fallback.run).not.toHaveBeenCalled();
}, 90_000);

it("resends from the PC the frames a restarted relay had not passed to the worker", async () => {
  // A scripted native host: the test writes each frame of the PC's run.
  let write!: (line: string, end?: boolean) => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    write = (line, end) => { response.write(line); if (end) response.end(); };
    started();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  const port = (server.address() as AddressInfo).port;
  let api = apiProcess();
  cleanups.push(() => api.close());
  const native = new DesktopRelayClient({ base: "http://fixture", fetch: async (url, init) => api.app.request(new URL(url).pathname, init),
    localUrl: `http://127.0.0.1:${port}`, localToken: "d".repeat(64), agentExecution: 1, revoked: vi.fn() });
  cleanups.push(() => native.stop());
  const internal = async (value: unknown) => {
    const body = JSON.stringify(value), time = String(Date.now());
    return api.app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("fixture-secret"), time, body) }, body });
  };
  const scope = { userId: actor.userId, spaceId: actor.spaceId };
  await native.registerAccount(await native.identity());
  await vi.waitFor(() => expect((native as unknown as { resumeOffered: boolean }).resumeOffered).toBe(true), { timeout: 20_000, interval: 50 });
  await new Promise(resolve => setTimeout(resolve, 50));
  const sessionId = randomUUID();
  const first = await internal({ request: { method: "agentRun", botId: "mico", runId: "run", sessionId, request: {}, resumable: 1 }, nonce: randomUUID(), scope });
  expect(first.headers.get("x-mycellios-desktop-resume")).toBe("1");
  const operationId = first.headers.get("x-mycellios-desktop-operation")!;
  const decode = (line: string) => { const value = JSON.parse(line) as { seq: number; data: string }; return { seq: value.seq, text: Buffer.from(value.data, "base64").toString() }; };
  const lineReader = (response: Response) => {
    const reader = response.body!.getReader();
    let pending = "";
    return async () => {
      for (;;) {
        const end = pending.indexOf("\n");
        if (end >= 0) { const line = pending.slice(0, end); pending = pending.slice(end + 1); return line; }
        const chunk = await reader.read();
        if (chunk.done) return undefined;
        pending += new TextDecoder().decode(chunk.value);
      }
    };
  };
  const old = lineReader(first);
  await running;
  write('{"value":"A"}\n');
  expect(decode((await old())!)).toEqual({ seq: 0, text: '{"value":"A"}\n' });
  write('{"value":"B"}\n');
  // The relay took frame 1 and acknowledged it to the PC...
  expect(decode((await old())!)).toEqual({ seq: 1, text: '{"value":"B"}\n' });
  // ...but say the worker never got it: the process goes away first.
  const stopped = api; api = apiProcess(); stopped.close();
  const resume = { botId: "mico", runId: "run", sessionId, operationId, fromSeq: 1 };
  let resumed: Response | undefined;
  await vi.waitFor(async () => {
    const attempt = await internal({ resume, nonce: randomUUID(), scope });
    if (!attempt.ok) { await attempt.body?.cancel(); throw Error(`resume ${attempt.status}`); }
    resumed = attempt;
  }, { timeout: 20_000, interval: 200 });
  const next = lineReader(resumed!);
  write('{"value":"C"}\n{"done":true}\n', true);
  // The PC is told to start again at frame 1, sends it from what it kept, then goes on.
  expect(decode((await next())!)).toEqual({ seq: 1, text: '{"value":"B"}\n' });
  const rest: string[] = [];
  for (let line = await next(); line; line = await next()) rest.push(decode(line).text);
  expect(rest.join("")).toBe('{"value":"C"}\n{"done":true}\n');
}, 60_000);
