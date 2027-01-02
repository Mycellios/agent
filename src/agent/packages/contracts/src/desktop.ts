import type { DesktopRuntimeBridge } from "../../../../contracts/desktop-runtime.js";
export type { DesktopRuntimeSetupProgress, DesktopRuntimeSetupStage } from "../../../../contracts/desktop-runtime.js";
import type { DesktopQuestionRequest, DesktopQuestionResult, DesktopCompanionPreferences, DesktopCompanionSnapshot } from "./desktop-companions.js";
export * from "./desktop-companions.js";
import type { ProjectRunnerBridge } from "../../../../contracts/project-runner.js";
export type { ProjectRunState, ProjectRunConfig, ProjectRunnerBridge } from "../../../../contracts/project-runner.js";

export type AdeAction =
  | { kind: "list"; path: string }
  | { kind: "read"; path: string }
  | { kind: "save"; path: string; version: string; text: string }
  | { kind: "git" } | { kind: "pr" } | { kind: "terminal" | "resume" }
  | { kind: "commit"; message: string; version: string; newFiles?: string[] }
  | { kind: "input"; line: string; session: string }
  | { kind: "interrupt" | "stop"; session: string }
  | { kind: "poll"; revision?: number; session: string };
export type AdeResult = {
  truncated?: boolean; newFiles?: string[]; unavailableFiles?: string[]; staged?: boolean;
  entries?: { name: string; directory: boolean }[];
  text?: string; version?: string; branch?: string; changes?: string; log?: string;
  session?: string; ended?: boolean; revision?: number; published?: boolean; publishCommand?: string;
};
export type DesktopMicoFolder = { branches?: string[]; name: string; path: string; repositoryId?: string };
/** A group folder granted on this PC: its opaque id, display name and native path. */
export type DesktopGroupFolder = { folderId: string; name: string; path: string };
export type DesktopCommandSandboxState = {
  available: boolean;
  enabled: boolean;
  network: "allow" | "deny";
  /** Absent in older releases, which could not block the network on Windows either. */
  networkControl?: boolean;
};
export type DesktopPasswordManagerKind = "1password" | "bitwarden";
export type DesktopPasswordManagerState = {
  available: boolean;
  enabled: boolean;
  managers: DesktopPasswordManagerKind[];
  /** Each installed manager's state while the tools are on; absent in older releases. */
  statuses?: Partial<Record<DesktopPasswordManagerKind, "ready" | "locked" | "signed_out" | "unavailable">>;
};

export type LocalVoiceModelKind = "asr" | "tts" | "cohere";
export const COHERE_DICTATION_LANGUAGES: readonly string[] = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"];
export interface LocalDictationOptions { model: "cohere"; language?: string; gpuOnly?: true }
export interface LocalVoiceModelStatus {
  ready: boolean;
  preparing: boolean;
  downloaded: number;
  total: number;
  error?: string;
}
export interface LocalVoiceStatus extends LocalVoiceModelStatus {
  models?: Record<"asr" | "tts", LocalVoiceModelStatus> & Partial<Record<"cohere", LocalVoiceModelStatus & { gpuVerified?: boolean }>>;
}

export function canAutomaticallyUseCohere(status: LocalVoiceStatus | null | undefined): boolean {
  const model = status?.models?.cohere;
  return Boolean(model?.ready && model.gpuVerified);
}

