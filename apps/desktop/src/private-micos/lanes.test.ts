import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import type { PrivateMicoEvent } from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateMicoLanes, privateInstructions, type PrivateToolSet } from "./lanes.js";
import { loadSqlite, PrivateMicoStore } from "./store.js";

const roots: string[] = [];
const stores: PrivateMicoStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Gate = { release(events?: AgentRuntimeEvent[]): void };

/** A runtime that records each request and answers when the test releases it. */
function fakeRuntime() {
  const requests: AgentRunRequest[] = [];
  const gates: Gate[] = [];
  const aborted: string[] = [];
  const runtime: AgentRuntime = {
    describe: () => ({ id: "fake", contractVersion: "1", capabilities: { streaming: true, compaction: false, tools: true, scripted: false } }) as never,
    abort: async (runId) => { aborted.push(runId); },
    async *run(request, context) {
      requests.push(request);
      let release!: (events: AgentRuntimeEvent[]) => void;
      const answer = new Promise<AgentRuntimeEvent[]>((resolve) => { release = resolve; });
      gates.push({ release: (events = [{ type: "text", text: `answer ${requests.length}`, replace: true }, { type: "done" }]) => release(events) });
      const abort = new Promise<never>((_, reject) => context?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      yield { type: "text", text: "partial" , replace: true };
      for (const event of await Promise.race([answer, abort])) yield event;
    },
  };
  return { runtime, requests, gates, aborted };
}

async function setup(options: { concurrency?: number; idleMs?: number } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "private-lanes-"));
  roots.push(dir);
  const store = await PrivateMicoStore.open({ dir, scope: "c".repeat(64), key: randomBytes(32), sqlite: (await loadSqlite())! });
  stores.push(store);
  const fake = fakeRuntime();
  const events: PrivateMicoEvent[] = [];
  const executed: string[] = [];
  const tools = vi.fn((): PrivateToolSet => ({
    definitions: [{ name: "read_file", description: "read", inputSchema: { type: "object" } }],
    execute: async (name) => { executed.push(name); return { ok: true }; },
    cancel: vi.fn(),
  }));
  const lanes = new PrivateMicoLanes({
    store: () => store,
    runtime: fake.runtime,
    workspace: (id) => path.join(dir, id),
    tools,
    model: async () => ({ model: { provider: "device", id: "qwen3.5-2b" } }),
    emit: (event) => events.push(event),
    ...options,
  });
  const mico = store.createMico({ name: "Notes", instructions: "Be brief.", engine: { kind: "device", modelId: "qwen3.5-2b" } });
  const send = (conversationId: string, text: string, priority: "person" | "automation" = "person") => {
    store.appendMessage(conversationId, { role: "user", text });
    lanes.enqueue(mico.id, conversationId, priority);
  };
  return { store, lanes, mico, send, events, tools, executed, ...fake };
}

const settle = async (done: () => boolean) => {
  for (let index = 0; index < 200 && !done(); index += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done()).toBe(true);
};

