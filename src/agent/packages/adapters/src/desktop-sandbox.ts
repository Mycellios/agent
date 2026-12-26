import { constants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type {
  AdapterContext,
  CommandRequest,
  ComputerActionRequest,
  ComputerFileEntry,
  ComputerInput,
  ComputerRef,
  ControlLeaseRef,
  PortableFile,
  ProcessEvent,
  SandboxProvider,
  ScreenRequest,
  ScreenSession,
  WorkspaceDirectoryRequest,
} from "@mycellios/adapter-kit";
import { boundedSandboxCommandTimeoutMs } from "@mycellios/core";
import { SearchProgressClock } from "./search-progress.js";
import {
  applyPlaceholderAction,
  boundedComputerActions,
  normalizeWorkspacePath,
  placeholderObservation,
} from "./computer-support.js";
import type { NativeProcessTree } from "./desktop-process-tree.js";
import { NativeCommandOutputError, NativeCommandStartupError, spawnOwnedCommand } from "./desktop-process-tree.js";
import { isAllowedDesktopPath, normalizeDesktopWorkspacePath } from "./desktop-sandbox-paths.js";
import {
  createExclusiveChildViaDirectoryFdWin32,
  mkdirChildViaDirectoryFdWin32,
  openChildDirectoryViaDirectoryFdWin32,
  openExistingChildViaDirectoryFdWin32,
  pathFromDirectoryFd,
  type Win32FileHandle,
  win32NtRelativeAvailable,
} from "./desktop-sandbox-win32-path.js";
import { removeOwnedWorkspaceChildren } from "./desktop-workspace-cleanup.js";
import { hostCommandEnvironment } from "./sandbox-command-environment.js";
import { type CommandSandboxSettings, overlaySandboxEnvironment } from "./command-sandbox.js";
import { prepareSandboxedCommand, type SandboxLaunch } from "./desktop-command-sandbox.js";
import { gitBashPath, nativeShellWorkingDirectory } from "./native-shell.js";
import { NativeCommandJournal } from "./native-command-journal.js";
import { HOST_COMPUTER_MAX_FILE_BYTES, HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES } from "./host-computer-protocol.js";
import { isWorkspaceTransferExcluded, PC_WORKSPACE_MISSING } from "./workspace-transfer.js";

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/**
 * Bot commands run directly as this OS user, so a backend may select SANDBOX_PROVIDER=desktop
 * only inside the desktop app or a local development or test process. Server images set
 * NODE_ENV=production and must use an isolated provider.
 */
export function assertHostCommandsAllowed(
  env: NodeJS.ProcessEnv = process.env,
  versions: NodeJS.ProcessVersions = process.versions,
) {
  if (versions.electron || env.NODE_ENV === "development" || env.NODE_ENV === "test") return;
  throw new Error(
    "SANDBOX_PROVIDER=desktop runs bot commands directly on this host and is limited to local development. Use docker or a remote provider, or local computer access in the desktop app.",
  );
}

export function describeDesktopSandbox() {
  return {
    id: "desktop",
    contractVersion: "1",
    adapterVersion: "0.1.0",
    capabilities: {
      graphical: false,
      pty: true,
      snapshots: true,
      takeover: false,
      persistentHome: true,
      multiScreen: false,
    },
  };
}

/** Node FileHandle or Win32 duck-typed handle opened relative to a parent directory. */
type ContainedHandle = Awaited<ReturnType<typeof open>> | Win32FileHandle;

interface DesktopBox {
  ref: ComputerRef;
  home: string;
  running: boolean;
  screen: string;
}

export class DesktopSandboxProvider implements SandboxProvider {
  readonly boxes = new Map<string, DesktopBox>();
  private readonly processTrees = new Map<NativeProcessTree, { home: string; runId?: string }>();
  private processSweep?: NodeJS.Timeout;
  private readonly commandJournals = new Map<string, NativeCommandJournal>();
  private commandJournal(home: string) {
    let journal = this.commandJournals.get(home);
    if (!journal) {
      journal = new NativeCommandJournal(path.join(this.opts.root ?? path.join(process.cwd(), "data"),
        "native-command-receipts", createHash("sha256").update(home).digest("hex")));
      this.commandJournals.set(home, journal);
    }
    return journal;
  }
  async commandStatus(computer: ComputerRef, commandId?: string) {
    const journal = this.commandJournal(this.requiredBox(computer).home);
    return commandId ? journal.read(commandId) : journal.list();
  }

  private sweepProcesses() {
    for (const tree of this.processTrees.keys()) {
      if (!tree.alive()) {
        tree.close();
        this.processTrees.delete(tree);
      }
    }
    if (!this.processTrees.size) {
      clearInterval(this.processSweep);
      this.processSweep = undefined;
    }
  }

  cancelAllCommands() {
    for (const journal of this.commandJournals.values()) journal.cancel();
    for (const tree of this.processTrees.keys()) {
      tree.kill();
      tree.close();
    }
    this.processTrees.clear();
    clearInterval(this.processSweep);
    this.processSweep = undefined;
  }
  async settleCommands() { await Promise.all([...this.commandJournals.values()].map(journal => journal.settled())); }
  hasActiveCommands() {
    this.sweepProcesses();
    return this.processTrees.size > 0 || [...this.commandJournals.values()].some(journal => journal.runningCount > 0);
  }

  async cancelRunWork(
    computer: ComputerRef,
    _computerId: string,
    runId: string,
    _context: AdapterContext,
  ) {
    const box = this.boxFor(computer);
    if (!box) return;
    this.cancelOwnedProcesses(box.home, runId);
    await this.commandJournals.get(box.home)?.settled(runId);
  }

  private cancelOwnedProcesses(home: string, runId?: string) {
    this.commandJournals.get(home)?.cancel(runId);
    for (const [tree, owner] of this.processTrees) {
      if (owner.home === home && (runId === undefined || owner.runId === runId)) {
        tree.kill();
        tree.close();
        this.processTrees.delete(tree);
      }
    }
    this.sweepProcesses();
  }

  constructor(
    private readonly opts: {
      root?: string;
      /** The host's already chosen home for a key; defaults to `<root>/desktop-computers/<key>`. */
      home?: (botId: string) => string;
      hostRoots?: string[] | (() => string[]);
      maxFileBytes?: number;
      /** The owner's OS command sandbox choice for this PC (specs/agent-command-sandbox/spec.md). */
      commandSandbox?: () => CommandSandboxSettings | undefined;
    } = {},
  ) {}

  describe() {
    return describeDesktopSandbox();
  }

  async provision(
    request: { botId: string; homePath: string },
    _context: AdapterContext,
  ): Promise<ComputerRef> {
    const home = this.opts.home
      ? path.resolve(this.opts.home(request.botId))
      : path.resolve(
          this.opts.root ?? path.join(process.cwd(), "data"),
          "desktop-computers",
          request.botId,
        );
    const existing = [...this.boxes.values()].find(
      (box) => box.ref.botId === request.botId || box.home === home,
    );
    // File probes can reconstruct a cached reference before provision. A cache
    // entry is not proof that its persistent directory has been created.
    // Recursive mkdir preserves existing files and identifies a new home even
    // after adapter restarts or loss of a previously cached directory.
    const created = await mkdir(home, { recursive: true });
    if (existing) {
      existing.running = true;
      return { ...existing.ref, fresh: created !== undefined };
    }
    const id = `desktop-${request.botId}`;
    const ref: ComputerRef = {
      id,
      botId: request.botId,
      kind: "desktop",
      providerRef: home,
      fresh: created !== undefined,
    };
    this.boxes.set(id, {
      ref,
      home,
      running: true,
      screen: "ready",
    });
    return ref;
  }

  async workspaceDirectories(
    computer: ComputerRef,
    request: WorkspaceDirectoryRequest,
    context: AdapterContext,
  ): Promise<string[]> {
    const { home } = this.requiredBox(computer);
    if (request.action === "ensure") {
      for (const directory of request.paths) {
        if (context.signal.aborted) throw context.signal.reason;
        // The existing contained parent walk creates directories without creating a marker file.
        await localWorkspaceTarget(
          home,
          `${normalizeDesktopWorkspacePath(directory)}/.directory`,
          false,
        );
      }
      return [];
    }
    const entries: string[] = [];
    const parents = request.action === "list" ? ["bots", ".browser-profiles"] : [request.parent];
    let refused = false;
    for (const parent of parents) {
      if (parent !== "bots" && parent !== ".browser-profiles")
        throw new Error("Path escapes the computer workspace");
      const pattern = parent === "bots" ? /^[A-Za-z0-9_-]+$/ : /^chromium-bot-[0-9a-f]{32}$/;
      const names =
        request.action === "remove"
          ? request.names.filter((name) => {
              if (pattern.test(name)) return true;
              refused = true;
              return false;
            })
          : [];
      const parentPath = path.join(home, parent);
      const info = await lstat(parentPath, { bigint: true }).catch((error) => {
        if (hasErrorCode(error, "ENOENT")) return null;
        throw error;
      });
      if (!info) continue;
      if (info.isSymbolicLink() || !info.isDirectory()) {
        if (request.action === "list") continue;
        throw new Error("Path escapes the computer workspace");
      }
      const target = await localWorkspaceTarget(home, parent, true);
      if (request.action === "list") {
        for (const name of await readdir(target)) entries.push(`${parent}/${name}`);
      } else if (request.action === "remove") {
        await removeOwnedWorkspaceChildren(target, names, info, context.signal);
      }
    }
    if (refused) throw new Error("Path escapes the computer workspace");
    return entries;
  }

  async isRunning(computer: ComputerRef, _context: AdapterContext) {
    const box = this.boxes.get(computer.id);
    if (!box?.running) return false;
    try {
      return (await stat(box.home)).isDirectory();
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return false;
      throw error;
    }
  }

  async environment() {
    // Git Bash (MSYS2) cannot start with the sandbox's low-integrity token; PowerShell can.
    const bash = process.platform === "win32" && this.opts.commandSandbox?.()?.enabled ? null : gitBashPath();
    return {
      durableCommands: true,
      platform: process.platform,
      home: homedir(),
      shell:
        process.platform === "win32"
          ? bash ?? "powershell.exe"
          : process.env.SHELL || "/bin/sh",
      runtimeExecutable: process.execPath,
    };
  }

  async prepare(_computer: ComputerRef, _context: AdapterContext): Promise<void> {}

  async *execute(
    computer: ComputerRef,
    request: CommandRequest,
    context: AdapterContext,
    /** Folders granted to this one command only, such as a group's shared folder it starts in. */
    options: {
      grantedRoots?: readonly string[];
      localModelEnvironment?: Record<string, string>;
      /** Folders the owner granted for writing (the linked project); the sandbox keeps the rest read-only. */
      writableRoots?: readonly string[];
      /**
       * Password manager values the owner allowed for this run: given to the command as
       * environment variables, left out of its fingerprint and redacted from its output.
       */
      secretEnvironment?: { env: Record<string, string>; redactions: readonly string[] };
    } = {},
  ): AsyncIterable<ProcessEvent> {
    const box = this.boxFor(computer);
    if (!box) {
      yield { type: "stderr", data: "computer not found" };
      yield { type: "exit", code: 1 };
      return;
    }
    const cwd = resolveExecuteCwd(nativeShellWorkingDirectory(request.cwd, process.platform, request.argv[0] ?? ""), box.home);
    if (!isAllowedDesktopPath(cwd, [...this.allowedRoots(box.home), ...(options.grantedRoots ?? [])])) {
      yield { type: "stderr", data: "path is outside this computer's home" };
      yield { type: "exit", code: 1 };
      return;
    }
    await mkdir(cwd, { recursive: true });
    const argv = request.argv.length ? request.argv : ["echo", "ready"];
    this.sweepProcesses();
    if (this.processTrees.size >= 256) throw new Error("Too many local background commands");
    const modelEnv = options.localModelEnvironment;
    // Exclude transient credentials from the durable command fingerprint.
    // Retried delivery observes the existing command even after the token rotates.
    const spawnRequest = modelEnv ? {
      ...request,
      env: {
        ...Object.fromEntries(Object.entries(request.env ?? {}).filter(([key]) =>
          !Object.hasOwn(modelEnv, key.toUpperCase()))),
        ...modelEnv,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
      unsetEnv: [
        ...(request.unsetEnv ?? []).filter(key => !Object.hasOwn(modelEnv, key.toUpperCase())),
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
      ],
    } : request;
    if (modelEnv && !request.commandId) throw new Error("Local model access requires a recoverable command");
    const secretEnv = options.secretEnvironment;
    // Only journaled commands redact their output, so a password reaches no other kind.
    if (secretEnv && !request.commandId) throw new Error("Password manager values require a recoverable command");
    const commandRequest = secretEnv ? {
      ...spawnRequest,
      env: {
        ...Object.fromEntries(Object.entries(spawnRequest.env ?? {}).filter(([key]) =>
          !Object.keys(secretEnv.env).some((name) => name.toUpperCase() === key.toUpperCase()))),
        ...secretEnv.env,
      },
      unsetEnv: (spawnRequest.unsetEnv ?? []).filter((key) =>
        !Object.keys(secretEnv.env).some((name) => name.toUpperCase() === key.toUpperCase())),
    } : spawnRequest;
    const sandboxSettings = this.opts.commandSandbox?.();
    const sandboxRoot = this.opts.root ?? path.join(process.cwd(), "data");
    const start = (signal: AbortSignal) => sandboxedLocalCommand(
      () => prepareSandboxedCommand({
        settings: sandboxSettings,
        root: sandboxRoot,
        home: box.home,
        argv,
        cwd,
        writableRoots: [...(options.writableRoots ?? []), ...(options.grantedRoots ?? [])],
        network: request.network,
      }),
      (launch) => streamLocalCommand(
        argv,
        cwd,
        boundedSandboxCommandTimeoutMs(request.timeoutMs),
        signal,
        commandRequest,
        (tree) => {
          this.processTrees.set(tree, { home: box.home, runId: context.runId });
          if (!this.processSweep) {
            this.processSweep = setInterval(() => this.sweepProcesses(), 1000);
            this.processSweep.unref();
          }
        },
        () => this.sweepProcesses(),
        launch,
      ),
    );
    if (request.commandId) {
      if (!context.runId || request.commandId.length > 256) throw new Error("A recoverable command requires its owned run identity");
      const fingerprint = createHash("sha256").update(JSON.stringify({
        argv, cwd, env: request.env, unsetEnv: request.unsetEnv, timeoutMs: request.timeoutMs,
        useLocalModel: request.useLocalModel || undefined,
      })).digest("hex");
      const secrets = [
        ...Object.entries(hostCommandEnvironment(spawnRequest))
          .filter(([name, value]) => value && /secret|token|password|credential|api.?key/i.test(name))
          .map(([, value]) => value!),
        ...(secretEnv?.redactions ?? []),
      ];
      yield* this.commandJournal(box.home).execute({ id: request.commandId, executionId: request.executionId, runId: context.runId,
        fingerprint, signal: context.signal, secrets, start });
    } else yield* start(context.signal);
  }

  async connectScreen(
    computer: ComputerRef,
    _request: ScreenRequest,
    _context: AdapterContext,
  ): Promise<ScreenSession> {
    return {
      url: `desktop://screen/${computer.id}`,
      mimeType: "text/plain",
      close: async () => undefined,
    };
  }

  async sendInput(
    computer: ComputerRef,
    input: ComputerInput,
    _lease: ControlLeaseRef,
    _context: AdapterContext,
  ): Promise<void> {
    const box = this.boxFor(computer);
    if (box) applyPlaceholderAction(box, input);
  }

  async observe(computer: ComputerRef) {
    return placeholderObservation(this.requiredBox(computer).screen);
  }

  async act(computer: ComputerRef, request: ComputerActionRequest, _context: AdapterContext) {
    const box = this.requiredBox(computer);
    const actions = boundedComputerActions(request.actions);
    for (const action of actions) applyPlaceholderAction(box, action);
    return {
      completed: actions.length,
      ...(request.observe === false ? {} : { observation: await this.observe(computer) }),
    };
  }

  async listFiles(
    computer: ComputerRef,
    directory: string,
    _context: AdapterContext,
  ): Promise<ComputerFileEntry[]> {
    const box = this.requiredBox(computer);
    const relative = normalizeWorkspacePath(directory);
    const target = await localWorkspaceTarget(box.home, relative, true);
    const entries = await readdir(target, { withFileTypes: true });
    const listed = await Promise.all(
      entries.map(async (entry) => {
        const child = await localWorkspaceTarget(
          box.home,
          relative ? `${relative}/${entry.name}` : entry.name,
          true,
        );
        const info = await stat(child);
        return {
          path: normalizeWorkspacePath(relative ? `${relative}/${entry.name}` : entry.name),
          kind: info.isDirectory() ? ("dir" as const) : ("file" as const),
          size: info.size,
          ...(info.isFile() && info.mode & 0o100 ? { executable: true } : {}),
        };
      }),
    );
    return listed;
  }

  async readFile(
    computer: ComputerRef,
    filePath: string,
    _context?: AdapterContext,
    options?: { maxBytes?: number },
  ) {
    const box = this.requiredBox(computer);
    const target = await localWorkspaceTarget(box.home, filePath, true);
    const info = await stat(target);
    if (options?.maxBytes !== undefined && info.size > options.maxBytes) {
      throw new Error(`computer file exceeds ${options.maxBytes} bytes`);
    }
    return new Uint8Array(await readFile(target));
  }

  async createFile(computer: ComputerRef, file: PortableFile): Promise<"created" | "exists"> {
    const box = this.requiredBox(computer);
    const target = await localWorkspaceTarget(box.home, file.path, false);
    let handle: ContainedHandle;
    try {
      handle = await openContainedWorkspaceFile(box.home, target, 0o600, true);
    } catch (error) {
      if (hasErrorCode(error, "EEXIST")) return "exists";
      throw error;
    }
    try {
      await handle.writeFile(file.content);
    } finally {
      await handle.close();
    }
    return "created";
  }

  /** Stage a complete note beside its original. The host holds the per-file
   * write queue across the version check and rename. Never truncate the source. */
  async replaceFile(computer: ComputerRef, file: PortableFile & { expectedSha256: string },
    context: AdapterContext): Promise<"replaced" | "conflict"> {
    const home = await realpath(this.requiredBox(computer).home);
    const relative = normalizeDesktopWorkspacePath(file.path);
    const target = path.resolve(home, relative);
    if (!isAllowedDesktopPath(target, [home]) || !/\.(md|txt)$/i.test(relative) ||
        file.content.byteLength > HOST_COMPUTER_MAX_FILE_BYTES) throw new Error("Invalid note");
    const parent = path.dirname(target);
    if (await realpath(parent) !== parent) throw new Error("Linked note folder");
    const directory = await open(parent, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    try {
      const root = await assertContainedDirectoryHandle(directory, parent, home);
      const child = (name: string) => childPathViaDirFd(directory.fd, name) ?? path.join(root, name);
      const name = path.basename(target);
      const original = child(name);
      const before = await lstat(original, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o111n) ||
          before.size > HOST_COMPUTER_MAX_FILE_BYTES) throw new Error("Expected a regular text note");
      const stage = child(".mico-" + randomUUID() + ".tmp");
      const temp = await open(stage, "wx", 0o600);
      let installed = false;
      try {
        await assertContainedFileHandle(temp, home, directory, root, path.basename(stage));
        await temp.writeFile(file.content);
        await temp.chmod(Number(before.mode & 0o777n));
        await temp.sync();
        const staged = await temp.stat({ bigint: true });
        const source = await open(original, constants.O_RDWR | O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
        try {
          const current = await source.stat({ bigint: true });
          if (current.ino !== before.ino || current.dev !== before.dev || current.size !== before.size)
            return "conflict";
          await assertContainedFileHandle(source, home, directory, root, name);
          const bytes = await source.readFile();
          if (createHash("sha256").update(bytes).digest("hex") !== file.expectedSha256) return "conflict";
          // Windows can refuse replacement while the destination is open.
          // Release it before rechecking both names and the held parent.
          if (process.platform === "win32") await source.close();
          if (await assertContainedDirectoryHandle(directory, parent, home) !== root) return "conflict";
          const ready = await lstat(stage, { bigint: true });
          const latest = await lstat(original, { bigint: true });
          if (ready.ino !== staged.ino || ready.dev !== staged.dev || ready.nlink !== 1n ||
              ready.size !== BigInt(file.content.byteLength) || ready.ctimeNs !== staged.ctimeNs ||
              latest.ino !== current.ino || latest.dev !== current.dev || latest.ctimeNs !== current.ctimeNs ||
              latest.nlink !== 1n) return "conflict";
          context.signal.throwIfAborted();
          await rename(stage, original);
          installed = true;
          return "replaced";
        } finally {
          if (source.fd !== -1) await source.close();
        }
      } finally {
        if (!installed) {
          const held = await temp.stat({ bigint: true }).catch(() => undefined);
          const named = await lstat(stage, { bigint: true }).catch(() => undefined);
          if (held && named && held.ino === named.ino && held.dev === named.dev)
            await unlink(stage).catch(() => undefined);
        }
        await temp.close();
      }
    } catch (error) {
      if (isMissingFileError(error)) return "conflict";
      throw error;
    } finally {
      await directory.close();
    }
  }

  async writeFile(computer: ComputerRef, file: PortableFile) {
    const box = this.requiredBox(computer);
    const target = await localWorkspaceTarget(box.home, file.path, false);
    const handle = await openContainedWorkspaceFile(
      box.home,
      target,
      file.executable ? 0o700 : 0o600,
    );
    try {
      await handle.truncate(0);
      await handle.writeFile(file.content);
      if (file.executable) await handle.chmod(0o700);
    } finally {
      await handle.close();
    }
  }

  /**
   * Assembles a large workspace file from ordered pieces. Pieces stay in a private
   * staging file named only by a digest, outside the workspace; the verified whole
   * file then goes through the same contained write as any other file.
   */
  async writeFileChunk(
    computer: ComputerRef,
    file: { path: string; offset: number; size: number; sha256: string; content: Uint8Array; executable?: boolean },
  ) {
    const box = this.requiredBox(computer);
    if (file.size > HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES)
      throw new Error(`computer file exceeds ${HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES} bytes`);
    const end = file.offset + file.content.byteLength;
    if (end > file.size) throw new Error("The file piece exceeds the declared size");
    const staging = path.resolve(this.opts.root ?? path.join(process.cwd(), "data"), "transfer-staging");
    await mkdir(staging, { recursive: true });
    if (file.offset === 0) await removeAbandonedTransferPieces(staging);
    const part = path.join(
      staging,
      `${createHash("sha256").update(JSON.stringify([box.home, file.path, file.size, file.sha256])).digest("hex")}.part`,
    );
    const handle = await open(part, file.offset === 0 ? "w" : "r+", 0o600);
    try {
      if (file.content.byteLength) await handle.write(file.content, 0, file.content.byteLength, file.offset);
    } finally {
      await handle.close();
    }
    if (end < file.size) return;
    const content = new Uint8Array(await readFile(part));
    await unlink(part).catch(() => undefined);
    if (content.byteLength !== file.size || createHash("sha256").update(content).digest("hex") !== file.sha256)
      throw new Error("The transferred file did not match its checksum");
    await this.writeFile(computer, { path: file.path, content, executable: file.executable });
  }

  async *exportWorkspace(computer: ComputerRef): AsyncIterable<PortableFile> {
    for await (const file of this.workspaceFiles(computer)) {
      if (this.opts.maxFileBytes !== undefined && file.size > this.opts.maxFileBytes)
        throw new Error(`computer file exceeds ${this.opts.maxFileBytes} bytes`);
      yield { path: file.path, content: await file.read(), executable: file.executable };
    }
  }

  /** The files a workspace copy carries, read only on demand so large ones can travel in pieces. */
  workspaceFiles(computer: ComputerRef): AsyncIterable<DesktopWorkspaceFile> {
    return walkDesktopWorkspace(this.requiredBox(computer).home, "");
  }

  async importWorkspace(
    computer: ComputerRef,
    files: AsyncIterable<PortableFile>,
    _context: AdapterContext,
  ) {
    for await (const file of files) await this.writeFile(computer, file);
  }

  async snapshot(computer: ComputerRef, _context: AdapterContext) {
    return { id: `desktop-snap-${computer.id}`, createdAt: new Date().toISOString() };
  }

  async stop(computer: ComputerRef, _context: AdapterContext): Promise<void> {
    const box = this.boxFor(computer);
    if (box) {
      box.running = false;
      this.cancelOwnedProcesses(box.home);
    }
  }

  async destroy(computer: ComputerRef, _context: AdapterContext): Promise<void> {
    const box = this.boxFor(computer);
    if (box) {
      this.cancelOwnedProcesses(box.home);
      this.boxes.delete(box.ref.id);
    }
    this.boxes.delete(computer.id);
    if (box && this.opts.root) {
      await writeFile(path.join(box.home, ".stopped"), new Date().toISOString(), "utf8").catch(
        () => undefined,
      );
    }
    if (box && !this.opts.root) {
      await rm(box.home, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private boxFor(computer: ComputerRef): DesktopBox | undefined {
    const existing = this.boxes.get(computer.id);
    if (existing) return existing;
    for (const box of this.boxes.values()) {
      if (box.ref.botId === computer.botId || box.home === computer.providerRef) return box;
    }
    if (!computer.providerRef) return undefined;
    const box: DesktopBox = {
      ref: computer,
      home: path.resolve(computer.providerRef),
      running: true,
      screen: "ready",
    };
    this.boxes.set(computer.id, box);
    return box;
  }

  private requiredBox(computer: ComputerRef): DesktopBox {
    const box = this.boxFor(computer);
    if (!box) throw new Error("computer not found");
    return box;
  }

  private allowedRoots(home: string) {
    const { hostRoots } = this.opts;
    return [home, ...((typeof hostRoots === "function" ? hostRoots() : hostRoots) ?? [])];
  }
}

async function localWorkspaceTarget(home: string, relative: string, mustExist: boolean) {
  const normalized = normalizeDesktopWorkspacePath(relative);
  const candidate = path.resolve(home, normalized);
  if (!isAllowedDesktopPath(candidate, [home]))
    throw new Error("Path escapes the computer workspace");
  const resolvedHome = await realpath(home);
  if (!mustExist) {
    // Walk/create parents from a held directory fd so a junction swap cannot
    // redirect mkdir outside the workspace between validation and creation.
    const segments = normalized.split(/[/\\]/u).filter(Boolean);
    let current = resolvedHome;
    let parentHandle: ContainedHandle = await open(
      current,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0),
    );
    const useWin32Relative = win32NtRelativeAvailable();
    try {
      for (const segment of segments.slice(0, -1)) {
        // Re-bind the held parent immediately before create so a junction swap cannot
        // redirect pathname mkdir outside the workspace.
        current = await assertContainedDirectoryHandle(parentHandle, current, resolvedHome);
        let created: { path: string; dev: number; ino: number } | undefined;
        try {
          if (useWin32Relative) {
            const createdPath = mkdirChildViaDirectoryFdWin32(parentHandle.fd, segment);
            if (createdPath) {
              const createdStat = await stat(createdPath).catch(() => undefined);
              if (createdStat?.isDirectory()) {
                created = { path: createdPath, dev: createdStat.dev, ino: createdStat.ino };
              }
            }
          } else {
            const viaDirFd = childPathViaDirFd(parentHandle.fd, segment);
            const next = viaDirFd ?? path.join(current, segment);
            await mkdir(next);
            const createdStat = await stat(next);
            created = { path: next, dev: createdStat.dev, ino: createdStat.ino };
          }
        } catch (error) {
          if (!hasErrorCode(error, "EEXIST")) throw error;
        }
        try {
          let nextHandle: ContainedHandle;
          let before: { dev: number; ino: number; isDirectory(): boolean };
          let resolved: string;
          if (useWin32Relative) {
            nextHandle = openChildDirectoryViaDirectoryFdWin32(parentHandle.fd, segment);
            before = await nextHandle.stat();
            if (!before.isDirectory()) {
              await nextHandle.close().catch(() => undefined);
              throw new Error("Path escapes the computer workspace");
            }
            resolved = await assertContainedDirectoryHandle(
              nextHandle,
              path.join(current, segment),
              resolvedHome,
              before,
            );
          } else {
            const viaDirFd = childPathViaDirFd(parentHandle.fd, segment);
            const next = viaDirFd ?? path.join(current, segment);
            resolved = await realpath(next);
            before = await stat(resolved);
            if (!isAllowedDesktopPath(resolved, [resolvedHome]) || !before.isDirectory()) {
              throw new Error("Path escapes the computer workspace");
            }
            nextHandle = await open(resolved, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
            try {
              // Re-resolve after open so a junction swap cannot leave us holding an
              // outside directory while still trusting the earlier inside pathname.
              resolved = await assertContainedDirectoryHandle(
                nextHandle,
                resolved,
                resolvedHome,
                before,
              );
            } catch (error) {
              await nextHandle.close().catch(() => undefined);
              throw error;
            }
          }
          current = resolved;
          await parentHandle.close().catch(() => undefined);
          parentHandle = nextHandle;
        } catch (error) {
          // Only remove the directory inode we created; a swapped pathname must not
          // rmdir a different empty directory.
          if (created) {
            const present = await stat(created.path).catch(() => undefined);
            if (present && present.dev === created.dev && present.ino === created.ino) {
              await rmdir(created.path).catch(() => undefined);
            }
          }
          throw error;
        }
      }
      return path.join(current, segments.at(-1) ?? "");
    } finally {
      await parentHandle.close().catch(() => undefined);
    }
  }
  const resolved = await realpath(candidate);
  if (!isAllowedDesktopPath(resolved, [resolvedHome]))
    throw new Error("Path escapes the computer workspace");
  return resolved;
}

async function openContainedWorkspaceFile(home: string, target: string, mode: number, exclusive = false) {
  const resolvedHome = await realpath(home);
  const parentPath = path.dirname(target);
  const name = path.basename(target);
  if (!name || name === "." || name === "..") {
    throw new Error("Path escapes the computer workspace");
  }

  const parentReal = await realpath(parentPath);
  if (!isAllowedDesktopPath(parentReal, [resolvedHome])) {
    throw new Error("Path escapes the computer workspace");
  }
  const parentBefore = await stat(parentReal);
  const parentHandle = await open(parentReal, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  const useWin32Relative = win32NtRelativeAvailable();

  let handle: ContainedHandle | undefined;
  let created = false;
  let openedPath = path.join(parentReal, name);
  try {
    // Bind the parent handle to a still-contained realpath. Otherwise a swap
    // after the first realpath can make inode checks agree on an outside dir
    // while pathname containment still sees the stale inside path.
    const containedParent = await assertContainedDirectoryHandle(
      parentHandle,
      parentReal,
      resolvedHome,
      parentBefore,
    );

    if (useWin32Relative) {
      // Open/create relative to the held parent HANDLE so a junction swap of the
      // parent pathname cannot redirect the write (true openat-style on Windows).
      try {
        if (!exclusive) handle = openExistingChildViaDirectoryFdWin32(parentHandle.fd, name);
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
      if (!handle) {
        handle = createExclusiveChildViaDirectoryFdWin32(parentHandle.fd, name);
        created = true;
        await handle.chmod(mode).catch(() => undefined);
      }
      try {
        openedPath = pathFromDirectoryFd(handle.fd);
      } catch {
        openedPath = path.join(containedParent, name);
      }
    } else {
      // Prefer directory-fd relative opens so a parent path swap cannot redirect creates.
      const viaDirFd = childPathViaDirFd(parentHandle.fd, name);
      openedPath = viaDirFd ?? path.join(containedParent, name);

      try {
        // Opening without O_TRUNC makes following a Windows reparse point non-destructive.
        if (!exclusive) handle = await open(openedPath, constants.O_WRONLY | O_NOFOLLOW);
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
      if (!handle) {
        handle = await open(
          openedPath,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW,
          mode,
        );
        created = true;
      }
    }

    const opened = await handle.stat({ bigint: true });
    // lstat the same child path we opened so a followed final symlink cannot match.
    const named = await lstat(openedPath, { bigint: true });
    if (
      !opened.isFile() ||
      !named.isFile() ||
      named.isSymbolicLink() ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      opened.nlink !== 1n ||
      named.nlink !== 1n
    ) {
      throw new Error("Path escapes the computer workspace");
    }
    await assertContainedFileHandle(handle, resolvedHome, parentHandle, containedParent, name);
    return handle;
  } catch (error) {
    if (created && handle) {
      const createdStat = await handle.stat({ bigint: true }).catch(() => undefined);
      let cleanupPath = openedPath;
      if (useWin32Relative) {
        try {
          cleanupPath = pathFromDirectoryFd(handle.fd);
        } catch {
          // Keep openedPath when GetFinalPathName is unavailable.
        }
      }
      await handle.close().catch(() => undefined);
      handle = undefined;
      // Only unlink if the path still names the inode we created.
      if (createdStat) {
        const present = await lstat(cleanupPath, { bigint: true }).catch(() => undefined);
        if (present && present.dev === createdStat.dev && present.ino === createdStat.ino) {
          await unlink(cleanupPath).catch(() => undefined);
        }
      }
    } else {
      await handle?.close().catch(() => undefined);
    }
    throw error;
  } finally {
    await parentHandle.close().catch(() => undefined);
  }
}

async function assertContainedDirectoryHandle(
  handle: ContainedHandle,
  pathToRecheck: string,
  resolvedHome: string,
  expected?: { dev: number; ino: number },
) {
  const after = await handle.stat();
  if (
    !after.isDirectory() ||
    (expected && (after.dev !== expected.dev || after.ino !== expected.ino))
  ) {
    throw new Error("Path escapes the computer workspace");
  }
  // Prefer fd-bound realpath so containment cannot diverge from the open handle.
  const resolved = await realpathFromFd(handle.fd);
  if (resolved) {
    const named = await lstat(resolved).catch(() => undefined);
    if (named?.isSymbolicLink() || !isAllowedDesktopPath(resolved, [resolvedHome])) {
      throw new Error("Path escapes the computer workspace");
    }
    const fully = await realpath(resolved);
    if (!isAllowedDesktopPath(fully, [resolvedHome])) {
      throw new Error("Path escapes the computer workspace");
    }
    return fully;
  }
  // Pathname platforms: re-open the realpath immediately and require the same inode.
  const byPath = await realpath(pathToRecheck);
  if (!isAllowedDesktopPath(byPath, [resolvedHome])) {
    throw new Error("Path escapes the computer workspace");
  }
  const verify = await open(byPath, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try {
    const verified = await verify.stat();
    if (!verified.isDirectory() || verified.dev !== after.dev || verified.ino !== after.ino) {
      throw new Error("Path escapes the computer workspace");
    }
  } finally {
    await verify.close().catch(() => undefined);
  }
  return byPath;
}

async function assertContainedFileHandle(
  handle: ContainedHandle,
  resolvedHome: string,
  parentHandle: ContainedHandle,
  parentPath: string,
  childName: string,
) {
  const opened = await handle.stat({ bigint: true });
  if (!opened.isFile() || opened.nlink !== 1n) {
    throw new Error("Path escapes the computer workspace");
  }
  const resolved = await realpathFromFd(handle.fd);
  if (resolved) {
    const named = await lstat(resolved, { bigint: true });
    if (
      named.isSymbolicLink() ||
      !named.isFile() ||
      named.dev !== opened.dev ||
      named.ino !== opened.ino ||
      named.nlink !== 1n ||
      !isAllowedDesktopPath(resolved, [resolvedHome])
    ) {
      throw new Error("Path escapes the computer workspace");
    }
    const fully = await realpath(resolved);
    if (!isAllowedDesktopPath(fully, [resolvedHome])) {
      throw new Error("Path escapes the computer workspace");
    }
    return;
  }
  // Pathname platforms: the parent path must still name the held parent inode,
  // and re-opening the child through that path must yield the same file. A
  // junction swap for open + restore before the parent check would otherwise
  // leave an outside handle while the parent path looks inside again.
  const parentOpened = await parentHandle.stat();
  const parentNow = await stat(parentPath);
  if (
    !parentNow.isDirectory() ||
    parentNow.dev !== parentOpened.dev ||
    parentNow.ino !== parentOpened.ino
  ) {
    throw new Error("Path escapes the computer workspace");
  }
  const parentReal = await realpath(parentPath);
  if (!isAllowedDesktopPath(parentReal, [resolvedHome])) {
    throw new Error("Path escapes the computer workspace");
  }
  const verifyPath = path.join(parentReal, childName);
  const verify = await open(verifyPath, constants.O_RDONLY | O_NOFOLLOW);
  try {
    const verified = await verify.stat({ bigint: true });
    const named = await lstat(verifyPath, { bigint: true });
    // Re-stat the write handle last so a hardlink planted during verify cannot
    // make an outside inode appear to live under the restored parent.
    const again = await handle.stat({ bigint: true });
    if (
      !verified.isFile() ||
      !named.isFile() ||
      named.isSymbolicLink() ||
      verified.dev !== opened.dev ||
      verified.ino !== opened.ino ||
      named.dev !== opened.dev ||
      named.ino !== opened.ino ||
      verified.nlink !== 1n ||
      named.nlink !== 1n ||
      again.dev !== opened.dev ||
      again.ino !== opened.ino ||
      again.nlink !== 1n
    ) {
      throw new Error("Path escapes the computer workspace");
    }
  } finally {
    await verify.close().catch(() => undefined);
  }
}

function childPathViaDirFd(fd: number, name: string) {
  if (process.platform === "linux") return `/proc/self/fd/${fd}/${name}`;
  return undefined;
}

async function realpathFromFd(fd: number) {
  if (process.platform === "linux") return realpath(`/proc/self/fd/${fd}`);
  if (process.platform === "win32") {
    try {
      return pathFromDirectoryFd(fd);
    } catch {
      // Hosts that only pretend to be win32 (unit tests) lack the Win32 APIs.
      return undefined;
    }
  }
  return undefined;
}

function hasErrorCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

/** Pieces of a transfer that stopped part-way are removed after this long. */
const ABANDONED_TRANSFER_MS = 30 * 60_000;

async function removeAbandonedTransferPieces(staging: string) {
  const now = Date.now();
  for (const name of await readdir(staging).catch(() => [] as string[])) {
    if (!name.endsWith(".part")) continue;
    const file = path.join(staging, name);
    const info = await stat(file).catch(() => undefined);
    if (info && now - info.mtimeMs > ABANDONED_TRANSFER_MS) await unlink(file).catch(() => undefined);
  }
}

export interface DesktopWorkspaceFile {
  path: string;
  /** Size when listed; read() returns the content as it is when read. */
  size: number;
  executable: boolean;
  read(): Promise<Uint8Array>;
}

async function* walkDesktopWorkspace(
  home: string,
  directory: string,
): AsyncIterable<DesktopWorkspaceFile> {
  let target: string;
  try {
    target = await localWorkspaceTarget(home, directory, true);
  } catch (error) {
    // A Mico folder another PC made, or one removed here, has nothing to copy: say so
    // instead of the generic missing-file error, so the caller keeps its saved copy.
    if (!directory && isMissingFileError(error)) throw new Error(PC_WORKSPACE_MISSING);
    throw error;
  }
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const relative = normalizeWorkspacePath(directory ? `${directory}/${entry.name}` : entry.name);
    // Repository internals, dependency trees, secrets and archives stay on this PC.
    if (isWorkspaceTransferExcluded(relative)) continue;
    const child = await localWorkspaceTarget(home, relative, true).catch(() => null);
    if (!child) continue;
    // A file removed while the copy walks the folder is simply not part of it.
    const info = await stat(child).catch((error: unknown) => {
      if (isMissingFileError(error)) return null;
      throw error;
    });
    if (!info) continue;
    if (info.isDirectory()) yield* walkDesktopWorkspace(home, relative);
    else if (info.isFile()) {
      yield {
        path: relative,
        size: info.size,
        executable: Boolean(info.mode & 0o100),
        read: async () => new Uint8Array(await readFile(child)),
      };
    }
  }
}

function resolveExecuteCwd(requestCwd: string | undefined, home: string) {
  if (!requestCwd || requestCwd === "/home/rakazo" || requestCwd === "/home/user") return home;
  return path.resolve(home, requestCwd);
}

/** Batch files require cmd.exe and cannot be executed directly. */
const WINDOWS_SHELL_SCRIPT = /\.(?:bat|cmd)$/i;

/**
 * Argv for `spawn` with `shell: false`. Punctuation in paths and arguments is literal.
 */
function directCommandArgv(argv: readonly string[]): string[] | undefined {
  if (!Array.isArray(argv) || argv.length === 0) return undefined;
  if (argv.some((arg) => typeof arg !== "string" || arg.includes("\0"))) return undefined;
  const command = argv[0];
  if (!command || WINDOWS_SHELL_SCRIPT.test(command)) return undefined;
  return [...argv];
}

/** Prepares the owner's sandbox (when on) before the command starts; refusals never run it. */
async function* sandboxedLocalCommand(
  prepare: () => ReturnType<typeof prepareSandboxedCommand>,
  run: (launch: SandboxLaunch | undefined) => AsyncIterable<ProcessEvent>,
): AsyncIterable<ProcessEvent> {
  let prepared: Awaited<ReturnType<typeof prepareSandboxedCommand>>;
  try {
    prepared = await prepare();
  } catch {
    yield { type: "stderr", data: "The command sandbox could not be prepared; the command did not run.\n" };
    yield { type: "exit", code: 1 };
    return;
  }
  if (prepared && "refused" in prepared) {
    yield { type: "stderr", data: `${prepared.refused}\n` };
    yield { type: "exit", code: 1 };
    return;
  }
  if (prepared?.launch.notice) yield { type: "stderr", data: `${prepared.launch.notice}\n` };
  yield* run(prepared?.launch);
}

async function* streamLocalCommand(
  argv: string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  request: CommandRequest,
  own: (tree: NativeProcessTree) => void,
  sweep: () => void,
  launch?: SandboxLaunch,
): AsyncIterable<ProcessEvent> {
  if (signal.aborted) {
    yield { type: "stderr", data: "command aborted\n" };
    yield { type: "exit", code: 130 };
    return;
  }
  const direct = directCommandArgv(argv);
  if (!direct) {
    yield { type: "stderr", data: "command rejected\n" };
    yield { type: "exit", code: 1 };
    return;
  }
  const environment = hostCommandEnvironment(request);
  let owned: ReturnType<typeof spawnOwnedCommand>;
  try {
    owned = launch
      ? spawnOwnedCommand(launch.argv, cwd, overlaySandboxEnvironment(environment, launch.env), { lowIntegrity: launch.lowIntegrity })
      : spawnOwnedCommand(direct, cwd, environment);
  } catch (error) {
    if (!launch?.lowIntegrity) throw error;
    yield { type: "stderr", data: "The command sandbox could not restrict this command; it did not run.\n" };
    yield { type: "exit", code: 1 };
    return;
  }
  const { child, tree } = owned;
  own(tree);
  const queue: ProcessEvent[] = [];
  let ended = false;
  let settled = false;
  let outputError: Error | undefined;
  let wake: (() => void) | undefined;
  const push = (event: ProcessEvent) => {
    queue.push(event);
    const notify = wake;
    wake = undefined;
    notify?.();
  };
  const finish = (code: number, stderrLine?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    if (stderrLine) push({ type: "stderr", data: appendLine("", stderrLine) });
    push({ type: "exit", code });
    ended = true;
    const notify = wake;
    wake = undefined;
    notify?.();
  };
  const terminate = (message: string, code: number) => {
    tree.kill();
    child.stdout?.destroy();
    child.stderr?.destroy();
    finish(code, message);
  };
  const abort = () => terminate("command aborted", 130);
  const progress = request.searchProgress
    ? new SearchProgressClock(Math.min(timeoutMs, 45_000), request.searchProgress.maxMs, request.searchProgress.roots)
    : undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const armDeadline = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => terminate(progress
      ? "Search stopped at its idle or maximum budget. Narrow the project path or pattern before continuing; partial results do not prove absence."
      : `command timed out after ${timeoutMs} ms`, 124), Math.max(0, progress ? progress.deadline - Date.now() : timeoutMs));
    timeout.unref?.();
  };
  armDeadline();
  signal.addEventListener("abort", abort, { once: true });
  child.stdout?.on("data", (chunk: Buffer) => {
    if (settled) return;
    if (progress?.output(chunk)) armDeadline();
    push({ type: "stdout", data: chunk.toString("utf8") });
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    if (settled) return;
    push({ type: "stderr", data: chunk.toString("utf8") });
  });
  child.on("error", (error) => {
    if (settled) return;
    if (error instanceof NativeCommandStartupError) {
      finish(1, error.message);
      return;
    }
    if (error instanceof NativeCommandOutputError) {
      outputError = error;
      tree.kill();
      child.stdout.destroy();
      child.stderr.destroy();
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      settled = true;
      ended = true;
      const notify = wake;
      wake = undefined;
      notify?.();
      return;
    }
    if (argv[0] === "echo") {
      push({ type: "stdout", data: `${argv.slice(1).join(" ")}\n` });
      finish(0);
    } else {
      push({ type: "stderr", data: error.message });
      finish(1);
    }
  });
  child.on("close", (code, signal) => {
    finish(code ?? 1, code === null ? `command closed without an exit code (${signal ?? "unknown"})` : undefined);
  });
  if (signal.aborted) abort();
  try {
    while (!ended || queue.length > 0 || outputError) {
      if (outputError) throw outputError;
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const event = queue.shift();
      if (event) yield event;
    }
  } finally {
    if (!settled) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      tree.kill();
      settled = true;
      ended = true;
    }
    sweep();
  }
}

function appendLine(existing: string, message: string) {
  return `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${message}\n`;
}
