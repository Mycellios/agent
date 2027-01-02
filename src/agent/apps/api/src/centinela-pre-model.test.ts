// Synthetic upstream and key. No OmniRoute, no PRE service.
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { modelService } from "../../../scripts/centinela-pre-model.mjs";
import { preModelFetch } from "./centinela-pre-model.js";

const challenge = "a".repeat(64);
const tool = { name: "jarvis_qa_assignment" };
const call = { id: "call_1", type: "function", function: { ...tool, arguments: "{}" } };
const ask = {
  model: "centinela-qa",
  stream: true,
  stream_options: { include_usage: true },
  tool_choice: "required",
  tools: [
    {
      type: "function",
      function: { ...tool, parameters: { properties: { challenge: { const: challenge } } } },
    },
  ],
  messages: [
    { role: "system", content: "s" },
    { role: "user", content: "u" },
  ] as object[],
};
const sha = "b".repeat(40);
const checks = ["ready", "health"].map((path) => ({
  name: `health /api/v1/${path}`,
  kind: "health",
  status: "passed",
  httpStatus: 200,
  observedRevision: sha,
  viewport: null,
}));
const evidence = { app: "ataula-api", sha, checks };
const controls = { health: true, readiness: true, revision: true };
const decision = { challenge, controls, verdict: "passed", themes: ["API"], note: "OK" };
const decide = {
  ...ask,
  tool_choice: "none",
  messages: [
    ...ask.messages,
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: "call_1", content: JSON.stringify(evidence) },
  ],
};

const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
const completion = (message: object, finish: string, extra: object = {}) => ({
  id: "x",
  object: "chat.completion",
  created: 1,
  model: "gpt-6-luna",
  choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", ...message } }],
  usage,
  ...extra,
});
const asked = completion({ content: "", tool_calls: [call] }, "tool_calls");
const decided = completion({ content: JSON.stringify(decision) }, "stop");

const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

// Behaves like OmniRoute: a stream opens before the cost is known and reports zero; a whole
// answer reports the list price estimate, also for the subscription.
async function service(
  options: {
    headers?: Record<string, string | null>;
    body?: object | string;
    decisionText?: string;
  } = {},
) {
  const upstream = vi.fn<typeof fetch>(async (_, init) => {
    const q = JSON.parse(String(init?.body));
    const answer =
      q.tool_choice === "none"
        ? completion(
            {
              content:
                options.decisionText ??
                JSON.stringify({
                  ...decision,
                  challenge: q.tools[0].function.parameters.properties.challenge.const,
                }),
            },
            "stop",
          )
        : asked;
    const body = options.body ?? answer;
    const headers = new Headers({
      "content-type": q.stream ? "text/event-stream" : "application/json",
      "x-omniroute-provider": "cx",
      "x-omniroute-cache-hit": "false",
      "x-omniroute-response-cost": q.stream ? "0.0000000000" : "0.0000196000",
    });
    for (const [name, value] of Object.entries(options.headers ?? {}))
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    if (typeof body === "string") return new Response(body, { headers });
    if (!q.stream) return new Response(JSON.stringify(body), { headers });
    const { choices, ...rest } = body as typeof answer;
    const [choice] = choices;
    const event = {
      ...rest,
      choices: [{ index: 0, delta: choice!.message, finish_reason: choice!.finish_reason }],
    };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers });
  });
  const dir = await mkdtemp(join(tmpdir(), "pre-model-"));
  const server: Server = modelService("sk-synthetic-key-0000", upstream);
  server.listen(join(dir, "model.sock"));
  await once(server, "listening");
  stops.push(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  const send = async (body: object) => {
    const response = await preModelFetch(
      JSON.stringify(body),
      AbortSignal.timeout(5000),
      join(dir, "model.sock"),
    );
    return (await response.text())
      .split("\n\n")
      .filter((line) => line && line !== "data: [DONE]")
      .map((line) => JSON.parse(line.slice(6)));
  };
  return { send, upstream };
}

