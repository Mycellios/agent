import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import type { AdapterContext, AgentRuntime, ComputerRef } from "@mycellios/adapter-kit";
import type { NativeScreenRequest, NativeScreenResult } from "@mycellios/contracts";
import { DESKTOP_WORKSPACE_REPORT_LIMIT } from "../../../../contracts/desktop-executor.js";
import { forbiddenCloudApp } from "./cloud-app-policy.js";
import type { AppControlRequest, AppControlResult } from "./app-control.js";
import { AppControlRunner } from "./app-control-runner.js";
import { DesktopAgentHost } from "./desktop-agent-host.js";
import { safeNativeCommandError } from "./native-command-journal.js";
import { DesktopSandboxProvider } from "./desktop-sandbox.js";
import { normalizeDesktopWorkspacePath } from "./desktop-sandbox-paths.js";
import {
  type CommandSandboxSettings,
  commandSandboxFeatureEnabled,
  commandSandboxNetworkControl,
  DEFAULT_COMMAND_SANDBOX_SETTINGS,
  parseCommandSandboxSettings,
} from "./command-sandbox.js";
import { lowIntegrityLabels } from "./desktop-command-sandbox.js";
import type { DesktopWorkspaceFile } from "./desktop-sandbox.js";
import { MicoFolders } from "./mico-folders.js";
import { startHostComputerListener, type HostComputerListenerEvent } from "./host-computer-listener.js";
import {
  HostComputerObserver,
  NATIVE_OBSERVER_ID,
  NATIVE_OBSERVER_OFFSET,
  NATIVE_OBSERVER_ROUTE,
  canObserveNativeOperation,
  nativeObserverId,
} from "./host-computer-observer.js";
import type { PasswordManagerHost } from "./password-manager-host.js";
import type { T3CodeHandler } from "./t3-code.js";
import type { HostComputerExportFrame, HostComputerRequest } from "./host-computer-protocol.js";
import {
  HOST_COMPUTER_MAX_BYTES,
  HOST_COMPUTER_MAX_FILE_BYTES,
  HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES,
  HOST_GROUP_FOLDER_MAX,
  hostComputerDeadlineMs,
  hostComputerRequest,
  hostGroupFolderId,
} from "./host-computer-protocol.js";
import {
  PC_WORKSPACE_MISSING,
  workspaceTransferDigest,
  workspaceTransferPieces,
} from "./workspace-transfer.js";

/** A shared group folder refusal the Mico should read as is. */
class SharedFolderError extends Error {}
/** A file that holds a password manager value this Mico was allowed: it is never read back. */
const PASSWORD_FILE_REFUSAL =
  "This file contains a password the owner allowed for your commands, so it cannot be read back. Remove the password from the file.";
const MAX_NATIVE_OBSERVERS = 24;

export { appControlBinary } from "./app-control-runner.js";

const isFileWrite = (method: string | undefined) =>
  method === "createFile" || method === "replaceFile" || method === "writeFile" || method === "writeFileChunk";
const canChangeDesktop = (method: string | undefined) =>
  method === "agentRun" || method === "execute" || method === "appControl";

/**
 * Workspace export for a caller that reassembles pieces: a file larger than one frame
 * travels as ordered, checksummed pieces, and one beyond the transfer limit is left out
 * instead of failing the whole copy.
 */
export async function* exportWorkspaceFrames(
  files: AsyncIterable<DesktopWorkspaceFile>,
  /** Files whose content must stay on this PC, such as one holding an allowed password. */
  withheld: (content: Uint8Array) => boolean = () => false,
): AsyncIterable<HostComputerExportFrame> {
  for await (const file of files) {
    if (file.size > HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES) {
      yield { skipped: { size: file.size } };
      continue;
    }
    const content = await file.read();
    if (withheld(content)) {
      yield { skipped: { size: content.byteLength } };
      continue;
    }
    const executable = file.executable ? { executable: true } : {};
    if (content.byteLength > HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES) {
      yield { skipped: { size: content.byteLength } };
      continue;
    }
    if (content.byteLength <= HOST_COMPUTER_MAX_FILE_BYTES) {
      yield { path: file.path, content: Buffer.from(content).toString("base64"), ...executable };
      continue;
    }
    const sha256 = workspaceTransferDigest(content);
    for (const piece of workspaceTransferPieces(content))
      yield {
        path: file.path,
        offset: piece.offset,
        size: content.byteLength,
        sha256,
        content: Buffer.from(piece.content).toString("base64"),
        ...executable,
      };
  }
}

/** Exclusive use of this PC's applications by one cloud session, ended by its signal. */
export interface CloudAppLease {
  signal: AbortSignal;
  run(request: AppControlRequest): Promise<AppControlResult>;
  restore(windowId: string): Promise<AppControlResult>;
  release(): void;
}

