import type {
  AcpAgentEngine,
  NativeRegistryEngine,
  NativeRegistryUpdate,
  NativeSignInMethod,
  AgentEngine,
  Bot,
  AgentQuestion,
  CacheCapabilities as ConnectionCacheCapabilities,
  ConnectionCatalogItem,
  NativeEngineInstallable,
  NativeEngineInstallProgress,
  NativeEngineUpdate,
  NativeCodingEngineId,
  NotificationKind,
  SandboxKind,
} from "@mycellios/contracts";

/** Engines a computer reports installed; Gemini CLI, Cursor and Kimi Code run over ACP. */
export type NativeCodingEngine = NativeCodingEngineId;

/** One model the signed-in CLI account can use, as that CLI reported it. */
export type NativeEngineModel = {
  id: string;
  label: string;
  isDefault: boolean;
  thinkingLevels: string[];
  defaultThinkingLevel?: string;
  fast: boolean;
};
/** Model catalogs of the installed CLIs that can list them without a model call (ACP CLIs: their session's list). */
export type NativeEngineModels = Partial<Record<"codex" | "claude" | "opencode" | AcpAgentEngine, NativeEngineModel[]>>;
/** The installed engines, those whose CLI reported nobody signed in, and their catalogs. */
export type NativeEngineState = {
  engines: NativeCodingEngine[];
  signedOut: NativeCodingEngine[];
  /** Installed engines whose CLI confirmed someone is signed in (older hosts omit it). */
  signedIn?: NativeCodingEngine[];
  /** Desktop keeps a distinct receipt for the final backup after two quota refusals. */
  desktopQuotaContinuation?: true;
  models?: NativeEngineModels;
  /** The host can sign its CLIs in and out for the person (older hosts omit it). */
  account?: boolean;
  /** The host installs missing CLIs into its own store for the person (older hosts omit it). */
  install?: boolean;
  /** Missing CLIs the host can install, with the pinned version, vendor package and size. */
  installable?: NativeEngineInstallable[];
  /** Installs and updates running on the host, or why the last one failed. */
  installs?: NativeEngineInstallProgress[];
  /** Newer versions of the CLIs the host runs from its store (older hosts omit it). */
  updates?: NativeEngineUpdate[];
  /** The engines the host signs in for the person; without it, Codex and Claude Code. */
  accountEngines?: NativeCodingEngine[];
  /** The sign-in methods each installed ACP CLI advertised. */
  signInMethods?: Partial<Record<AcpAgentEngine, NativeSignInMethod[]>>;
  /** ACP Registry distributions of missing ACP CLIs, installable or blocked with a reason. */
  registry?: NativeRegistryEngine[];
  /** Newer verifiable registry versions of the ACP CLIs the host runs from its store. */
  registryUpdates?: NativeRegistryUpdate[];
};

export interface AdapterContext {
  operationId: string;
  traceId: string;
  spaceId: string;
  userId: string;
  botId?: string;
  /** Display name of `botId`; names a new PC folder for that Mico, never authorizes anything. */
  botName?: string;
  runId?: string;
  /** Server-only hint for the read-only probe of a saved final quota segment. */
  resumeQuotaCheckpoint?: true;
  /** Server-selected conversation for page tools on a shared browser display. */
  browserThreadId?: string;
  /** Server-owned fence of the run's ephemeral Docker browser; never read from tool args. */
  routineBrowserFence?: number;
  /** Server-selected Boat display for one routine attempt. Never supplied by a tool. */
  routineDesktopId?: string;
  /** Owned independent Mico task conversation. */
  projectSessionId?: string;
  /**
   * Server-derived for a member's turn in its group's thread: the shared folder ids the group
   * has now (specs/group-shared-folders/spec.md). The PC grants only ids it holds for that group.
   */
  groupFolders?: { groupId: string; folders: Array<{ folderId: string; label: string }> };
  /** Resolved by the local Desktop host only, never received in a run request. */
  resolveOpenCodeProject?: () => Promise<string | undefined>;
  /**
   * Resolved by the local Desktop host only: the folder a native CLI works in for this run (the
   * linked project, else the Mico's own folder). Its presence also marks a run on the owner's PC.
   */
  resolveNativeWorkspace?: () => Promise<string | undefined>;
  /** Server-selected workspace for this run, including after Desktop reconnects. */
  cloudWorkspace?: { workerId: string; runFence: number };
  /** Server-derived from the owned Computer scope; never supplied by a client. */
  isolatedWorkspace?: boolean;
  /** True for the selected Desktop, false for a server assignment, absent for legacy callers. */
  desktopWorkspace?: boolean;
  /**
   * Server-derived: this Pi turn of a This PC Mico runs its loop on the server (it started while
   * its PC was away, specs/pc-away-work). Its computer is still the PC, reached call by call.
   */
  serverLoop?: boolean;
  pairedAntseedOwner?: { userId: string; spaceId: string; deviceId: string };
  targetDesktopDeviceKey?: string;
  /** Opaque fence for releasing a graphical screen without tearing down its replacement. */
  screenLeaseId?: string;
  /** Retain a completed run's screen for reuse by this bot. */
  keepScreenWarm?: boolean;
  /** When releasing a screen after cancel, also stop orphaned browser work on that screen. */
  cancelRunWork?: boolean;
  signal: AbortSignal;
  /** Local boot milestones and cumulative bytes read or files confirmed by the destination. */
  onComputerStartupProgress?: (
    progress:
      | { step: "recovery" | "ready" | "configured" }
      | { step: "hydrate"; bytes: number }
      | { step: "restore"; files: number; bytes: number },
  ) => void;
  /** Native-only planned restart notification; never part of a wire request. */
  onComputerUpdate?: (dispatched?: boolean) => void;
  /** Native-only: the turn reached the PC, so it can no longer be replayed. Never on the wire. */
  onDesktopRunDispatched?: () => void;
  /** Connected external accounts available to this run, including their owning connector. */
  connectedConnections?: ConnectedConnector[];
  /** @deprecated Prefer connectedConnections so providers with the same app slug cannot collide. */
  connectedProviders?: string[];
}

export interface ConnectedConnector {
  id: string;
  connectorId: string;
  externalId: string;
  displayName: string;
  providerRef?: string;
}

export interface AdapterDescriptor<TCapabilities> {
  id: string;
  contractVersion: string;
  adapterVersion: string;
  capabilities: TCapabilities;
}

/**
 * In-process OAuth material for a single agent run. Not part of any RPC or
 * persisted contract. Extra provider fields such as `accountId` are copied
 * through at runtime.
 */
export interface AgentModelOAuthCredential {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
}