/** How well a local model runs on this PC: measured once it has run, estimated before. */
export type LocalModelFit = "fast" | "slower" | "very-slow" | "too-large";
export type LocalModelJobPhase = "engine" | "download" | "verify" | "load" | "measure";
export interface LocalModelSpeed {
  /** Prompt tokens read per second. */
  prefill: number;
  /** Tokens written per second. */
  generation: number;
  measured: boolean;
}
export interface LocalModelInfo {
  id: string;
  /** Absent for the standard local catalog. */
  engine?: "magnitude";
  name: string;
  publisher: string;
  license: string;
  source: string;
  bytes: number;
  contextWindow: number;
  installed: boolean;
  fit: LocalModelFit;
  speed: LocalModelSpeed;
}
export interface LocalModelsStatus {
  /** False on platforms without a pinned engine build. */
  supported: boolean;
  /** False until the engine has read this PC's devices; the hardware below is then a guess. */
  inspected: boolean;
  hardware: {
    gpu?: { name: string; memoryMiB: number; freeMiB?: number; kind: "discrete" | "integrated" | "apple" };
    memoryMiB: number;
    tier: "strong" | "integrated" | "weak";
  };
  /** The fastest model that meets the speed floor here; absent when none does. */
  recommended?: string;
  /** A larger model that still runs acceptably, offered as "Smarter, slower". */
  smarter?: string;
  /** Desktop computes the concrete choice. Null means none fits now, absent means unsupported.
   * An uninstalled choice is an offer only. Runtime resolution never starts a download. */
  magnitudeAuto?: { modelId: string; downloadBytes: number } | null;
  models: LocalModelInfo[];
  job?: { modelId: string; phase: LocalModelJobPhase; downloaded: number; total: number; error?: string };
  /** The model currently loaded in memory. */
  loaded?: string;
}
export interface LocalModelsBridge {
  status: () => Promise<LocalModelsStatus>;
  /** Fetch the small verified engine so it can read this PC's devices before recommending. */
  inspect: () => Promise<void>;
  /** Download, verify, load and measure a model; resolves when it is ready. */
  install: (modelId: string) => Promise<void>;
  cancel: () => Promise<void>;
  remove: (modelId: string) => Promise<void>;
  /** Free the memory the loaded model holds; it loads again on the next turn. */
  unload: () => Promise<void>;
  /** Load an installed model ahead of use, so the first answer of an opened chat starts at once. */
  warm?: (modelId: string) => Promise<void>;
}

/**
 * `unsupported` covers an unpackaged build and a repository with no published releases, which is
 * the normal state for a fork. It is not an error the user needs to act on. Automatic checks stay
 * frozen after an empty feed; a manual check may retry when the install itself supports updates.
 */
export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "unsupported"
  | "error";

export interface DesktopUpdateState {
  /** Microsoft Store install: offer no update check, download or installer link. */
  managedByStore?: boolean;
  /** This install can accept restart consent before its verified package is ready. */
  canQueueUpdate?: boolean;
  updateQueued?: boolean;
  relaunchPending?: boolean;
  relaunchWaitingFor?: "local_work" | "unsaved_work" | "update_download";
  relaunchError?: boolean;
  autoInstallEnabled?: boolean;
  /** Grace period for an automatic idle restart; absent during explicit restarts. */
  automaticRestartAt?: number;
  phase: DesktopUpdatePhase;
  /** The installed desktop release, which can drift from the server this app points at. */
  currentVersion: string;
  availableVersion: string | null;
  /** Download progress 0-100, only while `downloading`. */
  percent: number | null;
  message: string | null;
  checkedAt: string | null;
  /** A user-requested restart waits without cancelling active or unsaved work. */
  installPending?: boolean;
  /** A verified package is applied inside the app or handed to the system installer. */
  installAction?: "restart" | "system-installer";
  /** The verified package was handed to the system installer; the owner restarts after it runs. */
  handoffComplete?: boolean;
  supportsForceRestart?: boolean;
  restartMode?: "whenIdle" | "now";
  waitingFor?: "local_work" | "unsaved_work";
  installerCheck?: "verifying" | "windows_approval";
  installCommitted?: boolean;
  installerError?: "verification" | "windows_approval";
}

export interface MycelliosDesktopUpdate {
  preferences?: () => Promise<DesktopUpdatePreferences>;
  savePreferences?: (patch: { autoDownload?: boolean; autoInstall?: boolean }) => Promise<DesktopUpdatePreferences>;
  restartWhenIdle?: () => Promise<DesktopUpdateState>;
  /** Request a plain relaunch even if a downloaded update is ready. */
  relaunchWhenIdle?: () => Promise<DesktopUpdateState>;
  cancelRestart?: () => Promise<DesktopUpdateState>;
  state: () => Promise<DesktopUpdateState>;
  check: () => Promise<DesktopUpdateState>;
  download: () => Promise<DesktopUpdateState>;
  /** Queues the verified update once ready, or earlier when `canQueueUpdate` is true. */
  install: () => Promise<DesktopUpdateState>;
  cancelInstall?: () => Promise<DesktopUpdateState>;
  /** Explicitly checkpoint local operations; renderer persistence still must succeed. */
  forceInstall?: () => Promise<DesktopUpdateState>;
  /** Native request to verify renderer work is persisted before its normal quit. */
  onPrepare?: (listener: () => boolean | Promise<boolean>) => () => void;
}

