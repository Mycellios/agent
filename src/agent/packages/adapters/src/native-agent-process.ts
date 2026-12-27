import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { nativeAgentProtocolError } from "./native-agent-errors.js";
import { withLoginShellPath } from "./native-login-path.js";

export interface NativeCommand {
  command: string;
  args?: string[];
}

export function nativeCommandAvailable(command: NativeCommand | null | undefined): boolean {
  if (!command || !isAbsolute(command.command)) return false;
  try {
    if (!statSync(command.command).isFile()) return false;
    if (process.platform === "win32") return /\.(?:exe|com)$/i.test(command.command);
    accessSync(command.command, constants.X_OK);
    return true;
  } catch { return false; }
}
export type WireMessage = {
  id?: number | string;
  type?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
  response?: { request_id?: string; subtype?: string; response?: unknown };
};
const CLAUDE_MCP_REQUEST_PREFIX = "mycellios-mcp-";

/**
 * The environment a CLI process starts with: an allowlist of the host's variables, never its
 * credentials. The process's own environment also gets the login shell's PATH once it was read
 * (macOS and Linux). A CLI that Mycellios starts never runs its own updater.
 */
export function nativeEnvironment(source?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment = source ?? process.env;
  const searchPath = source ? undefined : withLoginShellPath(environment.PATH);
  return {
    ...allowedEnvironment(environment),
    ...(searchPath ? { PATH: searchPath } : {}),
    DISABLE_AUTOUPDATER: "1",
  };
}

function allowedEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [
      "PATH",
      "Path",
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "SystemRoot",
      "WINDIR",
      "TEMP",
      "TMP",
      "TMPDIR",
      "LANG",
      "LC_ALL",
      "PATHEXT",
    ].flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]]])),
  );
}

export function findNativeCommand(
  name: "codex" | "claude" | "opencode",
  env = process.env,
): NativeCommand | null {
  const paths = (env.PATH ?? env.Path ?? "").split(delimiter).filter(isAbsolute);
  const home = env.USERPROFILE ?? env.HOME;
  if (home) paths.push(join(home, ".local", "bin"));
  for (const dir of paths) {
    const file = join(dir, process.platform === "win32" ? `${name}.exe` : name);
    if (nativeCommandAvailable({ command: file })) {
      return name === "opencode" ? { command: file, args: ["acp"] } : { command: file };
    }
  }
  // npm's Windows .cmd shim cannot be executed without a shell. Run its fixed JS entry instead.
  if (process.platform === "win32" && env.APPDATA) {
    if (name === "opencode") {
      const packages = join(env.APPDATA, "npm", "node_modules");
      const arch = process.arch;
      if (arch !== "x64" && arch !== "arm64") return null;
      const binary = join("opencode-windows-" + arch, "bin", "opencode.exe");
      for (const root of [join(packages, "opencode-ai", "node_modules"), packages]) {
        const command = { command: join(root, binary), args: ["acp"] };
        if (nativeCommandAvailable(command)) return command;
      }
      return null;
    }
    const file = join(
      env.APPDATA,
      "npm",
      "node_modules",
      name === "codex" ? "@openai/codex/bin/codex.js" : "@anthropic-ai/claude-code/cli.js",
    );
    if (existsSync(file)) return { command: process.execPath, args: [file] };
  }
  return null;
}

export class NativeEventQueue<T> implements AsyncIterable<T> {
  private values: T[] = [];
  private wake?: () => void;
  private ended = false;
  private failure?: Error;
  push(value: T) {
    if (this.ended) return;
    if (this.values.length >= 4096) {
      this.fail(new Error("Native agent event buffer exceeded its limit"));
      return;
    }
    this.values.push(value);
    this.wake?.();
  }
  end() {
    this.ended = true;
    this.wake?.();
  }
  fail(error: Error) {
    if (this.ended) return;
    this.failure = error;
    this.end();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      const value = this.values.shift();
      if (value !== undefined) {
        yield value;
        continue;
      }
      if (this.failure) throw this.failure;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }
}