it("serves both turns over the socket and declares no metered cost", async () => {
  const { send, upstream } = await service();
  const first = await send(ask);
  expect(first[0].choices[0].delta.tool_calls).toEqual([{ index: 0, ...call }]);
  expect(first.at(-1).choices[0].finish_reason).toBe("tool_calls");
  const second = await send(decide);
  expect(second[0].choices[0].delta.content).toBe(JSON.stringify(decision));
  for (const events of [first, second]) {
    expect(events.map((e) => e.model)).toEqual(["gpt-6-luna", "gpt-6-luna"]);
    expect(events.at(-1).usage).toEqual({ ...usage, cost: 0 });
  }
  const [url, init] = upstream.mock.calls[1]!;
  expect(url).toBe("https://omniroute.nodecodex.io/v1/chat/completions");
  expect(init?.redirect).toBe("error");
  expect(init?.headers).toMatchObject({
    Authorization: "Bearer sk-synthetic-key-0000",
    "x-omniroute-compression": "off",
    "x-omniroute-no-cache": "true",
    "x-omniroute-no-memory": "true",
  });
  expect(JSON.parse(String(upstream.mock.calls[0]![1]?.body)).response_format).toBeUndefined();
  const sent = JSON.parse(String(init?.body));
  expect(sent.stream).toBe(false);
  expect(sent).not.toHaveProperty("stream_options");
  expect(sent.response_format.json_schema.schema.properties.challenge).toEqual({
    type: "string",
    const: challenge,
  });
});

it.each<[string, Parameters<typeof service>[0]]>([
  ["no provider", { headers: { "x-omniroute-provider": null } }],
  ["another provider", { headers: { "x-omniroute-provider": "openrouter" } }],
  ["no cost metadata", { headers: { "x-omniroute-response-cost": null } }],
  ["an unreadable cost", { headers: { "x-omniroute-response-cost": "unknown" } }],
  ["a cache hit", { headers: { "x-omniroute-cache-hit": "true" } }],
  ["a capitalised cache hit", { headers: { "x-omniroute-cache-hit": "True" } }],
  ["an unknown cache state", { headers: { "x-omniroute-cache-hit": "1" } }],
  ["another model", { body: { ...asked, model: "openai/gpt-6-luna" } }],
  ["a metered cost", { body: { ...asked, usage: { ...usage, cost: 0.01 } } }],
  ["an upstream error", { body: { ...asked, error: { message: "x" } } }],
  ["missing usage", { body: { ...asked, usage: undefined } }],
  ["a truncated answer", { body: JSON.stringify(asked).slice(0, -2) }],
  ["a decision instead of the assignment call", { body: decided }],
])("drops %s", async (_, options) => {
  const { send } = await service(options);
  await expect(send(ask)).rejects.toThrow();
});

it.each<[string, Record<string, string | null>]>([
  ["no cache header", { "x-omniroute-cache-hit": null }],
  ["a capitalised cache miss", { "x-omniroute-cache-hit": "False" }],
])("accepts %s", async (_, headers) => {
  const { send } = await service({ headers });
  await expect(send(ask)).resolves.toHaveLength(2);
});

it.each<[string, object]>([
  ["another model", { ...ask, model: "cx/gpt-6-sol" }],
  ["another field", { ...ask, reasoning_effort: "high" }],
  ["another tool", { ...ask, tools: [{ type: "function", function: { name: "shell" } }] }],
  ["no assignment challenge", { ...ask, tools: [{ type: "function", function: tool }] }],
])("never forwards %s", async (_, body) => {
  const { send, upstream } = await service();
  await expect(send(body)).rejects.toThrow();
  expect(upstream).not.toHaveBeenCalled();
});

const otherCall = {
  ...decide,
  messages: [
    ...ask.messages,
    { role: "assistant", content: null, tool_calls: [{ ...call, id: "call_2" }] },
    { role: "tool", tool_call_id: "call_2", content: "{}" },
  ],
};
const otherAssignment = (body: typeof ask) => ({
  ...body,
  tools: [
    {
      type: "function",
      function: { ...tool, parameters: { properties: { challenge: { const: "b".repeat(64) } } } },
    },
  ],
});

// Every earlier turn is accepted; the last one is refused without reaching the model.
it.each<[string, object[]]>([
  ["a decision without an assignment turn", [decide]],
  ["a repeated assignment turn", [ask, ask]],
  ["a decision on another tool call", [ask, otherCall]],
  ["a decision for another assignment", [ask, otherAssignment(decide)]],
  ["a second decision", [ask, decide, decide]],
  ["an assignment turn after the decision", [ask, decide, ask]],
  ["a decision retried on the right call", [ask, otherCall, decide]],
  ["a decision with its own schema", [ask, { ...decide, response_format: { type: "text" } }]],
  ["tools on the decision", [ask, { ...decide, tool_choice: "auto" }]],
])("refuses %s", async (label, turns) => {
  const { send, upstream } = await service();
  const accepted = label === "a decision retried on the right call" ? 1 : turns.length - 1;
  for (const body of turns.slice(0, accepted)) await send(body);
  for (const body of turns.slice(accepted)) await expect(send(body)).rejects.toThrow();
  expect(upstream).toHaveBeenCalledTimes(accepted);
});

