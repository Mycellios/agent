import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";

import manifest from "./local-models.json" with { type: "json" };
import { LocalModels, localModelSpec, recommendModels } from "./local-models.js";
import { magnitudeEndpoint, magnitudeLaunch, magnitudeOrigin, magnitudeTarget, measureMagnitude } from "./magnitude-service.js";

const build = "0.1.0+fixture";
const id = "magnitude-lfm2.5-350m";
const servedModelId = "local:lfm2.5-350m-q8_0:1738429f0359";
const ready = { type: "icn_ready", protocolVersion: 1, pid: 72, instanceId: "owned", nativeBuild: build, origin: "http://127.0.0.1:20481" };
const startup = (overrides = {}) => "MAGNITUDE_ICN_READY " + JSON.stringify({ ...ready, ...overrides });
const endpoint = { baseUrl: ready.origin + "/v1", apiKey: "temporary", servedModelId };
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

it("pins both Liquid models outside the general llama.cpp recommendations", async () => {
  const folder = await mkdtemp(join(tmpdir(), "magnitude-"));
  folders.push(folder);
  const status = await new LocalModels(folder).status();
  const models = status.models.filter((model) => model.engine === "magnitude");
  if (!magnitudeTarget()) return expect(models).toEqual([]);
  expect(models.map((model) => model.id).sort()).toEqual(["magnitude-lfm2.5-1.2b-instruct", id]);
  for (const model of models) {
    const spec = localModelSpec(model.id);
    expect(spec.url).toMatch(/^https:\/\/huggingface\.co\/LiquidAI\/[^/]+\/resolve\/[a-f\d]{40}\/[^/]+-Q8_0\.gguf$/);
    expect(spec.sha256).toMatch(/^[a-f\d]{64}$/);
    expect(model.installed).toBe(false);
  }
  expect(recommendModels(models.map((model) => ({ ...model, fit: "fast" })))).toEqual({ recommended: undefined, smarter: undefined });
  expect(recommendModels(models.map((model) => ({ ...model, fit: "slower" })))).toEqual({ recommended: undefined, smarter: undefined });
  expect(magnitudeTarget("linux", "arm64")).toBeUndefined();
});

it("rejects a corrupt cached executable and a cancelled repair without selecting the model", async () => {
  const target = magnitudeTarget();
  if (!target) return;
  const folder = await mkdtemp(join(tmpdir(), "magnitude-"));
  folders.push(folder);
  const directory = join(folder, "engine", `magnitude-${manifest.magnitude.version}`);
  await mkdir(join(directory, "bin"), { recursive: true });
  await writeFile(join(directory, target.binary), "damaged");
  const requested: string[] = [];
  const local = new LocalModels(folder, async (url, init) => {
    requested.push(String(url));
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    });
  });
  await expect(local.endpoint(id)).rejects.toThrow("failed verification");
  const installation = local.install(id);
  await vi.waitFor(() => expect(requested).toHaveLength(1));
  await local.cancel();
  await expect(installation).rejects.toMatchObject({ name: "AbortError" });
  expect(requested).toEqual([target.url]);
  const status = await local.status();
  expect(status.loaded).toBeUndefined();
  expect(status.models.find((model) => model.id === id)?.installed).toBe(false);
  await local.shutdown();
});

it.each(["recover", "timeout", "cancel", "invalid"])("bounds the install-only cold start retry (%s)", async scenario => {
  if (!magnitudeTarget()) return;
  const folder = await mkdtemp(join(tmpdir(), "magnitude-"));
  folders.push(folder);
  const local = new LocalModels(folder);
  const download = vi.fn(async () => {});
  const measure = vi.fn(async () => {});
  Object.assign(local, { installEngine: async () => {}, download, measure });
  const timeout = new DOMException("cold start", "TimeoutError");
  const start = vi.spyOn(local, "endpoint").mockImplementationOnce(async () => {
    if (scenario === "cancel") void local.cancel();
    if (scenario === "invalid") throw Error("failed verification");
    throw timeout;
  });
  if (scenario === "timeout") start.mockRejectedValue(timeout);
  else start.mockResolvedValue({ ...endpoint, modelId: id, contextWindow: 16384 });
  if (scenario === "recover") await local.install(id);
  else await expect(local.install(id)).rejects.toThrow();
  expect(start).toHaveBeenCalledTimes(scenario === "cancel" || scenario === "invalid" ? 1 : 2);
  expect(download).toHaveBeenCalledTimes(1);
  expect(measure).toHaveBeenCalledTimes(scenario === "recover" ? 1 : 0);
  await local.shutdown();
});