/**
 * Why a stored OAuth credential is being dropped. `terminal-refresh-failure`
 * means the provider permanently rejected the refresh token; `account-changed`
 * means a refreshed token belongs to a different account than the stored one.
 */
export type ModelCredentialRetireReason = "terminal-refresh-failure" | "account-changed";

/**
 * Identity of the stored credential material whose refresh attempt triggered
 * retirement. Implementations compare access, refresh, and expiry to the secret
 * still on the credential row so a concurrently persisted newer credential —
 * same row rewritten by a successful refresh, or a reconnect — is not deleted
 * by the stale failure.
 */
export interface ModelCredentialFailedState {
  access: string;
  refresh: string;
  expires: number;
}

export interface PortableFile {
  path: string;
  content: Uint8Array;
  executable?: boolean;
  /** Required for replaceFile. Ordinary writeFile honors it only for shared group folders. */
  expectedSha256?: string;
}

export interface ComputerRef {
  id: string;
  botId: string;
  kind: SandboxKind;
  providerRef: string;
  /** True when the provider created an empty replacement rather than reconnecting existing state. */
  fresh?: boolean;
  /** True when this call started a stopped computer. Providers that cannot tell leave it unset. */
  started?: boolean;
}

export type WorkspaceDirectoryRequest =
  | { action: "ensure"; paths: string[] }
  | { action: "list" }
  | { action: "remove"; parent: ".browser-profiles" | "bots"; names: string[] };

export interface CommandRequest {
  /** An explicit shell request for the current Desktop turn’s metered model. */
  useLocalModel?: boolean;
  /** Stable effect identity on a capable native host; repeating it only reattaches. */
  commandId?: string;
  executionId?: string;
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Remove these variables after all environment overlays, including inherited values. */
  unsetEnv?: string[];
  pty?: boolean;
  /** Runtime budget; also the idle budget when searchProgress is present. */
  timeoutMs?: number;
  /** Optional bounded search extension, driven only by new result locations. */
  searchProgress?: { maxMs: number; roots: string[] };
  /**
   * The turn's network policy for an OS command sandbox on a native host. "deny" wins over the
   * owner's setting; hosts without a sandbox ignore it (specs/agent-command-sandbox/spec.md).
   */
  network?: "allow" | "deny";
}

export type ProcessEvent =
  | { type: "stdout"; data: string }
  | { type: "stderr"; data: string }
  | { type: "exit"; code: number };

export interface ScreenRequest {
  view: "stream" | "snapshot";
  /** Request a separately authorized control stream instead of the read-only viewer. */
  interactive?: boolean;
  /** Fences an interactive stream so an older lease cannot revoke its replacement. */
  controlToken?: string;
}

export interface TerminalRequest {
  /** The active screen control token; a terminal exists only while the user holds control. */
  controlToken: string;
  /** Workspace-relative starting directory. */
  cwd?: string;
}

export interface ScreenSession {
  /** Provider credentials for the server proxy only; never return these to clients. */
  headers?: Record<string, string>;
  url: string | null;
  mimeType: string;
  close(): Promise<void>;
}

export type ComputerInput =
  | { kind: "key"; key: string; modifiers?: string[] }
  | {
      kind: "pointer";
      x: number;
      y: number;
      button?: "left" | "right";
      type: "move" | "down" | "up" | "click";
    }
  | { kind: "clipboard"; text: string };

export type ComputerAction =
  | ComputerInput
  | { kind: "scroll"; direction: "up" | "down"; amount?: number }
  | { kind: "wait"; ms: number }
  | { kind: "open"; path: string }
  | { kind: "launch"; application: string; uri?: string }
  | { kind: "focus"; application: string; uri?: string };

export interface ComputerObservation {
  frameId: string;
  capturedAt: string;
  mimeType: "image/png" | "image/jpeg";
  image: Uint8Array;
  width: number;
  height: number;
  cursor?: { x: number; y: number };
  activeWindow?: { id: string; title?: string };
}

export interface ComputerActionRequest {
  actions: ComputerAction[];
  observe?: boolean;
  settleMs?: number;
}

export interface ComputerActionResult {
  completed: number;
  observation?: ComputerObservation;
}

export interface ComputerFileEntry {
  path: string;
  kind: "file" | "dir";
  size: number;
  executable?: boolean;
}

export type AgentToolResultContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" };

/** A provider-neutral tool result an agent runtime can forward without flattening images. */
export interface AgentToolExecutionResult {
  kind: "agent_tool_result";
  content: AgentToolResultContent[];
  details: unknown;
}

/** Hooks for a tool call that can report output before it returns. */
export interface AgentToolExecutionObserver {
  /**
   * A shell command has already produced output and is still running.
   * Resolves with the final redacted result when the process exits.
   */
  onShellStillRunning?: (
    completion: Promise<{ stdout: string; stderr: string; code: number }>,
  ) => void;
  /**
   * Aborted when the person's message waits for this turn. A running shell command then
   * returns what it printed so far and keeps running in the background (it is not killed),
   * so the turn can take the message; its final output arrives as for any background command.
   */
  yieldSignal?: AbortSignal;
}

/** Ephemeral completion data for audit hooks; result contents must be redacted before persistence. */
export interface AgentToolCompletion {
  name: string;
  executionId: string;
  durationMs: number;
  result?: unknown;
  error?: unknown;
  paused?: boolean;
}

export interface ControlLeaseRef {
  leaseId: string;
  holder: "user" | "bot";
  fence: number;
}

export interface SnapshotRef {
  id: string;
  createdAt: string;
}

export interface SandboxCapabilities {
  graphical: boolean;
  pty: boolean;
  snapshots: boolean;
  takeover: boolean;
  persistentHome: boolean;
  /** Distinct graphical screens for concurrent Team bots on one computer. */
  multiScreen?: boolean;
}

export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Declared effect. `false` forces approval; `true` never relaxes the name-based gate. */
  readOnly?: boolean;
  /** In-process routing metadata. It is never exposed to the model. */
  route?: ConnectorRoute;
}

export interface ConnectorRoute {
  connectorId: string;
  toolName: string;
  resourceId?: string;
  resourceRevision?: string | number;
  /** Source label for lazy catalog name indexes. Never exposed as a model schema field. */
  catalogGroup?: string;
}

export interface ConnectorCall {
  tool: string;
  args: Record<string, unknown>;
  connectionId?: string;
  executionId: string;
  route?: ConnectorRoute;
}

export type ConnectorEvent =
  | { type: "log"; message: string }
  | { type: "result"; data: unknown }
  | { type: "error"; message: string; logIds?: string[]; /** Stable machine-readable reason, when one exists. */ code?: string };

