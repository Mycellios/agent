import type {
  AccountPlanLimit, ConnectionIdentity, NativeEngineAccountRequest, NativeEngineAccountResult, NativeEngineInstallRequest,
  NativeScreenRequest, NativeScreenResult,
  NativeEngineInstallResult,
} from "@mycellios/contracts";
import type {
  AdapterContext,
  AdapterDescriptor,
  AgentRunRequest,
  AgentRuntimeCapabilities,
  AgentRuntimeEvent,
  ArtifactPut,
  AutoReviewCapabilities,
  AutoReviewRequest,
  AutoReviewResult,
  BackgroundJob,
  BackgroundJobHandlers,
  BillingCheckoutRequest,
  BillingCreditCheckoutRequest,
  BillingCreditPurchase,
  BillingPrice,
  BillingSubscriptionSnapshot,
  BrowserActRequest,
  BrowserActResult,
  BrowserCapabilities,
  BrowserNavigateRequest,
  BrowserNavigateResult,
  BrowserSnapshotRequest,
  BrowserSnapshotResult,
  CloudAgentCapabilities,
  CloudAgentHandle,
  CloudAgentLaunchRequest,
  CloudAgentReplyRequest,
  CloudAgentSnapshot,
  CommandRequest,
  ComputerActionRequest,
  ComputerActionResult,
  ComputerFileEntry,
  ComputerInput,
  ComputerObservation,
  ComputerRef,
  ConnectorCall,
  ConnectorCapabilities,
  ConnectorCatalogItem,
  ConnectorEvent,
  ConnectorTool,
  ControlLeaseRef,
  MemoryCapabilities,
  MemoryCommitRequest,
  MemoryExportRequest,
  MemoryReadRequest,
  MemoryRemoveRequest,
  MemoryRevision,
  MemorySearchRequest,
  MemorySearchResult,
  MemorySnapshot,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingPlatformDescriptor,
  MessagingSendRequest,
  MessagingSendResult,
  NotificationDismissal,
  NotificationMessage,
  PageBrowserCommand,
  PageBrowserResult,
  PortableFile,
  ProcessEvent,
  SandboxCapabilities,
  ScreenRequest,
  ScreenSession,
  SecretChangeListener,
  SecretContext,
  SecretPutOptions,
  SecretRecord,
  SemanticMemoryCapabilities,
  SemanticMemoryForgetRequest,
  SemanticMemoryPurgeHistoryRequest,
  SemanticMemoryRecallRequest,
  SemanticMemoryResponse,
  SemanticMemoryResult,
  SemanticMemorySaveRequest,
  SnapshotRef,
  SpeechClip,
  TerminalRequest,
  TransactionalEmail,
  VoiceCapabilities,
  VoiceInfo,
  VoiceSynthesizeRequest,
  VoiceTranscribeRequest,
  VoiceVerifyResult,
  WebFetchCapabilities,
  WebFetchRequest,
  WebFetchResult,
  WebSearchCapabilities,
  WebSearchHit,
  WebSearchRequest,
  WorkspaceDirectoryRequest,
  NativeCodingEngine,
  NativeEngineState,
} from "./types.js";