export interface DesktopUpdatePreferences {
  channel: "stable" | "development";
  supported: boolean;
  autoDownload: boolean;
  autoInstall: boolean;
  /** Unattended installation stays off where the package manager applies the update. */
  installSupported?: boolean;
}

/** One WhatsApp number on this PC: a link in progress or an established linked device. */
export interface MycelliosDesktopWhatsAppStatus {
  /** Local handle for this socket; stable while the link lives on this PC. */
  sessionKey: string;
  /** Server link id once the number is registered. */
  linkId?: string;
  state: "qr" | "pairing_code" | "connecting" | "connected" | "logged_out" | "error";
  /** E.164 digits without "+". */
  phone?: string;
  /** Raw QR payload to render; it rotates while waiting. */
  qr?: string;
  pairingCode?: string;
  error?: string;
}

export interface MycelliosDesktopWhatsAppLinkInput {
  botId: string;
  mode: "personal" | "dedicated";
  method: "qr" | "pairing_code";
  /** Required for the pairing-code method. */
  phone?: string;
}

/** WhatsApp linked device (specs/whatsapp-linked-device). Keys never leave native main. */
export interface MycelliosDesktopWhatsApp {
  available: () => Promise<boolean>;
  status: () => Promise<MycelliosDesktopWhatsAppStatus[]>;
  link: (input: MycelliosDesktopWhatsAppLinkInput) => Promise<{ sessionKey: string }>;
  cancel: (sessionKey: string) => Promise<void>;
  disconnect: (linkId: string) => Promise<void>;
  /** Receives the full status array on every change; returns an unsubscribe function. */
  onStatus: (listener: (status: MycelliosDesktopWhatsAppStatus[]) => void) => () => void;
}

export interface MycelliosDesktopOAuthCallback {
  code: string;
  state?: string;
}

/** A hosted app installed in this Desktop; a local preference, never synced. */
export interface DesktopInstalledHostedApp {
  account: string;
  space: string;
  siteId: string;
  title: string;
  iconDigest: string | null;
}

/** Plain recent text of one conversation, kept encrypted on this Desktop only. */
export type DesktopConversationText = { id: string; role: "user" | "bot"; text: string };
export type DesktopConversationScope = { userId: string; spaceId: string; botId: string; threadId: string };

export type DesktopVoiceOverlayState = {
  name: string;
  color: string;
  phase: "starting" | "listening" | "thinking" | "speaking" | "ready" | "preparing";
  status: string;
  /** The end of what is being heard or said, at most 240 characters. */
  caption?: string;
  muted: boolean;
  level: number;
  labels: { mute: string; unmute: string; end: string; open: string };
};

/** Dictation into whichever app is in front (Desktop only). The audio and text stay on this PC. */
export type SystemDictationState = {
  enabled: boolean;
  /** Electron accelerator, for example `Control+Alt+D`. */
  shortcut: string;
  /** `taken`: the shortcut could not be registered. `permission`: macOS has not allowed typing in other apps. */
  status: "off" | "ready" | "taken" | "permission";
  /** The key release is visible, so the shortcut also works while held down. */
  hold: boolean;
  /** Text is written at the cursor; otherwise it is left on the clipboard. */
  inserts: boolean;
};
export const DEFAULT_SYSTEM_DICTATION_SHORTCUT = "Control+Alt+D";
const SHORTCUT_MODIFIERS = ["Control", "Alt", "Shift", "Command", "Super"];

/** A function key, Space with a modifier, or a letter or digit with two: never a key people type or edit with. */
export function validSystemDictationShortcut(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 60) return false;
  const modifiers = value.split("+");
  const key = modifiers.pop()!;
  if (new Set(modifiers).size !== modifiers.length || !modifiers.every(name => SHORTCUT_MODIFIERS.includes(name))) return false;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  const strong = modifiers.filter(name => name !== "Shift").length;
  if (key === "Space") return strong > 0;
  return /^[A-Z0-9]$/.test(key) && strong > 0 && modifiers.length > 1;
}