export interface ConnectorCapabilities {
  discover: boolean;
  oauth: boolean;
  secretsBrokered: boolean;
}

export type ConnectorCatalogItem = ConnectionCatalogItem;

export interface MemoryReadRequest {
  taskThreadId?: string;
  includeGeneral?: boolean;
  scope: "bot" | "user";
  botId?: string;
  path?: string;
}

export interface MemorySnapshot {
  documents: Array<{
    id: string;
    path: string;
    content: string;
    revision: number;
    updatedAt?: string;
    inclusion?: "essential" | "searchable";
    taskThreadId?: string | null;
    userControlled?: boolean;
  }>;
}

export interface MemorySearchRequest {
  taskThreadId?: string;
  includeGeneral?: boolean;
  limit?: number;
  query: string;
  scope: "bot" | "user" | "all";
  botId?: string;
}

export interface MemorySearchResult {
  id?: string;
  scope?: "bot" | "user";
  taskThreadId?: string | null;
  path: string;
  snippet: string;
  score: number;
}

/** A full-document save lost the race to another writer. The caller should read again. */
export const MEMORY_REVISION_CONFLICT_ERROR =
  "Shared memory changed since it was read. Read the latest version and save again.";

export interface MemoryCommitRequest {
  inclusion?: "essential" | "searchable";
  selectionByUser?: boolean;
  taskThreadId?: string | null;
  scope: "bot" | "user";
  botId?: string;
  path: string;
  content: string;
  /** When set, commit fails if the live document revision is no longer this value. */
  expectedRevision?: number;
  sourceRunId?: string;
  sourceThreadId?: string;
  /** Automatic reviews may save only while their owned source snapshot is current. */
  sourceContext?: { generation: number; startSeq: number; nextSeq: number };
}

export interface MemoryRemoveRequest {
  /** When set, only this exact document is removed, never a newer one at the same path. */
  id?: string;
  scope: "bot" | "user";
  botId?: string;
  path: string;
}

export interface MemoryRevision {
  id: string;
  path: string;
  revision: number;
  content: string;
}

export interface MemoryExportRequest {
  scope: "bot" | "user" | "all";
  botId?: string;
}

export interface MemoryCapabilities {
  search: boolean;
  revisions: boolean;
  markdownPortable: boolean;
}

export type DurableMemoryScope = "isolated" | "shared";

export interface SemanticMemoryCapabilities {
  recall: true;
  save: true;
  purgeHistory: true;
  sharedScope: true;
}

export interface SemanticMemoryResult {
  memory: string;
  score: number;
  updatedAt?: string;
  /** Stable provider id when the backend supports citation / forget. */
  id?: string;
  /** Attribution string preserved from the memory backend. */
  provenance?: string;
  /** Provider entity/namespace the fact was recalled from, when scoped. */
  entity?: string;
}

export interface SemanticMemoryForgetRequest {
  id: string;
  /** Same scope as recall: providers delete only facts inside these namespaces. */
  scope: DurableMemoryScope;
  botId: string;
  reason?: string;
  /** Entity/namespace from a prior recall citation, when the backend scopes deletes. */
  entity?: string;
}

export type SemanticMemoryResponse<T = void> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface SemanticMemoryRecallRequest {
  query: string;
  scope: DurableMemoryScope;
  botId: string;
  /** Omit until a thread has compacted history; the provider can then skip that namespace. */
  historyGeneration?: number;
  limit: number;
}

export interface SemanticMemorySaveRequest {
  content: string;
  scope: DurableMemoryScope;
  botId: string;
  source: { kind: "durable" } | { kind: "history"; generation: number };
}

export interface SemanticMemoryPurgeHistoryRequest {
  botId: string;
  generations: number[];
}

export type SemanticMemoryForgetResponse = SemanticMemoryResponse<{
  id: string;
  expired: boolean;
  reason: string | null;
}>;

export interface AgentInputImage {
  name: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  data: Uint8Array;
}

export interface AgentSteeringMessage {
  id: string;
  messageId: string;
  text: string;
  /** Persisted history text before attachment paths are appended. */
  historyText?: string;
  images?: AgentInputImage[];
}

/** Adapter-supplied cache policy metadata; absent fields mean unknown. */
export type CacheCapabilities = ConnectionCacheCapabilities;

export interface AgentRunModel {
  /** Scoped inference stream only; the owned Desktop never receives provider credentials. */
  desktopTransport?: {
    model: Record<string, unknown>;
    /**
     * `accept.firstBatch` asks the cloud to answer with the first events already read,
     * saving one relay round trip per model call. Older servers ignore it and omit `first`.
     * `accept.push` is a one-way PC callback: a server that supports it sends every later batch
     * there, numbered from 1, instead of waiting for reads, and answers `pushed: true`; a failed
     * stream ends with `{ failed: true }`. Older servers ignore it and the PC reads as before.
     */
    open(context: unknown, options: Record<string, unknown>, accept?: {
      firstBatch?: boolean;
      push?: (seq: number, batch: { events: unknown[]; done: boolean; result?: unknown } | { failed: true }) => unknown;
    }): Promise<{
      read(): Promise<{ events: unknown[]; done: boolean; result?: unknown }>;
      cancel(): Promise<void>;
      first?: { events: unknown[]; done: boolean; result?: unknown };
      pushed?: true;
    }>;
  };
  /** Server-side spending authorization, carried with the resolved credential. */
  callObserver?: ModelCallObserver;
  cacheCapabilities?: CacheCapabilities;
  provider: string;
  id: string;
  /** Opaque id of the stored connection serving it, so a model can fall back to another account. */
  connectionId?: string;
  pairedAntseed?: { reference: string; deviceKey: string };
  apiKey?: string;
  /** Cloudflare account id stored with a gateway BYOK credential. */
  accountId?: string;
  /** Cloudflare AI Gateway id stored with a gateway BYOK credential. */
  gatewayId?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  reservePendingBackup?: (micros: number) => Promise<boolean>;
  /** The connection owner may reach a private or loopback `baseUrl`; absent means deny. */
  allowPrivateEndpoint?: boolean;
  /** Whether this custom connection accepts standard reasoning_effort. */
  reasoning?: boolean;
  /** Whether this custom connection accepts image input. */
  acceptsImages?: boolean;
  /** Maximum number of image inputs the model connection accepts in one request. */
  maxImagesPerPrompt?: number;
  /** Maximum completion tokens sent to the model endpoint. */
  maxTokens?: number;
  /** Generic connection context window, overriding catalog limits when configured. */
  contextWindow?: number;
  /** Preferred thinking effort for reasoning models; clamped to the model’s supported set. */
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
  /** In-process OAuth credential from the encrypted store for this run. */
  oauth?: {
    credential: AgentModelOAuthCredential;
    /** Re-read under the connection lock and persist before retrying an expired session. */
    renew?: (rejectedAccess: string, signal: AbortSignal) => Promise<AgentModelOAuthCredential | undefined>;
    persist?: (credential: AgentModelOAuthCredential) => Promise<void>;
    /** Drop the stored credential after a terminal provider rejection. */
    retire?: (
      reason: ModelCredentialRetireReason,
      detail?: string,
      failed?: ModelCredentialFailedState,
    ) => Promise<boolean | undefined>;
  };
}

