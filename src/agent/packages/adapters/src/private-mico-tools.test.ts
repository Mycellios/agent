import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrivateMcpServerLaunch } from "./private-mico-mcp.js";

const sandbox = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("./desktop-command-sandbox.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./desktop-command-sandbox.js")>();
  return {
    ...original,
    // Records the plan input; an enabled sandbox refuses here so no real OS sandbox is needed.
    prepareSandboxedCommand: async (input: Parameters<typeof original.prepareSandboxedCommand>[0]) => {
      sandbox.calls.push(input as unknown as Record<string, unknown>);
      return input.settings?.enabled ? { refused: "Blocked by the command sandbox." } : undefined;
    },
  };
});

const { createPrivateMicoTools, connectPrivateMcpServers, PRIVATE_MICO_TOOL_NAMES, privateMicoToolDefinitions, visiblePrivateMcpArgs } =
  await import("./private-mico-tools.js");

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function setup(extra: Partial<Parameters<typeof createPrivateMicoTools>[0]> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "private-tools-"));
  roots.push(root);
  const notes = new Map<string, string>();
  const tools = createPrivateMicoTools({
    home: path.join(root, "home"),
    stateDir: path.join(root, "state"),
    notes: { read: (name) => notes.get(name), save: (name, content) => void notes.set(name, content) },
    ...extra,
  });
  const run = { runId: "run-1", signal: new AbortController().signal };
  return { tools, notes, run, root };
}

describe("private Mico tools", () => {
  it("offers only local file, command and note tools", () => {
    const names = privateMicoToolDefinitions().map((tool) => tool.name);
    expect(names).toEqual([...PRIVATE_MICO_TOOL_NAMES]);
    for (const cloud of ["web_search", "web_fetch", "send_message", "connect_app", "schedule_routine", "save_shared_memory"])
      expect(names).not.toContain(cloud);
    const remember = privateMicoToolDefinitions().find((tool) => tool.name === "remember")!;
    expect(Object.keys(remember.inputSchema.properties as object)).not.toContain("scope");
  });

  it("works in the Mico's own folder and refuses everything else", async () => {
    const { tools, notes, run } = await setup();
    await expect(tools.execute("write_file", { path: "plan.md", content: "one\ntwo\nthree" }, run)).resolves.toMatchObject({ ok: true });
    await expect(tools.execute("read_file", { path: "plan.md", offset: 2, limit: 1 }, run)).resolves.toMatchObject({ content: "two", totalLines: 3 });
    await expect(tools.execute("edit_file", { path: "plan.md", old_string: "two", new_string: "2" }, run)).resolves.toMatchObject({ replacements: 1 });
    await expect(tools.execute("read_file", { path: "plan.md" }, run)).resolves.toMatchObject({ content: "one\n2\nthree" });
    await expect(tools.execute("list_files", {}, run)).resolves.toMatchObject({ entries: [expect.objectContaining({ path: "plan.md", kind: "file" })] });
    await expect(tools.execute("read_file", { path: "../outside.txt" }, run)).resolves.toHaveProperty("error");
    await expect(tools.execute("web_fetch", { url: "https://example.com" }, run)).resolves.toEqual({ error: "web_fetch is not available to a Private Mico." });
    await expect(tools.execute("remember", { content: "Likes tea" }, run)).resolves.toEqual({ ok: true, path: "MEMORY.md" });
    await tools.execute("remember", { content: "Lives in Lisbon" }, run);
    expect(notes.get("MEMORY.md")).toBe("Likes tea\nLives in Lisbon\n");
  });

  it("runs a command in the Mico's folder", async () => {
    const { tools, run } = await setup();
    const result = await tools.execute("shell", { command: "echo private-ok" }, run) as { exitCode: number; stdout: string };
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("private-ok");
  });

  it("runs commands through the owner's sandbox, writable only in the Mico's folder", async () => {
    sandbox.calls.length = 0;
    const { tools, run, root } = await setup({ commandSandbox: () => ({ enabled: true, network: "deny" }) });
    const result = await tools.execute("shell", { command: "echo should-not-run" }, run) as { exitCode: number; stdout: string; stderr: string };
    expect(result.exitCode).toBe(1);
    expect(result.stdout).not.toContain("should-not-run");
    expect(result.stderr).toContain("Blocked by the command sandbox.");
    expect(sandbox.calls.at(-1)).toMatchObject({
      settings: { enabled: true, network: "deny" },
      home: expect.stringContaining(path.join(path.basename(root), "home")),
      writableRoots: [],
    });
  });

  it("serves enabled local MCP servers and keeps their credentials out of results", async () => {
    const secret = "sk-local-secret-0001";
    const calls: Array<{ name: string; args: unknown }> = [];
    const launched: Array<Record<string, unknown>> = [];
    const session = (slug: string) => ({
      connectStdio: async (options: Record<string, unknown>) => {
        launched.push({ slug, ...options });
        if (slug === "broken") throw new Error(`could not start with ${secret}`);
      },
      listTools: async () => ({ tools: [{ name: "search", description: "Search notes", inputSchema: { type: "object", properties: { q: { type: "string" } } } }] }),
      callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (args.q === "fail") throw new Error(`denied for ${secret}`);
        return { content: [{ type: "text", text: `found with ${secret}` }] };
      },
      close: async () => undefined,
    });
    const servers: PrivateMcpServerLaunch[] = [
      { id: `pmcp_${"1".repeat(32)}`, name: "Notes", command: "notes-mcp", args: ["--token", secret], env: { MODE: "1" } },
      { id: `pmcp_${"2".repeat(32)}`, name: "Broken", command: "broken-mcp", args: [], env: { API_KEY: secret } },
    ];
    const mcp = await connectPrivateMcpServers(servers, { cwd: "/mico", createSession: session as never });
    expect(mcp.failed).toEqual(["Broken"]);
    expect(launched[0]).toMatchObject({ command: "notes-mcp", cwd: "/mico", allowedCommands: ["notes-mcp"], env: { MODE: "1" } });
    expect(visiblePrivateMcpArgs(servers[0]!)).toEqual(["--token", "[hidden]"]);

    const { tools, run } = await setup({ mcp });
    expect(tools.definitions.map((tool) => tool.name)).toEqual([...PRIVATE_MICO_TOOL_NAMES, "mcp__notes__search"]);
    const found = await tools.execute("mcp__notes__search", { q: "tea" }, run);
    expect(calls).toEqual([{ name: "search", args: { q: "tea" } }]);
    expect(JSON.stringify(found)).not.toContain(secret);
    expect(JSON.stringify(found)).toContain("found with");
    const failed = await tools.execute("mcp__notes__search", { q: "fail" }, run) as { error: string };
    expect(failed.error).toContain("denied for");
    expect(failed.error).not.toContain(secret);
    await expect(tools.execute("mcp__broken__search", {}, run)).resolves.toEqual({ error: "mcp__broken__search is not available to a Private Mico." });
  });
});