export type TurboGpuStatus = {
  state: "unsupported" | "installable" | "available" | "pending" | "active" | "failed" | "disabling";
  beforeMs?: number;
  afterMs?: number;
  error?: "preparation" | "measurement" | "change";
};

export interface MycelliosDesktop {
  turboGpu?: {
    status(): Promise<TurboGpuStatus>;
    enable(): Promise<TurboGpuStatus>;
    disable(): Promise<TurboGpuStatus>;
    measure(): Promise<TurboGpuStatus>;
  };
  /** Recent text of opened conversations, sealed at rest on this PC; the server snapshot replaces it. */
  conversationHistory?: {
    read(scope: DesktopConversationScope): Promise<DesktopConversationText[]>;
    save(scope: DesktopConversationScope, recent: DesktopConversationText[]): Promise<void>;
    /** Sign-out removes every saved conversation text. */
    clear(): Promise<void>;
  };
  /** Chat-only window. Native settings and execution remain in the main window. */
  /** Quick Ask prompt window: it can only close itself and name the Mico it asked. */
  quickAsk?: {
    shortcut: string;
    /** The main window's Space when the prompt opened. */
    spaceId?: string;
    close: () => Promise<void>;
    sent: (botId: string) => Promise<void>;
  };
  chatWindow?: {
    kind: "floating";
    spaceId: string;
    returnToMain: () => Promise<void>;
    onPrepare: (listener: () => boolean | Promise<boolean>) => () => void;
  };
  servers?: {
    list(): Promise<{ servers: (DesktopSetup & { name: string; color?: string })[]; current: string | null }>;
    manage(url?: string): Promise<void>;
    /** Device-local connection identity. Never changes a remote server or its permissions. */
    updateIdentity?(url: string, identity: { name: string; color: string }): Promise<void>;
    /**
     * Opens a saved or new server from inside the app. A failure keeps the current server open
     * and answers why; older Desktops omit it and open the setup window through manage().
     */
    connect?(url: string, name?: string): Promise<{ ok: true } | { ok: false; reason: "invalid" | "busy" | "unreachable"; error: string }>;
  };
  /** A floating pill that mirrors an open voice conversation while the app is behind another window. */
  voiceOverlay?: {
    update: (state: DesktopVoiceOverlayState | null) => Promise<void>;
    onAction: (listener: (action: "mute" | "end" | "open") => void) => () => void;
  };
  /** Main window only. Older releases lack it. */
  systemDictation?: {
    state: () => Promise<SystemDictationState>;
    update: (patch: { enabled?: boolean; shortcut?: string }) => Promise<SystemDictationState>;
    /** Releases the shortcut for a few seconds while the person records another one. */
    capture: (on: boolean) => Promise<void>;
  };
  companions?: {
    state: () => Promise<DesktopCompanionPreferences>;
    save: (value: DesktopCompanionPreferences) => Promise<DesktopCompanionPreferences>;
    displays: () => Promise<{ id: number; label: string }[]>;
    publish: (snapshot: DesktopCompanionSnapshot) => Promise<void>;
    openChat?: (target: { scope: string; botId: string }) => Promise<void>;
    onQuestion?: (listener: (request: DesktopQuestionRequest) => void) => () => void;
    questionResult?: (result: DesktopQuestionResult) => Promise<void>;
    onSelect: (listener: (target: { scope: string; botId: string; respond?: boolean }) => void) => () => void;
  };
  /**
   * Hosted apps opened as Desktop windows (specs/hosted-web-platform/spec.md, phase 5). Only the
   * main window has it; the account is always the signed-in one. Older releases lack it.
   */
  hostedApps?: {
    list: () => Promise<{ apps: DesktopInstalledHostedApp[]; shortcuts: boolean }>;
    install: (input: {
      space: string;
      siteId: string;
      title: string;
      cover: { slug: string; revisionId: string; path: string } | null;
    }) => Promise<DesktopInstalledHostedApp>;
    uninstall: (input: { space: string; siteId: string }) => Promise<void>;
    open: (input: { space: string; siteId: string }) => Promise<void>;
  };
  /** Preferences of this computer. Older releases have no settings bridge. */
  localScripts?: {
    state: () => Promise<{ enabled: boolean; requestsPerHour: number; endpoint: string | null; configPath: string }>;
    configure: (patch: { enabled?: boolean; requestsPerHour?: number }) => Promise<{ enabled: boolean; requestsPerHour: number; endpoint: string | null; configPath: string }>;
  };
  settings?: {
    state: () => Promise<DesktopBehaviorSettings>;
    update: (patch: Partial<DesktopBehaviorSettings>) => Promise<DesktopBehaviorSettings>;
    fonts?: () => Promise<string[]>;
    logo?: (png: string | null) => Promise<void>;
  };
  meeting?: (input: DesktopConversationScope & {
    command: "open" | "start" | "pause" | "resume" | "poll" | "speak" | "hush" | "finish" | "leave";
    url?: string; guest?: string; consent?: boolean; language?: "es" | "en"; text?: string;
  }) => Promise<string | { text: string; skipped: true }>;
  localVoice?: {
    status: () => Promise<LocalVoiceStatus>;
    prepare: () => Promise<void>;
    prepareModel?: (kind: LocalVoiceModelKind) => Promise<void>;
    removeModel?: (kind: LocalVoiceModelKind) => Promise<void>;
    transcribe: (samples: Float32Array, options?: LocalDictationOptions) => Promise<{ text?: string }>;
    speak: (input: { text: string; language: string; speed: number }) => Promise<{ samples?: Float32Array; sampleRate?: number }>;
    stop: () => Promise<void>;
  };
  /** Models that run on this PC (specs/local-models/spec.md). */
  localModels?: LocalModelsBridge;
  /** Private Micos kept only on this PC (specs/private-mico/spec.md); main window only. */
  privateMicos?: import("./private-micos.js").PrivateMicosBridge;

