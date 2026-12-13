import { mkdir } from "node:fs/promises";
import type { AdapterContext, ComputerRef, ConnectorTool } from "@mycellios/adapter-kit";
import { builtinAgentTools } from "./builtin-tools.js";
import type { CommandSandboxSettings } from "./command-sandbox.js";
import { DesktopSandboxProvider } from "./desktop-sandbox.js";
import { HOST_COMPUTER_MAX_FILE_BYTES } from "./host-computer-protocol.js";
import { connectPrivateMcpServers, type PrivateMcpServerLaunch, type PrivateMcpTools } from "./private-mico-mcp.js";
import { nativeShellCommandArgv } from "./native-shell.js";

export {
  connectPrivateMcpServers,
  privateMcpSecrets,
  visiblePrivateMcpArgs,
  type PrivateMcpServerLaunch,
  type PrivateMcpTools,
} from "./private-mico-mcp.js";

/**
 * The built-in tools a Private Mico has (specs/private-mico/spec.md): its own folder on this
 * PC, commands in it, and its own notes, plus the local stdio MCP servers the owner enabled for
 * it. No connector, browser, messaging, delegation, routine or cloud memory tool exists here,
 * so a turn has nothing that could carry content to a server. The definitions are the ordinary
 * built-in ones; only their execution is local.
 */
export const PRIVATE_MICO_TOOL_NAMES = ["list_files", "read_file", "write_file", "edit_file", "shell", "remember"] as const;
type PrivateToolName = (typeof PRIVATE_MICO_TOOL_NAMES)[number];

const OUTPUT_LIMIT = 200_000;
const DEFAULT_SHELL_TIMEOUT_MS = 120_000;
const DEFAULT_READ_LINES = 2_000;

export function privateMicoToolDefinitions(): ConnectorTool[] {
  return PRIVATE_MICO_TOOL_NAMES.map((name) => {
    const tool = builtinAgentTools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`Missing built-in tool ${name}`);
    if (name !== "remember") return tool;
    // A Private Mico keeps one kind of note: its own. No general or task scope exists here.
    const { scope: _scope, ...properties } = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
  });
}

export interface PrivateMicoNotes {
  read(path: string): string | undefined;
  save(path: string, content: string): void;
}

function text(value: unknown, field: string, optional = false): string {
  if (value === undefined && optional) return "";
  if (typeof value !== "string") throw new Error(`${field} must be text`);
  return value;
}

function bounded(output: string) {
  return output.length > OUTPUT_LIMIT ? `${output.slice(0, OUTPUT_LIMIT)}\n[output truncated]` : output;
}