/** No renderer receives the credential. Docker reaches this listener through its host gateway. */
export async function startHostComputerServer(options: {
  root: string;
  token: string;
  port?: number;
  hostname?: string;
  onListenerRecovery?: (event: HostComputerListenerEvent, error?: unknown) => void;
  agentRuntime?: AgentRuntime;
  /** Pinned accessibility runner; offered only while the owner's separate consent is on. */
  appControl?: { binary: string; sha256: string; stateDir: string };
  /** Visible parent of new Mico folders, chosen by native main; absent keeps homes private. */
  micoFolders?: string;
  /** The owner's stored command sandbox choice; honored only behind MYCELLIOS_COMMAND_SANDBOX. */
  commandSandbox?: CommandSandboxSettings;
  /**
   * Password manager tools with Desktop's native prompt; offered behind the same flag, only
   * while the owner's separate opt-in is on and a password manager CLI is installed.
   */
  passwordManager?: PasswordManagerHost;
  /**
   * The owner's T3 Code (specs/agent-t3-code-threads/spec.md): the CLI itself, or a bridge to
   * it. Offered only while the owner's opt-in on this PC is on.
   */
  t3Code?: T3CodeHandler;
  renderAnimation?: (request: Extract<HostComputerRequest, { method: "renderAnimation" }>["request"], signal: AbortSignal) => Promise<unknown>;
  nativeScreen?: {
    handle(botId: string, request: NativeScreenRequest, signal: AbortSignal, busy: () => boolean): Promise<NativeScreenResult>;
    controlling(): boolean;
    stop(): void;
  };
}) {
  if (!/^[a-f0-9]{64}$/.test(options.token)) throw new Error("Invalid local computer credential");
  let enabled = false;
  let cloudLease: AbortController | undefined;
  let appControlAllowed = false;
  const commandSandboxAvailable = commandSandboxFeatureEnabled();
  let commandSandbox = parseCommandSandboxSettings(options.commandSandbox ?? DEFAULT_COMMAND_SANDBOX_SETTINGS);
  /** Read at each command: a change applies to the next command, never to a running one. */
  const activeCommandSandbox = () => (commandSandboxAvailable && commandSandbox.enabled ? commandSandbox : undefined);
  const appControl = options.appControl ? new AppControlRunner(options.appControl) : undefined;
  const passwords = commandSandboxAvailable ? options.passwordManager : undefined;
  let passwordManagerAllowed = false;
  /** The owner's own Mico turn on this PC: never a task worktree or a group thread. */
  const passwordManagerOffered = (input: Pick<HostComputerRequest, "projectSessionId" | "groupId">) =>
    Boolean(passwords) && passwordManagerAllowed && !input.projectSessionId && !input.groupId &&
    passwords!.managers().length > 0;
  let t3CodeAllowed = false;
  // Bind a reviewed card to one installation, including across reconnections.
  const animationHostId = createHash("sha256").update("animation-v1:" + options.token).digest("hex");
  const t3CodeOffered = () => Boolean(options.t3Code) && t3CodeAllowed;
  let updating = false;
  const agentHost = options.agentRuntime ? new DesktopAgentHost(options.agentRuntime) : undefined;
  // Only the native folder picker can grant projects; this map has no HTTP write method.
  const projects = new Map<string, string>();
  const taskProjects = new Map<string, { botId: string; key: string; active: boolean; allowPrimaryRun?: (runId: string) => Promise<boolean> }>();
  const projectGuards = new Map<
    string,
    {
      defaultFiles: boolean;
      environment?: Record<string, string>;
      commandScheduler?: string;
      validate(): Promise<void>;
    }
  >();
  const projectLocks = new Set<string>();
  // Group shared folders (specs/group-shared-folders/spec.md): group id -> folder id -> path.
  // Only the native folder picker adds to it; a run reaches a grant only when the server
  // names both its group and the folder id, so a dangling or removed folder is unreachable.
  const groupFolders = new Map<string, Map<string, string>>();
  // Serialize all file RPCs that write the same target, including ordinary writes
  // racing a conditional replacement in a Mico's private workspace.
  const sharedWrites = new Map<string, Promise<unknown>>();
  function sharedWrite<T>(key: string, write: () => Promise<T>): Promise<T> {
    const previous = sharedWrites.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(write);
    const settled = next.catch(() => undefined);
    sharedWrites.set(key, settled);
    void settled.then(() => {
      if (sharedWrites.get(key) === settled) sharedWrites.delete(key);
    });
    return next;
  }
  /**
   * One key per file on disk: the real parent folder plus the name, folded where the file
   * system ignores case (Windows, and macOS by default), so Index.html and index.html share it.
   */
  async function sharedFileKey(root: string, relative: string) {
    const file = path.resolve(root, normalizeDesktopWorkspacePath(relative));
    const parent = await realpath(path.dirname(file)).catch(() => path.dirname(file));
    const name = path.basename(file);
    const folded = process.platform === "win32" || process.platform === "darwin";
    return JSON.stringify([folded ? parent.toLowerCase() : parent, folded ? name.toLowerCase() : name]);
  }
  /** The server-named folders of this request that this PC granted to its group, with their labels. */
  function groupGrants(input: Pick<HostComputerRequest, "groupId" | "groupFolders" | "projectSessionId">) {
    if (!input.groupId || input.projectSessionId || !input.groupFolders?.length) return [];
    const granted = groupFolders.get(input.groupId);
    if (!granted) return [];
    const seen = new Set<string>();
    return input.groupFolders.flatMap(({ folderId, label }) => {
      const folder = granted.get(folderId);
      if (!folder || seen.has(folderId) || seen.has(`label:${label}`)) return [];
      seen.add(folderId).add(`label:${label}`);
      return [{ folderId, label, path: folder }];
    });
  }
  /** The granted folder of this request that contains an absolute path, if any. */
  function groupGrantContaining(input: Parameters<typeof groupGrants>[0], target: string) {
    return groupGrants(input).find((grant) => {
      const relative = path.relative(grant.path, path.resolve(target));
      return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
  }
  const active = new Map<
    AbortController,
    { botId: string; runId?: string; method: string } | undefined
  >();
  const updateNotices = new Map<AbortController, () => void>();
  const providers = new Map<string, DesktopSandboxProvider>();
  const folders = new MicoFolders({
    hiddenRoot: path.join(options.root, "desktop-computers"),
    visibleRoot: options.micoFolders,
    stateFile: path.join(options.root, "mico-folders.json"),
  });
  /** This Mico's folder when it exists on disk; never creates or chooses one. */
  function existingMicoFolder(botId: string) {
    if (!botId || botId.length > 256) return undefined;
    const folder = folders.existing(createHash("sha256").update(botId).digest("hex"));
    try {
      return folder && statSync(folder).isDirectory() ? folder : undefined;
    } catch {
      return undefined;
    }
  }
  // Isolated project conversations never share the screen with other work.
  const appControlOffered = (projectSessionId: string | undefined) =>
    Boolean(appControl) && appControlAllowed && !projectSessionId;
  function providerFor(botId: string) {
    let provider = providers.get(botId);
    if (!provider) {
      provider = new DesktopSandboxProvider({
        root: options.root,
        // ref() has already chosen this home; provision never picks another one.
        home: (key) => folders.resolve(key, undefined, true),
        hostRoots: () => [projects.get(botId) ?? homedir()],
        maxFileBytes: HOST_COMPUTER_MAX_FILE_BYTES,
        commandSandbox: activeCommandSandbox,
      });
      providers.set(botId, provider);
    }
    return provider;
  }
  const secret = Buffer.from(`Bearer ${options.token}`);
  const observations = new Map<string, HostComputerObserver>();
  const server = createServer(async (request, response) => {
    const credential = Buffer.from(request.headers.authorization ?? "");
    // Reject browser-origin requests even when they somehow obtain a credential; no CORS.
    if (
      request.headers.origin ||
      credential.length !== secret.length ||
      !timingSafeEqual(credential, secret)
    ) {
      response.writeHead(401).end();
      return;
    }
    if (updating) {
      response.writeHead(503, { "x-mycellios-desktop-error": "desktop_updating" }).end();
      return;
    }
    const fromLoopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "");
    const idHeader = request.headers[NATIVE_OBSERVER_ID];
    const observerId = fromLoopback && nativeObserverId(idHeader) ? idHeader : undefined;
    if (request.method === "GET" && request.url === NATIVE_OBSERVER_ROUTE) {
      const offsetHeader = request.headers[NATIVE_OBSERVER_OFFSET];
      const offset = typeof offsetHeader === "string" && /^\d{1,16}$/.test(offsetHeader) ? Number(offsetHeader) : NaN;
      const observation = observerId ? observations.get(observerId) : undefined;
      if (!observation || !Number.isSafeInteger(offset)) {
        response.writeHead(404).end();
        return;
      }
      const outcome = observation.attach(response, offset);
      if (outcome !== "attached") response.writeHead(outcome === "busy" ? 409 : 410).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/computer") {
      response.writeHead(404).end();
      return;
    }
    // Keep four bounded slots for cancellation and shutdown when commands fill execution capacity.
    if (active.size >= 20) {
      response.writeHead(429).end();
      return;
    }
    const controller = new AbortController();
    active.set(controller, undefined);
    let observation: HostComputerObserver | undefined;
    const destroyResponse = () => {
      if (observation) observation.close();
      else response.destroy();
    };
    controller.signal.addEventListener("abort", destroyResponse, { once: true });
    updateNotices.set(controller, () => {
      // End a complete native frame before aborting work. Destroying the socket
      // here would hide the planned interruption from the embedded worker.
      controller.signal.removeEventListener("abort", destroyResponse);
      if (observation) {
        observation.finish(JSON.stringify({error:"The PC is updating; pending work will resume after reconnecting.",code:"desktop_updating",dispatched:true}) + "\n");
      } else if (!response.destroyed && !response.writableEnded) {
        const dispatched = response.headersSent;
        if (!dispatched) response.writeHead(503, {"x-mycellios-desktop-error":"desktop_updating"});
        response.end(dispatched ? JSON.stringify({error:"The PC is updating; pending work will resume after reconnecting.",code:"desktop_updating",dispatched:true}) + "\n" : undefined);
      }
      controller.abort();
    });
    const abort = () => controller.abort();
    response.once("close", abort);
    let heartbeat: NodeJS.Timeout | undefined;
    let timer = setTimeout(abort, 30_000);
    timer.unref();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > HOST_COMPUTER_MAX_BYTES) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      if (controller.signal.aborted || response.writableEnded) return;
      const parsed = hostComputerRequest.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!parsed.success) {
        response.writeHead(400).end();
        return;
      }
      const liveResult = parsed.data.method === "agentMessage" && agentHost?.hasSession(parsed.data.sessionId, parsed.data.botId, parsed.data.runId, parsed.data.projectSessionId);
      if ((!enabled && !liveResult) || controller.signal.aborted) {
        response.writeHead(403).end();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(abort, hostComputerDeadlineMs(parsed.data));
      timer.unref();
      const lifecycle =
        parsed.data.method === "cancelRunWork" ||
        parsed.data.method === "stop" ||
        parsed.data.method === "destroy";
      if (!lifecycle && active.size > 16) {
        response.writeHead(429).end();
        return;
      }
      active.set(controller, {
        botId: parsed.data.botId,
        runId: parsed.data.runId,
        method: parsed.data.method,
      });
      if (observerId && canObserveNativeOperation(parsed.data)) {
        // Only the first POST owns the dispatch. A reconnect can only read this
        // dispatch, and may never turn a missing observer into a new operation.
        if (observations.has(observerId)) {
          response.writeHead(409).end();
          return;
        }
        if (observations.size >= MAX_NATIVE_OBSERVERS) {
          for (const previous of observations.values()) {
            if (!previous.retirable) continue;
            previous.close();
            break;
          }
        }
        if (observations.size < MAX_NATIVE_OBSERVERS) {
          observation = new HostComputerObserver(abort, () => observations.delete(observerId));
          observations.set(observerId, observation);
          response.removeListener("close", abort);
          observation.attach(response, 0);
        }
      }
      if (!observation) {
        response.writeHead(200, {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store",
        });
        response.flushHeaders();
      }
      // Quiet commands must keep HTTP clients and intermediaries from timing out between frames.
      heartbeat = setInterval(() => {
        if (controller.signal.aborted) return;
        const frame = `${JSON.stringify({ heartbeat: true })}\n`;
        if (observation) observation.write(frame);
        else if (!response.destroyed) response.write(frame);
      }, 30_000);
      heartbeat.unref();
      const context: AdapterContext = {
        operationId: "desktop-host",
        traceId: "desktop-host",
        spaceId: "local",
        userId: "local",
        runId: parsed.data.runId,
        signal: controller.signal,
      };
      for await (const value of dispatch(parsed.data, context)) {
        if (controller.signal.aborted) break;
        const frame = `${JSON.stringify({ value })}\n`;
        if (observation) {
          observation.write(frame);
          const drained = observation.drained();
          if (drained) await drained;
        } else if (!response.write(frame))
          await once(response, "drain", { signal: controller.signal });
      }
      if (!controller.signal.aborted) {
        const terminal = `${JSON.stringify({ done: true })}\n`;
        if (observation) observation.finish(terminal);
        else response.end(terminal);
      }
    } catch (error) {
      let message = "Local computer operation failed";
      if (
        error instanceof Error &&
        (error.message === "Path escapes the computer workspace" ||
          error.message === PC_WORKSPACE_MISSING ||
          /^computer file exceeds \d+ bytes$/.test(error.message) ||
          error.message === "Link this agent's project on this computer before continuing." ||
          error.message === "Project link in progress" ||
          safeNativeCommandError(error) ||
          error.message === "Project binding changed" ||
          error.message === "Link this task on this computer before continuing." ||
          error.message.startsWith("This Mico has an isolated task running") ||
          error.message === PASSWORD_FILE_REFUSAL ||
          error instanceof SharedFolderError)
      ) {
        message = error.message;
      } else if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        message = "computer file not found";
      }
      const missingSession = error instanceof Error && error.message === "Desktop agent session changed";
      const terminal = `${JSON.stringify({ error: message, ...(missingSession ? { code: "desktop_session_missing" } : {}) })}\n`;
      if (observation && !controller.signal.aborted) observation.finish(terminal);
      else if (!response.destroyed && !response.writableEnded) {
        if (!response.headersSent) response.writeHead(400);
        response.end(terminal);
      }
    } finally {
      clearTimeout(timer);
      clearInterval(heartbeat);
      active.delete(controller);
      updateNotices.delete(controller);
      response.removeListener("close", abort);
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 32;
  const listener = await startHostComputerListener(
    server, options.port ?? 0, options.hostname ?? "0.0.0.0", options.onListenerRecovery,
  );

  // Reconstruct only our own workspace path. Never trust a caller's providerRef or filesystem root.
  // An existing home stays where it is; only a new Mico home may get a visible folder.
  function ref(botId: string, home: { name?: string; create?: boolean } = {}): ComputerRef {
    const key = createHash("sha256").update(botId).digest("hex");
    return {
      id: `desktop-${key}`,
      botId: key,
      kind: "desktop",
      providerRef: folders.resolve(key, home.name, !home.create),
    };
  }
  async function* dispatch(
    input: HostComputerRequest,
    context: AdapterContext,
  ): AsyncIterable<unknown> {
    if (input.method === "nativeScreen") {
      const screen = options.nativeScreen;
      if (cloudLease || !screen || input.runId || input.projectSessionId || input.groupId) {
        yield { state: "unsupported" };
      } else {
        yield await screen.handle(input.botId, input.screen, context.signal, () =>
          Boolean(cloudLease) || [...active.values()].some(work => canChangeDesktop(work?.method)) ||
          [...providers.values()].some(provider => provider.hasActiveCommands()));
      }
      return;
    }
    if ((cloudLease || options.nativeScreen?.controlling()) && canChangeDesktop(input.method)) {
      throw new Error("Release remote control before running work on this PC.");
    }
    if (input.method === "passwordManager") options.nativeScreen?.stop();
    if (input.method === "agentRun" || input.method === "agentMessage") {
      const liveResult = input.method === "agentMessage" && agentHost?.hasSession(input.sessionId, input.botId, input.runId, input.projectSessionId);
      if (!agentHost || context.signal.aborted || (!enabled && !liveResult)) throw Error("Desktop agent executor unavailable");
      if (input.method === "agentMessage") {
        await agentHost.message(input.sessionId, input.message, input.botId, input.runId, input.projectSessionId);
        yield { accepted: true }; return;
      }
      const resolveProject = async () => {
          const sessionId = input.projectSessionId;
          const task = sessionId ? taskProjects.get(sessionId) : undefined;
          if (sessionId && (!task?.active || task.botId !== input.botId))
            throw new Error("Link this task on this computer before continuing.");
          const key = task?.key ?? input.botId;
          const folder = projects.get(key);
          const guard = projectGuards.get(key);
          if (projectLocks.has(key)) throw new Error("Project link in progress");
          if (!folder && !sessionId) return undefined;
          await guard?.validate();
          const current = folder && await realpath(folder);
          if (!enabled || context.signal.aborted || projectLocks.has(key) ||
              projects.get(key) !== folder || projectGuards.get(key) !== guard ||
              (sessionId && (!task?.active || taskProjects.get(sessionId) !== task)) ||
              !current || current !== folder)
            throw new Error("The selected project changed. Open it again.");
          return current;
        };
      yield* agentHost.run(input.sessionId, input.request, input.botId, input.runId, {
        ...context,
        pairedAntseedOwner: input.pairedAntseedOwner,
        projectSessionId: input.projectSessionId,
        resolveOpenCodeProject: resolveProject,
        // The linked project, else this Mico's existing folder; never a newly chosen one.
        resolveNativeWorkspace: async () => (await resolveProject()) ?? existingMicoFolder(input.botId),
      });
      return;
    }
    if (input.method === "agentWarm") {
      // Before any workspace step: a warm-up never creates or opens a Mico's folder. Best
      // effort; a failed or missing warm-up only means the turn starts cold.
      if (agentHost) await options.agentRuntime?.warm?.({ agentEngine: input.agentEngine }).catch(() => undefined);
      yield { ok: true };
      return;
    }
    if (
      !input.projectSessionId &&
      [...taskProjects.values()].some(task => task.botId === input.botId && task.active) &&
      [
        "execute",
        "readFile",
        "createFile",
        "replaceFile",
        "writeFile",
        "writeFileChunk",
        "listFiles",
        "exportWorkspace",
        "workspaceDirectories",
      ].includes(input.method)
    ) {
      const task = [...taskProjects.values()].find(task => task.botId === input.botId && task.active && task.allowPrimaryRun);
      if (!input.runId || !task?.allowPrimaryRun || !(await task.allowPrimaryRun(input.runId))) throw new Error(
        "This Mico has an isolated task running. Unscoped file operations are disabled until it finishes.",
      );
    }
    if (input.projectSessionId) {
      const task = taskProjects.get(input.projectSessionId);
      if (!task || !task.active || task.botId !== input.botId)
        throw new Error("Link this task on this computer before continuing.");
      input = { ...input, botId: task.key };
      const provider = providerFor(input.botId),
        computer = ref(input.botId);
      if (!(await provider.isRunning(computer, context))) {
        await provider.provision({ botId: computer.botId, homePath: "" }, context);
        await provider.prepare(computer, context);
      }
    }
    const cleanup = ["stop", "destroy", "cancelRunWork"].includes(input.method);
    if (!cleanup) {
      if (projectLocks.has(input.botId)) throw new Error("Project link in progress");
      const grant = projectGuards.get(input.botId);
      await grant?.validate();
      if (!enabled || context.signal.aborted) throw new Error("Local computer access is disabled");
      if (projectLocks.has(input.botId) || projectGuards.get(input.botId) !== grant)
        throw new Error("Project binding changed");
    }
    // Task worktree keys and cleanup never choose a new folder.
    const computer = ref(input.botId, {
      name: input.botName,
      create: !input.projectSessionId && !cleanup,
    });
    const provider = providerFor(input.botId);
    /** group/<label>/… in a group turn: one of the group's folders this PC granted. */
    async function groupTarget(value: string) {
      if (!input.groupId || input.projectSessionId) return undefined;
      const mounted = value.replaceAll("\\", "/").replace(/^\/(?!\/)/, "");
      if (mounted !== "group" && !mounted.startsWith("group/")) return undefined;
      const [label = "", ...inner] = mounted.slice("group/".length).split("/");
      const grant = groupGrants(input).find((item) => item.label === label);
      if (!grant)
        throw new SharedFolderError(
          label
            ? `The shared folder "${label}" is not available to this Mico on this PC.`
            : "List a shared folder as group/<name>.",
        );
      if ((await realpath(grant.path)) !== grant.path)
        throw new SharedFolderError("The shared folder changed. Add it again in Group settings.");
      return {
        provider: new DesktopSandboxProvider({ maxFileBytes: HOST_COMPUTER_MAX_FILE_BYTES }),
        computer: { ...computer, id: `group-${grant.folderId.slice(0, 32)}`, providerRef: grant.path },
        path: inner.join("/"),
        project: false,
        shared: { prefix: `group/${label}`, root: grant.path },
      };
    }
    async function fileTarget(value: string) {
      const shared = await groupTarget(value);
      if (shared) return shared;
      const project = projects.get(input.botId);
      const portable = value.replaceAll("\\", "/");
      const mounted = portable.replace(/^\/(?!\/)/, "");
      if (
        !project ||
        (!projectGuards.has(input.botId) &&
          !(mounted === "project" || mounted.startsWith("project/")))
      )
        return { provider, computer, path: value, project: false };
      if ((await realpath(project)) !== project)
        throw new Error("The selected project changed. Open it again.");
      return {
        provider: new DesktopSandboxProvider({ maxFileBytes: HOST_COMPUTER_MAX_FILE_BYTES }),
        computer: { ...computer, id: `project-${computer.id}`, providerRef: project },
        path:
          mounted === "project" ? "" : mounted.startsWith("project/") ? mounted.slice(8) : value,
        project: true,
      };
    }
    switch (input.method) {
      case "environment": {
        // A turn only needs the shell, paths and consents; the engine reads are for the picker.
        const wantsEngines = input.engines !== false;
        // The Mico's own folder, so the instruction never sends it to the account's shared home.
        const workspace = existingMicoFolder(input.botId);
        const engineState = wantsEngines ? await options.agentRuntime?.nativeEngineState?.() : undefined;
        yield {
          ...(await provider.environment()),
          chunkedWrites: true,
          ...(agentHost ? { desktopToolModels: 1 as const } : {}),
          ...(agentHost && options.agentRuntime?.warm ? { agentWarm: 1 as const } : {}),
          ...(wantsEngines ? { nativeEngines: engineState?.engines ?? await options.agentRuntime?.nativeEngines?.() } : {}),
          ...(engineState?.signedOut.length ? { signedOutEngines: engineState.signedOut } : {}),
          ...(engineState?.signedIn?.length ? { signedInEngines: engineState.signedIn } : {}),
          ...(engineState?.desktopQuotaContinuation === true ? { desktopQuotaContinuation: true as const } : {}),
          ...(engineState?.models && Object.keys(engineState.models).length ? { nativeModels: engineState.models } : {}),
          ...(engineState?.account && options.agentRuntime?.nativeEngineAccount ? {
            engineAccount: 1 as const,
            ...(engineState.accountEngines ? { accountEngines: engineState.accountEngines } : {}),
            ...(engineState.signInMethods && Object.keys(engineState.signInMethods).length ? { signInMethods: engineState.signInMethods } : {}),
          } : {}),
          ...(engineState?.install && options.agentRuntime?.nativeEngineInstall ? {
            engineInstall: 1 as const,
            installableEngines: engineState.installable ?? [],
            engineInstalls: engineState.installs ?? [],
            engineUpdates: engineState.updates ?? [],
            ...(engineState.registry?.length ? { registryEngines: engineState.registry } : {}),
            ...(engineState.registryUpdates?.length ? { registryUpdates: engineState.registryUpdates } : {}),
          } : {}),
          ...(workspace ? { workspace } : {}),
          projectPath: projects.get(input.botId),
          projectRoot: projectGuards.has(input.botId),
          projectSessionId: input.projectSessionId,
          ...(input.projectSessionId ? { taskIsolation: "worktree-v1" } : {}),
          ...(appControlOffered(input.projectSessionId) ? { appControl: true } : {}),
          ...(passwordManagerOffered(input) ? {
            passwordManager: 1 as const,
            ...(passwords?.managedVault() ? { managedVault: 1 as const } : {}),
          } : {}),
          ...(options.renderAnimation && !input.groupId && !input.projectSessionId ? { animationVideo: 1 as const, animationHostId } : {}),
          ...(t3CodeOffered() ? { t3Code: 1 as const } : {}),
          ...(input.groupId && !input.projectSessionId ? { groupFolders: groupGrants(input) } : {}),
        };
        break;
      }
      case "engineAccount": {
        // The server already checked the Mico's owner; this host checks its own account scope.
        if (!options.agentRuntime?.nativeEngineAccount)
          throw new Error("This PC cannot sign its AI programs in from Mycellios. Update Mycellios on this PC.");
        yield await options.agentRuntime.nativeEngineAccount(input.account);
        break;
      }
      case "engineUsage":
        yield (await options.agentRuntime?.nativeEngineUsage?.()) ?? {};
        break;
      case "engineInstall": {
        // The server already checked the Mico's owner; this host checks its own account scope.
        if (!options.agentRuntime?.nativeEngineInstall)
          throw new Error("This PC cannot install AI programs from Mycellios. Update Mycellios on this PC.");
        yield await options.agentRuntime.nativeEngineInstall(input.install);
        break;
      }
      case "appControl":
        yield appControlOffered(input.projectSessionId)
          ? await appControl!.run(input.request, context.signal)
          : { ok: false, code: "APP_CONTROL_OFF", error: "Using apps on this PC is turned off. The owner can turn it on in Mycellios Desktop settings." };
        break;
      case "passwordManager":
        yield passwordManagerOffered(input)
          ? await passwords!.handle({ botId: input.botId, runId: input.runId, botName: input.botName }, input.request, context.signal)
          : { ok: false, code: "PASSWORD_MANAGER_OFF", error: "Passwords from a password manager are turned off on this PC. The owner can turn them on in Mycellios Desktop settings." };
        break;
      case "renderAnimation":
        if (!options.renderAnimation || input.request.hostId !== animationHostId || input.groupId || input.groupFolders || input.projectSessionId)
          throw new Error("Local animation is unavailable for this computer or conversation.");
        yield await options.renderAnimation(input.request, context.signal);
        break;
      case "t3Code":
        yield t3CodeOffered()
          ? await options.t3Code!.handle(input.request, context.signal)
          : { ok: false, code: "T3_CODE_OFF", error: "T3 Code is turned off for Micos on this PC. The owner can turn it on on this PC." };
        break;
      case "provision": {
        const result = await provider.provision({ botId: computer.botId, homePath: "" }, context);
        yield { ...result, botId: input.botId, providerRef: `host:${computer.botId}` };
        break;
      }
      case "isRunning":
        yield await provider.isRunning(computer, context);
        break;
      case "prepare":
        await provider.prepare(computer, context);
        yield null;
        break;
      case "execute": {
        if (!(await provider.isRunning(computer, context)))
          throw new Error("Local computer stopped");
        if (
          projects.has(input.botId) &&
          (await realpath(projects.get(input.botId)!)) !== projects.get(input.botId)
        )
          throw new Error("The selected project changed. Open it again.");
        const projectRoot = projects.get(input.botId);
        // A group turn may start a command in group/<label>/… or at the native path of one of
        // the shared folders this run may use; either way it runs in that folder.
        const sharedTarget = input.command.cwd ? await groupTarget(input.command.cwd) : undefined;
        let sharedRoot = sharedTarget?.shared.root;
        if (sharedTarget) {
          const cwd = path.resolve(sharedTarget.shared.root, sharedTarget.path || ".");
          const relative = path.relative(sharedTarget.shared.root, cwd);
          if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
            throw new SharedFolderError("Command working directory must stay in the shared folder.");
          input = { ...input, command: { ...input.command, cwd } };
        } else if (input.command.cwd && path.isAbsolute(input.command.cwd)) {
          const grant = groupGrantContaining(input, input.command.cwd);
          if (grant) {
            if ((await realpath(grant.path)) !== grant.path)
              throw new SharedFolderError("The shared folder changed. Add it again in Group settings.");
            sharedRoot = grant.path;
          }
        }
        const sharedCwd = Boolean(sharedRoot);
        const commandCwd =
          projectRoot && projectGuards.has(input.botId) && !sharedCwd
            ? path.resolve(projectRoot, input.command.cwd ?? ".")
            : (input.command.cwd ?? projectRoot);
        if (projectRoot && projectGuards.has(input.botId) && commandCwd && !sharedCwd) {
          const relative = path.relative(projectRoot, commandCwd);
          if (
            relative === ".." ||
            relative.startsWith(".." + path.sep) ||
            path.isAbsolute(relative)
          )
            throw new Error("Command working directory must stay in the linked project.");
        }
        const scheduler = projectGuards.get(input.botId)?.commandScheduler;
        let argv = input.command.argv;
        if (scheduler) {
          if (process.platform !== "win32" || !path.isAbsolute(scheduler))
            throw new Error("Configured task scheduler is unavailable");
          await stat(scheduler);
          if (argv.some((part) => /compilar\.ps1/i.test(part)))
            throw new Error(
              "The task executor already owns the workstation queue; do not nest compilar.ps1.",
            );
          const command =
            "& " + argv.map((value) => "'" + value.replaceAll("'", "''") + "'").join(" ");
          argv = [
            "pwsh.exe",
            "-NoProfile",
            "-File",
            scheduler,
            "-WorkingDirectory",
            commandCwd ?? projectRoot!,
            "-Command",
            command,
          ];
        }
        let localModelEnvironment: Record<string, string> | undefined;
        if (input.command.useLocalModel) {
          if (!agentHost || !input.runId || !input.command.commandId || input.groupId) {
            throw Error("Local model access requires an owned Desktop command");
          }
          localModelEnvironment = await agentHost.toolModelEnvironment(input.botId, input.runId, input.projectSessionId);
        }
        yield* provider.execute(
          computer,
          {
            ...input.command,
            argv,
            cwd: commandCwd,
            env: { ...projectGuards.get(input.botId)?.environment, ...input.command.env },
          },
          context,
          // A shared folder may live outside the OS home (another drive, /srv, /tmp): this
          // command may start in the one granted folder it named, and nowhere else new.
          // With the command sandbox on, only the Mico's folder, the linked project and that
          // shared folder are writable; the OS home fallback stays read-only.
          {
            ...(sharedRoot ? { grantedRoots: [sharedRoot] } : {}),
            ...(projectRoot ? { writableRoots: [projectRoot] } : {}),
            localModelEnvironment,
            // Allowed passwords reach only this Mico's own run, never a task or group turn, and
            // only journaled commands, whose output is redacted.
            ...(passwords && !input.projectSessionId && !input.groupId && input.command.commandId
              ? { secretEnvironment: passwords.commandSecrets(input.botId, input.runId) }
              : {}),
          },
        );
        break;
      }
      case "commandStatus":
        yield await provider.commandStatus(computer, input.commandId);
        break;
      case "workspaceDirectories":
        yield await provider.workspaceDirectories(computer, input.directories, context);
        break;
      case "cancelRunWork":
        passwords?.forgetRun(input.botId, input.targetRunId);
        await provider.cancelRunWork(computer, computer.id, input.targetRunId, context);
        for (const [controller, work] of active) {
          if (
            (work?.method === "execute" || work?.method === "renderAnimation") &&
            work.botId === input.botId &&
            work.runId === input.targetRunId
          )
            controller.abort();
        }
        yield null;
        break;
      case "listFiles": {
        if (input.groupId && !input.projectSessionId && /^\/?group\/?$/.test(input.path.replaceAll("\\", "/"))) {
          yield groupGrants(input).map((grant) => ({ path: `group/${grant.label}`, kind: "dir" as const, size: 0 }));
          break;
        }
        const target = await fileTarget(input.path);
        const files = await target.provider.listFiles(target.computer, target.path, context);
        const prefix = "shared" in target && target.shared ? target.shared.prefix : target.project ? "project" : "";
        yield prefix ? files.map((file) => ({ ...file, path: `${prefix}/${file.path}` })) : files;
        break;
      }
      case "readFile": {
        const target = await fileTarget(input.path);
        const bytes = await target.provider.readFile(target.computer, target.path, context, {
          maxBytes: input.maxBytes ?? HOST_COMPUTER_MAX_FILE_BYTES,
        });
        if (passwords?.contains(input.botId, bytes)) throw new Error(PASSWORD_FILE_REFUSAL);
        yield Buffer.from(bytes).toString("base64");
        break;
      }
      case "replaceFile": {
        const target = await fileTarget(input.file.path);
        if (target.project || input.projectSessionId || input.groupId || ("shared" in target && target.shared))
          throw new Error("Checked editing requires the Mico workspace");
        const file = input.file;
        yield await sharedWrite(await sharedFileKey(target.computer.providerRef, target.path), () =>
          target.provider.replaceFile(target.computer, {
            path: target.path, content: Buffer.from(file.content, "base64"), expectedSha256: file.expectedSha256,
          }, context));
        break;
      }
      case "createFile": {
        const target = await fileTarget(input.file.path);
        if (target.project || ("shared" in target && target.shared))
          throw new Error("Exclusive creation requires the Mico workspace");
        const file = input.file;
        yield await sharedWrite(await sharedFileKey(target.computer.providerRef, target.path), () =>
          target.provider.createFile(target.computer, {
            path: target.path, content: Buffer.from(file.content, "base64"),
          }));
        break;
      }
      case "writeFile": {
        const target = await fileTarget(input.file.path);
        const { expectedSha256, ...file } = input.file;
        const write = () =>
          target.provider.writeFile(target.computer, {
            ...file,
            path: target.path,
            content: Buffer.from(file.content, "base64"),
          });
        if ("shared" in target && target.shared) {
          // Members share these files: one write at a time per file, and an edit lands only
          // over the content it was made from.
          await sharedWrite(await sharedFileKey(target.shared.root, target.path), async () => {
            if (expectedSha256) {
              const current = await target.provider
                .readFile(target.computer, target.path, context, { maxBytes: HOST_COMPUTER_MAX_FILE_BYTES })
                .then((bytes) => createHash("sha256").update(bytes).digest("hex"))
                .catch((error: unknown) => {
                  if ((error as { code?: unknown })?.code === "ENOENT") return undefined;
                  throw error;
                });
              if (current !== expectedSha256)
                throw new SharedFolderError(
                  "Another Mico changed this file after you read it. Read it again, then edit.",
                );
            }
            await write();
          });
        } else await sharedWrite(await sharedFileKey(target.computer.providerRef, target.path), write);
        yield null;
        break;
      }
      case "writeFileChunk": {
        const target = await fileTarget(input.file.path);
        const piece = input.file;
        const writeChunk = () =>
          target.provider.writeFileChunk(target.computer, {
            ...piece,
            path: target.path,
            content: Buffer.from(piece.content, "base64"),
          });
        // Pieces of a shared file wait for, and hold off, other writes to the same file.
        if ("shared" in target && target.shared)
          await sharedWrite(await sharedFileKey(target.shared.root, target.path), writeChunk);
        else await sharedWrite(await sharedFileKey(target.computer.providerRef, target.path), writeChunk);
        yield null;
        break;
      }
      case "exportWorkspace":
        if (!input.pieces) {
          for await (const file of provider.exportWorkspace(computer)) {
            if (passwords?.contains(input.botId, file.content)) continue;
            if (file.content.byteLength > HOST_COMPUTER_MAX_FILE_BYTES)
              throw new Error(`computer file exceeds ${HOST_COMPUTER_MAX_FILE_BYTES} bytes`);
            yield { ...file, content: Buffer.from(file.content).toString("base64") };
          }
          break;
        }
        yield* exportWorkspaceFrames(provider.workspaceFiles(computer), (content) => Boolean(passwords?.contains(input.botId, content)));
        break;
      case "snapshot":
        yield await provider.snapshot(computer, context);
        break;
      case "stop":
      case "destroy":
        passwords?.forgetBot(input.botId);
        for (const [controller, work] of active) {
          if (work?.botId === input.botId && controller.signal !== context.signal)
            controller.abort();
        }
        if (input.method === "destroy") await provider.destroy(computer, context);
        else await provider.stop(computer, context);
        yield null;
        break;
    }
  }
  return {
    port: listener.port,
    unavailableSignal: listener.signal,
    async bindTaskProject(
      sessionId: string,
      botId: string,
      folder: string,
      validate: () => Promise<void>,
      scheduler?: string,
      allowPrimaryRun?: (runId: string) => Promise<boolean>,
    ) {
      if (!/^[a-zA-Z0-9_-]{1,256}$/.test(sessionId) || !botId || botId.length > 256)
        throw new Error("Invalid task binding");
      await validate();
      if (providers.get(botId)?.hasActiveCommands())
        throw new Error("Finish the active local task before changing its project");
      const directory = await realpath(folder);
      if ([...taskProjects].some(([id, task]) => id !== sessionId && task.active && projects.get(task.key) === directory))
        throw new Error("Each conversation needs its own worktree.");
      try {
        const release = (key: string) => () => {
          const task = taskProjects.get(sessionId);
          if (task?.key === key) task.active = false;
          providers.get(key)?.cancelAllCommands();
        };
        const existing = taskProjects.get(sessionId);
        if (existing) {
          if (existing.botId !== botId || projects.get(existing.key) !== (await realpath(folder)))
            throw new Error("Task binding changed");
          existing.active = true;
          existing.allowPrimaryRun = allowPrimaryRun;
          return release(existing.key);
        }
        const key =
          "task-" +
          createHash("sha256")
            .update(JSON.stringify([sessionId, botId]))
            .digest("hex");
        await this.selectProject(key, folder, {
          defaultFiles: true,
          validate: async () => {
            if (!taskProjects.get(sessionId)?.active)
              throw new Error("This task execution is no longer active.");
            await validate();
          },
          commandScheduler: scheduler,
        });
        taskProjects.set(sessionId, { botId, key, active: true, allowPrimaryRun });
        return release(key);
      } catch (error) {
        throw error;
      }
    },
    taskProject(botId: string, sessionId: string) {
      const task = taskProjects.get(sessionId);
      return task?.active && task.botId === botId ? projects.get(task.key) : undefined;
    },
    /** Native-only location of this agent's existing default workspace. */
    workspace: (botId: string) => ref(botId).providerRef,
    /** SHA-256 keys of the Mico folders on this PC, so the server can route each Mico to it. */
    workspaceKeys: () => folders.keys(DESKTOP_WORKSPACE_REPORT_LIMIT),
    /** This Mico's folder when it exists on disk; never creates or chooses one. */
    micoFolder: existingMicoFolder,
    lockProject(botId: string) {
      if (
        projectLocks.has(botId) || providers.get(botId)?.hasActiveCommands() ||
        [...active.values()].some((work) => !work || work.botId === botId)
      )
        throw new Error("Wait for this agent's current operation to finish");
      projectLocks.add(botId);
      return () => projectLocks.delete(botId);
    },
    async selectProject(
      botId: string,
      folder: string,
      guard?: {
        defaultFiles: boolean;
        environment?: Record<string, string>;
        commandScheduler?: string;
        validate(): Promise<void>;
      },
    ) {
      if (!enabled) throw new Error("Local computer access is disabled");
      if (!botId || botId.length > 256) throw new Error("Invalid agent");
      const directory = await realpath(folder);
      if (!(await stat(directory)).isDirectory()) throw new Error("Choose a project folder");
      const root = path.parse(directory).root;
      if (directory === root || directory === homedir())
        throw new Error("Choose a project folder, rather than your entire computer");
      if (!enabled) throw new Error("Local computer access is disabled");
      if (providers.get(botId)?.hasActiveCommands() || [...active.values()].some((work) => work?.botId === botId))
        throw new Error("Wait for this agent's current operation to finish");
      projects.set(botId, directory);
      if (guard) projectGuards.set(botId, guard);
      else projectGuards.delete(botId);
      return { name: path.basename(directory), path: directory };
    },
    project: (botId: string) => {
      const directory = projects.get(botId);
      const guard = projectGuards.get(botId);
      return directory
        ? {
            name: path.basename(directory),
            path: directory,
            ...(guard ? { development: true } : {}),
          }
        : null;
    },
    /**
     * Grants one folder to a group (specs/group-shared-folders/spec.md). Called only by native
     * main after its own folder picker; the folder id is native main's opaque HMAC.
     */
    async grantGroupFolder(groupId: string, folderId: string, folder: string) {
      if (!enabled) throw new Error("Local computer access is disabled");
      if (!groupId || groupId.length > 256 || !hostGroupFolderId.safeParse(folderId).success)
        throw new Error("Invalid group folder");
      const directory = await realpath(folder);
      if (!(await stat(directory)).isDirectory()) throw new Error("Choose a folder");
      if (directory === path.parse(directory).root || directory === homedir())
        throw new Error("Choose a project folder, rather than your entire computer");
      if (!enabled) throw new Error("Local computer access is disabled");
      const granted = groupFolders.get(groupId) ?? new Map<string, string>();
      const existing = granted.get(folderId);
      if (existing === directory) return { folderId, name: path.basename(directory), path: directory };
      if (existing) throw new Error("This folder id belongs to another folder");
      if (granted.size >= HOST_GROUP_FOLDER_MAX)
        throw new Error(`A group can have up to ${HOST_GROUP_FOLDER_MAX} folders.`);
      granted.set(folderId, directory);
      groupFolders.set(groupId, granted);
      return { folderId, name: path.basename(directory), path: directory };
    },
    /** The group's folders granted on this PC, oldest first. */
    groupFolders(groupId: string) {
      return [...(groupFolders.get(groupId) ?? new Map<string, string>())].map(([folderId, folder]) => ({
        folderId,
        name: path.basename(folder),
        path: folder,
      }));
    },
    /** Withdraws one grant at once: the next request of a running member no longer reaches it. */
    revokeGroupFolder(groupId: string, folderId: string) {
      const granted = groupFolders.get(groupId);
      granted?.delete(folderId);
      if (granted && !granted.size) groupFolders.delete(groupId);
    },
    /**
     * Withdraws the grants the server no longer lists for the group (a folder removed from
     * another device), so they neither stay reachable nor count toward the limit.
     */
    pruneGroupFolders(groupId: string, keep: readonly string[]) {
      const granted = groupFolders.get(groupId);
      if (!granted) return;
      const listed = new Set(keep);
      for (const folderId of [...granted.keys()]) if (!listed.has(folderId)) granted.delete(folderId);
      if (!granted.size) groupFolders.delete(groupId);
    },
    isEnabled: () => enabled && !updating,
    acquireCloudApps(): CloudAppLease | undefined {
      if (!enabled || updating || !appControlAllowed || !appControl || cloudLease ||
          options.nativeScreen?.controlling() ||
          [...active.values()].some(work => !work || canChangeDesktop(work.method) || work.method === "nativeScreen") ||
          [...providers.values()].some(provider => provider.hasActiveCommands())) return;
      const lease = new AbortController();
      cloudLease = lease;
      return {
        signal: lease.signal,
        run: (request: AppControlRequest) => appControl.run(request, lease.signal, forbiddenCloudApp),
        restore: (windowId: string) => appControl.restore(windowId, lease.signal, forbiddenCloudApp),
        release() {
          lease.abort();
          if (cloudLease === lease) cloudLease = undefined;
        },
      };
    },
    setAppControlAllowed(value: boolean) {
      if (!value) cloudLease?.abort();
      appControlAllowed = value;
    },
    appControlAvailable: () => Boolean(appControl),
    /** Installed password manager CLIs; none while the feature flag is off. */
    passwordManagers: () => passwords?.managers() ?? [],
    /** Each installed manager's state for Settings; never prompts. */
    passwordManagerStatuses: async () => (passwords ? await passwords.statuses() : {}),
    /** The owner's own Bitwarden unlock from Settings, through the native prompt. */
    async unlockBitwarden() {
      if (!passwords || !passwordManagerAllowed) throw new Error("Turn on passwords from your password manager first.");
      return passwords.unlockBitwarden();
    },
    /** The owner's opt-in for T3 Code on this PC; off stops new operations at once. */
    setT3CodeAllowed(value: boolean) {
      t3CodeAllowed = value;
    },
    t3CodeAvailable: () => Boolean(options.t3Code),
    setPasswordManagerAllowed(value: boolean) {
      passwordManagerAllowed = value;
      if (!value) passwords?.forgetAll();
    },
    /**
     * The owner's command sandbox state; unavailable until the platform is qualified.
     * networkControl says whether this platform can take network access from a command.
     */
    commandSandbox: () => ({
      available: commandSandboxAvailable,
      ...commandSandbox,
      enabled: commandSandboxAvailable && commandSandbox.enabled,
      networkControl: commandSandboxNetworkControl(),
    }),
    /**
     * Applies to the next command. Turning it off on Windows restores the folders Desktop
     * labeled for low-integrity writes.
     */
    async setCommandSandbox(value: CommandSandboxSettings) {
      if (!commandSandboxAvailable && value.enabled) throw new Error("The command sandbox is not available on this PC yet.");
      const next = parseCommandSandboxSettings(value);
      // A choice this PC cannot enforce is refused rather than saved and silently ignored.
      if (next.network === "deny" && commandSandbox.network !== "deny" && !commandSandboxNetworkControl())
        throw new Error("This PC cannot block network access for commands.");
      commandSandbox = next;
      // Idempotent, so labels left by an earlier session are restored too.
      if (process.platform === "win32" && !next.enabled)
        await lowIntegrityLabels(options.root).restoreAll();
    },
    async prepareUpdate() {
      updating = true;
      cloudLease?.abort();
      options.nativeScreen?.stop();
      for (const [controller, notice] of updateNotices)
        if (!isFileWrite(active.get(controller)?.method)) notice();
      for (const provider of providers.values()) provider.cancelAllCommands();
      const deadline = Date.now() + 15_000;
      const settle = Promise.all([
        options.agentRuntime?.releaseIdleNativeProcesses?.(),
        ...[...providers.values()].map(provider => provider.settleCommands()),
      ]);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([settle, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Local commands are still stopping")), 15_000); })]);
        while ([...active.values()].some(work => isFileWrite(work?.method))) {
          if (Date.now() >= deadline) throw new Error("A file write is still finishing");
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      } finally { clearTimeout(timeout); }
    },
    cancelUpdate() { updating = false; },
    clearProjects() {
      cloudLease?.abort();
      options.nativeScreen?.stop();
      for (const observation of observations.values()) observation.close();
      for (const provider of providers.values()) provider.cancelAllCommands();
      taskProjects.clear();
      projects.clear();
      projectGuards.clear();
      providers.clear();
      groupFolders.clear();
      passwords?.forgetAll();
    },
    hasActiveWork: () => Boolean(cloudLease) ||
      [...providers.values()].some(provider => provider.hasActiveCommands()) ||
      [...active.values()].some(
        (work) => work?.method === "execute" || work?.method === "renderAnimation" || isFileWrite(work?.method) || work?.method === "agentRun" || work?.method === "agentMessage",
      ),
    setEnabled(value: boolean, interrupt = true) {
      enabled = value;
      if (!value) cloudLease?.abort();
      if (!value) options.nativeScreen?.stop();
      if (!value) void options.agentRuntime?.releaseIdleNativeProcesses?.();
      if (!value) passwords?.forgetAll();
      if (!value && interrupt) {
        for (const controller of active.keys()) controller.abort();
        for (const provider of providers.values()) provider.cancelAllCommands();
        for (const observation of observations.values()) observation.close();
      }
    },
    async close() {
      cloudLease?.abort();
      listener.stopRecovery();
      enabled = false;
      options.nativeScreen?.stop();
      passwords?.forgetAll();
      await options.agentRuntime?.releaseIdleNativeProcesses?.();
      for (const provider of providers.values()) provider.cancelAllCommands();
      await Promise.all([...providers.values()].map(provider => provider.settleCommands()));
      for (const controller of active.keys()) controller.abort();
      for (const observation of observations.values()) observation.close();
      for (const provider of providers.values()) provider.cancelAllCommands();
      await listener.close();
    },
  };
}
