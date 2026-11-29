import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import type { AgentRunRequest, AgentRuntime } from "@mycellios/adapter-kit";
import type { PrivateMico, PrivateMicoEvent } from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installPrivateMicos, type PrivateMicosDeps } from "./ipc.js";
import { loadSqlite } from "./store.js";

const trusted = { trusted: true } as unknown as IpcMainInvokeEvent;
const other = { trusted: false } as unknown as IpcMainInvokeEvent;
const A = "a".repeat(64), B = "b".repeat(64);
const roots: string[] = [];
const installs: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const install of installs.splice(0)) await install.close();
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function setup(overrides: Partial<PrivateMicosDeps> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "private-ipc-"));
  roots.push(dir);
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const keys = new Map<string, Buffer>();
  let scope: string | undefined = A;
  const requests: AgentRunRequest[] = [];
  const runtime: AgentRuntime = {
    describe: () => ({}) as never,
    abort: async () => undefined,
    async *run(request) {
      requests.push(request);
      yield { type: "text", text: "local answer" };
      yield { type: "done" };
    },
  };
  const events: PrivateMicoEvent[] = [];
  const confirm = vi.fn(async () => true);
  const keychain = { usable: vi.fn(() => true), encrypt: (value: string) => Buffer.from(`sealed:${value}`), decrypt: (value: Uint8Array) => Buffer.from(value).toString().slice(7) };
  const toolOptions: Array<Parameters<PrivateMicosDeps["tools"]>[0]> = [];
  const chooseAttachments = vi.fn(async (): Promise<string[]> => []);
  const install = installPrivateMicos({
    ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener) },
    trusted: (event) => (event as unknown as { trusted: boolean }).trusted,
    scope: () => scope,
    dir: path.join(dir, "private-micos"),
    // One key record per profile, as in main; removed together with the stores.
    key: async () => {
      if (!keys.has("profile")) keys.set("profile", randomBytes(32));
      return Buffer.from(keys.get("profile")!);
    },
    commandSandbox: () => undefined,
    chooseAttachments,
    removeKey: async () => keys.clear(),
    sqlite: loadSqlite,
    secrets: keychain,
    runtime,
    tools: (options) => {
      toolOptions.push(options);
      return { definitions: [], execute: async () => ({}), cancel: () => undefined };
    },
    engines: async () => ({ native: ["codex"], device: [{ id: "qwen3.5-2b", label: "Qwen" }] }),
    emit: (event) => events.push(event),
    confirm,
    chooseSave: async () => path.join(dir, "backup.mycellios-private"),
    chooseOpen: async () => path.join(dir, "backup.mycellios-private"),
    telemetryActive: () => false,
    ...overrides,
  });
  installs.push(install);
  const call = (channel: string, ...args: unknown[]) => Promise.resolve(handlers.get(`desktop.privateMicos.${channel}`)!(trusted, ...args));
  const create = (engine: unknown = { kind: "device", modelId: "qwen3.5-2b" }) =>
    call("create", { name: "Diary", instructions: "Private notes.", engine }) as Promise<PrivateMico>;
  return {
    dir, handlers, call, create, events, requests, confirm, keychain, install, toolOptions, chooseAttachments,
    setScope: (value?: string) => { scope = value; },
  };
}

const settle = async (done: () => boolean) => {
  for (let index = 0; index < 200 && !done(); index += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done()).toBe(true);
};

