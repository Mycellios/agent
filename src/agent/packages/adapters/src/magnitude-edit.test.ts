import type { AgentRunRequest, SandboxProvider } from "@mycellios/adapter-kit";
import { expect, it, vi } from "vitest";
import { executeMagnitudeEdit, magnitudeEditArgs, magnitudeEditRequest, planNoteEdit } from "./magnitude-edit.js";
import { focusMagnitudeTurn } from "./magnitude-turn.js";

const prompt = 'En notas/plan.md cambia "lunes" por "martes" y "martes" por "jueves".';
const path = "notas/plan.md";
const changes = [{ old_string: "lunes", new_string: "martes" }, { old_string: "martes", new_string: "jueves" }];
const edit = { kind: "edit", path, changes, spanish: true } as const;

it("plans non-overlapping changes against the original without cascading", () => {
  expect(magnitudeEditRequest(prompt)).toEqual(edit);
  expect(magnitudeEditRequest('Cambia "lunes" por "martes" y "martes" por "jueves" en notas/plan.md.')).toEqual(edit);
  expect(magnitudeEditRequest('In notas/plan.md replace "lunes" with "martes" and "martes" with "jueves"'))
    .toEqual({ ...edit, spanish: false });
  expect(planNoteEdit("martes\nlunes.", changes)).toEqual({ output: "jueves\nmartes." });
  expect(planNoteEdit("lunes", changes)).toEqual({ error: "missing_text" });
  expect(planNoteEdit("aaa", [{ old_string: "aa", new_string: "b" }])).toEqual({ error: "ambiguous" });
  expect(planNoteEdit("lunes", [changes[0]!, { old_string: "nes", new_string: "x" }])).toEqual({ error: "ambiguous" });
});

it.each(["../plan.md", "a.sh", "group/p.md", "project/p.md", "c:/plan.md", "con.txt"])("blocks %s", value => {
  expect(magnitudeEditRequest(prompt.replace(path, value))?.kind).toBe("invalid-edit");
});

it("does not accept partial instructions, unsupported chains or unrelated conversation", () => {
  for (const text of [prompt + " Borra la carpeta", prompt.replace("lunes", "a\nb"), prompt.replace("lunes", "martes"),
    prompt.replace("lunes", ""), prompt.replace("lunes", "a".repeat(501)), prompt.slice(0, -1) + ' y "a" por "b"'.repeat(4)])
    expect(magnitudeEditRequest(text)?.kind).toBe("invalid-edit");
  expect(magnitudeEditRequest("Explica cómo " + prompt)).toBeUndefined();
});

function turn() {
  return {
    botId: "mico", threadId: "thread", runId: "run", instructions: "", sourceMessageId: "current",
    model: { provider: "device", id: "magnitude-auto" }, prompt, deviceEditOnly: true,
    history: [{ id: "current", role: "user", content: prompt }],
    tools: [{ name: "edit_file", description: "", inputSchema: {} }],
    executeTool: vi.fn(async () => ({ ok: true, path, replacements: 2 })),
  } satisfies AgentRunRequest;
}

it("binds the complete plan to a single approval and filters unsupported claims", async () => {
  const input = turn();
  expect(focusMagnitudeTurn({ ...input, deviceEditOnly: undefined })?.request.tools).toEqual([]);
  const focus = focusMagnitudeTurn(input)!;
  const call = focus.request.executeTool!;
  const step = { path, ...changes[0] };
  await expect(call("write_file", step, "other")).rejects.toThrow();
  await expect(call("edit_file", { ...step, replace_all: true }, "all")).rejects.toThrow();
  await expect(call("edit_file", { ...step, old_string: "otro" }, "wrong")).rejects.toThrow();
  await call("edit_file", step, "edit");
  await expect(call("edit_file", step, "duplicate")).rejects.toThrow();
  expect(input.executeTool).toHaveBeenCalledExactlyOnceWith("edit_file", magnitudeEditArgs(edit), "edit", undefined, undefined);
  expect(focus.filter?.({ type: "text", text: "Éxito" })).toBeUndefined();
  expect(focus.filter?.({ type: "done", text: "Éxito" })).toMatchObject({ text: expect.stringContaining("No he podido verificar") });
});

it("waits for approval and rejects edits after a new instruction", async () => {
  const pause = { kind: "agent_tool_result", details: { approval: "paused" }, terminate: true, content: [] };
  const paused = focusMagnitudeTurn({ ...turn(), executeTool: async () => pause })!;
  const args = { path, ...changes[0] };
  expect(await paused.request.executeTool!("edit_file", args, "p")).toBe(pause);
  expect(paused.filter?.({ type: "done" })).toEqual({ type: "done" });
  const input = turn();
  const stopped = focusMagnitudeTurn({ ...input, claimSteering: async () => [{ id: "new", messageId: "1", text: "Stop" }] })!;
  await stopped.request.claimSteering!([]);
  await expect(stopped.request.executeTool!("edit_file", args, "s")).rejects.toThrow();
  expect(input.executeTool).not.toHaveBeenCalled();
});

it("preserves BOM and line endings, refuses non-text and never falls back to writeFile", async () => {
  const original = Buffer.from("\uFEFFlunes\r\nmartes\r\n");
  const expected = Buffer.from("\uFEFFmartes\r\njueves\r\n");
  const readFile = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(expected);
  const replaceFile = vi.fn().mockResolvedValue("replaced");
  const writeFile = vi.fn();
  const run = (available = true) => executeMagnitudeEdit(edit,
    { readFile, writeFile, ...(available ? { replaceFile } : {}) } as unknown as SandboxProvider,
    { id: "d", kind: "desktop", botId: "b", providerRef: "" }, path,
    { operationId: "op", traceId: "t", userId: "u", spaceId: "s", signal: AbortSignal.timeout(5000) }, 500, vi.fn());
  expect(await run()).toMatchObject({ ok: true, verified: true, replacements: 2 });
  expect(replaceFile.mock.calls[0]![1].content).toEqual(expected);
  for (const bytes of [Buffer.from([255]), Buffer.from("lunes\0martes"), Buffer.alloc(501)]) {
    readFile.mockResolvedValueOnce(bytes);
    expect(await run()).toMatchObject({ error: "invalid_text" });
  }
  expect(await run(false)).toMatchObject({ error: "unavailable" });
  expect(writeFile).not.toHaveBeenCalled();
  expect(replaceFile).toHaveBeenCalledOnce();
});