it("keeps consecutive assignments apart", async () => {
  const { send } = await service();
  for (const body of [ask, decide, otherAssignment(ask), otherAssignment(decide)])
    await expect(send(body)).resolves.toHaveLength(2);
});

it("rejects a decision that changes the history or the tool arguments", async () => {
  const [system, user, assistant, result] = decide.messages;
  for (const messages of [
    [{ role: "system", content: "other" }, user, assistant, result],
    [system, { role: "user", content: "other" }, assistant, result],
    [system, user, { ...assistant, content: "added" }, result],
    [
      system,
      user,
      { ...assistant, tool_calls: [{ ...call, function: { ...tool, arguments: '{"a":1}' } }] },
      result,
    ],
  ]) {
    const { send, upstream } = await service();
    await send(ask);
    await expect(send({ ...decide, messages: messages as object[] })).rejects.toThrow();
    expect(upstream).toHaveBeenCalledTimes(1);
  }
});

it("does not authorize a decision after a rejected first answer", async () => {
  const { send, upstream } = await service({ body: { ...asked, usage: { ...usage, cost: 1 } } });
  await expect(send(ask)).rejects.toThrow();
  await expect(send(decide)).rejects.toThrow();
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("forwards only the message fields it checks", async () => {
  const { send, upstream } = await service();
  const [system, user, assistant, result] = decide.messages;
  const extra = { function_call: { name: "x" }, extra: "y" };
  await send({ ...ask, messages: [{ ...system, extra: "y" }, user] as object[] });
  await send({
    ...decide,
    messages: [system, user, { ...assistant, ...extra }, { ...result, name: "y" }] as object[],
  });
  for (const [, init] of upstream.mock.calls)
    expect(String(init?.body)).not.toMatch(/function_call|"extra"|"name":"y"/);
});

it("drops duplicated keys from the replayed tool arguments", async () => {
  const { send, upstream } = await service();
  const [system, user, assistant, result] = decide.messages;
  await send(ask);
  const repeated = { ...call, function: { ...tool, arguments: '{"a":"hidden","a":1}' } };
  await expect(
    send({
      ...decide,
      messages: [system, user, { ...assistant, tool_calls: [repeated] }, result] as object[],
    }),
  ).rejects.toThrow();
  const other = await service({
    body: completion(
      { content: "", tool_calls: [{ ...call, function: { ...tool, arguments: '{"a":1}' } }] },
      "tool_calls",
    ),
  });
  await other.send(ask);
  // This double answers with a tool call again, so only what was forwarded matters.
  await expect(
    other.send({
      ...decide,
      messages: [system, user, { ...assistant, tool_calls: [repeated] }, result] as object[],
    }),
  ).rejects.toThrow();
  expect(String(other.upstream.mock.calls[1]![1]?.body)).not.toContain("hidden");
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([true, false])("keeps revision independent of HTTP 503 (revision %s)", async (revision) => {
  const decisionText = JSON.stringify({
    ...decision,
    verdict: "failed",
    controls: { health: false, readiness: true, revision },
    note: "HTTP 503",
  });
  const { send } = await service({ decisionText });
  await send(ask);
  const content = JSON.stringify({
    ...evidence,
    checks: [checks[0], { ...checks[1], status: "failed", httpStatus: 503 }],
  });
  const result = send({
    ...decide,
    messages: [...decide.messages.slice(0, 3), { ...decide.messages[3], content }],
  });
  if (revision) expect((await result)[0].choices[0].delta.content).toBe(decisionText);
  else await expect(result).rejects.toThrow();
});

it.each([
  ["duplicate endpoint", [checks[0], checks[0]]],
  ["missing endpoint", [checks[1]]],
  ["wrong revision", [checks[0], { ...checks[1], observedRevision: "c".repeat(40) }]],
  ["missing revision", [checks[0], { ...checks[1], observedRevision: undefined }]],
  ["failed status", [{ ...checks[0], status: "failed" }, checks[1]]],
  ["unexpected HTTP status", [checks[0], { ...checks[1], httpStatus: 503 }]],
])("rejects a positive decision with %s", async (_, supplied) => {
  const { send } = await service();
  await send(ask);
  const content = JSON.stringify({ ...evidence, checks: supplied });
  await expect(
    send({
      ...decide,
      messages: [...decide.messages.slice(0, 3), { ...decide.messages[3], content }],
    }),
  ).rejects.toThrow();
});
