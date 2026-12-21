import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import type { AdapterContext, AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { DEVICE_MODEL_OFFLINE_ERROR, OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { CONVERSATION_STYLE } from "./conversation-style.js";
import { DesktopAgentRuntime } from "./desktop-agent-runtime.js";
import { DeviceModelRuntime } from "./device-model-runtime.js";
import { startHostComputerServer } from "./host-computer-server.js";
import { PiAgentRuntime } from "./pi-runtime.js";

const context: AdapterContext = { userId: "owner", spaceId: "space", botId: "mico", runId: "run", traceId: "trace", operationId: "op", signal: new AbortController().signal };
const describe = () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: false, scripted: true } });
const deviceRequest = (): AgentRunRequest => ({
  botId: "mico", threadId: "thread", runId: "run", instructions: "Owned Mico", prompt: "hello", history: [], tools: [],
  model: { provider: "device", id: "qwen3.5-2b", contextWindow: 16384, maxTokens: 2048 },
});
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function collect(events: AsyncIterable<AgentRuntimeEvent>) {
  const seen: AgentRuntimeEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

it("never moves a local-model turn to the server, offline or on a server workspace", async () => {
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const offline = new DesktopAgentRuntime({ fallback, transport: vi.fn(), select: async () => ({ available: false, preferred: false }) });
  await expect(collect(offline.run(deviceRequest(), context))).rejects.toThrow(DEVICE_MODEL_OFFLINE_ERROR);
  await expect(collect(offline.run(deviceRequest(), { ...context, cloudWorkspace: true } as unknown as AdapterContext))).rejects.toThrow(DEVICE_MODEL_OFFLINE_ERROR);
  expect(fallback.run).not.toHaveBeenCalled();
});

it("sends the PC only the model id: no cloud model channel, key or endpoint", async () => {
  const seen: AgentRunRequest["model"][] = [];
  const engine: AgentRuntime = { describe, abort: vi.fn(), async *run(input) { seen.push(input.model); yield { type: "text", text: "Hi" }; yield { type: "done" }; } };
  const token = "d".repeat(64);
  const host = await startHostComputerServer({ root: tmpdir(), token, hostname: "127.0.0.1", agentRuntime: engine });
  cleanups.push(() => host.close());
  host.setEnabled(true);
  const fallback = { describe, abort: vi.fn(), run: vi.fn() };
  const runtime = new DesktopAgentRuntime({ fallback, select: async () => ({ available: true, preferred: true }),
    transport: (input, ctx) => fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(input), signal: ctx.signal }) });
  expect(await collect(runtime.run(deviceRequest(), context))).toEqual([{ type: "text", text: "Hi" }, { type: "done" }]);
  expect(seen).toEqual([expect.objectContaining({ provider: "device", id: "qwen3.5-2b" })]);
  expect(seen[0]!.desktopTransport).toBeUndefined();
  expect(seen[0]!.apiKey).toBeUndefined();
  expect(fallback.run).not.toHaveBeenCalled();
});

it("resolves the model to this PC's loopback server and runs it in light mode", async () => {
  const ordinary = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* () { yield { type: "done" as const }; }) };
  const resolve = vi.fn(async () => ({ baseUrl: "http://127.0.0.1:4100/v1", apiKey: "per-start-key", contextWindow: 16384 }));
  const runtime = new DeviceModelRuntime(ordinary, light, resolve);
  await collect(runtime.run({ ...deviceRequest(), fallbackModels: [{ provider: "openai", id: "gpt-4o" }] }, context));
  expect(resolve).toHaveBeenCalledWith("qwen3.5-2b");
  const sent = (light.run.mock.calls[0] as unknown as [AgentRunRequest])[0];
  expect(sent.model).toMatchObject({ provider: OPENAI_COMPATIBLE_PROVIDER_ID, id: "qwen3.5-2b", baseUrl: "http://127.0.0.1:4100/v1", apiKey: "per-start-key", allowPrivateEndpoint: true });
  expect(sent.fallbackModels).toBeUndefined();
  expect(ordinary.run).not.toHaveBeenCalled();
  await collect(runtime.run({ ...deviceRequest(), model: { provider: "openai", id: "gpt-4o" } }, context));
  expect(ordinary.run).toHaveBeenCalledTimes(1);
});

