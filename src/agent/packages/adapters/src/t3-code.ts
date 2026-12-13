import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { z } from "zod";

/**
 * T3 Code threads for the owner's own Micos (specs/agent-t3-code-threads/spec.md).
 *
 * A Mico lists, reads, messages and starts the coding-agent threads of the T3 Code that runs
 * on its home PC. Every operation goes through the `t3` CLI with a fixed argument list built
 * here, never a command line from the model. Where the host cannot run the owner's `t3` itself
 * (the headless Linux server runs as its own system user), a bridge running as the owner
 * answers the same requests over a local socket that only the host can open.
 */

export const T3_CODE_TOOL_NAMES = ["t3_threads", "t3_read", "t3_send", "t3_start"] as const;
export const T3_CODE_READ_TOOL_NAMES = ["t3_threads", "t3_read"] as const;

// T3 Code thread ids: a UUID, or an id such as `mcp:launch:<hash>` for threads started by tools.
// Never starting with "-", so an id can never be read as a CLI flag.
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9:_%.-]{0,255}$/;
/** Provider, model, branch and option values: never a flag, never a path separator trick. */
const CLI_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const CLI_OPTION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}=[A-Za-z0-9._:/@+-]{1,128}$/;
export const T3_MESSAGE_MAX_CHARS = 32_000;
const MAX_THREADS = 50;
const MAX_MESSAGES = 20;
/** Text of one read, across its messages; longer messages are cut from the start. */
const READ_TEXT_BUDGET = 24_000;
const CLI_TIMEOUT_MS = 60_000;
const CLI_MAX_BYTES = 4 * 1024 * 1024;
const PROJECTS_TTL_MS = 60_000;
const MAX_PROJECT_DIRS = 64;
const BRIDGE_MAX_REQUEST_BYTES = 128 * 1024;
const BRIDGE_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const BRIDGE_TIMEOUT_MS = 2 * 60_000;

const threadId = z.string().regex(THREAD_ID);
const projectName = z.string().trim().min(1).max(256);
const message = z.string().min(1).max(T3_MESSAGE_MAX_CHARS);
const cliValue = z.string().regex(CLI_VALUE);

export const t3CodeRequest = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("threads"),
      project: projectName.optional(),
      limit: z.number().int().min(1).max(MAX_THREADS).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("read"),
      threadId,
      messages: z.number().int().min(1).max(MAX_MESSAGES).optional(),
    })
    .strict(),
  z.object({ op: z.literal("send"), threadId, message }).strict(),
  z
    .object({
      op: z.literal("start"),
      project: projectName,
      message,
      title: z.string().trim().min(1).max(200).optional(),
      provider: cliValue.optional(),
      model: cliValue.optional(),
      options: z.array(z.string().regex(CLI_OPTION)).max(8).optional(),
      worktree: cliValue.optional(),
      branch: cliValue.optional(),
    })
    .strict()
    .refine((value) => !value.options?.length || (value.provider && value.model), {
      message: "options need provider and model",
    })
    .refine((value) => !value.provider === !value.model, {
      message: "provider and model go together",
    })
    .refine((value) => !value.branch || value.worktree, { message: "branch needs worktree" }),
]);
export type T3CodeRequest = z.infer<typeof t3CodeRequest>;

/** What a host or bridge answers. `uncertain` marks a send whose outcome is unknown. */
export type T3CodeResult =
  | ({ ok: true } & Record<string, unknown>)
  | { ok: false; code: T3CodeErrorCode; error: string; uncertain?: true };
export type T3CodeErrorCode =
  | "T3_CODE_OFF"
  | "T3_NOT_FOUND"
  | "T3_NOT_RUNNING"
  | "T3_PROJECT_NOT_FOUND"
  | "T3_FAILED"
  | "T3_UNCERTAIN"
  | "T3_INVALID";

export interface T3CodeHandler {
  handle(request: T3CodeRequest, signal?: AbortSignal): Promise<T3CodeResult>;
}

