// Against the private Engine split-chat trial. Only synthetic text leaves this process.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { MAGNITUDE_SPLIT_ID } from "../packages/adapters/src/magnitude-split.ts";
import { PiAgentRuntime } from "../packages/adapters/src/pi-runtime.ts";
import { probeOpenAiCompatibleModels } from "../packages/adapters/src/pi-openai-compatible-provider.ts";

const apiKey = process.env.MYCELLIOS_MAGNITUDE_CHAT_KEY;
assert(apiKey, "Set MYCELLIOS_MAGNITUDE_CHAT_KEY for the running trial.");
const connection = { baseUrl: "http://127.0.0.1:31859/v1", apiKey, allowPrivateEndpoint: true };
const signal = AbortSignal.timeout(180_000);
assert.deepEqual(await probeOpenAiCompatibleModels(connection, undefined, signal, { allowPrivate: true }), [MAGNITUDE_SPLIT_ID]);

const runtime = new PiAgentRuntime();
const reference = String(randomInt(1000, 9999));
const history: AgentRunRequest["history"] = [];
for (const prompt of [
  `El número de mi reserva es ${reference}. Responde solo con el número.`,
  "¿Cuál era el número de mi reserva? Responde solo con el número.",
]) {
  const id = String(history.length + 1);
  history.push({ id, role: "user", content: prompt });
  let reply = "";
  let streamed = false;
  let done = false;
  for await (const event of runtime.run({
    botId: "mico", threadId: "split", runId: id, sourceMessageId: id,
    prompt, instructions: "Answer briefly in Spanish. You have no tools.", history, tools: [],
    model: { ...connection, provider: OPENAI_COMPATIBLE_PROVIDER_ID, id: MAGNITUDE_SPLIT_ID },
  }, { signal })) {
    assert.notEqual(event.type, "tool");
    if (event.type === "text") {
      streamed = true;
      reply = (event.replace ? "" : reply) + event.text;
    }
    if (event.type === "done") {
      done = true;
      reply = event.text ?? reply;
    }
  }
  assert(streamed && done && reply.includes(reference), "Expected a streamed answer with the original reference");
  history.push({ role: "assistant", content: reply });
  console.log(`Turn ${history.length / 2} verified`);
}
