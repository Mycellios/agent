// PRE only. Holds the restricted OmniRoute key of Centinela and serves one Unix socket to the
// review executor, which never sees the key. It accepts only the two turns of an Ataula review, once
// each and in order, and answers only with the subscription models of the combo. Anything else drops
// the connection.
import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { ataulaControls, verifyAtaulaDecision } from "./centinela-pre-controls.mjs";

const model = "centinela-qa";
const url = "https://omniroute.nodecodex.io/v1/chat/completions";
const socket = "/run/qa-omniroute-pre/model.sock";
const tool = "jarvis_qa_assignment";
// The members of the combo that passed the Centinela exam. A new member needs a new exam.
const served = new Set(["gpt-6-luna", "gpt-6-sol", "cx/gpt-6-luna", "cx/gpt-6-sol"]);
const limit = 100_000;

const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// The executor cannot supply a schema or prescribe a verdict.
function decisionFormat(challenge) {
  const object = (properties) => ({
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  return {
    type: "json_schema",
    json_schema: {
      name: "ataula_review",
      strict: true,
      schema: object({
        challenge: { type: "string", const: challenge },
        controls: object({
          health: { type: "boolean" },
          readiness: { type: "boolean" },
          revision: { type: "boolean" },
        }),
        verdict: { type: "string", enum: ["passed", "failed"] },
        themes: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: { type: "string", minLength: 1, maxLength: 40 },
        },
        note: { type: "string", minLength: 1, maxLength: 800 },
      }),
    },
  };
}

// Bytes, checked before keeping each chunk: nothing beyond the limit is held.
async function boundedText(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    assert(size <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Exactly two turns: ask for the assignment, then decide on that one result.
function modelRequest(q) {
  assert(record(q) && Array.isArray(q.tools) && Array.isArray(q.messages));
  assert(q.tools.every((t) => record(t) && record(t.function)));
  assert(q.messages.every(record));
  assert(
    Object.keys(q).every((k) =>
      [
        "model",
        "messages",
        "stream",
        "stream_options",
        "store",
        "max_completion_tokens",
        "tools",
        "tool_choice",
      ].includes(k),
    ),
  );
  assert(q.model === model && q.stream === true && q.stream_options?.include_usage === true);
  assert(q.tools.length === 1 && q.tools[0].function.name === tool);
  assert(q.messages.every((m) => typeof m.content === "string" || m.content == null));
  const roles = q.messages.map((m) => m.role).join();
  const decision = roles === "system,user,assistant,tool";
  assert(decision || roles === "system,user");
  assert(q.tool_choice === (decision ? "none" : "required"));
  const challenge = q.tools[0].function.parameters?.properties?.challenge?.const;
  assert(typeof challenge === "string" && /^[0-9a-f]{64}$/.test(challenge));
  assert(
    q.messages.every(
      (m) => m.role === "assistant" || (!("tool_calls" in m) && !("function_call" in m)),
    ),
  );
  // What the first turn showed the model: the decision has to repeat it unchanged.
  // Messages are rebuilt field by field: nothing the checks do not read reaches the model.
  const [system, user] = q.messages.map(({ role, content }) => ({ role, content }));
  const shown = { system, user, tools: q.tools };
  if (!decision) return { body: { ...q, messages: [system, user] }, challenge, shown };
  const [, , asked, result] = q.messages;
  const call = asked.tool_calls?.[0];
  assert(
    asked.tool_calls?.length === 1 &&
      call.function?.name === tool &&
      typeof call.id === "string" &&
      call.id !== "" &&
      result.tool_call_id === call.id,
  );
  const replayed = { id: call.id, arguments: JSON.parse(call.function.arguments) };
  const messages = [
    system,
    user,
    {
      role: "assistant",
      content: asked.content ?? null,
      tool_calls: [
        {
          id: call.id,
          type: "function",
          // Written again from the compared value: a duplicated key cannot carry anything else.
          function: { name: tool, arguments: JSON.stringify(replayed.arguments) },
        },
      ],
    },
    { role: "tool", tool_call_id: call.id, content: result.content },
  ];
  return {
    body: { ...q, messages, response_format: decisionFormat(challenge) },
    challenge,
    shown,
    replay: { call: replayed, content: asked.content ?? "" },
  };
}

// One assignment per challenge: one first turn, then one decision that replays it exactly.
// A step is spent before the model is asked, so nothing can be retried or taken out of order.
function spend(assignments, { challenge, shown, replay }) {
  if (!replay) assert(!assignments.has(challenge));
  const issued = assignments.get(challenge);
  assignments.set(challenge, null);
  if (replay) assert(isDeepStrictEqual(issued, { shown, ...replay }));
}

async function review(req, res, key, upstream, assignments) {
  assert(req.method === "POST" && req.url === "/v1/chat/completions");
  const turn = modelRequest(JSON.parse(await boundedText(req)));
  spend(assignments, turn);
  const { body, challenge, shown } = turn;
  const decision = turn.replay !== undefined;
  const expected = decision ? ataulaControls(JSON.parse(body.messages[3].content)) : undefined;
  let issued;
  const stop = new AbortController();
  res.once("close", () => stop.abort());
  const response = await upstream(url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      // The evidence reaches the model as sent and its answer is never a stored one.
      "x-omniroute-compression": "off",
      "x-omniroute-no-cache": "true",
      "x-omniroute-no-memory": "true",
    },
    // A stream can open before a target answers, without saying who serves it. A whole answer
    // always carries the route, so it is asked whole and streamed to the executor here.
    body: JSON.stringify({ ...body, stream: false, stream_options: undefined }),
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(170_000)]),
  });
  const header = (name) => response.headers.get(name);
  assert(response.status === 200 && header("content-type")?.startsWith("application/json"));
  // Positive evidence of the subscription route, or no zero cost.
  assert(header("x-omniroute-provider") === "cx");
  const cached = header("x-omniroute-cache-hit");
  assert(cached === null || cached.toLowerCase() === "false");
  // OmniRoute prices every answer at list price, also a subscription one: it must be there, but it
  // is an estimate and not a charge.
  assert(/^\d+(\.\d+)?$/.test(header("x-omniroute-response-cost") ?? ""));

  const answer = JSON.parse(await boundedText(response.body));
  assert(record(answer) && !answer.error && answer.object === "chat.completion");
  const { id, created, model: answered, usage } = answer;
  assert(typeof id === "string" && id !== "" && served.has(answered));
  assert(Array.isArray(answer.choices) && answer.choices.length === 1);
  const [choice] = answer.choices;
  assert(record(choice) && choice.index === 0 && record(choice.message));
  const { content, tool_calls: calls } = choice.message;
  const delta = { role: "assistant" };
  if (typeof content === "string" && content !== "") delta.content = content;
  if (decision) {
    assert(choice.finish_reason === "stop" && !calls?.length && delta.content);
    verifyAtaulaDecision(JSON.parse(delta.content), challenge, expected);
  } else {
    assert(choice.finish_reason === "tool_calls" && calls?.length === 1);
    const [call] = calls;
    assert(typeof call.id === "string" && call.id !== "" && call.type === "function");
    assert(call.function?.name === tool && typeof call.function.arguments === "string");
    delta.tool_calls = [
      {
        index: 0,
        id: call.id,
        type: "function",
        function: { name: tool, arguments: call.function.arguments },
      },
    ];
    issued = {
      shown,
      call: { id: call.id, arguments: JSON.parse(call.function.arguments) },
      content: delta.content ?? "",
    };
  }
  // A metered route reports what it charges. The subscription reports nothing.
  assert(record(usage) && (usage.cost === undefined || usage.cost === 0));
  assert(
    [usage.prompt_tokens, usage.completion_tokens, usage.total_tokens].every(
      (x) => Number.isSafeInteger(x) && x > 0,
    ),
  );
  assert(usage.prompt_tokens + usage.completion_tokens === usage.total_tokens);
  // Only an answer that passed every check can be decided on.
  if (issued) assignments.set(challenge, issued);

  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason, extra) =>
    res.write(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model: answered,
        choices: [{ index: 0, delta, finish_reason }],
        ...extra,
      })}\n\n`,
    );
  send(delta, null);
  // No metered spend: the only accepted route and models are covered by the subscription.
  send({}, choice.finish_reason, { usage: { ...usage, cost: 0 } });
  res.end("data: [DONE]\n\n");
}

export function modelService(key, upstream = fetch) {
  // Kept for the life of the process: the unit runs for one rehearsal window.
  const assignments = new Map();
  const server = createServer((req, res) => {
    review(req, res, key, upstream, assignments).catch(() => res.destroy());
  });
  server.maxConnections = 1;
  return server;
}

// systemd owns the socket directory (0710, provider:executor) and hands over the credential.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by systemd for the PRE unit, not a build input.
  const key = readFileSync(join(process.env.CREDENTIALS_DIRECTORY, "omniroute-key"), "utf8").trim();
  assert(/^sk-[A-Za-z0-9_-]{16,}$/.test(key));
  process.umask(0o077);
  modelService(key).listen(socket, () => chmodSync(socket, 0o660));
}