export interface SandboxProvider {
  /** Human-only viewing and control on an owned Desktop, with permission granted on that PC. */
  nativeScreen?(computer: ComputerRef, request: NativeScreenRequest, context: AdapterContext): Promise<NativeScreenResult>;
  /** Read receipts on the already-authorized native computer, without executing work. */
  commandStatus?(computer: ComputerRef, commandId: string | undefined, context: AdapterContext): Promise<unknown>;
  /** True when every running minute is billed, so the active-lifetime cap applies. */
  billsWhileRunning?(computer: ComputerRef): boolean;
  /** Check admission before releasing control or discarding the current computer. */
  checkReplacement?(computer: ComputerRef, context: AdapterContext): Promise<void>;
  describe(): AdapterDescriptor<SandboxCapabilities>;
  /** Workspace directory operations for hosts without the standard Unix command tools. */
  workspaceDirectories?(
    computer: ComputerRef,
    request: WorkspaceDirectoryRequest,
    context: AdapterContext,
  ): Promise<string[]>;
  /** Read the installed coding engines from the owned Desktop without starting a workspace. */
  nativeEngines?(context: AdapterContext): Promise<NativeCodingEngine[] | undefined>;
  /** Same read as nativeEngines, plus signed-out engines and the CLIs' model catalogs. */
  nativeEngineState?(context: AdapterContext): Promise<NativeEngineState | undefined>;
  /** Signs one of the PC's CLIs in or out for the person; only hosts reporting `account` serve it. */
  nativeEngineAccount?(context: AdapterContext, request: NativeEngineAccountRequest): Promise<NativeEngineAccountResult>;
  /** Plan usage of the PC's signed-in CLIs (allowlisted limit fields only); older hosts refuse it. */
  nativeEngineUsage?(context: AdapterContext): Promise<{ codex?: AccountPlanLimit }>;
  /** Installs a missing CLI on the PC for the person; only hosts reporting `install` serve it. */
  nativeEngineInstall?(context: AdapterContext, request: NativeEngineInstallRequest): Promise<NativeEngineInstallResult>;
  /** Native command environment; omitted for providers with a fixed container environment. */
  environment?(
    computer: ComputerRef,
    context: AdapterContext,
  ): Promise<{ platform: string; home: string; shell: string; workspace?: string; projectPath?: string; projectRoot?: boolean; runtimeExecutable?: string; durableCommands?: boolean; desktopToolModels?: 1; projectSessionId?: string; taskIsolation?: "worktree-v1"; appControl?: boolean; passwordManager?: 1; t3Code?: 1; animationVideo?: 1; animationHostId?: string; nativeEngines?: NativeCodingEngine[]; groupFolders?: Array<{ folderId: string; label: string; path: string }> } | undefined>;
  /** Optional live browser on the same leased screen as observe/act. */
  pageBrowser?(
    computer: ComputerRef,
    request: PageBrowserCommand,
    context: AdapterContext,
  ): Promise<PageBrowserResult>;
  /**
   * Accessibility control of the applications on the owner's own PC. Only the Desktop host
   * implements it, and only while the owner's separate consent is on; it validates requests.
   */
  appControl?(computer: ComputerRef, request: Record<string, unknown>, context: AdapterContext): Promise<unknown>;
  /**
   * Password manager items on the owner's own PC: find one by title, or use one field in the
   * run's next commands after the owner's native prompt. Only the Desktop host implements it;
   * it validates requests and never returns a value.
   */
  passwordManager?(computer: ComputerRef, request: Record<string, unknown>, context: AdapterContext): Promise<unknown>;
  /**
   * The owner's T3 Code threads on their own PC (specs/agent-t3-code-threads/spec.md). Only the
   * Desktop host implements it, while the owner's opt-in on that PC is on; it validates requests.
   */
  t3Code?(computer: ComputerRef, request: Record<string, unknown>, context: AdapterContext): Promise<unknown>;
  /** One approved animation, returned as MP4 bytes. The host never accepts an executable, path or URL. */
  renderAnimation?(computer: ComputerRef, request: { hostId: string; plan: Record<string, unknown>; maxBytes: number }, context: AdapterContext): Promise<unknown>;
  /** Allocate or reconnect the computer, returning its reference before fallible setup. */
  provision(
    request: {
      botId: string;
      homePath: string;
      providerRef?: string;
      providerKind?: ComputerRef["kind"];
      /**
       * When the saved workspace a replacement would restore was read from the computer. A
       * provider that can only bring `providerRef` back from an older snapshot of its own
       * reports it gone instead, so the newer save wins.
       */
      savedAt?: Date;
    },
    context: AdapterContext,
  ): Promise<ComputerRef>;
  /**
   * The kind provision() would return now, without starting anything. Only providers that
   * choose between kinds at provision time implement it.
   */
  provisionKind?(context?: AdapterContext): Promise<ComputerRef["kind"]>;
  /**
   * Whether the owner's PC can run this Mico now. "unresolved": a PC of the account
   * is online but none could take this Mico, which is not an offline PC. Only
   * providers that route to a connected PC implement it.
   */
  hostPresence?(context: AdapterContext): Promise<"connected" | "unresolved" | "offline">;
  /**
   * Best effort, never awaited by a turn: asks the PC to get its agent runtime ready for a run
   * that was just claimed (specs/warm-turn-context). Sent only to PCs that offered it.
   */
  warmAgent?(computer: ComputerRef, context: AdapterContext, input: { agentEngine?: string }): Promise<void>;
  /** Read-only probe: true only when this exact reference is already running. */
  isRunning?(computer: ComputerRef, context: AdapterContext): Promise<boolean>;
  /** Perform idempotent provider setup after the lifecycle has captured the reference. */
  prepare(computer: ComputerRef, context: AdapterContext): Promise<void>;
  execute(
    computer: ComputerRef,
    request: CommandRequest,
    context: AdapterContext,
  ): AsyncIterable<ProcessEvent>;
  /** Cancel only this run’s native commands; other providers may use a sandbox-scoped fallback. */
  cancelRunWork?(
    computer: ComputerRef,
    computerId: string,
    runId: string,
    context: AdapterContext,
  ): Promise<void>;
  inspectBackgroundWork?(
    computer: ComputerRef,
    markerId: string,
    context: AdapterContext,
  ): Promise<"active" | "idle" | "unknown">;
  connectScreen(
    computer: ComputerRef,
    request: ScreenRequest,
    context: AdapterContext,
  ): Promise<ScreenSession>;
  /** Open a user shell bound to the current control lease; it closes when control is released. */
  connectTerminal?(
    computer: ComputerRef,
    request: TerminalRequest,
    context: AdapterContext,
  ): Promise<{ url: string; headers?: Record<string, string> }>;
  /**
   * Stream the browser tab of `context.browserThreadId` to the person holding control. It ends
   * with the control lease, like the terminal.
   */
  connectTabView?(
    computer: ComputerRef,
    request: { controlToken: string },
    context: AdapterContext,
  ): Promise<{ url: string; headers?: Record<string, string> }>;
  setScreenControl?(
    computer: ComputerRef,
    interactive: boolean,
    context: AdapterContext,
    controlToken?: string,
  ): Promise<void>;
  sendInput(
    computer: ComputerRef,
    input: ComputerInput,
    lease: ControlLeaseRef,
    context: AdapterContext,
  ): Promise<void>;
  observe(computer: ComputerRef, context: AdapterContext): Promise<ComputerObservation>;
  act(
    computer: ComputerRef,
    request: ComputerActionRequest,
    context: AdapterContext,
  ): Promise<ComputerActionResult>;
  listFiles(
    computer: ComputerRef,
    path: string,
    context: AdapterContext,
  ): Promise<ComputerFileEntry[]>;
  readFile(
    computer: ComputerRef,
    path: string,
    context: AdapterContext,
    options?: { maxBytes?: number },
  ): Promise<Uint8Array>;
  /** Exclusive create. Never emulate with a read followed by writeFile. */
  createFile?(computer: ComputerRef, file: PortableFile, context: AdapterContext): Promise<"created" | "exists">;
  /** Replace an existing file only if it still matches the reviewed bytes. */
  replaceFile?(computer: ComputerRef, file: PortableFile & { expectedSha256: string }, context: AdapterContext): Promise<"replaced" | "conflict">;
  writeFile(computer: ComputerRef, file: PortableFile, context: AdapterContext): Promise<void>;
  exportWorkspace(computer: ComputerRef, context: AdapterContext): AsyncIterable<PortableFile>;
  importWorkspace(
    computer: ComputerRef,
    files: AsyncIterable<PortableFile>,
    context: AdapterContext,
  ): Promise<void>;
  snapshot(computer: ComputerRef, context: AdapterContext): Promise<SnapshotRef>;
  keepAlive?(computer: ComputerRef): Promise<void>;
  /** Drop a single-screen graphical claim for this bot so another Team bot can use the display. */
  releaseScreen?(computer: ComputerRef, context: AdapterContext): Promise<void>;
  stop(computer: ComputerRef, context: AdapterContext): Promise<void>;
  destroy(computer: ComputerRef, context: AdapterContext): Promise<void>;
}

