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
const decide = {
  ...ask,
  tool_choice: "none",
  messages: [
    ...ask.messages,
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: "call_1", content: "{}" },
  ],
};

const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
const chunk = (finish: string | null, extra: object = {}) => ({
  id: "x",
  model: "gpt-6-luna",
  choices: [{ index: 0, delta: { content: "{}" }, finish_reason: finish }],
  ...extra,
});
const beat = { id: "chatcmpl-keepalive", model: "keepalive", choices: [] };
const answer = [beat, chunk(null), chunk("stop", { usage })];

const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function service(events: object[], headers: Record<string, string> = {}, done = true) {
  const upstream = vi.fn<typeof fetch>(async () => {
    const lines = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(lines + (done ? "data: [DONE]\n\n" : ""), {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", ...headers },
    });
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
  const headers = { "x-omniroute-provider": "cx", "x-omniroute-response-cost": "0.0000000000" };
  const { send, upstream } = await service(answer, headers);
  for (const body of [ask, decide]) {
    const events = await send(body);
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
  const { schema } = JSON.parse(String(init?.body)).response_format.json_schema;
  expect(schema.properties.challenge).toEqual({ type: "string", const: challenge });
});

it.each<[string, object[], Record<string, string>?, boolean?]>([
  ["another model", [chunk("stop", { usage, model: "openai/gpt-6-luna" })]],
  ["a model change", [chunk(null), chunk("stop", { usage, model: "gpt-6-sol" })]],
  ["a metered cost", [chunk("stop", { usage: { ...usage, cost: 0.01 } })]],
  ["a metered cost header", answer, { "x-omniroute-response-cost": "0.0100000000" }],
  ["another provider", answer, { "x-omniroute-provider": "openrouter" }],
  ["a cached answer", answer, { "x-omniroute-cache-hit": "true" }],
  ["an upstream error", [chunk("stop", { usage, error: { message: "x" } })]],
  ["missing usage", [chunk("stop")]],
  ["a truncated stream", answer, {}, false],
])("drops %s", async (_, events, headers, done) => {
  const { send } = await service(events, headers, done);
  await expect(send(ask)).rejects.toThrow();
});

it.each<[string, object]>([
  ["another model", { ...ask, model: "cx/gpt-6-sol" }],
  ["another field", { ...ask, reasoning_effort: "high" }],
  ["its own schema", { ...decide, response_format: { type: "text" } }],
  ["another tool", { ...ask, tools: [{ type: "function", function: { name: "shell" } }] }],
  ["tools on the decision", { ...decide, tool_choice: "auto" }],
])("never forwards %s", async (_, body) => {
  const { send, upstream } = await service(answer);
  await expect(send(body)).rejects.toThrow();
  expect(upstream).not.toHaveBeenCalled();
});