export type AgentContextStrategy = "current" | "retrieval" | "snapshots" | "cache-aware";
export const DEFAULT_CONTEXT_STRATEGY: AgentContextStrategy = "retrieval";

export interface DesktopToolModelInput {
  system?: string;
  messages: { role: "user" | "assistant"; text: string }[];
  maxTokens: number;
}

export interface DesktopToolModelTransport {
  modelId: string;
  open(input: DesktopToolModelInput): ReturnType<NonNullable<AgentRunModel["desktopTransport"]>["open"]>;
}
export interface AgentRunRequest {
  /** Producer only. DesktopAgentRuntime replaces it with the scoped callback. */
  desktopToolGrant?: AgentRunModel;
  desktopToolModel?: DesktopToolModelTransport;
  /** Request metadata only; never grants new permissions or replays tools. */
  workState?: unknown;
  /** The original request has a durable dependency and stays open for its result. */
  waitingForTasks?: boolean;
  saveWorkState?: (state: unknown) => Promise<void>;
  /** Bounded, tool-free review. A task or a returned result may still need work before the first tool. */
  finishCheck?: "interactive" | "task" | "returned-work" | "peer-request";
  /** False disables discretionary extra turns. Active commands and their receipts still finish. */
  autoContinue?: boolean;
  /**
   * This turn closes a person's request after delegated or Mico-to-Mico work came back: an
   * empty or NO_RESPONSE answer is asked once for the final report.
   */
  closingReport?: true;
  /** Ask the executing engine to predict the next message after a completed user turn. */
  suggestNextPrompt?: true;
  /** Bounded visible chat text for engines without a safe same-session sampling API. */
  nextPromptContext?: { role: "user" | "assistant"; text: string }[];
  /** Receives a detached prediction after the turn ends; the turn never waits for it. */
  onNextPrompt?: (text: string | null) => void | Promise<void>;
  agentEngine?: AgentEngine;
  nativeConfig?: Bot["nativeConfig"];
  /** Another engine ran this conversation since the saved native session. */
  resetNativeSession?: boolean;
  /** Awaited producer-side accounting, independent of event-consumer cancellation. */
  onUsage?: (event: Extract<AgentRuntimeEvent, { type: "usage" }>) => void | Promise<void>;
  contextStrategy?: AgentContextStrategy;
  /** Exclusive workflow cost bucket; retrieval tool turns are detected for answer calls. */
  usageOperationKind?: UsageOperationKind;
  botId: string;
  threadId: string;
  runId: string;
  routineId?: string | null;
  sourceMessageId?: string | null;
  /** The executor has restricted this turn to exclusive creation of a literal note. */
  deviceCreateOnly?: true;
  /** The executor has restricted this turn to a checked, literal note edit. */
  deviceEditOnly?: true;
  prompt: string;
  instructions: string;
  history: Array<{
    id?: string;
    createdAt?: string;
    role: "user" | "assistant" | "system";
    content: string;
    /** Images attached to this message, hydrated only for recent user turns. */
    images?: AgentInputImage[];
  }>;
  currentTurnImages?: AgentInputImage[];
  tools: ConnectorTool[];
  /** Keep these already-authorized tools visible when the runtime pages the catalog. */
  eagerToolNames?: readonly string[];
  model: AgentRunModel;
  /** Ordered, user-selected models eligible after provider unavailability. */
  fallbackModels?: Array<Pick<AgentRunModel, "provider" | "id" | "connectionId">>;
  /** Fixed Desktop receipts for the ordinary backup and the final continuation after two quotas. */
  nativeSignInBackup?: true | "after-pc-quota";
  /** Resolve one configured backup lazily so healthy primary turns do no extra auth work. */
  resolveFallbackModel?: (
    provider: string,
    modelId: string,
    connectionId?: string,
  ) => Promise<AgentRunModel>;
  /** Persist the selected backup against the active run lease before requesting it. */
  onModelChange?: (provider: string, modelId: string, connectionId?: string, checkpoint?: string, primaryQuotaResetAt?: number) => Promise<void>;
  /** An explicit provider reset with a settled transcript from the current turn. */
  onQuotaWait?: (resetAt: number, checkpoint: string) => Promise<void>;
  requireBackupApproval?: boolean;
  /** Exact target already approved for the persisted turn checkpoint. */
  approvedBackup?: Pick<AgentRunModel, "provider" | "id" | "connectionId">;
  /** Resolve an explicitly requested helper model within the active user and space scope. */
  resolveModel?: (provider: string, modelId: string) => Promise<AgentRunModel>;
  resumeFromCheckpoint?: string;
  /** Opaque runtime transcript, persisted only on the server. */
  turnCheckpoint?: string;
  /** Cheap per-call capture; serialize only when persisting that call’s human pause. */
  onCheckpoint?: (capture: () => string, executionId: string) => Promise<void>;
  /** Human answer or takeover outcome for the pending interaction. Never secret input. */
  resumeToolResult?: { content: Array<{ type: "text"; text: string }> };
  script?: ScriptedTurn[];
  /**
   * FYI bot-message wakes and scheduled routines may finish with no text.
   * When set, skip synthetic empty-turn fallbacks (including after tools).
   */
  allowSilentEmpty?: boolean;
  /** Temporary read-only generations must not be written to session transcripts. */
  ephemeral?: boolean;
  /**
   * The turn carries text from other private conversations (the evening check of open loops): it is
   * never written to session transcripts, and telemetry exports only its metadata, never prompts,
   * responses or tool content, whatever the capture settings say. Its compaction calls inherit it.
   */
  privateContent?: boolean;
  /**
   * Awaited before every model call of this turn (main agent, helpers, finish checks and
   * compaction), before any Credit reservation or request. Rejecting stops that call: it fails
   * without reaching the model. The caller decides how its turn then ends.
   */
  beforeModelCall?: () => Promise<void>;
  /** Contextual fallback when a non-silent run produces no written response. */
  emptyResponseText?: string;
  executeTool?: (
    name: string,
    args: Record<string, unknown>,
    executionId: string,
    route?: ConnectorRoute,
    observer?: AgentToolExecutionObserver,
  ) => Promise<unknown>;
  /** Called after a tool returns; implementations must not persist raw result contents. */
  onToolCompleted?: (completion: AgentToolCompletion) => Promise<void> | void;
  /** Atomically claim durable user steering at the runtime's next safe turn boundary. */
  claimSteering?: (seenIds: string[]) => Promise<AgentSteeringMessage[]>;
  /** Whether a message for this turn waits to be claimed (read only; claims nothing). */
  steeringPending?: () => Promise<boolean>;
}