export interface ConnectorProvider {
  describe(): AdapterDescriptor<ConnectorCapabilities>;
  discoverTools(context: AdapterContext): Promise<ConnectorTool[]>;
  /** Resolve a lazy catalog call to its authoritative authorized tool before approval. */
  resolveCall?(
    call: ConnectorCall,
    context: AdapterContext,
  ): Promise<{ call: ConnectorCall; tool: ConnectorTool } | undefined>;
  execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent>;
}

export interface ConnectionAuthProvider {
  describe(): AdapterDescriptor<{ oauth: boolean }>;
  begin(
    request: { provider: string; redirectUrl: string },
    context: AdapterContext,
  ): Promise<{ authorizationUrl: string | null; state: string }>;
  complete(
    request: { state: string; code?: string },
    context: AdapterContext,
  ): Promise<{ connectionRef: string }>;
  revoke(connectionRef: string, context: AdapterContext): Promise<void>;
}

/** A connector that also owns an end-user app catalog and connection lifecycle. */
export interface ManagedConnectorProvider
  extends ConnectorProvider,
    Omit<ConnectionAuthProvider, "describe"> {
  catalog(context: AdapterContext, query?: string): Promise<ConnectorCatalogItem[]>;
  listConnectedExternalIds(context: AdapterContext): Promise<string[]>;
  /** Connection refs the provider reports as dead until the user reconnects them. */
  listReconnectRefs?(context: AdapterContext): Promise<string[]>;
  /** Public identity of this exact owned authorization, never its editable alias or credentials. */
  describeConnection?(
    request: { provider: string; connectionRef: string },
    context: AdapterContext,
  ): Promise<ConnectionIdentity | null>;
  connectionReady(context: AdapterContext, externalId: string): Promise<boolean>;
  warmDirectory?(): Promise<void>;
}

