import type {
  AcpAgentEngine, NativeEngineInstallable, NativeEngineInstallProgress, NativeEngineUpdate, NativeRegistryEngine, NativeRegistryUpdate, NativeSignInMethod,
} from "@mycellios/contracts";
import { GroupFolderLabel, NativeEngineAccountRequestSchema, NativeEngineInstallRequestSchema, NativeScreenRequestSchema } from "@mycellios/contracts";
import { boundedSandboxCommandTimeoutMs } from "@mycellios/core";
import { z } from "zod";
import type { NativeCodingEngine, NativeEngineModels } from "@mycellios/adapter-kit";
import { appControlRequest } from "./app-control.js";
import { passwordManagerRequest } from "./password-manager-host.js";
import { CODEX_PERSISTENT_STALL_MS } from "./runtime-stream.js";
import { t3CodeRequest } from "./t3-code.js";

export const HOST_COMPUTER_MAX_BYTES = 12 * 1024 * 1024;
export const HOST_COMPUTER_MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Largest workspace file moved in verified pieces (writeFileChunk). */
export const HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES = 100 * 1024 * 1024;
/** Shared group folders a run may use at most (specs/group-shared-folders/spec.md). */
export const HOST_GROUP_FOLDER_MAX = 8;
export const hostGroupFolderId = z.string().regex(/^[a-f0-9]{64}$/);
/** A folder the server names for this run, with the label it assigned to the folder. */
const hostGroupFolder = z.object({ folderId: hostGroupFolderId, label: GroupFolderLabel });
const file = z.object({
  path: z.string().max(4096),
  content: z.string().max(HOST_COMPUTER_MAX_BYTES),
  executable: z.boolean().optional(),
  /** Write only while the file still has this content (shared folder edits); older hosts ignore it. */
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const command = z.object({
  useLocalModel: z.boolean().optional(),
  commandId: z.string().min(1).max(256).optional(),
  executionId: z.string().min(1).max(256).optional(),
  argv: z
    .array(z.string().max(1024 * 1024))
    .min(1)
    .max(1024),
  cwd: z.string().max(4096).optional(),
  env: z.record(z.string(), z.string()).optional(),
  unsetEnv: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  searchProgress: z.object({ maxMs: z.number().int().positive().max(180_000), roots: z.array(z.string().min(1).max(4096)).min(1).max(8) }).optional(),
  network: z.enum(["allow", "deny"]).optional(),
});
const directories = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ensure"), paths: z.array(z.string().max(4096)).max(256) }),
  z.object({ action: z.literal("list") }),
  z.object({
    action: z.literal("remove"),
    parent: z.enum(["bots", ".browser-profiles"]),
    names: z.array(z.string().max(256)).max(256),
  }),
]);
const base = {
  projectSessionId: z.string().min(1).max(256).optional(),
  botId: z.string().min(1).max(256),
  runId: z.string().min(1).max(256).optional(),
  /** The Mico's display name; names its PC folder only when that folder is first created. */
  botName: z.string().min(1).max(200).optional(),
  /** The group whose thread this run works in, with the shared folders it may use now. */
  groupId: z.string().min(1).max(256).optional(),
  groupFolders: z.array(hostGroupFolder).max(HOST_GROUP_FOLDER_MAX).optional(),
};
// The host checks the full drawing allowlist before downloading or starting anything.
export const animationRequest = z.object({
  hostId: z.string().regex(/^[0-9a-f]{64}$/),
  maxBytes: z.number().int().positive().max(HOST_COMPUTER_MAX_FILE_BYTES),
  plan: z.object({
    style: z.string().min(1).max(32),
    format: z.enum(["9:16", "1:1", "16:9"]),
    seconds: z.number().int().min(10).max(90),
    voice: z.enum(["natural", "grave", "suave"]),
    music: z.boolean(),
    subtitles: z.boolean(),
    finish: z.boolean(),
    scenes: z.array(z.object({
      title: z.string().trim().min(1).max(80),
      narration: z.string().trim().min(1).max(260),
      art: z.string().max(12_000).optional(),
    }).strict()).min(1).max(12),
  }).strict(),
}).strict();