describe("private Mico lanes", () => {
  it("answers on the local runtime with only private tools and a warm session", async () => {
    const f = await setup();
    const conversation = f.store.createConversation(f.mico.id);
    const messages = vi.spyOn(f.store, "messages"), recent = vi.spyOn(f.store, "recentMessages");
    f.send(conversation.id, "first");
    await settle(() => f.gates.length === 1);
    const request = f.requests[0]!;
    expect(request).toMatchObject({ prompt: "first", history: [], botId: f.mico.id, threadId: conversation.id, model: { provider: "device" } });
    expect(request.tools.map((tool) => tool.name)).toEqual(["read_file"]);
    expect(request.instructions).toContain("Be brief.");
    await request.executeTool!("read_file", { path: "a" }, "e1");
    expect(f.executed).toEqual(["read_file"]);
    f.gates[0]!.release();
    await settle(() => f.store.messages(conversation.id).length === 2);
    expect(f.store.messages(conversation.id).at(-1)).toMatchObject({ role: "assistant", text: "answer 1" });

    recent.mockClear();
    messages.mockClear();
    f.send(conversation.id, "second");
    await settle(() => f.gates.length === 2);
    // Warm: the session keeps its window and reads only rows stored since its last read.
    expect(recent).not.toHaveBeenCalled();
    expect(messages).toHaveBeenCalledTimes(1);
    expect(messages).toHaveBeenCalledWith(conversation.id, 1);
    expect(f.requests[1]!.history.map((item) => item.content)).toEqual(["first", "answer 1"]);
    expect(f.tools).toHaveBeenCalledTimes(1);
    f.gates[1]!.release();
    await settle(() => f.store.messages(conversation.id).length === 4);
    expect(f.lanes.sessionCount()).toBe(1);
  });

  it("answers messages sent during a turn together in the next one", async () => {
    const f = await setup();
    const conversation = f.store.createConversation(f.mico.id);
    f.send(conversation.id, "one");
    await settle(() => f.gates.length === 1);
    f.send(conversation.id, "two");
    f.send(conversation.id, "three");
    expect(f.events.at(-1)).toMatchObject({ type: "state", state: "running", waiting: 2 });
    f.gates[0]!.release();
    await settle(() => f.gates.length === 2);
    expect(f.requests[1]!.prompt).toBe("two\n\nthree");
    f.gates[1]!.release();
    await settle(() => !f.lanes.isBusy());
    expect(f.requests).toHaveLength(2);
  });

  it("runs a person's lane before automation and bounds concurrent turns", async () => {
    const f = await setup({ concurrency: 1 });
    const [busy, automated, person] = [0, 1, 2].map(() => f.store.createConversation(f.mico.id));
    f.send(busy!.id, "hold");
    await settle(() => f.gates.length === 1);
    f.send(automated!.id, "scheduled", "automation");
    f.send(person!.id, "from a person");
    f.gates[0]!.release();
    await settle(() => f.gates.length === 2);
    expect(f.requests[1]!.threadId).toBe(person!.id);
    f.gates[1]!.release();
    await settle(() => f.gates.length === 3);
    expect(f.requests[2]!.threadId).toBe(automated!.id);
    f.gates[2]!.release();
    await settle(() => !f.lanes.isBusy());
  });

  it("stops the running turn, keeps its partial answer and drops what waits", async () => {
    const f = await setup();
    const conversation = f.store.createConversation(f.mico.id);
    f.send(conversation.id, "long task");
    await settle(() => f.gates.length === 1);
    f.send(conversation.id, "queued");
    await f.lanes.stop(conversation.id);
    await settle(() => !f.lanes.isBusy());
    expect(f.aborted).toEqual([f.requests[0]!.runId]);
    expect(f.store.messages(conversation.id).at(-1)).toMatchObject({ role: "assistant", text: "partial", incomplete: true });
    expect(f.requests).toHaveLength(1);
    expect(f.events.at(-1)).toMatchObject({ type: "state", state: "idle", waiting: 0 });
  });

  it("starts a new session when the Mico or its notes change, and after 30 idle minutes", async () => {
    const f = await setup({ idleMs: 50 });
    const conversation = f.store.createConversation(f.mico.id);
    f.send(conversation.id, "a");
    await settle(() => f.gates.length === 1);
    f.gates[0]!.release();
    await settle(() => !f.lanes.isBusy());
    f.store.saveNote(f.mico.id, "MEMORY.md", "Likes tea.");
    f.send(conversation.id, "b");
    await settle(() => f.gates.length === 2);
    expect(f.requests[1]!.instructions).toContain("Likes tea.");
    expect(f.tools).toHaveBeenCalledTimes(2);
    f.gates[1]!.release();
    await settle(() => !f.lanes.isBusy());
    await settle(() => f.lanes.sessionCount() === 0);
  });

  it("waits for local tools, renews them when the tool setup changes and names attached files", async () => {
    const f = await setup();
    let setup_ = "one";
    const cancel = vi.fn();
    const tools = vi.fn(async (): Promise<PrivateToolSet> => ({
      definitions: [{ name: "mcp__files__search", description: "Files: search", inputSchema: { type: "object" } }],
      execute: async () => ({ ok: true }),
      cancel,
    }));
    const lanes = new PrivateMicoLanes({
      store: () => f.store,
      runtime: f.runtime,
      workspace: (id) => `/folders/${id}`,
      tools,
      toolsKey: () => setup_,
      model: async () => ({ model: { provider: "device", id: "qwen3.5-2b" } }),
      emit: (event) => f.events.push(event),
    });
    const conversation = f.store.createConversation(f.mico.id);
    f.store.appendMessage(conversation.id, {
      role: "user", text: "Summarize this",
      attachments: [{ path: "attachments/notes.txt", name: "notes.txt", mimeType: "text/plain", bytes: 12 }],
    });
    lanes.enqueue(f.mico.id, conversation.id);
    await settle(() => f.gates.length === 1);
    expect(tools).toHaveBeenCalledWith(expect.objectContaining({ id: f.mico.id }), `/folders/${f.mico.id}`, conversation.id);
    expect(f.requests[0]!.tools.map((tool) => tool.name)).toEqual(["mcp__files__search"]);
    expect(f.requests[0]!.prompt).toBe("Summarize this\n\nAttached files, saved in your folder:\n- attachments/notes.txt (text/plain, 12 bytes)");
    f.gates[0]!.release();
    await settle(() => !lanes.isBusy());

    setup_ = "two";
    f.store.appendMessage(conversation.id, { role: "user", text: "again" });
    lanes.enqueue(f.mico.id, conversation.id);
    await settle(() => f.gates.length === 2);
    expect(tools).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    f.gates[1]!.release();
    await settle(() => !lanes.isBusy());
    await lanes.close();
  });

  it("reports a failure without losing the person's message", async () => {
    const f = await setup();
    const failing = new PrivateMicoLanes({
      store: () => f.store,
      runtime: f.runtime,
      workspace: () => "unused",
      tools: f.tools,
      model: async () => { throw new Error("Add your own key for this provider in the Private Mico settings."); },
      emit: (event) => f.events.push(event),
    });
    const conversation = f.store.createConversation(f.mico.id);
    f.store.appendMessage(conversation.id, { role: "user", text: "hello" });
    failing.enqueue(f.mico.id, conversation.id);
    await settle(() => !failing.isBusy());
    expect(f.events.at(-1)).toMatchObject({ type: "state", state: "idle", error: "Add your own key for this provider in the Private Mico settings." });
    expect(f.store.messages(conversation.id)).toHaveLength(1);
    expect(f.requests).toHaveLength(0);
  });

  it("keeps essential notes within their budget", () => {
    const mico = {
      id: "pmico_x", name: "N", instructions: "", engine: { kind: "device" as const, modelId: "m" }, mcpServerIds: [], creditsAllowedAt: null,
      revision: 1, createdAt: "", updatedAt: "",
    };
    const notes = [
      { path: "a.md", content: "x".repeat(6000), updatedAt: "" },
      { path: "b.md", content: "y".repeat(6000), updatedAt: "" },
    ];
    const text = privateInstructions(mico, notes);
    expect(text).toContain("## a.md");
    expect(text).not.toContain("## b.md");
  });
});