export interface MemoryStore {
  describe(): AdapterDescriptor<MemoryCapabilities>;
  read(request: MemoryReadRequest, context: AdapterContext): Promise<MemorySnapshot>;
  search(request: MemorySearchRequest, context: AdapterContext): Promise<MemorySearchResult[]>;
  commit(request: MemoryCommitRequest, context: AdapterContext): Promise<MemoryRevision>;
  /** Delete one document and its history; `removed` is false when nothing matched. */
  remove(request: MemoryRemoveRequest, context: AdapterContext): Promise<{ removed: boolean }>;
  exportMarkdown(
    request: MemoryExportRequest,
    context: AdapterContext,
  ): AsyncIterable<PortableFile>;
  importMarkdown(
    files: AsyncIterable<PortableFile>,
    context: AdapterContext,
  ): Promise<MemoryRevision>;
}

/** Optional semantic memory. Durable Markdown memory remains owned by MemoryStore. */
export interface SemanticMemoryProvider {
  describe(): AdapterDescriptor<SemanticMemoryCapabilities>;
  recall(
    request: SemanticMemoryRecallRequest,
    context: AdapterContext,
  ): Promise<SemanticMemoryResponse<SemanticMemoryResult[]>>;
  save(
    request: SemanticMemorySaveRequest,
    context: AdapterContext,
  ): Promise<SemanticMemoryResponse>;
  purgeHistory(
    request: SemanticMemoryPurgeHistoryRequest,
    context: AdapterContext,
  ): Promise<SemanticMemoryResponse>;
  /** Optional durable forget. Providers without a forget verb omit this. */
  forget?(
    request: SemanticMemoryForgetRequest,
    context: AdapterContext,
  ): Promise<SemanticMemoryResponse<{ id: string; expired: boolean; reason: string | null }>>;
}