it("binds only to loopback, keeps the key off the command line and scans just the selected file", async () => {
  const folder = await mkdtemp(join(tmpdir(), "magnitude-"));
  folders.push(folder);
  const file = join(folder, "model.gguf");
  const launch = await magnitudeLaunch(folder, join(folder, "engine"), file, "owned", endpoint.apiKey, {});
  expect(launch.args).toContain("127.0.0.1:0");
  expect(launch.args).toContain("--exit-on-stdin-eof");
  expect(launch.args).not.toContain(endpoint.apiKey);
  expect(launch.env.MAGNITUDE_ICN_AUTH_TOKEN).toBe(endpoint.apiKey);
  const config = await readFile(launch.args[launch.args.indexOf("--local-models-config") + 1]!, "utf8");
  expect(JSON.parse(config).roots).toEqual([{ kind: "Folder", enabled: true, path: file }]);
  expect(config).not.toContain(endpoint.apiKey);
});

it("accepts only the startup record of this process, build, instance and loopback socket", () => {
  expect(magnitudeOrigin(startup(), 72, "owned", build)).toBe(ready.origin);
  for (const overrides of [{ pid: 2 }, { type: "other" }, { instanceId: "other" }, { nativeBuild: "other" },
    { protocolVersion: 2 }, { origin: "http://127.0.0.1:80@elsewhere" }, { origin: "http://127.0.0.1:65536" },
    { origin: "http://localhost:10100" }, { origin: "https://example.org" }]) {
    expect(() => magnitudeOrigin(startup(overrides), 72, "owned", build)).toThrow();
  }
});

it("uses the single served local model, refusing ambiguous, remote and undersized entries", async () => {
  const entry = { owned_by: "folder", id: servedModelId, context_length: 32768 };
  const catalog = async (data: unknown[]) => {
    const child = { stdout: Readable.from([startup().slice(0, 16), startup().slice(16) + "\n"]), pid: 72, exitCode: null, signalCode: null };
    const fetcher = vi.fn(async () => Response.json({ data }));
    const result = await magnitudeEndpoint(child as unknown as ChildProcess, "owned", build, "temporary", 16384,
      AbortSignal.timeout(1000), fetcher);
    expect(fetcher).toHaveBeenCalledWith(endpoint.baseUrl + "/models", expect.objectContaining({
      redirect: "error", headers: { authorization: "Bearer temporary" },
    }));
    return result;
  };
  await expect(catalog([entry])).resolves.toMatchObject(endpoint);
  for (const data of [[entry, entry], [{ ...entry, id: "hf:unknown" }], [{ ...entry, owned_by: "ollama" }], [{ ...entry, context_length: 2048 }]]) {
    await expect(catalog(data)).rejects.toThrow("Unexpected Magnitude");
  }
});

it("requires a completed response with measured token usage from the chosen model", async () => {
  const stream = (id: string, usage: unknown, end = true) => measureMagnitude(endpoint, "prompt", async () => new Response(
    "data: " + JSON.stringify({ model: id, choices: [{ delta: { content: "Hi" } }] }) + "\n\n" +
    "data: " + JSON.stringify({ model: id, usage, choices: [] }) + "\n\n" + (end ? "data: [DONE]\n\n" : ""),
  ), AbortSignal.timeout(1000));
  const usage = { prompt_tokens: 44, completion_tokens: 17 };
  await expect(stream(servedModelId, usage)).resolves.toMatchObject({ prefill: expect.any(Number), generation: expect.any(Number) });
  await expect(stream("other", usage)).rejects.toThrow("Unexpected Magnitude");
  await expect(stream(servedModelId, undefined)).rejects.toThrow("Incomplete");
  await expect(stream(servedModelId, usage, false)).rejects.toThrow("Incomplete");
});