/** Maps the model's tool arguments to a request; `undefined` means invalid arguments. */
export function t3CodeToolRequest(
  name: string,
  args: Record<string, unknown>,
): T3CodeRequest | undefined {
  const raw =
    name === "t3_threads"
      ? {
          op: "threads",
          ...(args.project !== undefined ? { project: args.project } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        }
      : name === "t3_read"
        ? {
            op: "read",
            threadId: args.thread_id,
            ...(args.messages !== undefined ? { messages: args.messages } : {}),
          }
        : name === "t3_send"
          ? { op: "send", threadId: args.thread_id, message: args.message }
          : name === "t3_start"
            ? {
                op: "start",
                project: args.project,
                message: args.message,
                ...(args.title !== undefined ? { title: args.title } : {}),
                ...(args.provider !== undefined ? { provider: args.provider } : {}),
                ...(args.model !== undefined ? { model: args.model } : {}),
                ...(args.options !== undefined ? { options: args.options } : {}),
                ...(args.worktree !== undefined ? { worktree: args.worktree } : {}),
                ...(args.branch !== undefined ? { branch: args.branch } : {}),
              }
            : undefined;
  if (!raw) return undefined;
  const parsed = t3CodeRequest.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export const T3_CODE_TOOL_ERRORS: Record<(typeof T3_CODE_TOOL_NAMES)[number], string> = {
  t3_threads: "t3_threads takes an optional project name and limit (1-50).",
  t3_read:
    "t3_read needs thread_id (a T3 Code thread id from t3_threads) and an optional messages count (1-20).",
  t3_send: "t3_send needs thread_id (from t3_threads) and a message.",
  t3_start:
    "t3_start needs project (a name from t3_threads) and a message; provider and model go together, options need both, branch needs worktree.",
};

// ---------------------------------------------------------------------------------------------
// The CLI

export interface T3CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The process did not end on its own (timeout, abort or too much output). */
  killed: boolean;
  /** The CLI could not be started at all. */
  spawnError?: string;
}
export type T3CliRunner = (
  args: string[],
  options: { stdin?: string; signal?: AbortSignal },
) => Promise<T3CliResult>;

const ENV_NAMES = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "LANG",
  "LC_ALL",
  "TZ",
  "T3CODE_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "SystemRoot",
  "TEMP",
  "TMP",
  "HOMEDRIVE",
  "HOMEPATH",
];

/** The owner's own environment, without anything else the host process carries. */
export function t3CliEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1" };
  for (const name of ENV_NAMES) {
    const value = source[name];
    if (value) env[name] = value;
  }
  return env;
}

/** `t3` on PATH, or in the default per-user install folder. */
export function findT3Cli(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (file: string) => boolean;
    list?: (dir: string) => string[];
  } = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const list =
    options.list ??
    ((dir: string) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    });
  const ops = platform === "win32" ? path.win32 : path.posix;
  const names = platform === "win32" ? ["t3.exe"] : ["t3"];
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const dirs = pathValue
    .split(platform === "win32" ? ";" : ":")
    .filter((dir) => dir && ops.isAbsolute(dir));
  const home = env.HOME ?? env.USERPROFILE;
  if (home && platform !== "win32") dirs.push(ops.join(home, ".local", "bin"));
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = ops.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  // On Windows the `t3` on PATH is a .cmd launcher, which cannot be started without a shell.
  // T3 Code keeps the CLI itself in its runtime folder: use the newest version there.
  if (!home) return undefined;
  const versions = ops.join(home, ".t3", "runtime", "versions");
  const newest = list(versions)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => {
      const x = a.split(".").map(Number);
      const y = b.split(".").map(Number);
      return (y[0] ?? 0) - (x[0] ?? 0) || (y[1] ?? 0) - (x[1] ?? 0) || (y[2] ?? 0) - (x[2] ?? 0);
    });
  for (const version of newest) {
    const candidate = ops.join(versions, version, names[0]!);
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

export function localT3CliRunner(
  binary: string,
  env: Record<string, string> = t3CliEnvironment(),
): T3CliRunner {
  return (args, options) =>
    new Promise<T3CliResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let bytes = 0;
      let killed = false;
      let settled = false;
      const child = spawn(binary, args, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const kill = () => {
        if (child.exitCode === null && !child.killed) {
          killed = true;
          child.kill("SIGTERM");
        }
      };
      const timer = setTimeout(kill, CLI_TIMEOUT_MS);
      options.signal?.addEventListener("abort", kill, { once: true });
      const collect = (target: "stdout" | "stderr") => (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > CLI_MAX_BYTES) return kill();
        if (target === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };
      child.stdout.on("data", collect("stdout"));
      child.stderr.on("data", collect("stderr"));
      const finish = (result: T3CliResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", kill);
        resolve(result);
      };
      child.on("error", (error) =>
        finish({ code: null, stdout, stderr, killed, spawnError: error.message }),
      );
      child.on("close", (code) => finish({ code, stdout, stderr, killed }));
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.stdin ?? "");
    });
}