export interface AgentRuntime {
  /** Installed coding engines on this account-authorized native host. */
  nativeEngines?(): Promise<NativeCodingEngine[]>;
  /** The installed engines, those whose CLI reported nobody signed in, and their model catalogs. */
  nativeEngineState?(): Promise<NativeEngineState>;
  /** Starts the CLI's own sign-in, or signs it out, on this host for the person. */
  nativeEngineAccount?(request: NativeEngineAccountRequest): Promise<NativeEngineAccountResult>;
  /** Plan usage of this host's signed-in CLIs, read without a model call. */
  nativeEngineUsage?(): Promise<{ codex?: AccountPlanLimit }>;
  /** Starts installing a missing CLI into this host's store, from the vendor channel its lock file pins. */
  nativeEngineInstall?(request: NativeEngineInstallRequest): Promise<NativeEngineInstallResult>;
  /** Discards idle native processes and prevents an in-flight turn from retaining its process. */
  releaseIdleNativeProcesses?(): Promise<void>;
  /**
   * Gets this host ready for a turn the server just claimed, without running anything for it:
   * no receipt, model call or process bound to the turn (specs/warm-turn-context).
   */
  warm?(input: { agentEngine?: string }): Promise<void>;
  describe(): AdapterDescriptor<AgentRuntimeCapabilities>;
  run(
    request: AgentRunRequest,
    context?: Partial<AdapterContext>,
  ): AsyncIterable<AgentRuntimeEvent>;
  abort(runId: string): Promise<void>;
}

export interface ModelProvider {
  describe(): AdapterDescriptor<{ catalog: boolean; byok: boolean }>;
  listModels(): Promise<Array<{ provider: string; id: string; label: string; billing: string }>>;
}

export interface JobPublisher {
  enqueue(job: BackgroundJob): Promise<void>;
  cancel(key: string): Promise<void>;
  close(): Promise<void>;
}

export interface JobWorkerHost {
  start(handlers: BackgroundJobHandlers): Promise<void>;
  stop(): Promise<void>;
}

export interface AgentHomeStore {
  describe(): AdapterDescriptor<{ revisions: boolean }>;
  checkout(botId: string, dest: string, context: AdapterContext): Promise<string>;
  commit(botId: string, src: string, context: AdapterContext): Promise<string>;
  restore(botId: string, revision: string, dest: string, context: AdapterContext): Promise<void>;
  /**
   * Paths are relative to `directory`; a missing or linked directory exports nothing.
   * `skipHidden` leaves out hidden entries at the top of the directory, also behind links.
   * `include` selects files by path before their content is read.
   */
  exportHome(
    botId: string,
    context: AdapterContext,
    options?: { directory?: string; skipHidden?: boolean; include?: (path: string) => boolean },
  ): AsyncIterable<PortableFile>;
  readFile(
    botId: string,
    path: string,
    context: AdapterContext,
    options?: { maxBytes?: number },
  ): Promise<string>;
  writeFile(botId: string, path: string, content: string, context: AdapterContext): Promise<void>;
  list(
    botId: string,
    path: string,
    context: AdapterContext,
  ): Promise<Array<{ path: string; kind: "file" | "dir"; size: number }>>;
}

/**
 * A bucket of opaque objects on an S3-compatible service (or a test fake). Only the API and
 * worker hold one; sandboxes never receive its credentials or object URLs.
 */
export interface ObjectStorage {
  /** Writes the whole stream as one object, replacing any object with that key. */
  put(key: string, body: AsyncIterable<Uint8Array>): Promise<void>;
  /** Throws when the object does not exist. */
  get(key: string, signal?: AbortSignal): AsyncIterable<Uint8Array>;
  list(prefix: string): AsyncIterable<{ key: string; lastModified: Date }>;
  /** Missing keys are not an error. */
  delete(keys: readonly string[]): Promise<void>;
}

/** Identifies the data key being wrapped; implementations bind it into the wrap. */
export interface KeyWrapContext {
  spaceId: string;
  version: number;
}

export interface WrappedDataKey {
  masterKeyId: string;
  wrappedKey: string;
}

/**
 * Wraps per-space data keys under master keys it never reveals. The local
 * implementation reads master keys from the environment; a KMS or secret
 * manager adapter implements the same contract.
 */
