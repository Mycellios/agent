// PRE only. Holds the restricted OmniRoute key of Centinela and serves one Unix socket to the
// review executor, which never sees the key. It accepts only the two turns of an Ataula review and
// answers only with the subscription models of the combo. Anything else drops the connection.
import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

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
  assert(typeof challenge === "string" && /^[0-9a-f]{64}$/.test(challenge));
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
async function requestBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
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
  assert(
    q.messages.every(
      (m) => m.role === "assistant" || (!("tool_calls" in m) && !("function_call" in m)),
    ),
  );
  if (!decision) return q;
  const [, , asked, result] = q.messages;
  const call = asked.tool_calls?.[0];
  assert(
    asked.tool_calls?.length === 1 &&
      call.function?.name === tool &&
      typeof call.id === "string" &&
      call.id !== "" &&
      result.tool_call_id === call.id,
  );
  return {
    ...q,
    response_format: decisionFormat(q.tools[0].function.parameters?.properties?.challenge?.const),
  };
}

async function review(req, res, key, upstream) {
  assert(req.method === "POST" && req.url === "/v1/chat/completions");
  const body = modelRequest(JSON.parse(await requestBody(req)));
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
    body: JSON.stringify(body),
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(170_000)]),
  });
  const header = (name) => response.headers.get(name);
  assert(response.status === 200 && header("content-type")?.startsWith("text/event-stream"));
  // OmniRoute omits the routing headers when the stream opens before a target answers.
  // The model of every chunk is checked either way.
  assert([null, "cx"].includes(header("x-omniroute-provider")));
  assert(header("x-omniroute-cache-hit") !== "true");
  const charged = header("x-omniroute-response-cost");
  assert(charged === null || Number(charged) === 0);

  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  // Nothing from the end of the answer leaves before the whole upstream stream is verified.
  const held = [];
  let id, answered, usage, done;
  for await (const line of createInterface({
    input: Readable.fromWeb(response.body),
    crlfDelay: Number.POSITIVE_INFINITY,
  })) {
    if (!line || line.startsWith(":")) continue;
    assert(!done && line.startsWith("data: "));
    if (line === "data: [DONE]") {
      done = true;
      continue;
    }
    const event = JSON.parse(line.slice(6));
    assert(record(event) && !event.error && Array.isArray(event.choices));
    // OmniRoute's heartbeat while the model thinks.
    if (event.model === "keepalive" && !event.choices.length && event.usage == null) continue;
    id ??= event.id;
    answered ??= event.model;
    assert(typeof id === "string" && id !== "" && event.id === id);
    assert(served.has(answered) && event.model === answered && !usage);
    const [choice] = event.choices;
    const finish = choice?.finish_reason;
    if (held.length) assert(!choice);
    else assert(event.choices.length === 1 && choice.index === 0);
    if (finish != null) assert(["stop", "tool_calls"].includes(finish));
    if (event.usage != null) {
      const u = event.usage;
      assert(finish != null || held.length);
      // A metered route reports what it charges. The subscription reports nothing.
      assert(u.cost === undefined || u.cost === 0);
      assert(
        [u.prompt_tokens, u.completion_tokens, u.total_tokens].every(
          (x) => Number.isSafeInteger(x) && x > 0,
        ),
      );
      assert(u.prompt_tokens + u.completion_tokens === u.total_tokens);
      usage = u;
    }
    if (held.length || finish != null) held.push(event);
    else send(event);
  }
  assert(done && usage);
  // No metered spend: the only accepted models are covered by the subscription.
  usage.cost = 0;
  for (const event of held) send(event);
  res.end("data: [DONE]\n\n");
}

export function modelService(key, upstream = fetch) {
  const server = createServer((req, res) => {
    review(req, res, key, upstream).catch(() => res.destroy());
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