  videoEdit?: import("./video-edit.js").VideoEditBridge;
  appsStudio?: import("./app-studio.js").AppsStudioBridge;
  projectRunner?: ProjectRunnerBridge;
  /** Isolated native browser displayed inside the conversation's preview panel. */
  preview?: {
    show: (request: { id: string; url: string; bounds: PreviewBounds }) => Promise<void>;
    layout: (request: { id: string; bounds: PreviewBounds | null }) => Promise<void>;
    command: (request: {
      id: string;
      action: "back" | "forward" | "reload" | "select";
      enabled?: boolean;
    }) => Promise<void>;
    close: (id: string) => Promise<void>;
    onChanged: (listener: (state: ProjectBrowserState) => void) => () => void;
  };
  development?: {
    isDevelopment?: boolean;
    identity?: {branch:string;hue:number};
    open?: (botId?: string) => Promise<{ opened: boolean; error?: string; stopped?: boolean }>;
    /** Resize the main window into the phone view; `null` only reads the current state. */
    mobilePreview?: (on: boolean | null) => Promise<boolean>;
    /** The Dev stack of this Desktop and its recent output; null outside the main window. */
    status?: () => Promise<
      | { state: "preparing"; phase: "preparing" | "installing" | "building" | "starting" | "opening"; startedAt: number; logs: string }
      | { state: "running" | "stopped"; logs: string }
      | null
    >;
    stop?: () => Promise<{ stopped: boolean }>;
    state?: () => Promise<{ active: boolean }>;
    connect?: (botId: string) => Promise<void>;
    onChanged?: (listener: (state: { active: boolean }) => void) => () => void;
  };
  /** Present only when the native installer bundles the contribution runtime. */
  runtime?: DesktopRuntimeBridge;
  /** Optional for compatibility with older desktop releases. */
  badge?: {
    set: (count: number) => Promise<boolean>;
  };
  /** Native OS delivery; absent on older installed Desktop versions. */
  notifications?: {
    clear: () => Promise<void>;
    status: () => Promise<{ supported: boolean; settingsAvailable: boolean }>;
    show: (input: { title: string; body: string; tag: string; url: string; silent: boolean }) => Promise<void>;
    openSettings: () => Promise<boolean>;
    onOpen: (listener: (url: string) => void) => () => void;
  };
  computer?: {
    /** Native main persists host choice through its local capability, never a user session. */
    managesHostChoice?: boolean;
    requestAccess: () => Promise<boolean>;
    revokeAccess: () => Promise<void>;
    /**
     * Bind this Mico to its native workspace without opening a folder chooser. Newer
     * releases answer `here: false` when the Mico stays on its home, another PC, and
     * `{ move: true }` makes this PC its home (specs/desktop-mico-ownership/spec.md);
     * older ones answer nothing and always bind here.
     */
    connect?: (botId: string, options?: { move?: true }) => Promise<{ here: boolean } | void>;
    connected?: (botId: string) => Promise<boolean>;
    chooseProject?: (botId: string) => Promise<DesktopMicoFolder | null>;
    ade?: (request: { botId: string; taskThreadId: string; action: AdeAction }) => Promise<AdeResult>;
    prepareTask?: (request: { botId: string; taskThreadId: string; baseBranch?: string; repositoryId?: string }) => Promise<void>;
    project?: (botId: string) => Promise<DesktopMicoFolder | null>;
    /** This PC folder of an owned Mico, once it exists; absent in older releases. */
    micoFolder?: (botId: string) => Promise<string | null>;
    /** Opens that same folder in the system file manager. */
    openMicoFolder?: (botId: string) => Promise<void>;
    projectAvailable?: () => Promise<boolean>;
    /**
     * Group shared folders (specs/group-shared-folders/spec.md); absent in older releases.
     * Choosing opens the native picker; with a folderId it accepts only that same folder again.
     */
    chooseGroupFolder?: (groupId: string, folderId?: string) => Promise<DesktopGroupFolder | null>;
    /** The group folders this PC grants right now. */
    groupFolders?: (groupId: string) => Promise<DesktopGroupFolder[]>;
    /** Withdraws this PC's grant for one group folder. */
    removeGroupFolder?: (groupId: string, folderId: string) => Promise<void>;
    /** Accessibility control of this PC's apps: shipped component and the owner's opt-in. */
    appControl?: () => Promise<{ available: boolean; enabled: boolean }>;
    /** Turning it on shows a native confirmation; the result is the state afterwards. */
    setAppControl?: (enabled: boolean) => Promise<{ available: boolean; enabled: boolean }>;
    /**
     * OS sandbox for Mico commands on this PC (specs/agent-command-sandbox/spec.md); available
     * only behind its qualification flag. networkControl: this PC can block a command's network.
     */
    commandSandbox?: () => Promise<DesktopCommandSandboxState>;
    /** Applies to the next command; the result is the state afterwards. */
    setCommandSandbox?: (value: { enabled: boolean; network: "allow" | "deny" }) => Promise<DesktopCommandSandboxState>;
    /**
     * The owner's T3 Code threads (specs/agent-t3-code-threads/spec.md): available when the
     * T3 Code CLI is installed; enabled only for the account that turned it on.
     */
    t3Code?: () => Promise<{ available: boolean; enabled: boolean }>;
    /** Turning it on shows a native confirmation; the result is the state afterwards. */
    setT3Code?: (enabled: boolean) => Promise<{ available: boolean; enabled: boolean }>;
    /** Password manager tools: installed CLIs and the owner's opt-in (behind the same flag). */
    passwordManager?: () => Promise<DesktopPasswordManagerState>;
    /** Turning it on shows a native confirmation; the result is the state afterwards. */
    setPasswordManager?: (enabled: boolean) => Promise<DesktopPasswordManagerState>;
    /**
     * Bitwarden: opens the native unlock prompt. 1Password: opens the 1Password app so the owner
     * can unlock it or turn on its CLI integration. The result is the state afterwards.
     */
    passwordManagerAction?: (manager: DesktopPasswordManagerKind) => Promise<DesktopPasswordManagerState>;
    onConfigure: (listener: () => void) => () => void;
  };
  /** Absent in older desktop releases. */
  whatsapp?: MycelliosDesktopWhatsApp;
  /** Optional for compatibility with older desktop releases. */
  passkeys?: {
    /** Relying parties this build is associated with for system passkeys (macOS); others fail. */
    rpIds: () => Promise<string[]>;
  };
  platform: string;
  /** Host-owned controls survive navigation (OS or local strip); absent in older releases. */
  nativeWindowFrame?: boolean;
  window: {
    close: () => Promise<void>;
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    state: () => Promise<{ minimized: boolean; maximized: boolean; fullScreen: boolean }>;
  };
  update: MycelliosDesktopUpdate;
  oauth: {
    /**
     * Open system-browser auth. A redirect_uri must be HTTP loopback with state;
     * URLs without a redirect use backend polling. Optional for older desktops.
     */
    open?: (authorizationUrl: string) => Promise<void>;
    cancel?: (authorizationUrl: string) => Promise<void>;
    /**
     * Authorization codes captured from the system browser or a legacy popup.
     * Returns an unsubscribe function.
     */
    onCallback: (listener: (callback: MycelliosDesktopOAuthCallback) => void) => () => void;
  };
}