export interface KeyProvider {
  describe(): AdapterDescriptor<{ rotate: boolean }>;
  /** Master key that new wraps use. Older ids stay valid for unwrap. */
  activeKeyId(): string;
  wrap(dataKey: Uint8Array, context: KeyWrapContext): Promise<WrappedDataKey>;
  unwrap(wrapped: WrappedDataKey, context: KeyWrapContext): Promise<Uint8Array>;
}

export interface ArtifactStore {
  describe(): AdapterDescriptor<{ stream: boolean }>;
  put(artifact: ArtifactPut, context: AdapterContext): Promise<{ id: string; hash: string }>;
  get(id: string, context: AdapterContext): Promise<Uint8Array>;
  /** Reject instead of truncating if the plaintext exceeds this positive byte limit. */
  getBounded?(id: string, context: AdapterContext, maxBytes: number): Promise<Uint8Array>;
  remove(id: string, context: AdapterContext): Promise<void>;
}

export interface SecretStore {
  describe(): AdapterDescriptor<{ rotate: boolean; degraded?: boolean }>;
  put(
    plaintext: string,
    context: AdapterContext,
    options?: SecretPutOptions,
  ): Promise<SecretRecord>;
  load(ref: string, context: SecretContext): Promise<string>;
  /** Inline encrypted refs have no remote resource; removal is owned by persistence. */
  delete(ref: string, context: SecretContext): Promise<void>;
  redact(value: string): string;
  onChange(listener: SecretChangeListener): () => void;
  start(): Promise<void>;
  close(): Promise<void>;
}