export interface ScriptedTurn {
  assistant?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  ask?: { text: string; detail?: string; actions?: Array<{ id: string; label: string }>; location?: true };
  takeover?: { reason: string };
  files?: Array<{ path: string; content: string }>;
  memory?: Array<{ scope: "bot" | "user"; path: string; content: string }>;
  complete?: boolean;
}

/** Provider-neutral per-call measurements. Null means unavailable, never free/zero.
 * Input excludes cache buckets. Reasoning is already included in output.
 */
export interface AgentUsage {
  providerRequestId?: string | null;
  operationKind?: UsageOperationKind;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  cacheWrite1hTokens?: number | null;
  reasoningTokens?: number | null;
  totalTokens?: number | null;
  costUsd?: number | null;
  costSource?: string | null;
  pricingVersion?: string | null;
  pricingSnapshot?: Record<string, unknown> | null;
  usageSource?: string | null;
}

export type UsageOperationKind = "answer" | "setup" | "retrieval" | "subagent" | "compaction";

export interface ModelCallObserver {
  beforeCall(call: {
    callId?: string;
    runId?: string;
    operationKind?: UsageOperationKind;
    provider: string;
    modelId: string;
    inputTokensEstimate: number;
    maxOutputTokens: number;
    /** Conservative dollar bound from the resolved model pricing; absent means unknown. */
    maxCostUsd?: number;
    /** Explicit adapter-known write bucket required by this request, not a billing prediction. */
    cacheWriteRetention?: "1h";
  }): string | Promise<string>;
  afterCall(reservationId: string, usage: AgentUsage | null): void | Promise<void>;
  onRequestId?(reservationId: string, providerRequestId: string): void | Promise<void>;
}

export type AgentRuntimeEvent =
  /**
   * Assistant text. `replace` means a retried stream restarted the answer: drop
   * the partial text shown so far instead of appending to it.
   */
  | { type: "text"; text: string; replace?: boolean }
  /** A new assistant message starts; its text does not continue the previous text. */
  | { type: "turn" }
  | {
      type: "progress";
      text: string;
      /** Provider-generated tool status rather than assistant-authored narration. */
      activity?: true;
      /** Resume the provider silence clock without adding visible progress or resetting tool guards. */
      nativeClock?: "turn-start" | "tool-finished";
      /** The turn waits for its own background work (a command still running) to finish. */
      waiting?: "background";
    }
  | { type: "tool"; name: string; args: Record<string, unknown>; executionId: string }
  | {
      type: "ask";
      questions?: AgentQuestion[];
      executionId?: string;
      text: string;
      detail?: string;
      actions?: Array<{ id: string; label: string }>;
      /** A plan card's steps (acknowledge_request); the executor adds its auto-start time. */
      plan?: { steps: Array<{ label: string; text: string }> };
      /** A one-time location request (ask_location): the card asks for a place, not a reply. */
      location?: true;
      /** An app launch card (offer_app): the person adjusts the card and approves, or dismisses it. */
      appLaunch?: import("@mycellios/contracts").AppLaunchAsk;
    }
  | { type: "takeover"; reason: string; executionId?: string }
  | ({
      type: "usage";
      /** Producer-side onUsage completed; consumers must not account it again. */
      accounted?: boolean;
      provider: string;
      model: string;
      callId?: string;
      operationKind?: UsageOperationKind;
      agentId?: string;
    } & AgentUsage)
  | { type: "checkpoint"; blob: string }
  | {
      type: "subagent";
      agentId: string;
      name: string;
      task: string;
      status: "running" | "completed" | "failed";
      progress?: string;
      result?: string;
    }
  | { type: "done"; text?: string; nextPrompt?: string | null; nextPromptPending?: true };

export interface AgentRuntimeCapabilities {
  streaming: boolean;
  compaction: boolean;
  tools: boolean;
  scripted: boolean;
}

export interface VoiceInfo {
  id: string;
  label: string;
  description?: string;
}

export interface SpeechClip {
  bytes: Uint8Array;
  mimeType: "audio/mpeg" | "audio/wav" | "audio/ogg";
}

export interface VoiceCapabilities {
  catalog: boolean;
  synthesize: boolean;
  transcribe: boolean;
}

export interface VoiceVerifyResult {
  ok: boolean;
  message?: string;
}

export interface VoiceSynthesizeRequest {
  text: string;
  voiceId: string;
  apiKey: string;
  /** Connection speech model. Fish uses this, then `FISH_TTS_MODEL`, then s2.1-pro. */
  model?: string;
  signal?: AbortSignal;
}

export interface VoiceTranscribeRequest {
  audio: Uint8Array;
  mimeType: string;
  apiKey: string;
  /**
   * Language of the recording, as a BCP-47 tag or an ISO 639-1 code. Providers treat it
   * as a hint: Fish Audio guesses when it is missing, and a wrong guess turns speech in
   * one language into lookalike words of another.
   */
  language?: string;
  /**
   * Names the recording is likely to contain (the Mico, its teammates, the product). Providers
   * that accept a prompt use it to spell them right; others ignore it.
   */
  vocabulary?: readonly string[];
  signal?: AbortSignal;
}

export interface BackgroundJobPayloads {
  "run.continue": { runId: string };
  "routine.wakeup": { routineId: string; scheduledFor: string };
  /** Run a failed routine run once more; the payload names the failed run. */
  "routine.retry": { runId: string };
  "computer.sleep": { computerId: string };
  /** Copy a PC's workspace to the server after its turn, once no run is using it. */
  "computer.checkpoint": { computerId: string; botId: string; runId?: string };
  "computer.update": { updateId: string };
  "computer.control-expire": { computerId: string; leaseId: string };
  "skill.teaching-expire": { skillId: string };
  /** The bot's call rang out: mark it missed if nobody answered. */
  "call.expire": { threadId: string; callId: string };
  "plan.autostart": { runId: string };
  "history.compact": {
    threadId: string;
    manual?: { generation: number; nextSeq: number; cursor: number | null };
    /**
     * Proactive compaction of an idle thread: `manual` holds the snapshot taken when the
     * thread went idle, and the job also requires its history to be above a token threshold.
     */
    idle?: boolean;
  };
  "memory.review": { threadId: string; followUp?: "review" | "alert" | "assist" };
  /** Finish a conversation delete whose undo window has passed; a restored one is left alone. */
  "thread.delete": { threadId: string };
  "messaging.deliver": { runId?: string };
  "messaging.credential-cleanup": { installationId: string; ref: string };
  /** Reconcile durable remote-agent intent; scope is loaded from the database. */
  "cloud_agent.poll": { agentId: string };
  /** Check a watched T3 Code thread on the owner's PC; scope is loaded from the database. */
  "t3_code.poll": { watchId: string };
  /** Read an Expo push receipt; the token is identified by its digest, never stored. */
  "webpush.deliver": { id: string };
  "push.receipt": { userId: string; ticketId: string; tokenDigest: string };
}