export interface DesktopBehaviorSettings {
  launchAtLogin: boolean | null;
  keepRunningInBackground: boolean;
  keepRemoteSessions?: boolean;
  keepAwake: boolean | null;
  keepAwakeOnBattery: boolean;
  /**
   * Wake a sleeping PC a couple of minutes before the routines of the Micos homed on it
   * (specs/pc-away-work/spec.md §7). Null where Desktop cannot set wake timers; absent from
   * older Desktops.
   */
  wakeForRoutines?: boolean | null;
  externalLinkTarget: "system" | "app";
}

export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ProjectBrowserState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  selecting: boolean;
  error?: string;
  selection?: { selector: string; text: string; screenshot?: string };
}

/**
 * How the desktop app was pointed at a Mycellios server during first-run setup.
 * `new` is the Docker Compose stack this app installs and runs on the same computer.
 */
export type DesktopInstanceMode = "new" | "existing";

export interface DesktopSetup {
  mode: DesktopInstanceMode;
  serverUrl: string;
}

export interface DesktopSetupState {
  defaultLocalUrl: string;
  /** Hosted Mycellios origin, saved as an `existing` server when chosen. */
  cloudUrl: string;
  saved: DesktopSetup | null;
  /** Present when a saved or newly selected server could not be reopened. */
  error?: string;
}