it("uses the owned Magnitude service's local id only in Pi and never falls back", async () => {
  const ordinary = { describe, abort: vi.fn(), run: vi.fn() };
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* (_request: AgentRunRequest) { yield { type: "done" as const }; }) };
  const servedModelId = "local:lfm2.5-350m-q8_0:1738429f0359";
  const resolve = vi.fn(async () => ({ baseUrl: "http://127.0.0.1:4200/v1", apiKey: "temporary", contextWindow: 16384, servedModelId }));
  const runtime = new DeviceModelRuntime(ordinary, light, resolve);
  const request = { ...deviceRequest(), model: { provider: "device", id: "magnitude-lfm2.5-350m" },
    fallbackModels: [{ provider: "openai", id: "gpt-4o" }], resolveFallbackModel: vi.fn() };
  await collect(runtime.run(request, context));
  expect(resolve).toHaveBeenCalledWith(request.model.id);
  const sent = light.run.mock.calls[0]![0];
  expect(sent.model).toMatchObject({ id: servedModelId, apiKey: "temporary", allowPrivateEndpoint: true });
  expect(sent.fallbackModels).toBeUndefined();
  expect(sent.resolveFallbackModel).toBeUndefined();
  expect(request.model.id).toBe("magnitude-lfm2.5-350m");
  resolve.mockRejectedValueOnce(new Error("Model unavailable"));
  await expect(collect(runtime.run(request, context))).rejects.toThrow("Model unavailable");
  expect(ordinary.run).not.toHaveBeenCalled();
  expect(light.run).toHaveBeenCalledOnce();
});

const read = { name: "read_file", description: "Read a file", inputSchema: {
  type: "object", properties: { path: { type: "string" } }, required: ["path"],
} };
const search = { name: "web_search", description: "Search the web", inputSchema: {
  type: "object", properties: { query: { type: "string" } },
} };
const resolveMagnitude = async () => ({
  baseUrl: "http://127.0.0.1:4200/v1", apiKey: "temporary", contextWindow: 16384, servedModelId: "local:lfm2.5",
});
function magnitudeTurn(prompt: string): AgentRunRequest {
  return {
    ...deviceRequest(), model: { provider: "device", id: "magnitude-auto" }, sourceMessageId: "current",
    history: [{ id: "old", role: "user", content: "Lee anterior.md" }, { id: "current", role: "user", content: prompt }],
    prompt: prompt + "\n\n(Now: Saturday, 2026-12-19 14:00 UTC. Mention it only if asked.)",
    tools: [search, read], executeTool: vi.fn(async () => ({ path: "docs/plan.md", content: "Beta 2042" })),
  };
}

it("focuses Magnitude on the current file without using paths from recalled messages", async () => {
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* (input: AgentRunRequest) {
    yield { type: "done" as const, text: input.prompt };
  }) };
  const runtime = new DeviceModelRuntime(light, light, resolveMagnitude);
  const question = magnitudeTurn("¿Qué pone en docs/plan.md? Resúmelo en una frase.");
  question.prompt = "Lee privado.md\n\n" + question.prompt;
  const sent = async (input: AgentRunRequest) => {
    await collect(runtime.run(input, context));
    return light.run.mock.calls.at(-1)![0];
  };
  expect((await sent(question)).tools.map(tool => tool.name)).toEqual(["read_file"]);
  expect((await sent(magnitudeTurn("Explícame en dos frases qué es una API."))).tools).toEqual([]);
  for (const input of [
    magnitudeTurn("No leas docs/plan.md"),
    magnitudeTurn("Lee docs/plan.md y escribe respuesta.txt"),
    magnitudeTurn("Lee ../fuera.md"),
    magnitudeTurn("Busca en la web qué es una API."),
    { ...question, sourceMessageId: "missing" },
    { ...question, turnCheckpoint: "continue" },
    { ...question, ephemeral: true },
  ]) expect((await sent(input)).tools).toEqual([search, read]);
  expect(question.executeTool).not.toHaveBeenCalled();
  expect(question.tools).toEqual([search, read]);
});