export type BackgroundJobName = keyof BackgroundJobPayloads;

export type BackgroundJob = {
  [Name in BackgroundJobName]: {
    name: Name;
    payload: BackgroundJobPayloads[Name];
    availableAt?: Date;
    replaceKey?: string;
    /**
     * Leave an existing job with `replaceKey` alone while it still has attempts
     * left, including one waiting out backoff. An exhausted or missing job is
     * replaced. Omit to replace, which is what an explicit continue does.
     */
    keepExisting?: boolean;
    /**
     * With `keepExisting`, still replace a job a worker locked at or before this
     * time. A worker that died never unlocks its job, so it would never run again.
     */
    replaceLockedBefore?: Date;
    /** Cap retried executions; omit to use the job queue's default. */
    maxAttempts?: number;
  };
}[BackgroundJobName];

export interface BackgroundJobExecution {
  /** Release the dispatch slot only after durable run ownership and heartbeat setup. */
  onRunStarted(): void;
}

export type BackgroundJobHandlers = {
  [Name in BackgroundJobName]: (
    payload: BackgroundJobPayloads[Name],
    execution?: BackgroundJobExecution,
  ) => Promise<void>;
};

export interface SecretRecord {
  id: string;
  /** Opaque reference; persisted in the existing ciphertext column. */
  ref: string;
  ciphertext: string;
}

export type SecretContext = string | { recordId: string; signal?: AbortSignal };
export interface SecretPutOptions {
  recordId?: string;
  ephemeral?: boolean;
}
export type SecretChangeListener = (ref: string) => void;

