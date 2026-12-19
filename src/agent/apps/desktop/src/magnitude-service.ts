// Desktop owns a private Magnitude inference process. Never attach to a running
// user's CLI, scan their model folders or start the management service.
import type { ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import manifest from "./local-models.json" with { type: "json" };

type Target = (typeof manifest.magnitude.targets)[keyof typeof manifest.magnitude.targets];
export function magnitudeTarget(platform = process.platform, arch = process.arch): Target | undefined {
  return (manifest.magnitude.targets as Record<string, Target>)[`${platform}-${arch}`];
}

export async function magnitudeLaunch(
  directory: string, engine: string, modelPath: string, instanceId: string, key: string, env: NodeJS.ProcessEnv,
) {
  const root = join(directory, "magnitude");
  const config = join(root, "local-models.json");
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Folder roots also accept an individual GGUF. Never expose a sibling or a .partial download.
  await writeFile(config, JSON.stringify({
    roots: [{ kind: "Folder", path: modelPath, enabled: true }], added: [], hidden: [], drafters: [],
  }), { mode: 0o600 });
  const args = [
    "serve", "--bind", "127.0.0.1:0", "--instance-id", instanceId, "--exit-on-stdin-eof",
    "--installation", join(engine, "installation.json"), "--local-models-config", config,
    "--model-store", join(root, "store"), "--cache-root", join(root, "cache"),
  ];
  const environment: NodeJS.ProcessEnv = { ...env, MAGNITUDE_ICN_AUTH_TOKEN: key };
  if (process.platform === "win32") {
    const path = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    environment[path] = `${toNamespacedPath(join(engine, "runtime"))};${env[path] ?? ""}`;
  } else {
    environment.LD_LIBRARY_PATH = "";
  }
  return { args, env: environment };
}

export function magnitudeOrigin(line: string, pid: number, instanceId: string, nativeBuild: string) {
  const prefix = "MAGNITUDE_ICN_READY ";
  if (!line.startsWith(prefix)) throw new Error("Invalid Magnitude startup");
  const record = JSON.parse(line.slice(prefix.length));
  if (record?.type !== "icn_ready" || record.protocolVersion !== 1 || record.pid !== pid ||
    record.instanceId !== instanceId || record.nativeBuild !== nativeBuild ||
    typeof record.origin !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(record.origin) ||
    Number(record.origin.split(":").at(-1)) > 65535) throw new Error("Unexpected Magnitude service");
  return record.origin as string;
}

async function readOrigin(child: ChildProcess, instanceId: string, build: string, signal: AbortSignal) {
  const stdout = child.stdout!;
  const cancel = () => stdout.destroy();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });
  let buffer = "";
  try {
    for await (const chunk of stdout.iterator({ destroyOnReturn: false })) {
      buffer += chunk.toString();
      if (buffer.length > 16_384) throw new Error("Invalid Magnitude startup");
      const end = buffer.indexOf("\n");
      if (end !== -1) return magnitudeOrigin(buffer.slice(0, end).trimEnd(), child.pid!, instanceId, build);
    }
    throw new Error("Magnitude stopped before it was ready");
  } finally {
    signal.removeEventListener("abort", cancel);
    stdout.resume();
  }
}

export async function magnitudeEndpoint(
  child: ChildProcess, instanceId: string, nativeBuild: string, apiKey: string,
  contextWindow: number, signal: AbortSignal, fetcher: typeof fetch,
) {
  const server = await readOrigin(child, instanceId, nativeBuild, signal);
  const baseUrl = `${server}/v1`;
  const headers = { authorization: `Bearer ${apiKey}` };
  // The inventory is asynchronous. Serve only the one local file we passed to this instance.
  while (child.exitCode === null && child.signalCode === null) {
    const response = await fetcher(`${baseUrl}/models`, { headers, redirect: "error", signal });
    if (!response.ok) throw new Error("Magnitude catalog unavailable");
    const { data } = await response.json() as { data: { id: string; owned_by: string; context_length: number }[] };
    if (!Array.isArray(data) || data.length > 1) throw new Error("Unexpected Magnitude catalog");
    const model = data[0];
    if (model) {
      if (model.owned_by !== "folder" || !/^local:[^\s/]{1,500}$/.test(model.id) ||
        !Number.isInteger(model.context_length) || model.context_length < contextWindow) {
        throw new Error("Unexpected Magnitude model");
      }
      return { baseUrl, server, apiKey, servedModelId: model.id, contextWindow };
    }
    await delay(250, undefined, { signal });
  }
  throw new Error("Magnitude stopped during discovery");
}

// Magnitude reports usage through the final stream event, without llama.cpp's timings.
// Separate time to first text from generation and count actual tokens, never SSE chunks.
export async function measureMagnitude(
  endpoint: { baseUrl: string; apiKey: string; servedModelId: string }, content: string,
  fetcher: typeof fetch, signal: AbortSignal,
) {
  const start = performance.now();
  const response = await fetcher(`${endpoint.baseUrl}/chat/completions`, {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.apiKey}` },
    body: JSON.stringify({
      model: endpoint.servedModelId, messages: [{ role: "system", content },
        { role: "user", content: "Explain in two sentences what a file is." }],
      max_tokens: 96, temperature: 0, stream: true, stream_options: { include_usage: true },
    }),
  });
  if (!response.ok || !response.body) throw new Error("Magnitude did not answer");
  let first = 0;
  let prompt = 0;
  let completion = 0;
  const input = Readable.fromWeb(response.body as never);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        const now = performance.now();
        if (first && first > start && now > first && Number.isSafeInteger(prompt) && prompt > 0 &&
          Number.isSafeInteger(completion) && completion > 1) {
          return { prefill: Math.round(prompt * 1000 / (first - start)),
            generation: Math.round((completion - 1) * 10_000 / (now - first)) / 10 };
        }
        break;
      }
      const event = JSON.parse(data);
      if (event.error || event.model !== endpoint.servedModelId) throw new Error("Unexpected Magnitude response");
      if (!first && event.choices?.[0]?.delta?.content) first = performance.now();
      if (event.usage) {
        prompt = event.usage.prompt_tokens;
        completion = event.usage.completion_tokens;
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  throw new Error("Incomplete Magnitude speed measurement");
}