// ---------------------------------------------------------------------------------------------
// The service: what a request does, against one T3 Code installation

interface ProjectEntry {
  name: string;
  path: string;
  id?: string;
}

const listedThread = z
  .object({
    threadId: z.string(),
    projectId: z.string().optional(),
    title: z.string().nullable().optional(),
    status: z.string().optional(),
    settled: z.boolean().optional(),
    archived: z.boolean().optional(),
    updatedAt: z.string().optional(),
    link: z.string().optional(),
    model: z.string().nullable().optional(),
    branch: z.string().nullable().optional(),
    pendingRequestCount: z.number().optional(),
    openPullRequestCount: z.number().optional(),
    latestRunId: z.string().nullable().optional(),
  })
  .passthrough();
type ListedThread = z.infer<typeof listedThread>;

/** The T3 Code run a send or start created, when the CLI reported it. */
export function runIdOf(answer: unknown): string | undefined {
  const value =
    answer && typeof answer === "object" ? (answer as Record<string, unknown>).runId : undefined;
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : undefined;
}

function shapeThread(thread: ListedThread, project: string | undefined) {
  return {
    threadId: thread.threadId,
    ...(project ? { project } : {}),
    title: thread.title ?? "",
    ...(thread.status ? { status: thread.status } : {}),
    ...(thread.settled !== undefined ? { settled: thread.settled } : {}),
    ...(thread.latestRunId ? { runId: thread.latestRunId } : {}),
    ...(thread.pendingRequestCount ? { waitingForOwner: thread.pendingRequestCount } : {}),
    ...(thread.updatedAt ? { updatedAt: thread.updatedAt } : {}),
    ...(thread.model ? { model: thread.model } : {}),
    ...(thread.branch ? { branch: thread.branch } : {}),
    ...(thread.openPullRequestCount ? { openPullRequests: thread.openPullRequestCount } : {}),
    ...(thread.link ? { link: thread.link } : {}),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The CLI's own explanation, short and on one line. */
function cliError(result: T3CliResult) {
  const text = (result.stderr || result.stdout).replace(/\s+/g, " ").trim();
  return text.slice(0, 500) || `t3 exited with code ${result.code ?? "unknown"}.`;
}

function notRunning(result: T3CliResult) {
  return /not running|no running|could not connect|connection refused|ECONNREFUSED|start (it|t3)/i.test(
    result.stderr,
  );
}

export interface T3CodeServiceOptions {
  run: T3CliRunner;
  /** Folders whose direct subfolders may be T3 Code projects (the owner's projects folder). */
  projectRoots?: string[];
  /** Extra project folders. */
  projects?: string[];
  now?: () => number;
}

export class T3CodeService implements T3CodeHandler {
  #projects: { at: number; list: ProjectEntry[] } | undefined;
  #loading: Promise<ProjectEntry[]> | undefined;
  readonly #now: () => number;

  constructor(private readonly options: T3CodeServiceOptions) {
    this.#now = options.now ?? Date.now;
  }

  async handle(request: T3CodeRequest, signal?: AbortSignal): Promise<T3CodeResult> {
    try {
      switch (request.op) {
        case "threads":
          return await this.#threads(request, signal);
        case "read":
          return await this.#read(request, signal);
        case "send":
          return await this.#send(request, signal);
        case "start":
          return await this.#start(request, signal);
      }
    } catch (error) {
      return {
        ok: false,
        code: "T3_FAILED",
        error: error instanceof Error ? error.message.slice(0, 500) : "T3 Code failed.",
      };
    }
  }

  async #cli(args: string[], signal: AbortSignal | undefined, stdin?: string) {
    return this.options.run(args, {
      ...(stdin !== undefined ? { stdin } : {}),
      ...(signal ? { signal } : {}),
    });
  }

  #failure(result: T3CliResult): T3CodeResult {
    if (result.spawnError)
      return {
        ok: false,
        code: "T3_NOT_FOUND",
        error: "T3 Code (t3) is not installed on this PC.",
      };
    if (notRunning(result))
      return {
        ok: false,
        code: "T3_NOT_RUNNING",
        error: `T3 Code is not running on this PC: ${cliError(result)}`,
      };
    return { ok: false, code: "T3_FAILED", error: cliError(result) };
  }

  /** Project folders, found by asking T3 Code about each candidate; cached for a minute. */
  async #projectList(signal: AbortSignal | undefined): Promise<ProjectEntry[]> {
    if (this.#projects && this.#now() - this.#projects.at < PROJECTS_TTL_MS)
      return this.#projects.list;
    this.#loading ??= this.#discover(signal).finally(() => {
      this.#loading = undefined;
    });
    const list = await this.#loading;
    this.#projects = { at: this.#now(), list };
    return list;
  }

  async #discover(signal: AbortSignal | undefined): Promise<ProjectEntry[]> {
    const candidates = new Set<string>();
    for (const dir of this.options.projects ?? []) candidates.add(path.resolve(dir));
    for (const root of this.options.projectRoots ?? []) {
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (candidates.size >= MAX_PROJECT_DIRS) break;
        if (entry.isDirectory() && !entry.name.startsWith("."))
          candidates.add(path.join(root, entry.name));
      }
    }
    const found: ProjectEntry[] = [];
    const queue = [...candidates];
    const worker = async () => {
      for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
        if (
          !(await stat(dir).then(
            (info) => info.isDirectory(),
            () => false,
          ))
        )
          continue;
        const result = await this.#cli(["thread", "list", "--project", dir, "--json"], signal);
        if (result.code !== 0) continue;
        const threads = z.array(listedThread).safeParse(parseJson(result.stdout));
        if (!threads.success) continue;
        const id = threads.data.find((thread) => thread.projectId)?.projectId;
        found.push({ name: path.basename(dir), path: dir, ...(id ? { id } : {}) });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    // Two folders with the same name are told apart by their parent.
    const counts = new Map<string, number>();
    for (const project of found) counts.set(project.name, (counts.get(project.name) ?? 0) + 1);
    for (const project of found)
      if ((counts.get(project.name) ?? 0) > 1)
        project.name = `${path.basename(path.dirname(project.path))}/${project.name}`;
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  #match(projects: ProjectEntry[], name: string) {
    const wanted = name.trim().toLowerCase();
    return projects.find(
      (project) => project.name.toLowerCase() === wanted || project.id === name.trim(),
    );
  }

  async #threads(
    request: Extract<T3CodeRequest, { op: "threads" }>,
    signal: AbortSignal | undefined,
  ): Promise<T3CodeResult> {
    const projects = await this.#projectList(signal);
    const chosen = request.project ? this.#match(projects, request.project) : undefined;
    if (request.project && !chosen)
      return {
        ok: false,
        code: "T3_PROJECT_NOT_FOUND",
        error: `No T3 Code project is named "${request.project}". Projects: ${projects.map((project) => project.name).join(", ") || "none"}.`,
      };
    const threads: Array<ReturnType<typeof shapeThread> & { sortKey: string }> = [];
    let failure: T3CodeResult | undefined;
    const queue = [...(chosen ? [chosen] : projects)];
    const worker = async () => {
      for (let project = queue.shift(); project; project = queue.shift()) {
        const result = await this.#cli(
          ["thread", "list", "--project", project.path, "--json"],
          signal,
        );
        if (result.code !== 0) {
          failure ??= this.#failure(result);
          continue;
        }
        const parsed = z.array(listedThread).safeParse(parseJson(result.stdout));
        if (!parsed.success) continue;
        for (const thread of parsed.data) {
          if (thread.archived) continue;
          threads.push({ ...shapeThread(thread, project.name), sortKey: thread.updatedAt ?? "" });
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (!threads.length && failure) return failure;
    threads.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
    const limit = request.limit ?? 20;
    return {
      ok: true,
      projects: projects.map((project) => project.name),
      threads: threads.slice(0, limit).map(({ sortKey: _sortKey, ...thread }) => thread),
      ...(threads.length > limit ? { more: threads.length - limit } : {}),
    };
  }

  async #projectName(projectId: string | undefined, signal: AbortSignal | undefined) {
    if (!projectId) return undefined;
    const projects = await this.#projectList(signal).catch(() => []);
    return projects.find((project) => project.id === projectId)?.name;
  }

  async #read(
    request: Extract<T3CodeRequest, { op: "read" }>,
    signal: AbortSignal | undefined,
  ): Promise<T3CodeResult> {
    const count = request.messages ?? 6;
    const result = await this.#cli(
      ["thread", "show", request.threadId, "--messages", String(count), "--json"],
      signal,
    );
    if (result.code !== 0) return this.#failure(result);
    const parsed = z
      .object({
        thread: listedThread,
        messages: z
          .array(
            z.object({ role: z.string(), text: z.string().nullable().optional() }).passthrough(),
          )
          .optional(),
      })
      .passthrough()
      .safeParse(parseJson(result.stdout));
    if (!parsed.success)
      return {
        ok: false,
        code: "T3_FAILED",
        error: "T3 Code answered in a form this version of Mycellios cannot read.",
      };
    // The latest messages matter most: spend the budget from the newest one backwards.
    let budget = READ_TEXT_BUDGET;
    const messages = (parsed.data.messages ?? []).slice(-count);
    const shaped: Array<{ role: string; text: string; truncated?: true }> = [];
    for (let index = messages.length - 1; index >= 0; index--) {
      const entry = messages[index]!;
      const text = entry.text ?? "";
      const keep = Math.max(0, Math.min(text.length, budget));
      budget -= keep;
      shaped.unshift({
        role: entry.role,
        text: keep < text.length ? text.slice(text.length - keep) : text,
        ...(keep < text.length ? { truncated: true as const } : {}),
      });
    }
    const project = await this.#projectName(parsed.data.thread.projectId, signal);
    return { ok: true, thread: shapeThread(parsed.data.thread, project), messages: shaped };
  }

  /** A send whose CLI did not say how it ended may have been delivered: never retried. */
  #uncertain(result: T3CliResult, what: string): T3CodeResult {
    return {
      ok: false,
      code: "T3_UNCERTAIN",
      uncertain: true,
      error: `It is not known whether T3 Code received the ${what}${result.stderr ? ` (${cliError(result)})` : ""}. Read the thread with t3_read before sending it again.`,
    };
  }

  async #send(
    request: Extract<T3CodeRequest, { op: "send" }>,
    signal: AbortSignal | undefined,
  ): Promise<T3CodeResult> {
    const result = await this.#cli(
      ["thread", "send", "--json", request.threadId, "-"],
      signal,
      request.message,
    );
    if (result.spawnError) return this.#failure(result);
    if (result.killed || result.code === null) return this.#uncertain(result, "message");
    if (result.code !== 0) return this.#failure(result);
    const answer = parseJson(result.stdout);
    return {
      ok: true,
      sent: true,
      threadId: request.threadId,
      ...(runIdOf(answer) ? { runId: runIdOf(answer) } : {}),
      ...(answer && typeof answer === "object" ? { t3: answer } : {}),
    };
  }

  async #start(
    request: Extract<T3CodeRequest, { op: "start" }>,
    signal: AbortSignal | undefined,
  ): Promise<T3CodeResult> {
    const projects = await this.#projectList(signal);
    const project = this.#match(projects, request.project);
    if (!project)
      return {
        ok: false,
        code: "T3_PROJECT_NOT_FOUND",
        error: `No T3 Code project is named "${request.project}". Projects: ${projects.map((entry) => entry.name).join(", ") || "none"}.`,
      };
    const args = ["thread", "start", "--json"];
    if (request.title) args.push("--title", request.title);
    if (request.provider && request.model)
      args.push("--provider", request.provider, "--model", request.model);
    for (const option of request.options ?? []) args.push("--option", option);
    if (request.worktree) args.push("--worktree", request.worktree);
    if (request.branch) args.push("--branch", request.branch);
    args.push(project.path, "-");
    const result = await this.#cli(args, signal, request.message);
    if (result.spawnError) return this.#failure(result);
    if (result.killed || result.code === null) return this.#uncertain(result, "new thread");
    if (result.code !== 0) return this.#failure(result);
    const answer = parseJson(result.stdout);
    const id =
      answer && typeof answer === "object"
        ? ((answer as Record<string, unknown>).threadId ?? (answer as Record<string, unknown>).id)
        : (result.stdout.trim().match(THREAD_ID)?.[0] ?? result.stdout.trim().split(/\s+/)[0]);
    return {
      ok: true,
      started: true,
      project: project.name,
      ...(typeof id === "string" && THREAD_ID.test(id) ? { threadId: id } : {}),
      ...(runIdOf(answer) ? { runId: runIdOf(answer) } : {}),
      ...(answer && typeof answer === "object" ? { t3: answer } : {}),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// The bridge: the owner's `t3`, served to the host over a local socket

const bridgeRequest = z.object({ version: z.literal(1), request: t3CodeRequest }).strict();

/**
 * Serves T3 Code requests on a listening socket. The socket's file permissions decide who may
 * connect (the installer gives it to the host's group only); every request is validated again
 * here and turned into a fixed `t3` argument list.
 */
export function serveT3CodeBridge(
  handler: T3CodeHandler,
  listen: { fd: number } | { path: string },
  log: (line: string) => void = () => undefined,
) {
  const server = net.createServer((socket) => {
    socket.setTimeout(BRIDGE_TIMEOUT_MS, () => socket.destroy());
    const controller = new AbortController();
    let input = "";
    let handled = false;
    socket.on("close", () => {
      // A host that hung up before the answer: stop reads, let a started send finish.
      if (!handled) controller.abort();
    });
    socket.on("error", () => undefined);
    socket.on("data", (chunk: Buffer) => {
      if (handled) return;
      input += chunk.toString("utf8");
      if (input.length > BRIDGE_MAX_REQUEST_BYTES) {
        handled = true;
        socket.end(
          `${JSON.stringify({ ok: false, code: "T3_INVALID", error: "Request too large." })}\n`,
        );
        return;
      }
      const newline = input.indexOf("\n");
      if (newline < 0) return;
      handled = true;
      const parsed = bridgeRequest.safeParse(parseJson(input.slice(0, newline)));
      if (!parsed.success) {
        socket.end(
          `${JSON.stringify({ ok: false, code: "T3_INVALID", error: "Invalid T3 Code request." })}\n`,
        );
        return;
      }
      const writes = parsed.data.request.op === "send" || parsed.data.request.op === "start";
      void handler
        .handle(parsed.data.request, writes ? undefined : controller.signal)
        .then((result) => {
          log(`t3-bridge: ${parsed.data.request.op} ${result.ok ? "ok" : result.code}`);
          socket.end(`${JSON.stringify(result)}\n`);
        });
    });
  });
  server.listen("fd" in listen ? { fd: listen.fd } : { path: listen.path });
  return server;
}

/** The host side of the bridge. */
export class T3CodeBridgeClient implements T3CodeHandler {
  constructor(private readonly socketPath: string) {}

  handle(request: T3CodeRequest, signal?: AbortSignal): Promise<T3CodeResult> {
    const writes = request.op === "send" || request.op === "start";
    return new Promise<T3CodeResult>((resolve) => {
      let output = "";
      let sent = false;
      let settled = false;
      const socket = net.createConnection({ path: this.socketPath });
      const finish = (result: T3CodeResult) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        socket.destroy();
        resolve(result);
      };
      const lost = (detail: string): T3CodeResult =>
        writes && sent
          ? {
              ok: false,
              code: "T3_UNCERTAIN",
              uncertain: true,
              error: `The connection to T3 Code ended before it answered (${detail}). Read the thread with t3_read before sending again.`,
            }
          : {
              ok: false,
              code: "T3_NOT_RUNNING",
              error: `The T3 Code bridge on this PC is not available (${detail}).`,
            };
      const onAbort = () => finish(lost("cancelled"));
      signal?.addEventListener("abort", onAbort, { once: true });
      socket.setTimeout(BRIDGE_TIMEOUT_MS, () => finish(lost("timed out")));
      socket.on("connect", () => {
        sent = true;
        socket.write(`${JSON.stringify({ version: 1, request })}\n`);
      });
      socket.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (output.length > BRIDGE_MAX_RESPONSE_BYTES) finish(lost("answer too large"));
      });
      socket.on("error", (error: NodeJS.ErrnoException) =>
        finish(lost(error.code ?? "connection error")),
      );
      socket.on("end", () => {
        const answer = parseJson(output.trim());
        if (
          answer &&
          typeof answer === "object" &&
          typeof (answer as { ok?: unknown }).ok === "boolean"
        )
          finish(answer as T3CodeResult);
        else finish(lost("unreadable answer"));
      });
      socket.on("close", () => finish(lost("closed")));
    });
  }
}