export interface ArtifactPut {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface NotificationMessage {
  silent?: boolean;
  requestReminder?: { batchId: string; count: number };
  /** Opaque fingerprint of an approved, non-photo preview. Never an image or URL. */
  avatarVersion?: string;
  /** The run whose saved reply an immediate proactive look notice opens. */
  lookRunId?: string;
  /** A committed private follow-up message, never a synthetic model run. */
  followUpMessageId?: string;
  suggestion?: boolean;
  /** Explicit scheduled follow-up, independent of model execution. */
  taskReminder?: { id: string; at: string };
  /**
   * A PC that work has waited for (kind `pc_away`, no run): the notice row in pc_away_notices.
   * Its id is also the requestId, so the PC's return closes the notice on every device.
   */
  pcAway?: { noticeId: string };
  /**
   * Delegated work that has not started 10 minutes after it could (kind `not_started`, no run of
   * its own): the task id, which is also the requestId (specs/mico-progress).
   */
  workNotStarted?: { taskId: string };
  kind: NotificationKind;
  title: string;
  body: string;
  botId: string;
  threadId: string;
  /** Group chat that owns threadId, so a tap does not open the bot's direct thread. */
  groupId?: string;
  /** Explicit private conversation; never infer this from a legacy threadId. */
  taskThreadId?: string;
  /** A Mico's own task conversation that is not a routine's: the task-replies switch applies. */
  taskConversation?: boolean;
  /** The waiting event a question or takeover notice is about, so other devices can close it. */
  requestId?: string;
  /** Latest chat message covered by a reply notice, used to suppress it after a confirmed read. */
  throughSeq?: number;
  /** Unread chats to show on the app icon, when the sender knows them. */
  badge?: number;
}

/**
 * A question or takeover notice whose request was answered or ended, or a `pc_away` notice whose
 * PC returned; other devices close it.
 */
export interface NotificationDismissal {
  userId: string;
  spaceId: string;
  botId: string;
  threadId: string;
  requestId: string;
}

/** A product-authored transactional email, independent of its delivery vendor. */
export interface TransactionalEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export type MessagingReceipt = "typing" | "reaction";

export interface MessagingCapabilities {
  direct: boolean;
  groups: boolean;
  receipt: MessagingReceipt | null;
  /** Sends image and file attachments. Absent means replies go out as text only. */
  files?: boolean;
}

/** One messaging platform behind the chat surface (sendblue, slack, …). */
export interface MessagingPlatformDescriptor {
  provider: string;
  capabilities: MessagingCapabilities;
  /** The line people message to reach this deployment (a phone number), when it has one. */
  address?: string;
  /**
   * Reached only through people's own bots (Discord, each connected in its own settings
   * section); there is no deployment line to send a link code to.
   */
  installedOnly?: boolean;
}

/** Send into an existing conversation, addressed by its opaque thread id. */
export interface MessagingSendRequest {
  threadId: string;
  body: string;
  /** Stable key so retries of the same logical send can be deduped upstream. */
  idempotencyKey?: string;
  /** A file to post as this message; only sent to platforms with the `files` capability. */
  attachment?: MessagingOutboundAttachment;
}

/** An outbound file, already read from the artifact store. */
export interface MessagingOutboundAttachment {
  name: string;
  mimeType: string;
  data: Uint8Array;
}

export interface MessagingSendResult {
  handle: string;
}

/** Provider-neutral inbound message after platform webhook parsing. */
export type TeamChatMessageKind = "direct" | "mention" | "ambient";

export interface MessagingInboundMessage {
  type: "message";
  provider: string;
  /** Per-message transport when one provider spans multiple networks (for example SMS vs RCS). */
  transport?: string;
  /** Provider message id; drives replay-safe client nonces downstream. */
  handle: string;
  /** Opaque conversation id — pass back to sendToThread to reply. */
  threadId: string;
  /** True for a 1:1 conversation with the deployment's line/bot. */
  isDirect: boolean;
  /** Sender address within the provider (E.164, Slack user id, …). */
  from: string;
  /** Sender display name when the platform provides one. */
  fromLabel: string | null;
  /** Group/channel display name; null for DMs or when unknown. */
  channelName: string | null;
  /** Group roster addresses when the platform reports them; often empty. */
  participants: string[];
  content: string;
  mediaUrl: string | null;
  /** Files the platform only serves to the bot's credentials (Slack url_private, …). */
  attachments?: MessagingInboundAttachment[];
  /** The platform reports that this group message @-mentions the bot. */
  mentionsBot?: boolean;
  /** Team-room workspace/team id when the platform reports one (Slack team_id, …). */
  workspaceId?: string;
  /** Trusted installation owner, attached only after webhook verification. */
  installationId?: string;
  installationSpaceId?: string;
  installationBotId?: string;
  /** The installation answers only as installationBotId (a person's own Discord bot). */
  installationBotOnly?: boolean;
  /**
   * Only the installation's owner can write to it (a WhatsApp agent): the first sender
   * is that owner and links without a code.
   */
  installationOwnerOnly?: boolean;
  /**
   * A command from the platform's own command menu (Discord /link, /new, /stop) in a direct
   * conversation; `content` holds the /link code and is otherwise empty.
   */
  command?: "link" | "new" | "stop";
  /**
   * Answers the person privately where they ran `command`, when the platform is still waiting
   * for that answer. Never carries anything but the reply text.
   */
  reply?: (text: string) => void;
  /** Stable conversation key within the workspace (channel id, DM key, …). */
  conversationKey?: string;
  /** How this message should engage the team-chat bot. */
  kind?: TeamChatMessageKind;
  /** Provider thread id for in-channel replies (Slack thread_ts); null for channel root. */
  replyThreadId?: string | null;
  /** True when the sender is another bot/app. */
  senderIsBot?: boolean;
  /** Display names for room participants when the platform reports them. */
  participantNames?: string[];
}

/** An inbound file whose bytes are fetched with the platform's own credentials. */
export interface MessagingInboundAttachment {
  name: string;
  mimeType: string;
  /** Size the platform reported, when known. */
  size?: number;
  fetch: () => Promise<Uint8Array>;
}

/** Provider-neutral inbound team/external room message for TeamChatBridge. */
export interface TeamChatInboundMessage {
  eventId: string;
  workspaceId: string;
  kind: TeamChatMessageKind;
  conversationType?: "im" | "channel" | "group" | "mpim";
  conversationKey: string;
  /** Messaging threadId used with sendToThread. */
  conversationId: string;
  conversationName?: string;
  participantNames?: string[];
  replyThreadId: string | null;
  senderId: string;
  senderName: string;
  senderIsBot?: boolean;
  content: string;
  attachments?: MessagingInboundAttachment[];
}

export interface TeamChatSendRequest {
  conversationId: string;
  replyThreadId: string | null;
  content: string;
  idempotencyKey?: string;
}

export interface TeamChatSendResult {
  handle: string;
}

/** Provider-neutral outbound delivery status after platform webhook parsing. */
export interface MessagingOutboundStatus {
  type: "status";
  provider: string;
  handle: string;
  status: string;
}

export type MessagingInboundEvent = MessagingInboundMessage | MessagingOutboundStatus;

export interface WebSearchCapabilities {
  search: boolean;
  /** True when results come from the active model’s native search, not a third-party API. */
  native?: boolean;
  /** True when search works without a hosted search vendor or API key. */
  keyless?: boolean;
}

export interface WebFetchCapabilities {
  fetch: boolean;
  /** True when readable extraction runs without executing page JavaScript. */
  readability: boolean;
}

export interface WebSearchRequest {
  query: string;
  maxResults?: number;
  signal?: AbortSignal;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchRequest {
  url: string;
  maxChars?: number;
  signal?: AbortSignal;
}

export interface WebFetchResult {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

/** Page-level browser on the bot computer (DOM refs), not a hosted browser vendor. */
export interface BrowserCapabilities {
  page: boolean;
  /** True when element refs from snapshot can be clicked or filled. */
  refs: boolean;
  /** True when the adapter runs without a hosted browser vendor or API key. */
  keyless?: boolean;
}

export interface BrowserNavigateRequest {
  url: string;
  signal?: AbortSignal;
}

export interface BrowserNavigateResult {
  url: string;
  title: string;
  /** The first snapshot of the page, when the browser took one with the navigation. */
  tree?: string;
  elements?: BrowserSnapshotNode[];
  loading?: boolean;
  next?: number;
  /** The page opened a dialog; nothing else runs on it until the dialog is answered. */
  dialog?: BrowserDialog;
  /** When set, the page tool could not operate; use computer_act instead. */
  fallback?: "computer_act";
  error?: string;
}

export interface BrowserSnapshotRequest {
  /** Reads a later part of a long page, as the previous snapshot's `next` names it. */
  from?: number;
  signal?: AbortSignal;
}

/** A JavaScript dialog a page opened. Its message is untrusted page text. */
export interface BrowserDialog {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultPrompt?: string;
  /** Only a person can answer it: no step of this Mico opened it, or it can no longer answer. */
  forPerson?: boolean;
}

export interface BrowserSnapshotNode {
  /** Stable element ref for browser_act (e.g. e12). */
  ref: string;
  role: string;
  name: string;
  value?: string;
  tag?: string;
}

export interface BrowserSnapshotResult {
  url: string;
  title: string;
  /** Compact accessibility-style tree for the model. */
  tree: string;
  elements: BrowserSnapshotNode[];
  /** The page was still loading or waiting on its own requests when it was captured. */
  loading?: boolean;
  /** The page continues: the part to read next with `from`. Refs of every part stay valid. */
  next?: number;
  dialog?: BrowserDialog;
  /** The computer's browser cannot do this yet; it needs a newer computer image. Nothing ran. */
  unsupported?: string;
  fallback?: "computer_act";
  error?: string;
}

export type BrowserActKind =
  | "click"
  | "fill"
  | "type"
  | "upload"
  | "press"
  | "scroll"
  | "hover"
  | "wait"
  | "dialog";

/** Step kinds a computer's page browser runs only when it reports the matching `act.<kind>` feature. */
export const BROWSER_ACT_FEATURE_KINDS = ["press", "scroll", "hover", "wait", "dialog"] as const;

/** Most files one upload step may attach. */
export const MAX_BROWSER_UPLOAD_FILES = 10;
/** Longest one wait step may wait, in seconds; the waits of one call share as much. */
export const MAX_BROWSER_WAIT_SECONDS = 15;
/** A long page is read in at most this many snapshot parts. */
export const MAX_BROWSER_SNAPSHOT_PARTS = 25;

export type BrowserWaitCondition = "text" | "gone" | "url" | "quiet";
export type BrowserScrollDirection = "up" | "down" | "left" | "right";

export type BrowserActStep =
  | { kind: "click"; ref: string }
  /** Attaches computer files to a file input without opening a native file chooser. */
  | { kind: "upload"; ref: string; paths: string[]; roots?: string[] }
  | {
      kind: "fill" | "type";
      ref: string;
      text: string;
      /** Refuse the step unless the page is on this origin when it is applied. */
      origin?: string;
      /** Which part of a saved login `text` is; a password is typed only into a password field. */
      field?: "username" | "password";
    }
  /** A real key press, such as Enter, Shift+Tab or Control+A, into ref or the focused element. */
  | { kind: "press"; key: string; ref?: string }
  /** Scrolls ref into view, or the page (or ref's own scroll area) by most of a screen. */
  | { kind: "scroll"; ref?: string; direction?: BrowserScrollDirection }
  /** Moves the real pointer over ref. */
  | { kind: "hover"; ref: string }
  /** Waits up to `timeout` seconds for text to appear or go, the address to change, or quiet. */
  | { kind: "wait"; until: BrowserWaitCondition; text?: string; timeout?: number }
  /** Answers the dialog an earlier step opened; `text` answers a prompt. */
  | { kind: "dialog"; accept: boolean; text?: string };

export interface BrowserActRequest {
  actions: BrowserActStep[];
  signal?: AbortSignal;
}

export interface BrowserActResult {
  ok: boolean;
  completed: number;
  /** An action may have taken effect before its response was lost. Observe before continuing. */
  uncertain?: boolean;
  url: string;
  title: string;
  /** Snapshot after the actions when available. */
  tree?: string;
  elements?: BrowserSnapshotNode[];
  /** The page was still loading or waiting on its own requests when that snapshot was taken. */
  loading?: boolean;
  next?: number;
  /** A step opened this dialog; the next call answers it with a dialog step. */
  dialog?: BrowserDialog;
  /** The step kind the computer's browser cannot run yet. The steps before it ran. */
  unsupported?: string;
  fallback?: "computer_act";
  error?: string;
}

/**
 * A sandbox must route these commands through its owned screen, never generic host execution.
 * `capabilities` reads what the computer's page helper supports without touching a tab; an older
 * helper or supervisor fails it, which means none of the optional features.
 */
export type PageBrowserCommand =
  | { command: "focus" | "close" }
  | { command: "capabilities" }
  | { command: "navigate"; url: string }
  | { command: "snapshot"; from?: number }
  | { command: "act"; actions: BrowserActStep[] };

export type PageBrowserResult = Partial<BrowserSnapshotResult & BrowserActResult> & {
  ok: boolean;
  /** Answers `capabilities`: names such as `act.press` or `snapshot.from`. */
  features?: string[];
};

/** Vendor-neutral status for a remote cloud coding agent. */
export type CloudAgentStatus = "running" | "finished" | "failed" | "cancelled" | "expired";

export interface CloudAgentCapabilities {
  launch: boolean;
  reply: boolean;
  cancel: boolean;
  /** True when the adapter never leaves the process (tests / Playwright). */
  offline?: boolean;
}

export type CloudAgentImage = { data: string; mimeType: string } | { url: string };

export interface CloudAgentLaunchRequest {
  /** Repeated launches with this key must resolve to the same remote agent. */
  idempotencyKey: string;
  prompt: string;
  repository?: string;
  images?: CloudAgentImage[];
  openPr?: boolean;
  signal?: AbortSignal;
}

export interface CloudAgentHandle {
  id: string;
  url: string;
  title: string;
  status: CloudAgentStatus;
  /** Latest remote run id when the vendor exposes one (needed for cancel). */
  latestRunId?: string;
}

export interface CloudAgentSnapshot {
  id: string;
  url: string;
  title: string;
  status: CloudAgentStatus;
  branch?: string;
  prUrl?: string;
  latestRunId?: string;
}

export interface CloudAgentReplyRequest {
  prompt: string;
  images?: CloudAgentImage[];
  signal?: AbortSignal;
}

/**
 * Optional auto-allow check for a consequential tool call. Core still runs when
 * no hosted verifier is configured; the LLM judge is the default adapter.
 */
export interface AutoReviewCapabilities {
  /** True when the adapter never leaves the process (tests / Playwright). */
  offline?: boolean;
  /** True when a hosted vendor key is not required. */
  keyless?: boolean;
}

export type AutoReviewDecision = "pass" | "ask" | "error";

export interface AutoReviewMatchingRule {
  effect: string;
  matchKind: string;
  matchValue: string;
}

export interface AutoReviewRequest {
  toolName: string;
  connectorKind: string;
  /** Caller must already redact secrets and sensitive keys. */
  args: Record<string, unknown>;
  userTask: string;
  botDescription: string;
  matchingRules: AutoReviewMatchingRule[];
  /**
   * A web_fetch to a site the run was not given. `args` is then only the full URL, and
   * `userTask` only the owner's own words (their message or the routine's instructions), never
   * tool results or inbound messages, so injected text cannot argue for the site.
   */
  newSite?: boolean;
}

export interface AutoReviewResult {
  decision: AutoReviewDecision;
  reason?: string;
  model: string;
}

/** Provider-neutral subscription state. Vendor-specific states map onto these. */
export type BillingSubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "incomplete"
  /** No access; the subscription resumes from the billing portal, so a new checkout would double-bill. */
  | "unpaid"
  | "paused"
  | "canceled";

export interface BillingPrice {
  /** Minor currency units, e.g. cents. */
  amount: number;
  currency: string;
  interval: "day" | "week" | "month" | "year";
  intervalCount: number;
}

/** Full subscription state for one billing customer, re-fetched from the provider on every sync. */
export interface BillingCreditPurchase {
  /** Stable provider payment identity, including any subsequent refund adjustment. */
  id: string;
  amountCents: number;
  /** Subscription service-period end; absent for non-expiring top-ups. */
  expiresAt?: string;
}

export interface BillingCreditCheckoutRequest {
  customerId: string;
  amountCents: number;
  monthly: boolean;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingSubscriptionSnapshot {
  creditAmountCents?: number;
  subscriptionId: string;
  subscriptionItemId: string;
  priceId: string;
  status: BillingSubscriptionStatus;
  seats: number;
  trialEndsAt: Date | null;
  currentPeriodEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  endedAt: Date | null;
}

export interface BillingCheckoutRequest {
  customerId: string;
  seats: number;
  /** Omitted when the customer has already used its trial. */
  trialDays?: number;
  successUrl: string;
  cancelUrl: string;
}

/** Optional provider adapter for recovering authoritative cost after an interrupted call. */
export interface ModelUsageLookup {
  provider: string;
  lookupUsage(providerRequestId: string): Promise<AgentUsage | null>;
}
