// Real Pi turn on a local model: Desktop's runtime loads the installed model, Pi calls a
// tool, receives its result and answers. Run verify-local-models.ts first.
// Usage: npx tsx apps/desktop/scripts/verify-local-model-turn.ts <dir> [modelId]
import { randomInt } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { DEVICE_MODEL_TOOL_NAMES, MAGNITUDE_AUTO_MODEL_ID } from "@mycellios/contracts";
import { builtinAgentTools } from "../../../packages/adapters/src/builtin-tools.ts";
import { DesktopSandboxProvider } from "../../../packages/adapters/src/desktop-sandbox.ts";
import { DeviceModelRuntime } from "../../../packages/adapters/src/device-model-runtime.ts";
import { executeMagnitudeEdit, magnitudeEditArgs, magnitudeEditRequest } from "../../../packages/adapters/src/magnitude-edit.ts";
import { deepStrictEqual } from "node:assert";
import { PiAgentRuntime } from "../../../packages/adapters/src/pi-runtime.ts";
import { isMissingWorkspaceFile, missingWorkspaceFileResult } from "../../../packages/adapters/src/workspace-file-search.ts";
import { LocalModels, localModelSpec } from "../src/local-models.ts";

const [directory, modelId = "qwen3.5-2b"] = process.argv.slice(2);
if (!directory) throw new Error("Usage: verify-local-model-turn.ts <dir> [modelId]");
const models = new LocalModels(directory);
const runtime = new DeviceModelRuntime(new PiAgentRuntime(), new PiAgentRuntime({ maxEagerToolSchemas: 12, light: true }), (id) => models.endpoint(id));
// A random reference is known only to the fixture. A promise to read, or a
// canned reply about the sample plan, cannot qualify a local model.
const workspace = await mkdtemp(join(tmpdir(), "mico-read-"));
const file = "notas/plan.md";
const reference = String(randomInt(2028, 2999));
try {
  await mkdir(join(workspace, "notas"));
  await writeFile(join(workspace, file), `El lanzamiento de la beta está previsto para el año ${reference}.`);
  const sandbox = new DesktopSandboxProvider({ root: workspace, home: () => workspace });
  const context = { userId: "owner", spaceId: "space", botId: "mico", runId: "setup", traceId: "t", operationId: "o", signal: AbortSignal.timeout(300_000) };
  const computer = await sandbox.provision({ botId: "mico", homePath: workspace }, context);
  const turns: [string, string][] = [
    ["cold", "¿Qué pone en notas/plan.md? Resúmelo en una frase."],
    ["warm", "Explícame en dos frases qué es una API."],
  ];
  const note = "notas/recordatorio.md";
  const literal = "Reunión a las " + randomInt(10, 20) + " en la sala " + randomInt(1000, 9999);
  const room = String(randomInt(10000, 99999));
  const updated = literal.replace("Reunión", "Taller").replace("sala", "sala " + room + " del edificio");
  const folder = "viajes-" + randomInt(10000, 100000);
  if (modelId === MAGNITUDE_AUTO_MODEL_ID || localModelSpec(modelId).engine === "magnitude") {
    await mkdir(join(workspace, "notas", folder));
    await mkdir(join(workspace, "vacia"));
    turns.push(["create", `Crea ${note} con el texto "${literal}"`],
      ["exists", `Create ${note} with the text "Replacement"`],
      ["edit", `En ${note} cambia "Reunión" por "Taller" y "sala" por "sala ${room} del edificio"`],
      ["refuse", `In ${note} replace "Taller" with "Meeting" and "missing" with "no"`]);
    turns.push(["list", "¿Qué archivos hay en la carpeta notas?"], ["empty", "List files in vacia"], ["missing", "Lista la carpeta ausente"]);
  }
  for (const [label, prompt] of turns) {
    const writing = label === "create" || label === "exists";
    const editing = label === "edit" || label === "refuse";
    const calls: string[] = [];
    const started = performance.now();
    let read = false;
    let missing = false;
    let first: number | undefined;
    let text = "";
    const events: AgentRuntimeEvent[] = [];
    for await (const event of runtime.run({
      botId: "mico", threadId: "thread", runId: `run-${label}`, prompt, history: [{ id: label, role: "user", content: prompt }],
      sourceMessageId: label, ...(writing ? { deviceCreateOnly: true as const } : {}),
      ...(editing ? { deviceEditOnly: true as const } : {}),
      instructions: "You are Mico, a helpful assistant on the person's PC. Use tools when needed and answer in the person's language.",
      tools: builtinAgentTools.filter(({ name }) => DEVICE_MODEL_TOOL_NAMES.has(name)),
      executeTool: async (name, args) => {
        calls.push(`${name}(${JSON.stringify(args)})`);
        if (editing) {
          const edit = magnitudeEditRequest(prompt);
          if (edit?.kind !== "edit" || name !== "edit_file" || calls.length !== 1) throw new Error("Unexpected edit");
          deepStrictEqual(args, magnitudeEditArgs(edit));
          return executeMagnitudeEdit(edit, sandbox, computer, note, context, 250_000, () => {});
        }
        if (writing) {
          const content = label === "create" ? literal : "Replacement";
          if (calls.length !== 1 || name !== "write_file" || args.path !== note || args.content !== content)
            throw new Error("Unexpected note request");
          const outcome = await sandbox.createFile(computer, { path: note, content: Buffer.from(content) });
          return outcome === "created" ? { ok: true, created: true, path: note }
            : { error: "File already exists", exists: true, path: note };
        }
        if (label === "list" || label === "empty" || label === "missing") {
          const path = label === "list" ? "notas" : label === "empty" ? "vacia" : "ausente";
          if (name !== "list_files" || args.path !== path || calls.length !== 1) throw new Error("Unexpected listing");
          try {
            return { path, entries: await sandbox.listFiles(computer, path, context) };
          } catch (error) {
            if (label !== "missing" || !isMissingWorkspaceFile(error)) throw error;
            missing = true;
            return missingWorkspaceFileResult(path, "Mico workspace on the connected PC");
          }
        }
        if (label !== "cold" || name !== "read_file" || args.path !== file || calls.length !== 1) {
          throw new Error("Unexpected tool call");
        }
        const content = await readFile(join(workspace, file), "utf8");
        read = true;
        return { path: file, content };
      },
      model: { provider: "device", id: modelId, contextWindow: 16384, maxTokens: 2048 },
    }, { ...context, runId: `run-${label}` })) {
      events.push(event);
      if (first === undefined && (event.type === "text" || event.type === "tool")) first = performance.now() - started;
      if (event.type === "turn") text = "";
      if (event.type === "text") text = (event.replace ? "" : text) + event.text;
      if (event.type === "done") text = event.text ?? text;
    }
    console.log(`${label}: first event ${((first ?? 0) / 1000).toFixed(1)} s, total ${((performance.now() - started) / 1000).toFixed(1)} s, done=${events.at(-1)?.type === "done"}`);
    console.log(`  answer: ${JSON.stringify(text.slice(0, 220))}`);
    console.log(`  tool calls: ${calls.join(", ") || "none"}`);
    if (editing && (calls.length !== 1 || await readFile(join(workspace, note), "utf8") !== updated ||
        !text.includes(label === "edit" ? "He editado y verificado" : "No changes saved"))) {
      throw new Error("Expected verified edits or a refusal without partial changes");
    }
    if (writing && (calls.length !== 1 || await readFile(join(workspace, note), "utf8") !== literal ||
        !text.includes(label === "create" ? "He creado" : "already exists"))) {
      throw new Error("Expected the exact original note and an accurate creation receipt");
    }
    if (label === "cold" && (!read || calls.length !== 1 || !text.includes(reference))) throw new Error("Missing file evidence");
    if (label === "warm" && (calls.length || !/\bAPI\b/i.test(text))) throw new Error("Expected a direct answer without tools");
    if (label === "list" && (calls.length !== 1 || !text.includes(folder + "/") || !text.includes("plan.md") || text.includes("lanzamiento"))) {
      throw new Error("Expected only the names returned by the Desktop folder listing");
    }
    if (label === "empty" && (calls.length !== 1 || !text.includes("is empty"))) throw new Error("Expected an empty folder");
    if (label === "missing" && (!missing || calls.length !== 1 || !text.includes("No he podido listar"))) {
      throw new Error("Expected a missing folder to be reported as unavailable");
    }
    if (!text.trim() || events.at(-1)?.type !== "done") throw new Error(`Incomplete ${label} chat turn`);
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
  await models.shutdown();
}