export interface DesktopReachability {
  ok: boolean;
  /** HTTP status when the server answered, absent when it could not be reached. */
  status?: number;
  /** Normalized URL that was probed, absent when the input was not a usable URL. */
  url?: string;
  error?: string;
}

export interface DesktopStackProbeResponse {
  ok: true;
  imageTag: string;
}

/**
 * Lifecycle of the Docker Compose stack the desktop app manages for mode `new`.
 * `docker-missing` and `docker-not-running` wait for the person to act; `ready` and
 * `failed` are terminal until the next start.
 */
export type DesktopLocalStackPhase =
  | "idle"
  | "checking-docker"
  | "docker-missing"
  | "docker-not-running"
  | "preparing"
  | "pulling"
  | "starting"
  | "waiting-healthy"
  | "ready"
  | "failed";

export interface DesktopLocalStackState {
  phase: DesktopLocalStackPhase;
  /** One actionable sentence; null while the stack is progressing normally. */
  message: string | null;
  /** Bounded tail of docker output for the current attempt. */
  output: string[];
  /** Bytes pulled per image layer in the current attempt; the sum is the only progress Docker reports. */
  layerBytes: Record<string, number>;
  /** Image tag this app launches (`v<app version>` for installed builds, `edge` otherwise). */
  imageTag: string;
}

export type DesktopSetupLink = "docker-desktop" | "orbstack" | "docker-engine";

/**
 * Bridge exposed only to the first-run setup window. The app window keeps the
 * narrower `mycelliosDesktop` bridge so a connected server can never re-point the app.
 */
export interface RakazoSetup {
  servers?: () => Promise<(DesktopSetup & { name: string })[]>;
  forgetServer?: (url: string) => Promise<(DesktopSetup & { name: string })[]>;
  /** Used only to reserve space for native window controls in the local setup UI. */
  platform: string;
  state: () => Promise<DesktopSetupState>;
  test: (url: string) => Promise<DesktopReachability>;
  save: (setup: DesktopSetup) => Promise<{ ok: boolean; error?: string }>;
  quit: () => Promise<void>;
  /** Opens one of the Docker install pages in the system browser. */
  openLink: (link: DesktopSetupLink) => Promise<void>;
  /** The Docker Compose stack this app installs and runs for mode `new`. */
  stack: {
    state: () => Promise<DesktopLocalStackState>;
    /** Starts (or retries) the stack; a no-op while a start is already in flight. */
    start: () => Promise<DesktopLocalStackState>;
    /** Fires on every state change so progress never depends on a renderer timer. */
    onChange: (listener: (state: DesktopLocalStackState) => void) => void;
  };
}