it("asks for one native Magnitude call and gives Pi the actual result before answering", async () => {
  const bodies: Record<string, unknown>[] = [];
  const light = new PiAgentRuntime({ light: true, modelFetch: async (_input, options) => {
    bodies.push(JSON.parse(String(options?.body)));
    const call = bodies.length === 1;
    const chunk = (delta: object, finish: string | null = null) =>
      "data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1,
        model: "local:lfm2.5", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";
    const delta = call
      ? { tool_calls: [{ index: 0, id: "read1", type: "function", function: {
        name: "read_file", arguments: JSON.stringify({ path: "docs/plan.md" }),
      } }] }
      : { content: "Beta 2042" };
    return new Response(chunk({ role: "assistant", ...delta }) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const request = magnitudeTurn("Lee docs/plan.md");
  const runtime = new DeviceModelRuntime(light, light, resolveMagnitude);
  const events = await collect(runtime.run(request, context));
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toMatchObject({ temperature: 0, tool_choice: { type: "function", function: { name: "read_file" } },
    tools: [{ function: { name: "read_file", parameters: { properties: { path: { enum: ["docs/plan.md"] } } } } }] });
  expect(bodies[1]?.tool_choice).toBe("none");
  expect(JSON.stringify(bodies[1]?.messages)).toContain("Beta 2042");
  expect(request.executeTool).toHaveBeenCalledOnce();
  expect(events.at(-1)).toMatchObject({ type: "done", text: "Beta 2042" });
});

it("never forwards another path or repeats the read, and hides unsupported success claims", async () => {
  const light = { describe, abort: vi.fn(), async *run(input: AgentRunRequest) {
    yield { type: "text" as const, text: "Voy a leerlo." };
    await expect(input.executeTool!("read_file", { path: "secret.txt" }, "1")).rejects.toThrow();
    await expect(input.executeTool!("shell", { path: "docs/plan.md" }, "2")).rejects.toThrow();
    await input.executeTool!("read_file", { path: "docs/plan.md" }, "3");
    await expect(input.executeTool!("read_file", { path: "docs/plan.md" }, "4")).rejects.toThrow();
    yield { type: "done" as const, text: "He leído el archivo." };
  } };
  const request = magnitudeTurn("Resume docs/plan.md");
  request.executeTool = vi.fn(async () => ({ error: "missing", path: "docs/plan.md" }));
  const events = await collect(new DeviceModelRuntime(light, light, resolveMagnitude).run(request, context));
  expect(request.executeTool).toHaveBeenCalledExactlyOnceWith("read_file", { path: "docs/plan.md" }, "3", undefined, undefined);
  expect(events).toEqual([{ type: "done", text: "No he podido leer el archivo solicitado." }]);
});

it("preserves a host pause and does not force a read over new user instructions", async () => {
  const light = { describe, abort: vi.fn(), async *run(input: AgentRunRequest) {
    const steering = await input.claimSteering?.([]);
    const read = () => input.executeTool!("read_file", { path: "docs/plan.md" }, "call");
    if (steering?.length) await expect(read()).rejects.toThrow();
    else await read();
    yield { type: "done" as const };
  } };
  const request = magnitudeTurn("Read docs/plan.md");
  request.executeTool = vi.fn(async () => ({ kind: "agent_tool_result", details: { approval: "paused" }, terminate: true, content: [] }));
  const runtime = new DeviceModelRuntime(light, light, resolveMagnitude);
  expect(await collect(runtime.run(request, context))).toEqual([{ type: "done" }]);
  request.claimSteering = async () => [{ id: "new", messageId: "cancel", text: "Stop" }];
  expect(await collect(runtime.run(request, context))).toEqual([{ type: "done" }]);
  expect(request.executeTool).toHaveBeenCalledOnce();
});

it("does not turn a promise into a read and keeps ordinary local models unchanged", async () => {
  const light = { describe, abort: vi.fn(), async *run() {
    yield { type: "text" as const, text: "I will read it." };
    yield { type: "done" as const, text: "I will read it." };
  } };
  const request = magnitudeTurn("Read docs/plan.md");
  expect(await collect(new DeviceModelRuntime(light, light, resolveMagnitude).run(request, context)))
    .toEqual([{ type: "done", text: "I couldn't read the requested file." }]);
  const standard = new DeviceModelRuntime(light, light, async () => ({ ...(await resolveMagnitude()), servedModelId: undefined }));
  expect((await collect(standard.run({ ...request, model: deviceRequest().model }, context))).at(-1))
    .toEqual({ type: "done", text: "I will read it." });
  expect(request.executeTool).not.toHaveBeenCalled();
});

const list = { ...read, name: "list_files", description: "List a folder" };

function listingTurn(prompt: string, result: unknown): AgentRunRequest {
  return { ...magnitudeTurn(prompt), tools: [read, list, search], executeTool: vi.fn(async () => result) };
}

it("requires the native list_files call once and displays the exact names without a second generation", async () => {
  const bodies: Record<string, unknown>[] = [];
  const light = new PiAgentRuntime({ light: true, modelFetch: async (_input, options) => {
    bodies.push(JSON.parse(String(options?.body)));
    const chunk = (delta: object, finish: string | null = null) =>
      "data: " + JSON.stringify({ id: "c2", object: "chat.completion.chunk", created: 1,
        model: "local:lfm2.5", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";
    const call = bodies.length === 1;
    const delta = call ? { tool_calls: [{ index: 0, id: "list1", type: "function",
      function: { name: "list_files", arguments: JSON.stringify({ path: "notas" }) } }] } : { content: "inventado" };
    return new Response(chunk({ role: "assistant", ...delta }) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const request = listingTurn("¿Qué archivos hay en la carpeta notas?", { path: "notas", entries: [
    { path: "notas/plan.md", kind: "file", size: 56 }, { path: "notas/viajes", kind: "dir", size: 0 },
  ] });
  request.onToolCompleted = vi.fn();
  const events = await collect(new DeviceModelRuntime(light, light, resolveMagnitude).run(request, context));
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ tool_choice: { type: "function", function: { name: "list_files" } },
    tools: [{ function: { name: "list_files", parameters: { properties: { path: { enum: ["notas"] } } } } }] });
  expect(request.executeTool).toHaveBeenCalledOnce();
  expect(request.onToolCompleted).toHaveBeenCalledOnce();
  expect(events.at(-1)).toEqual({ type: "done", text: "Contenido de `notas`\n\n- `plan.md`\n- `viajes/`" });
});

it.each([
  [{ path: "Mis notas", entries: [] }, "The folder `Mis notas` is empty."],
  [{ path: "Mis notas", entries: [], error: "missing", workspaceHas: ["private"] }, "I couldn't list the folder `Mis notas`."],
  [{ path: "other", entries: [] }, "I couldn't list the folder `Mis notas`."],
  [{ path: "Mis notas", entries: [{ kind: "file", path: "Mis notas/../private" }] }, "I couldn't list the folder `Mis notas`."],
])("checks the listing receipt and keeps the original path for %j", async (result, expected) => {
  const light = { describe, abort: vi.fn(), async *run(input: AgentRunRequest) {
    expect(input.tools.map(t => t.name)).toEqual(["list_files"]);
    yield { type: "text" as const, text: "invented file" };
    await expect(input.executeTool!("read_file", { path: "Mis notas" }, "1")).rejects.toThrow();
    await expect(input.executeTool!("list_files", { path: "other" }, "2")).rejects.toThrow();
    await input.executeTool!("list_files", { path: "Mis notas" }, "3");
    await expect(input.executeTool!("list_files", { path: "Mis notas" }, "4")).rejects.toThrow();
    yield { type: "done" as const, text: "invented file" };
  } };
  const request = listingTurn('List files in "Mis notas"', result);
  const events = await collect(new DeviceModelRuntime(light, light, resolveMagnitude).run(request, context));
  expect(events).toEqual([{ type: "done", text: expected }]);
  expect(request.executeTool).toHaveBeenCalledExactlyOnceWith("list_files", { path: "Mis notas" }, "3", undefined, undefined);
});

it("does not add a missing listing capability or specialize unrelated or resumed turns", async () => {
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* (_input: AgentRunRequest) {
    yield { type: "done" as const, text: "invented" };
  }) };
  const runtime = new DeviceModelRuntime(light, light, resolveMagnitude);
  const request = magnitudeTurn("Lista los archivos de docs");
  expect(await collect(runtime.run(request, context))).toEqual([{ type: "done", text: "No he podido listar la carpeta `docs`." }]);
  expect(light.run.mock.calls[0]![0].tools).toEqual([]);
  for (const input of [
    listingTurn("Lista los archivos de ../docs", null),
    listingTurn("List files in /tmp", null),
    listingTurn("Lista la carpeta docs y abre plan.md", null),
    listingTurn("No muestres los archivos de notas", null),
    { ...listingTurn("List files in docs", null), turnCheckpoint: "resume" },
  ]) {
    await collect(runtime.run(input, context));
    expect(light.run.mock.calls.at(-1)![0].tools).toEqual(input.tools);
  }
});

it("generates an isolated local draft on the original loopback model without tools", async () => {
  const ordinary = { describe, abort: vi.fn(), run: vi.fn() };
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* (input: AgentRunRequest) {
    yield { type: "text" as const, text: input.ephemeral ? "Use the first title." : "Here are two titles." };
    yield { type: "done" as const };
  }) };
  const resolve = vi.fn(async () => ({ baseUrl: "http://127.0.0.1:4100/v1", apiKey: "per-start-key", contextWindow: 16384 }));
  const runtime = new DeviceModelRuntime(ordinary, light, resolve);
  const events = await collect(runtime.run({
    ...deviceRequest(), prompt: "Private runtime prompt", suggestNextPrompt: true,
    nextPromptContext: [{ role: "user", text: "Suggest two titles." }],
  }, context));
  expect(resolve).toHaveBeenCalledOnce();
  expect(ordinary.run).not.toHaveBeenCalled();
  expect(light.run).toHaveBeenCalledTimes(2);
  const [reply, suggestion] = light.run.mock.calls.map(([request]) => request);
  expect(suggestion!.model).toMatchObject({ ...reply!.model, maxTokens: 192 });
  expect(suggestion).toMatchObject({ tools: [], history: [], ephemeral: true });
  expect(suggestion!.prompt).toContain("Suggest two titles.");
  expect(suggestion!.prompt).toContain("Here are two titles.");
  expect(suggestion!.prompt).not.toContain("Private runtime prompt");
  expect(events).toEqual([
    { type: "text", text: "Here are two titles." },
    { type: "done", nextPrompt: "Use the first title." },
  ]);
});

it("compacts only admitted studio tools without adding paid tools, credentials or a cloud fallback", async () => {
  const ordinary = { describe, abort: vi.fn(), run: vi.fn() };
  const light = { describe, abort: vi.fn(), run: vi.fn(async function* (input: AgentRunRequest) {
    yield { type: "done" as const, text: input.prompt };
  }) };
  const runtime = new DeviceModelRuntime(ordinary, light, async () => ({
    baseUrl: "http://127.0.0.1:4100/v1", apiKey: "per-start-key", contextWindow: 16384,
  }));
  const tools = ["offer_app", "render_animation", "read_file"].map(name => ({
    name, description: "long reference", inputSchema: { type: "object", properties: {} },
  }));
  await collect(runtime.run({ ...deviceRequest(), prompt: "/video", tools }, context));
  const [sent] = light.run.mock.calls[0]!;
  expect(sent.tools.map(tool => tool.name)).toEqual(tools.map(tool => tool.name));
  expect(sent.tools.map(tool => tool.inputSchema)).toEqual(tools.map(tool => tool.inputSchema));
  expect(sent.tools[0]!.description).toContain("offer_app");
  expect(sent.tools[1]!.description).toContain("3D motifs");
  expect(sent.tools[2]).toEqual(tools[2]);
  expect(sent.fallbackModels).toBeUndefined();
  expect(ordinary.run).not.toHaveBeenCalled();
});

it("explains that an older Desktop cannot run local models", async () => {
  const runtime = new DeviceModelRuntime({ describe, abort: vi.fn(), run: vi.fn() }, { describe, abort: vi.fn(), run: vi.fn() }, undefined);
  await expect(collect(runtime.run(deviceRequest(), context))).rejects.toThrow("cannot run models on this PC");
});

it("answers a real Pi turn from an OpenAI-compatible server on loopback, keyed per start", async () => {
  const bodies: { authorization?: string; body: { model?: string; messages?: unknown[] } }[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    bodies.push({ authorization: request.headers.authorization, body: JSON.parse(raw || "{}") });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "qwen3.5-2b", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    response.write(chunk({ role: "assistant", content: "Hola" }));
    response.write(chunk({}, "stop"));
    response.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "qwen3.5-2b", choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const port = (server.address() as { port: number }).port;
  const runtime = new DeviceModelRuntime(new PiAgentRuntime(), new PiAgentRuntime({ maxEagerToolSchemas: 12, light: true }),
    async () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "per-start-key", contextWindow: 16384 }));
  const events = await collect(runtime.run(deviceRequest(), context));
  expect(events.filter((event) => event.type === "text").map((event) => (event as { text: string }).text).join("")).toContain("Hola");
  expect(events.at(-1)?.type).toBe("done");
  expect(bodies[0]).toMatchObject({ authorization: "Bearer per-start-key", body: { model: "qwen3.5-2b" } });
  // Light mode: a short style, no "say what you will do first" reminder, no work-plan tool.
  const sent = JSON.stringify(bodies[0]!.body);
  expect(sent).toContain("Answer the question itself");
  expect(sent).toContain("ONE sentence, under 25 words");
  expect(sent).toContain("Give full detail when requested or necessary");
  expect(sent).not.toContain("Mycellios conversation style");
  expect(sent).not.toContain("mycellios_turn_style");
  expect(sent).not.toContain("update_work_plan");

  const instructions = `Owner prefers detailed explanations.\n\n${CONVERSATION_STYLE}`;
  await collect(runtime.run({ ...deviceRequest(), instructions }, context));
  const withDefaults = JSON.stringify(bodies[1]!.body);
  expect(withDefaults).toContain("Owner prefers detailed explanations.");
  expect(withDefaults.match(/ONE sentence, under 25 words/g)).toHaveLength(1);
});