/** Owns one child and its descendants; never shells out to interpret an agent command. */
export class NativeAgentProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly closed: Promise<void>;
  private sequence = 0;
  private pending = new Map<
    number | string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private failure?: Error;
  private buffer = "";
  private stopping?: Promise<void>;
  constructor(
    command: NativeCommand,
    args: string[],
    cwd: string,
    onMessage: (message: WireMessage) => void,
    onFailure: (error: Error) => void,
    isolatedEnvironment?: NodeJS.ProcessEnv,
    /** Maps one CLI diagnostic line to a fixed error; the line itself never leaves the host. */
    classifyDiagnostic?: (line: string) => Error | undefined,
  ) {
    if (!isAbsolute(command.command))
      throw new Error("A native agent command must be an absolute path");
    this.child = spawn(command.command, [...(command.args ?? []), ...args], {
      cwd,
      env: { ...nativeEnvironment(), ELECTRON_RUN_AS_NODE: "1", ...isolatedEnvironment },
      stdio: "pipe",
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    this.closed = new Promise((resolve) => {
      this.child.once("close", () => resolve());
    });
    this.child.stdout.setEncoding("utf8");
    // CLI diagnostics may contain credentials; never forward them. A classifier only
    // turns a recognized line into its own fixed error.
    if (classifyDiagnostic) {
      let remainder = "";
      this.child.stderr.setEncoding("utf8");
      this.child.stderr.on("data", (chunk: string) => {
        const lines = (remainder + chunk).split("\n");
        remainder = (lines.pop() ?? "").slice(-8192);
        for (const line of lines) {
          const error = classifyDiagnostic(line.slice(0, 8192));
          if (error) this.fail(error, onFailure);
        }
      });
    } else this.child.stderr.resume();
    this.child.stdin.on("error", (error) => this.fail(error, onFailure));
    this.child.on("error", () =>
      this.fail(new Error("Could not start the native agent. Check its installation."), onFailure),
    );
    this.child.on("close", (code) => {
      if (!this.stopping)
        this.fail(
          new Error(`Native agent exited before completion (${code ?? "signal"})`),
          onFailure,
        );
      this.rejectPending(new Error("Native agent process closed"));
    });
    this.child.stdout.on("data", (chunk: string) => {
      if (this.failure) return;
      let start = this.buffer.length;
      this.buffer += chunk;
      for (;;) {
        // A chunk can finish one message and contain the next. Limit each line separately.
        const end = this.buffer.indexOf("\n", start);
        if ((end < 0 ? this.buffer.length : end) > 8 * 1024 * 1024) {
          this.buffer = "";
          this.fail(new Error("Native agent protocol line is too large"), onFailure);
          return;
        }
        if (end < 0) break;
        start = 0;
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line) as WireMessage;
          const control = message.type === "control_response" ? message.response : undefined;
          const controlId = control?.request_id;
          if (typeof controlId === "string" && controlId.startsWith(CLAUDE_MCP_REQUEST_PREFIX)) {
            const waiter = this.pending.get(controlId);
            if (!waiter) continue;
            this.pending.delete(controlId);
            clearTimeout(waiter.timer);
            if (control?.subtype === "success") waiter.resolve(control.response);
            else waiter.reject(new Error("Claude Code declined the control request"));
          } else if (typeof message.id === "number" && !message.method && this.pending.has(message.id)) {
            const waiter = this.pending.get(message.id)!;
            this.pending.delete(message.id);
            clearTimeout(waiter.timer);
            if (message.error)
              waiter.reject(nativeAgentProtocolError(message.error));
            else waiter.resolve(message.result);
          } else onMessage(message);
        } catch {
          this.fail(new Error("Native agent returned an invalid protocol message"), onFailure);
        }
      }
    });
  }
  send(message: unknown) {
    if (!this.failure && !this.child.stdin.destroyed)
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  get reusable() {
    return !this.failure && !this.stopping && !this.pending.size && !this.child.stdin.destroyed &&
      this.child.exitCode === null && this.child.signalCode === null;
  }
  request<T>(method: string, params: unknown, timeoutMs = 30000): Promise<T> {
    const id = ++this.sequence;
    return this.requestMessage(id, { jsonrpc: "2.0", id, method, params }, method, timeoutMs);
  }
  requestClaudeControl<T>(
    request: { subtype: "mcp_status" } | { subtype: "mcp_reconnect"; serverName: string }
      | { subtype: "initialize"; promptSuggestions: true },
    timeoutMs: number,
  ): Promise<T> {
    const id = `${CLAUDE_MCP_REQUEST_PREFIX}${++this.sequence}`;
    return this.requestMessage(id, { type: "control_request", request_id: id, request }, request.subtype, timeoutMs);
  }
  private requestMessage<T>(id: string | number, frame: unknown, method: string, timeoutMs: number): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Native agent request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      this.send(frame);
    });
  }
  private rejectPending(error: Error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
  private fail(error: Error, onFailure: (error: Error) => void) {
    if (this.failure) return;
    this.failure = error;
    this.rejectPending(error);
    onFailure(error);
    void this.stop();
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      const pid = this.child.pid;
      if (pid && this.child.exitCode === null && this.child.signalCode === null) {
        if (process.platform === "win32") {
          await new Promise<void>((resolve) =>
            execFile(
              join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
              ["/PID", String(pid), "/T", "/F"],
              { windowsHide: true },
              () => resolve(),
            ),
          );
        } else {
          try {
            process.kill(-pid, "SIGTERM");
          } catch {
            this.child.kill();
          }
        }
      }
      const timer = setTimeout(() => {
        if (pid && process.platform !== "win32") {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            /* already closed */
          }
        }
      }, 2000);
      await this.closed;
      clearTimeout(timer);
      this.rejectPending(new Error("Native agent stopped"));
    })();
    return this.stopping;
  }
}