export interface RealtimeFanout {
  describe(): AdapterDescriptor<{ distributed: boolean; push: boolean }>;
  publish(topic: string, payload: string): Promise<void>;
  subscribe(topic: string, onMessage: (payload: string) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export interface NotificationProvider {
  hasPushRecipient?(userId: string): Promise<boolean>;
  deliver?(message: NotificationMessage, context: AdapterContext): Promise<"delivered" | "undeliverable">;
  describe(): AdapterDescriptor<{ push: boolean; email: boolean }>;
  send(message: NotificationMessage, context: AdapterContext): Promise<void>;
  /**
   * Closes an answered request's notice, or a `pc_away` notice whose PC returned, on devices that
   * showed it; best effort, no new alert.
   */
  dismiss?(request: NotificationDismissal): Promise<void>;
}

/** Outbound account and security email. Product code owns content; adapters own delivery. */
export interface TransactionalEmailProvider {
  describe(): AdapterDescriptor<{ transactional: boolean }>;
  send(message: TransactionalEmail): Promise<void>;
  /** Wait for accepted in-flight deliveries before a graceful shutdown completes. */
  drain?(): Promise<void>;
}

/**
 * Seat-based subscription billing. Product code owns access rules; adapters own the
 * vendor API. Sync is pull-based: webhooks only say which customer changed.
 */
export interface BillingProvider {
  /** Optional prepaid model usage capabilities; product code owns the balance ledger. */
  createCreditCheckout?(input: BillingCreditCheckoutRequest): Promise<{ url: string }>;
  listCreditPurchases?(customerId: string): Promise<BillingCreditPurchase[]>;
  setMonthlyCredits?(customerId: string, amountCents: number): Promise<void>;
  describe(): AdapterDescriptor<{ trials: boolean; portal: boolean; modelCredits?: boolean }>;
  getPrice(): Promise<BillingPrice>;
  createCustomer(input: { email: string; organizationId: string }): Promise<{ customerId: string }>;
  createCheckout(input: BillingCheckoutRequest): Promise<{ url: string }>;
  createPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** Current subscription for the customer, preferring one that grants access. */
  getCustomerSubscription(customerId: string): Promise<BillingSubscriptionSnapshot | null>;
  /** Sets seats on the customer's subscription; a no-op when none can still take updates. */
  updateSeats(customerId: string, seats: number): Promise<void>;
  cancelCustomerSubscriptions(customerId: string): Promise<void>;
  /** Verifies the signature. `null` means the request is not authentic. */
  parseWebhook(rawBody: string, headers: Headers): { customerId: string } | "ignored" | null;
}

export interface ExecutionRunner {
  describe(): AdapterDescriptor<{ cloud: boolean; selfHosted: boolean; desktop: boolean }>;
  dispatch(runId: string, target: "cloud" | "self-hosted" | "desktop"): Promise<void>;
}

export interface VoiceProvider {
  describe(): AdapterDescriptor<VoiceCapabilities>;
  verify(apiKey: string, context: AdapterContext): Promise<VoiceVerifyResult>;
  listVoices(apiKey: string, context: AdapterContext): Promise<VoiceInfo[]>;
  synthesize(request: VoiceSynthesizeRequest, context: AdapterContext): Promise<SpeechClip>;
  transcribe?(request: VoiceTranscribeRequest, context: AdapterContext): Promise<{ text: string }>;
}

/** Why a live transcription session ended without the person asking for it. */
export type LiveTranscriptionFailure =
  | "key_rejected"
  | "quota"
  | "config_rejected"
  | "upstream_unavailable"
  | "upstream_closed"
  | "upstream_slow"
  | "session_limit";

export interface LiveTranscriptionHandlers {
  /** The provider accepted the session; audio may flow. */
  onReady(): void;
  /** The current, still changing hypothesis of the segment being spoken. */
  onPartial(text: string): void;
  /** A settled segment of the turn. */
  onFinal(text: string, languageCode?: string): void;
  /** Exactly once, after the session ends. A failure code says it was not a normal close. */
  onClose(failure?: LiveTranscriptionFailure): void;
}

export interface LiveTranscriptionSession {
  /** Mono 16 kHz signed 16-bit little-endian PCM. */
  sendAudio(pcm16k: Uint8Array): void;
  /** The person stopped talking: ask the provider to settle what it has heard. */
  end(): void;
  close(): void;
}

/**
 * Streaming speech-to-text on the person's own provider key. The audio and the text never
 * touch storage; a session lives for one conversation turn.
 */
export interface LiveTranscriptionProvider {
  describe(): AdapterDescriptor<{ sampleRateHz: 16000 }>;
  verify(apiKey: string, context: AdapterContext): Promise<VoiceVerifyResult>;
  open(
    input: { apiKey: string; model: string; vocabulary: string[]; languageCodes: string[] },
    handlers: LiveTranscriptionHandlers,
    context: AdapterContext,
  ): LiveTranscriptionSession;
}

/**
 * Deployment-wide external chat surface: one bot presence across messaging
 * platforms (iMessage/SMS, Slack, WhatsApp, …). Conversations are addressed
 * by opaque provider-prefixed thread ids ("sendblue:…", "slack:C1:…"), so
 * orchestration never sees platform wire formats. Webhook verification and
 * payload translation live behind handleWebhook, per platform.
 */
export interface MessagingSurface {
  describe(): AdapterDescriptor<{ providers: string[] }>;
  /** Enabled platforms and what each supports. */
  platforms(): MessagingPlatformDescriptor[];
  /**
   * Verify and process one platform webhook request. Parsed events reach the
   * sink registered via onInbound before the returned response resolves.
   * Returns null for a provider this surface does not host.
   */
  handleWebhook(provider: string, request: Request): Promise<Response> | null;
  /** Register the single downstream consumer of inbound events. */
  onInbound(sink: (event: MessagingInboundEvent) => Promise<void>): void;
  sendToThread(
    request: MessagingSendRequest,
    context: AdapterContext,
  ): Promise<MessagingSendResult>;
  /** Resolve (or create) the 1:1 thread for a provider address. */
  openDirectThread(provider: string, address: string, context: AdapterContext): Promise<string>;
  /**
   * Best-effort receipt for inbound message `handle`. Never gates delivery;
   * no-ops on platforms without a receipt.
   */
  acknowledge(threadId: string, handle: string, context: AdapterContext): Promise<void>;
  /**
   * Up to `limit` messages posted in a thread before the `before` handle,
   * oldest first, normalized like inbound events. Absent when no platform can.
   */
  fetchThreadHistory?(
    threadId: string,
    options: { before: string; limit: number },
    context: AdapterContext,
  ): Promise<MessagingInboundMessage[]>;
  /**
   * Start the surface eagerly instead of waiting for the first inbound
   * webhook or outbound send to touch it. Needed for adapters that pull
   * updates themselves (e.g. Telegram in "auto"/"polling" mode, used when
   * no public webhook URL is reachable): without an explicit call here,
   * nothing kicks off that pull loop until something else happens to
   * initialize the adapter first.
   */
  initialize?(): Promise<void>;
  /**
   * Release long-lived inbound resources (Telegram getUpdates polling) so a
   * replacement process can claim them. No-op when the surface never started.
   */
  shutdown?(): Promise<void>;
}

/**
 * Provider-neutral web search. Builtin `web_search` routes here so backends
 * (keyless HTTP, model-native search, future paid APIs) can be swapped without
 * changing tool names or the executor.
 */
export interface WebSearchProvider {
  describe(): AdapterDescriptor<WebSearchCapabilities>;
  search(request: WebSearchRequest, context: AdapterContext): Promise<WebSearchHit[]>;
}

/**
 * Provider-neutral page fetch. Builtin `web_fetch` routes here. Read-only:
 * no JS execution, no headless browser.
 */
export interface WebFetchProvider {
  describe(): AdapterDescriptor<WebFetchCapabilities>;
  fetch(request: WebFetchRequest, context: AdapterContext): Promise<WebFetchResult>;
}

/** Convenience when one adapter owns both search and fetch. */
export interface WebProvider extends WebSearchProvider, WebFetchProvider {
  describe(): AdapterDescriptor<WebSearchCapabilities & WebFetchCapabilities>;
}

/**
 * Provider-neutral page browser on the bot computer. Builtin browser_* tools
 * route here so backends (in-process page session, CDP against the computer's
 * Chrome, future adapters) can swap without changing tool names. Not a second
 * hosted browser product. Prefer this for web pages; use computer_act when the
 * page tool cannot operate or the task needs the desktop itself.
 */
export interface BrowserProvider {
  describe(): AdapterDescriptor<BrowserCapabilities>;
  navigate(
    computer: ComputerRef,
    request: BrowserNavigateRequest,
    context: AdapterContext,
  ): Promise<BrowserNavigateResult>;
  snapshot(
    computer: ComputerRef,
    request: BrowserSnapshotRequest,
    context: AdapterContext,
  ): Promise<BrowserSnapshotResult>;
  act(
    computer: ComputerRef,
    request: BrowserActRequest,
    context: AdapterContext,
  ): Promise<BrowserActResult>;
}

/**
 * Provider-neutral remote cloud coding agents (clone a repo on a vendor VM,
 * open a PR). Not the bot computer — shell/sandbox stays separate. Core runs
 * with none configured; tools are injected only when a provider is present.
 */
export interface CloudAgentProvider {
  describe(): AdapterDescriptor<CloudAgentCapabilities>;
  launch(request: CloudAgentLaunchRequest, context: AdapterContext): Promise<CloudAgentHandle>;
  get(id: string, context: AdapterContext, runId?: string): Promise<CloudAgentSnapshot>;
  reply(
    id: string,
    request: CloudAgentReplyRequest,
    context: AdapterContext,
  ): Promise<CloudAgentHandle>;
  cancel(id: string, context: AdapterContext, runId?: string): Promise<CloudAgentSnapshot>;
}

/**
 * Provider-neutral "is this tool call safe to auto-allow?" check. First used by
 * Auto Review; swap vendors without changing approval UX (pass → run, ask → card).
 * Core runs with none configured and falls back to the LLM adapter.
 */
export interface AutoReviewProvider {
  describe(): AdapterDescriptor<AutoReviewCapabilities>;
  review(request: AutoReviewRequest, context: AdapterContext): Promise<AutoReviewResult>;
}