/** Runs the private tools in `home`, through the same contained provider This PC Micos use. */
export function createPrivateMicoTools(options: {
  /** The Mico's own folder, created on first use. */
  home: string;
  /** Private state for durable command receipts. */
  stateDir: string;
  notes: PrivateMicoNotes;
  /**
   * The owner's OS command sandbox choice (MYCELLIOS_COMMAND_SANDBOX and the per-PC setting);
   * when on, `shell` may write only inside the Mico's folder (specs/agent-command-sandbox).
   */
  commandSandbox?: () => CommandSandboxSettings | undefined;
  /** Local MCP servers this Mico enabled, already started. */
  mcp?: PrivateMcpTools;
}) {
  const provider = new DesktopSandboxProvider({
    root: options.stateDir,
    home: () => options.home,
    maxFileBytes: HOST_COMPUTER_MAX_FILE_BYTES,
    ...(options.commandSandbox ? { commandSandbox: options.commandSandbox } : {}),
  });
  const mcp = options.mcp;
  let computer: Promise<ComputerRef> | undefined;
  const context = (runId: string, signal: AbortSignal): AdapterContext => ({
    operationId: runId, traceId: runId, userId: "private", spaceId: "private", runId, signal,
  });
  const ref = (ctx: AdapterContext) => {
    computer ??= provider.provision({ botId: "private", homePath: "" }, ctx).catch((error) => {
      computer = undefined;
      throw error;
    });
    return computer;
  };
  const readText = async (target: ComputerRef, filePath: string, ctx: AdapterContext) =>
    new TextDecoder().decode(await provider.readFile(target, filePath, ctx, { maxBytes: HOST_COMPUTER_MAX_FILE_BYTES }));

  async function execute(name: string, args: Record<string, unknown>, run: { runId: string; signal: AbortSignal }) {
    if (mcp?.has(name)) return mcp.execute(name, args, run.signal);
    if (!(PRIVATE_MICO_TOOL_NAMES as readonly string[]).includes(name))
      return { error: `${name} is not available to a Private Mico.` };
    const ctx = context(run.runId, run.signal);
    try {
      switch (name as PrivateToolName) {
        case "list_files": {
          const entries = await provider.listFiles(await ref(ctx), text(args.path, "path", true), ctx);
          return { entries: entries.slice(0, 1_000), ...(entries.length > 1_000 ? { truncated: true } : {}) };
        }
        case "read_file": {
          const filePath = text(args.path, "path");
          const lines = (await readText(await ref(ctx), filePath, ctx)).split("\n");
          const offset = Math.max(1, Math.floor(Number(args.offset) || 1));
          const limit = Math.max(1, Math.floor(Number(args.limit) || DEFAULT_READ_LINES));
          return { path: filePath, content: bounded(lines.slice(offset - 1, offset - 1 + limit).join("\n")), totalLines: lines.length };
        }
        case "write_file": {
          const filePath = text(args.path, "path");
          const content = new TextEncoder().encode(text(args.content, "content"));
          await provider.writeFile(await ref(ctx), { path: filePath, content });
          return { ok: true, path: filePath, bytes: content.byteLength };
        }
        case "edit_file": {
          const filePath = text(args.path, "path"), oldText = text(args.old_string, "old_string");
          const newText = text(args.new_string, "new_string");
          if (!oldText) return { error: "old_string must not be empty" };
          const target = await ref(ctx);
          const current = await readText(target, filePath, ctx);
          const matches = current.split(oldText).length - 1;
          if (!matches) return { error: "old_string was not found; read the file first" };
          if (matches > 1 && args.replace_all !== true)
            return { error: `old_string matches ${matches} times; add context or set replace_all` };
          const next = args.replace_all === true ? current.split(oldText).join(newText) : current.replace(oldText, () => newText);
          await provider.writeFile(target, { path: filePath, content: new TextEncoder().encode(next) });
          return { ok: true, path: filePath, replacements: args.replace_all === true ? matches : 1 };
        }
        case "shell": {
          const command = text(args.command, "command");
          const environment = await provider.environment();
          const timeoutMs = Math.min(3_600_000, Math.max(1_000, Math.floor(Number(args.timeout_ms) || DEFAULT_SHELL_TIMEOUT_MS)));
          let stdout = "", stderr = "", exitCode: number | null = null;
          for await (const event of provider.execute(await ref(ctx), {
            argv: nativeShellCommandArgv(command, environment),
            ...(typeof args.cwd === "string" && args.cwd ? { cwd: args.cwd } : {}),
            timeoutMs,
          }, ctx)) {
            if (event.type === "stdout" && stdout.length <= OUTPUT_LIMIT) stdout += event.data;
            else if (event.type === "stderr" && stderr.length <= OUTPUT_LIMIT) stderr += event.data;
            else if (event.type === "exit") exitCode = event.code;
          }
          return { exitCode, stdout: bounded(stdout), stderr: bounded(stderr) };
        }
        case "remember": {
          const content = text(args.content, "content").trim();
          const notePath = text(args.path, "path", true).trim() || "MEMORY.md";
          if (!content) return { error: "content must not be empty" };
          const previous = options.notes.read(notePath);
          options.notes.save(notePath, previous ? `${previous.trimEnd()}\n${content}\n` : `${content}\n`);
          return { ok: true, path: notePath };
        }
      }
    } catch (error) {
      if (run.signal.aborted) throw error;
      return { error: error instanceof Error ? error.message : "The tool failed." };
    }
  }

  return {
    definitions: [...privateMicoToolDefinitions(), ...(mcp?.definitions ?? [])],
    execute,
    /** Stops this Mico's running commands and MCP servers (Stop, sign-out, deletion, a new session). */
    cancel: () => {
      provider.cancelAllCommands();
      void mcp?.close();
    },
  };
}

/** The tools of one Private Mico session, with its enabled local MCP servers started first. */
export async function openPrivateMicoTools(
  options: Omit<Parameters<typeof createPrivateMicoTools>[0], "mcp"> & {
    mcpServers?: readonly PrivateMcpServerLaunch[];
    /** Names of servers that did not start (never their output). */
    onMcpFailed?(names: string[]): void;
  },
) {
  const { mcpServers = [], onMcpFailed, ...rest } = options;
  if (!mcpServers.length) return createPrivateMicoTools(rest);
  await mkdir(rest.home, { recursive: true });
  const mcp = await connectPrivateMcpServers(mcpServers, { cwd: rest.home });
  if (mcp.failed.length) onMcpFailed?.(mcp.failed);
  return createPrivateMicoTools({ ...rest, mcp });
}