describe("private Mico bridge", () => {
  it("answers only the owned main frame", async () => {
    const f = await setup();
    for (const [channel, handler] of f.handlers)
      await expect(Promise.resolve().then(() => handler(other)), channel).rejects.toThrow("only in the Mycellios window");
    // Every bridge method except onEvent, which only listens.
    expect(f.handlers.size).toBe(28);
  });

  it("reports a signed-out PC and never opens a store for it", async () => {
    const f = await setup();
    f.setScope(undefined);
    await expect(f.call("status")).resolves.toEqual({ available: false, reason: "signed-out" });
    await expect(f.call("list")).rejects.toThrow("Sign in");
    await expect(readdir(path.join(f.dir, "private-micos"))).rejects.toThrow();
  });

  it("refuses malformed input without echoing it", async () => {
    const f = await setup();
    await expect(f.call("create", { name: "", engine: { kind: "device", modelId: "my secret plan" } })).rejects.toThrow("Invalid Private Mico request.");
    await expect(f.call("send", { conversationId: "../x", text: "my secret plan", clientId: "x" })).rejects.toThrow(/^Invalid Private Mico request\.$/);
    await expect(f.call("create", { name: "X", engine: { kind: "key", provider: "openai-compatible", modelId: "m", baseUrl: "http://192.168.1.5:8080/v1" } })).rejects.toThrow("Invalid");
  });

  it("serves the direct device channel from the same store and lanes", async () => {
    const f = await setup();
    const mico = await f.create();
    const signal = new AbortController().signal;
    const seen: Array<{ kind: string; conversationId: string }> = [];
    const sent = await f.install.directBridge.send({ micoId: mico.id, text: "From the phone", clientNonce: "00000000-0000-4000-8000-000000000009" }, signal);
    const stop = await f.install.directBridge.stream({ conversationId: sent.conversationId }, (event) => seen.push(event));
    await settle(() => seen.some((event) => event.kind === "done") || f.events.some((event) => event.type === "message" && event.message.role === "assistant"));
    const listed = await f.install.directBridge.list(signal);
    expect(listed.micos).toEqual([{ id: mico.id, name: "Diary" }]);
    expect(listed.conversations.map((conversation) => conversation.id)).toEqual([sent.conversationId]);
    // A repeated send with the same nonce stores the message once.
    await f.install.directBridge.send({ micoId: mico.id, conversationId: sent.conversationId, text: "From the phone", clientNonce: "00000000-0000-4000-8000-000000000009" }, signal);
    const messages = await f.call("messages", { conversationId: sent.conversationId }) as Array<{ role: string }>;
    expect(messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(seen.every((event) => event.conversationId === sent.conversationId)).toBe(true);
    stop();
    await expect(f.install.directBridge.send({ micoId: mico.id, text: "x", clientNonce: "00000000-0000-4000-8000-000000000010", fileIds: ["f1"] }, signal))
      .rejects.toThrow("Files are not available");
  });

  it("stores a sent message once and answers it on the local runtime", async () => {
    const f = await setup();
    const mico = await f.create();
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    const input = { conversationId: conversation.id, text: "Remember the code word", clientId: "00000000-0000-4000-8000-000000000001" };
    await f.call("send", input);
    await f.call("send", input);
    await settle(() => f.requests.length === 1 && f.events.some((event) => event.type === "message" && event.message.role === "assistant"));
    expect(f.requests[0]).toMatchObject({ prompt: "Remember the code word", model: { provider: "device", id: "qwen3.5-2b" } });
    expect(f.requests[0]!.agentEngine).toBeUndefined();
    const messages = await f.call("messages", { conversationId: conversation.id }) as Array<{ role: string; text: string }>;
    expect(messages.map(({ role, text }) => [role, text])).toEqual([["user", "Remember the code word"], ["assistant", "local answer"]]);
  });

  it("uses a CLI signed in here or the person's own key, never Credits", async () => {
    const f = await setup();
    const native = await f.create({ kind: "native", engine: "codex", modelId: null });
    const keyed = await f.create({ kind: "key", provider: "anthropic", modelId: "claude-sonnet" });
    const nativeChat = await f.call("createConversation", native.id) as { id: string };
    await f.call("send", { conversationId: nativeChat.id, text: "hi", clientId: "00000000-0000-4000-8000-000000000002" });
    await settle(() => f.requests.length === 1);
    expect(f.requests[0]).toMatchObject({ agentEngine: "codex", model: { provider: "native-codex", id: "default" } });

    const keyedChat = await f.call("createConversation", keyed.id) as { id: string };
    await f.call("send", { conversationId: keyedChat.id, text: "hi", clientId: "00000000-0000-4000-8000-000000000003" });
    await settle(() => f.events.some((event) => event.type === "state" && event.conversationId === keyedChat.id && Boolean(event.error)));
    expect(f.requests).toHaveLength(1);

    await f.call("setKey", { provider: "anthropic", key: "sk-test-123" });
    expect(await f.call("engines")).toEqual({ native: ["codex"], device: [{ id: "qwen3.5-2b", label: "Qwen" }], keys: ["anthropic"], credits: false });
    await f.call("send", { conversationId: keyedChat.id, text: "again", clientId: "00000000-0000-4000-8000-000000000004" });
    await settle(() => f.requests.length === 2);
    expect(f.requests[1]!.model).toMatchObject({ provider: "anthropic", id: "claude-sonnet", apiKey: "sk-test-123" });
    expect(JSON.stringify(f.events)).not.toContain("sk-test-123");

    f.keychain.usable.mockReturnValue(false);
    await expect(f.call("setKey", { provider: "openai", key: "sk-other" })).rejects.toThrow("keychain");
  });

  it("pauses while a telemetry exporter could record turns", async () => {
    const f = await setup({ telemetryActive: () => true });
    const mico = await f.create();
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    await f.call("send", { conversationId: conversation.id, text: "hi", clientId: "00000000-0000-4000-8000-000000000005" });
    await settle(() => f.events.some((event) => event.type === "state" && Boolean(event.error)));
    expect(f.requests).toHaveLength(0);
  });

  it("deletes another account's Private Micos when a new account opens them, and all on sign-out", async () => {
    const f = await setup();
    await f.create();
    f.setScope(B);
    expect(await f.call("list")).toEqual([]);
    const files = await readdir(path.join(f.dir, "private-micos"));
    expect(files.some((name) => name.startsWith(A))).toBe(false);
    await f.create();
    await f.call("signedOut");
    expect((await readdir(path.join(f.dir, "private-micos"))).filter((name) => name.includes(".db"))).toEqual([]);
  });

  it("moves to the cloud only after native confirmation and removes the private copy last", async () => {
    const f = await setup();
    const mico = await f.create();
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    await f.call("send", { conversationId: conversation.id, text: "keep this", clientId: "00000000-0000-4000-8000-000000000006" });
    await settle(() => f.events.some((event) => event.type === "message" && event.message.role === "assistant"));
    await expect(f.call("finishCloudMove", mico.id)).rejects.toThrow("Confirm the move again.");

    f.confirm.mockResolvedValueOnce(false);
    await expect(f.call("prepareCloudMove", mico.id)).resolves.toBeNull();
    await expect(f.call("finishCloudMove", mico.id)).rejects.toThrow();

    const copy = await f.call("prepareCloudMove", mico.id);
    expect(copy).toEqual({
      name: "Diary",
      instructions: "Private notes.",
      notes: [],
      conversations: [{ title: "keep this", messages: [expect.objectContaining({ role: "user", text: "keep this" }), expect.objectContaining({ role: "assistant", text: "local answer" })] }],
    });
    expect(await f.call("list")).toHaveLength(1);
    await f.call("finishCloudMove", mico.id);
    expect(await f.call("list")).toEqual([]);
  });

  it("keeps a cloud Mico's content after it moved here, and backs it up encrypted", async () => {
    const f = await setup();
    const mico = await f.call("importFromCloud", {
      name: "Moved",
      instructions: "From the cloud.",
      engine: { kind: "device", modelId: "qwen3.5-2b" },
      notes: [{ path: "MEMORY.md", content: "Likes tea." }],
      messages: [
        { role: "user", text: "hello", createdAt: "2026-11-01T10:00:00.000Z" },
        { role: "assistant", text: "hi", createdAt: "2026-11-01T10:00:01.000Z" },
      ],
    }) as PrivateMico;
    const conversations = await f.call("conversations", mico.id) as Array<{ id: string; lastSeq: number }>;
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.lastSeq).toBe(2);
    expect(await f.call("notes", mico.id)).toEqual([expect.objectContaining({ path: "MEMORY.md", content: "Likes tea." })]);

    await expect(f.call("exportFile", { id: mico.id, passphrase: "short" })).rejects.toThrow("Invalid");
    await expect(f.call("exportFile", { id: mico.id, passphrase: "a long passphrase" })).resolves.toBe(true);
    await expect(f.call("importFile", { passphrase: "the wrong one!" })).rejects.toThrow("passphrase");
    const restored = await f.call("importFile", { passphrase: "a long passphrase" }) as PrivateMico;
    expect(restored).toMatchObject({ name: "Moved", instructions: "From the cloud." });
    expect(await f.call("list")).toHaveLength(2);
  });

  it("copies picked files into the Mico's folder and references them in the local message", async () => {
    const f = await setup();
    const mico = await f.create();
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    const picked = path.join(f.dir, "Report March.pdf");
    await writeFile(picked, "%PDF-1.7 private");
    const program = path.join(f.dir, "tool.exe");
    await writeFile(program, "MZ");
    const large = path.join(f.dir, "large.pdf");
    await writeFile(large, "");
    await truncate(large, 10 * 1024 * 1024 + 1);

    f.chooseAttachments.mockResolvedValueOnce([picked, program]);
    await expect(f.call("attach", conversation.id)).rejects.toThrow("This type of file cannot be attached.");
    f.chooseAttachments.mockResolvedValueOnce([large]);
    await expect(f.call("attach", conversation.id)).rejects.toThrow("larger than 10 MiB");
    const folder = path.join(f.dir, "private-micos", "workspaces", A, mico.id, "attachments");
    await expect(readdir(folder).catch(() => [])).resolves.toEqual([]);

    f.chooseAttachments.mockResolvedValueOnce([picked]);
    const [first] = await f.call("attach", conversation.id) as Array<{ path: string; name: string; mimeType: string; bytes: number }>;
    expect(first).toEqual({ path: "attachments/Report March.pdf", name: "Report March.pdf", mimeType: "application/pdf", bytes: 16 });
    f.chooseAttachments.mockResolvedValueOnce([picked]);
    const [second] = await f.call("attach", conversation.id) as Array<{ path: string }>;
    expect(second!.path).toBe("attachments/Report March (2).pdf");
    expect(await readFile(path.join(folder, "Report March.pdf"), "utf8")).toBe("%PDF-1.7 private");

    await expect(f.call("send", { conversationId: conversation.id, text: "", clientId: "00000000-0000-4000-8000-000000000020", attachments: ["attachments/../secret.pdf"] }))
      .rejects.toThrow("Invalid Private Mico request.");
    await expect(f.call("send", { conversationId: conversation.id, text: "", clientId: "00000000-0000-4000-8000-000000000021", attachments: ["attachments/missing.pdf"] }))
      .rejects.toThrow("no longer available");
    const sent = await f.call("send", { conversationId: conversation.id, text: "", clientId: "00000000-0000-4000-8000-000000000022", attachments: [first!.path] }) as { attachments: unknown[] };
    expect(sent.attachments).toEqual([first]);
    await settle(() => f.requests.length === 1);
    expect(f.requests[0]!.prompt).toContain("attachments/Report March.pdf (application/pdf, 16 bytes)");
    const conversations = await f.call("conversations", mico.id) as Array<{ title: string }>;
    expect(conversations[0]!.title).toBe("Report March.pdf");
  });

  it("runs Credits only after Desktop's own consent, and refuses clearly in a build without the route", async () => {
    const f = await setup();
    const mico = await f.create({ kind: "credits", modelId: "paid-model" });
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    const send = (clientId: string) => f.call("send", { conversationId: conversation.id, text: "hi", clientId });
    await send("00000000-0000-4000-8000-000000000030");
    await settle(() => f.events.some((event) => event.type === "state" && event.error?.includes("Allow Mycellios Credits")));

    f.confirm.mockResolvedValueOnce(false);
    await expect(f.call("setCredits", { id: mico.id, allowed: true })).resolves.toBe(false);
    expect((await f.call("list") as PrivateMico[])[0]!.creditsAllowedAt).toBeNull();
    await expect(f.call("setCredits", { id: mico.id, allowed: true })).resolves.toBe(true);
    expect(f.confirm).toHaveBeenLastCalledWith(trusted, expect.objectContaining({
      message: "Use Mycellios Credits for Diary?",
      detail: expect.stringContaining("leave this PC"),
    }));
    expect((await f.call("list") as PrivateMico[])[0]!.creditsAllowedAt).toEqual(expect.any(String));
    // The general update cannot grant consent: the schema has no such field.
    await expect(f.call("update", { id: mico.id, expectedRevision: 3, creditsAllowedAt: "now" })).rejects.toThrow("Invalid");

    await send("00000000-0000-4000-8000-000000000031");
    await settle(() => f.events.some((event) => event.type === "state" && event.error === "Mycellios Credits are not available for Private Micos yet."));
    expect(f.requests).toHaveLength(0);
    expect(f.toolOptions).toHaveLength(0);

    const confirms = f.confirm.mock.calls.length;
    await expect(f.call("setCredits", { id: mico.id, allowed: false })).resolves.toBe(true);
    expect(f.confirm.mock.calls.length).toBe(confirms);
    expect((await f.call("list") as PrivateMico[])[0]!.creditsAllowedAt).toBeNull();
  });

  it("uses the cloud model path only for a Mico that allowed Credits, and lists models only then", async () => {
    const credits = {
      models: vi.fn(async () => [{ id: "paid-model", label: "Paid model" }]),
      model: vi.fn(async (modelId: string) => ({ model: { provider: "openrouter", id: modelId } })),
    };
    const f = await setup({ credits });
    expect((await f.call("engines") as { credits: boolean }).credits).toBe(true);
    const mico = await f.create({ kind: "credits", modelId: "paid-model" });
    await expect(f.call("creditModels", mico.id)).rejects.toThrow("Allow Mycellios Credits");
    expect(credits.models).not.toHaveBeenCalled();
    await f.call("setCredits", { id: mico.id, allowed: true });
    await expect(f.call("creditModels", mico.id)).resolves.toEqual([{ id: "paid-model", label: "Paid model" }]);
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    await f.call("send", { conversationId: conversation.id, text: "hi", clientId: "00000000-0000-4000-8000-000000000032" });
    await settle(() => f.requests.length === 1);
    expect(credits.model).toHaveBeenCalledWith("paid-model");
    expect(f.requests[0]!.model).toEqual({ provider: "openrouter", id: "paid-model" });
    // The transcript stays local: the answer is in this PC's store.
    await settle(() => f.events.some((event) => event.type === "message" && event.message.role === "assistant"));

    await f.call("setCredits", { id: mico.id, allowed: false });
    await f.call("send", { conversationId: conversation.id, text: "again", clientId: "00000000-0000-4000-8000-000000000033" });
    await settle(() => f.events.some((event) => event.type === "state" && event.error?.includes("Allow Mycellios Credits")));
    expect(credits.model).toHaveBeenCalledTimes(1);
  });

  it("keeps local MCP servers on this PC, confirmed natively, credentials hidden, enabled per Mico", async () => {
    const f = await setup();
    const mico = await f.create();
    const input = {
      name: "Files",
      command: "npx",
      args: ["-y", "local-files-mcp", "--api-key", "sk-private-123456"],
      env: { SERVICE_TOKEN: "token-value-987654", MODE: "1" },
    };
    f.confirm.mockResolvedValueOnce(false);
    await expect(f.call("addMcpServer", input)).resolves.toBeNull();
    expect(await f.call("mcpServers")).toEqual([]);

    const server = await f.call("addMcpServer", input) as { id: string; args: string[]; envNames: string[] };
    const prompt = f.confirm.mock.calls.at(-1)![1] as { message: string; detail: string };
    expect(prompt.message).toBe("Let Private Micos start Files on this PC?");
    expect(prompt.detail).toContain("npx -y local-files-mcp --api-key [hidden]");
    expect(prompt.detail).toContain("MODE, SERVICE_TOKEN");
    expect(server).toMatchObject({ id: expect.stringMatching(/^pmcp_[a-f0-9]{32}$/), args: ["-y", "local-files-mcp", "--api-key", "[hidden]"], envNames: ["MODE", "SERVICE_TOKEN"] });
    const listed = JSON.stringify(await f.call("mcpServers"));
    expect(listed).not.toContain("sk-private-123456");
    expect(listed).not.toContain("token-value-987654");
    await expect(f.call("addMcpServer", { ...input, command: "run\nother" })).rejects.toThrow(/^Invalid Private Mico request\.$/);

    await expect(f.call("update", { id: mico.id, expectedRevision: 1, mcpServerIds: [`pmcp_${"f".repeat(32)}`] })).rejects.toThrow();
    const enabled = await f.call("update", { id: mico.id, expectedRevision: 1, mcpServerIds: [server.id] }) as PrivateMico;
    expect(enabled.mcpServerIds).toEqual([server.id]);
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    await f.call("send", { conversationId: conversation.id, text: "list my files", clientId: "00000000-0000-4000-8000-000000000040" });
    await settle(() => f.requests.length === 1);
    expect(f.toolOptions.at(-1)!.mcpServers).toEqual([{ id: server.id, ...input }]);
    expect(f.toolOptions.at(-1)!.commandSandbox()).toBeUndefined();
    expect(JSON.stringify(f.events)).not.toContain("token-value-987654");

    await f.call("removeMcpServer", server.id);
    expect((await f.call("list") as PrivateMico[])[0]!.mcpServerIds).toEqual([]);
    expect(await f.call("mcpServers")).toEqual([]);
  });

  it("routes shell commands through the owner's command sandbox when it is on", async () => {
    const sandbox = { enabled: true, network: "deny" as const };
    const f = await setup({ commandSandbox: () => sandbox });
    const mico = await f.create();
    const conversation = await f.call("createConversation", mico.id) as { id: string };
    await f.call("send", { conversationId: conversation.id, text: "run it", clientId: "00000000-0000-4000-8000-000000000041" });
    await settle(() => f.requests.length === 1);
    const options = f.toolOptions.at(-1)!;
    expect(options.commandSandbox()).toEqual(sandbox);
    expect(options.home).toBe(path.join(f.dir, "private-micos", "workspaces", A, mico.id));
  });

  it("keeps Private Micos when this PC's computer access is revoked, for the same signed-in account", async () => {
    let signedIn: string | undefined = A;
    const signedInScope = vi.fn(async () => signedIn);
    const f = await setup({ signedInScope });
    const mico = await f.create();
    expect(signedInScope).not.toHaveBeenCalled();
    // Revoked from the File menu: main closes the store, and computer access names no account.
    await f.install.close();
    f.setScope(undefined);
    expect((await f.call("list") as PrivateMico[]).map((item) => item.id)).toEqual([mico.id]);
    await expect(f.call("status")).resolves.toEqual({ available: true });
    expect(signedInScope).toHaveBeenCalledTimes(1);

    // Signed out on the server (an expired session): nothing opens, nothing is deleted.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    signedIn = undefined;
    await expect(f.call("status")).resolves.toEqual({ available: false, reason: "signed-out" });
    expect((await readdir(path.join(f.dir, "private-micos"))).some((name) => name.startsWith(A))).toBe(true);

    // Another account signs in: the previous account's Private Micos are deleted, as before.
    signedIn = B;
    expect(await f.call("list")).toEqual([]);
    expect((await readdir(path.join(f.dir, "private-micos"))).some((name) => name.startsWith(A))).toBe(false);
    clock.mockRestore();
  });

  it("asks before deleting a Mico", async () => {
    const f = await setup();
    const mico = await f.create();
    f.confirm.mockResolvedValueOnce(false);
    await expect(f.call("remove", mico.id)).resolves.toBe(false);
    expect(await f.call("list")).toHaveLength(1);
    await expect(f.call("remove", mico.id)).resolves.toBe(true);
    expect(await f.call("list")).toEqual([]);
  });
});
