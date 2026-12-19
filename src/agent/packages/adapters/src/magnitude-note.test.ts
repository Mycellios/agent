import { expect, it, vi } from "vitest";
import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { magnitudeNoteReply, magnitudeNoteRequest } from "./magnitude-note.js";
import { focusMagnitudeTurn } from "./magnitude-turn.js";

const path = "notas/plan.md";
const content = "  Reunión a las 10  ";
const prompt = 'Crea notas/plan.md con el texto "  Reunión a las 10  "';
const args = { path, content };

it("keeps the exact quoted text and only interprets direct commands", () => {
  expect(magnitudeNoteRequest(prompt)).toEqual({ kind: "note", spanish: true, ...args });
  expect(magnitudeNoteRequest('Create a.txt with the text "a".')).toEqual({
    kind: "note", spanish: false, path: "a.txt", content: "a",
  });
  expect(magnitudeNoteRequest("Explica: " + prompt)).toBeUndefined();
  expect(magnitudeNoteRequest('Crea una imagen con el texto "Hola"')).toBeUndefined();
});

it.each(["../plan.md", "project/a.md", "group/b.md", "con.txt", "d/a.sh", "/a.md",
  "a\\b.md", "a/.env", "C:/foo.md", "s//d.md", "x\nx.md"])("rejects %s as a destination", value => {
  expect(magnitudeNoteRequest(prompt.replace(path, value))?.kind).toBe("invalid-note");
});

it("rejects extra instructions, ambiguous content and unconfirmed receipts", () => {
  for (const text of [prompt + " y abre otro", prompt.replace(content, "x\ny"),
    prompt.replace(content, "x".repeat(1001)), prompt.replace(content, "")])
    expect(magnitudeNoteRequest(text)?.kind).toBe("invalid-note");
  for (const receipt of [{ ok: true, path }, { ok: true, path, created: true, error: "x" },
    { created: true, ok: true, path: "other.md" }, undefined])
    expect(magnitudeNoteReply(receipt, path, true)).toBeUndefined();
});

function turn() {
  return {
    botId: "mico", threadId: "thread", runId: "run", instructions: "", sourceMessageId: "current",
    model: { provider: "device", id: "magnitude-auto" }, prompt, deviceCreateOnly: true,
    history: [{ id: "current", role: "user", content: prompt }],
    tools: [{ name: "write_file", description: "", inputSchema: {} }],
    executeTool: vi.fn(async () => ({ ok: true, path })),
  } satisfies AgentRunRequest;
}

it("requires exclusive admission and never accepts a model's own confirmation", async () => {
  const input = turn();
  expect(focusMagnitudeTurn({ ...input, deviceCreateOnly: undefined })?.request.tools).toEqual([]);
  const focus = focusMagnitudeTurn(input)!;
  const call = focus.request.executeTool!;
  await expect(call("write_file", { path, content: content.trim() }, "a")).rejects.toThrow();
  await expect(call("write_file", { path: "otro.txt", content }, "b")).rejects.toThrow();
  await call("write_file", args, "c");
  await expect(call("write_file", args, "d")).rejects.toThrow();
  expect(input.executeTool).toHaveBeenCalledOnce();
  expect(focus.filter?.({ type: "text", text: "He creado..." })).toBeUndefined();
  expect(focus.filter?.({ type: "done", text: "He creado..." })).toMatchObject({ text: expect.stringContaining("No he podido") });
});

it("honours pauses and stops after new steering", async () => {
  const pause = { kind: "agent_tool_result", details: { approval: "paused" }, terminate: true, content: [] };
  const paused = focusMagnitudeTurn({ ...turn(), executeTool: async () => pause })!;
  expect(await paused.request.executeTool!("write_file", args, "c")).toEqual(pause);
  expect(paused.filter?.({ type: "done" })).toEqual({ type: "done" });
  const input = turn();
  const stopped = focusMagnitudeTurn({ ...input, claimSteering: async () => [{ id: "new", messageId: "1", text: "Stop" }] })!;
  await stopped.request.claimSteering!([]);
  await expect(stopped.request.executeTool!("write_file", args, "a")).rejects.toThrow();
  expect(input.executeTool).not.toHaveBeenCalled();
});