export const hostComputerRequest = z.discriminatedUnion("method", [
  z.object({ ...base, method: z.literal("nativeScreen"), screen: NativeScreenRequestSchema }),
  z.object({ ...base, method: z.literal("agentRun"), runId: z.string().min(1).max(256), sessionId: z.string().uuid(), segmentId: z.string().regex(/^[a-f0-9]{64}$/).optional(), request: z.unknown(),
    persistentCodex: z.literal(1).optional(),
    targetDesktopDeviceKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    pairedAntseedOwner: z.object({
      userId: z.string().min(1).max(256),
      spaceId: z.string().min(1).max(256),
      deviceId: z.string().uuid(),
    }).strict().optional(),
    /**
     * The worker can resume this run after a lost connection (specs/desktop-relay-resume/spec.md).
     * The relay keeps it only for a PC that offered agentResume and strips it otherwise, so on the
     * PC it means the run is resumable. Older relays and hosts drop the field.
     */
    resumable: z.literal(1).optional() }),
  z.object({ ...base, method: z.literal("agentMessage"), runId: z.string().min(1).max(256), sessionId: z.string().uuid(), message: z.unknown() }),
  z.object({
    ...base,
    method: z.enum([
      "provision",
      "prepare",
      "isRunning",
      "snapshot",
      "stop",
      "destroy",
    ]),
  }),
  z.object({
    ...base,
    method: z.literal("environment"),
    resumeQuotaCheckpoint: z.literal(true).optional(),
    /**
     * false: the caller needs only the computer's shell, paths and consents, not its CLI
     * engines, whose sign-in and model reads take seconds. Older hosts ignore it.
     */
    engines: z.literal(false).optional(),
  }),
  z.object({
    ...base,
    method: z.literal("exportWorkspace"),
    /** The caller reassembles large files from verified pieces. Older hosts ignore it. */
    pieces: z.boolean().optional(),
  }),
  z.object({ ...base, method: z.literal("execute"), command }),
  z.object({ ...base, method: z.literal("commandStatus"), commandId: z.string().min(1).max(256).optional() }),
  z.object({ ...base, method: z.literal("workspaceDirectories"), directories }),
  z.object({
    ...base,
    method: z.literal("cancelRunWork"),
    targetRunId: z.string().min(1).max(256),
  }),
  z.object({ ...base, method: z.literal("listFiles"), path: z.string().max(4096) }),
  z.object({ ...base, method: z.literal("appControl"), request: appControlRequest }),
  /**
   * Find a password manager item or use one of its fields in this run's next commands
   * (hosts reporting passwordManager: 1 only). Each use waits for the owner's native prompt.
   */
  z.object({ ...base, method: z.literal("passwordManager"), request: passwordManagerRequest }),
  /**
   * List, read, message or start the owner's T3 Code threads (hosts reporting t3Code: 1 only;
   * specs/agent-t3-code-threads/spec.md).
   */
  z.object({ ...base, method: z.literal("t3Code"), request: t3CodeRequest }),
  z.object({ ...base, method: z.literal("renderAnimation"), runId: z.string().min(1).max(256), request: animationRequest }),
  /** Sign one of the PC's CLIs in or out for the person (hosts reporting engineAccount: 1). */
  z.object({ ...base, method: z.literal("engineAccount"), account: NativeEngineAccountRequestSchema }),
  /** Plan usage of the PC's signed-in CLIs; older hosts answer 400 and show none. */
  z.object({ ...base, method: z.literal("engineUsage") }),
  /**
   * A turn for this Mico was just claimed: get the agent runtime ready (hosts reporting
   * agentWarm: 1 only). Runs nothing for the turn; the answer is only an acknowledgement.
   */
  z.object({
    ...base,
    method: z.literal("agentWarm"),
    agentEngine: z.enum(["pi", "codex", "claude", "opencode", "acp"]).optional(),
  }),
  /** Install a missing CLI into the PC's own store for the person (hosts reporting engineInstall: 1). */
  z.object({ ...base, method: z.literal("engineInstall"), install: NativeEngineInstallRequestSchema }),
  z.object({
    ...base,
    method: z.literal("readFile"),
    path: z.string().max(4096),
    maxBytes: z.number().int().positive().max(HOST_COMPUTER_MAX_FILE_BYTES).optional(),
  }),
  z.object({ ...base, method: z.literal("createFile"), file: file.pick({ path: true, content: true }) }),
  z.object({ ...base, method: z.literal("replaceFile"),
    file: file.pick({ path: true, content: true, expectedSha256: true }).required() }),
  z.object({ ...base, method: z.literal("writeFile"), file }),
  z.object({
    ...base,
    method: z.literal("writeFileChunk"),
    file: z.object({
      path: z.string().max(4096),
      offset: z.number().int().min(0),
      size: z.number().int().min(0).max(HOST_COMPUTER_MAX_WORKSPACE_FILE_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      content: z.string().max(HOST_COMPUTER_MAX_BYTES),
      executable: z.boolean().optional(),
    }),
  }),
]);
export type HostComputerRequest = z.infer<typeof hostComputerRequest>;
export interface HostComputerEnvironment {
  durableCommands?: boolean;
  /** The host accepts writeFileChunk for workspace files larger than one request. */
  chunkedWrites?: boolean;
  platform: string;
  home: string;
  /** This Mico's own folder on the host; older hosts omit it and the home stands in. */
  workspace?: string;
  shell: string;
  runtimeExecutable?: string;
  projectPath?: string;
  projectRoot?:boolean;
  projectSessionId?:string;
  taskIsolation?: "worktree-v1";
  nativeEngines?: NativeCodingEngine[];
  /** Installed engines whose CLI reported nobody signed in (older Desktops omit it). */
  signedOutEngines?: NativeCodingEngine[];
  /** Installed engines whose CLI confirmed a sign-in (older Desktops omit it). */
  signedInEngines?: NativeCodingEngine[];
  /** Older Desktops reuse the ordinary backup receipt for any truthy backup marker. */
  desktopQuotaContinuation?: true;
  /** Model catalogs of the signed-in CLIs on this PC (older Desktops omit it). */
  nativeModels?: NativeEngineModels;
  /** The PC signs its CLIs in and out through engineAccount (older Desktops omit it). */
  engineAccount?: 1;
  /** The PC installs missing CLIs through engineInstall (older Desktops omit it). */
  engineInstall?: 1;
  /** Missing CLIs this PC can install, with the pinned version, vendor package and size. */
  installableEngines?: NativeEngineInstallable[];
  /** Installs and updates running on this PC, or why the last one failed. */
  engineInstalls?: NativeEngineInstallProgress[];
  /** Newer versions of the CLIs this PC runs from its store; engineInstall with a version updates to one. */
  engineUpdates?: NativeEngineUpdate[];
  /** The engines engineAccount signs in on this PC; older Desktops omit it and sign in Codex and Claude Code. */
  accountEngines?: NativeCodingEngine[];
  /** The sign-in methods each installed ACP CLI advertised (older Desktops omit it). */
  signInMethods?: Partial<Record<AcpAgentEngine, NativeSignInMethod[]>>;
  /** ACP Registry distributions of missing ACP CLIs; engineInstall installs the verifiable ones. */
  registryEngines?: NativeRegistryEngine[];
  /** Newer verifiable registry versions of the ACP CLIs this PC runs from its store (older Desktops omit it). */
  registryUpdates?: NativeRegistryUpdate[];
  /** The owner allowed accessibility control of this PC's applications. */
  appControl?: boolean;
  /**
   * The owner let Micos ask for passwords from a password manager installed on this PC; each
   * use still needs a native prompt. Older Desktops omit it and never get passwordManager.
   */
  passwordManager?: 1;
  managedVault?: 1;
  /**
   * The owner turned on T3 Code for their Micos on this PC (specs/agent-t3-code-threads/spec.md).
   * Older hosts omit it and never get t3Code.
   */
  t3Code?: 1;
  /** This Desktop can render a reviewed, local animation in a private chat. */
  animationVideo?: 1;
  animationHostId?: string;
  /** The PC accepts agentWarm when a turn is claimed (older Desktops omit it and never get one). */
  agentWarm?: 1;
  /** Shared group folders this PC grants to this run, mounted under group/<label>. */
  groupFolders?: Array<{ folderId: string; label: string; path: string }>;
}
/**
 * One exportWorkspace value: a whole file, an ordered piece of a larger one, or a file
 * too large to copy. Pieces and skips are sent only when the caller asked for pieces.
 */
export type HostComputerExportFrame =
  | { path: string; content: string; executable?: boolean }
  | {
      path: string;
      content: string;
      executable?: boolean;
      offset: number;
      size: number;
      sha256: string;
    }
  | { skipped: { size: number } };
export type HostComputerFrame<T> =
  | { value: T }
  | { done: true }
  | { error: string; code?: "desktop_updating"; dispatched?: boolean }
  | { heartbeat: true };

/** Longest possible agent operation, including dispatch and receipt delivery. */
export const MAX_DESKTOP_AGENT_RUN_MS = CODEX_PERSISTENT_STALL_MS + 60 * 60_000;

/** Leave time for the command timeout event and final response to cross the bridge. */
export function hostComputerDeadlineMs(request: HostComputerRequest) {
  if (request.method === "nativeScreen")
    return request.screen.action === "open" || request.screen.action === "control" ? 45_000 : 8_000;
  if (request.method === "renderAnimation") return 30 * 60_000;
  if (request.method === "agentRun") return request.persistentCodex === 1 ? MAX_DESKTOP_AGENT_RUN_MS : 24 * 60 * 60_000;
  // A sign-in only starts on the PC; the person finishes it there or with a device code.
  if (request.method === "engineAccount") return 60_000;
  if (request.method === "engineUsage") return 30_000;
  // An install only starts here; it reports progress with the PC's engines.
  if (request.method === "engineInstall") return 60_000;
  // The owner answers a native prompt on the PC before a password is used.
  if (request.method === "passwordManager") return 3 * 60_000;
  // The host or its bridge ends every t3 call within two minutes.
  if (request.method === "t3Code") return 3 * 60_000;
  return request.method === "execute"
    ? Math.max(boundedSandboxCommandTimeoutMs(request.command.timeoutMs), request.command.searchProgress?.maxMs ?? 0) + 30_000
    : 10 * 60_000;
}
