import { appBinding, confirmedAppOpen, parseCloudAppFrame, parseCloudAppResult, sameAppBinding, type CloudAppResult } from "../../../packages/adapters/src/cloud-app-session.js";
import { CLOUD_APP_TTL_MS, type CloudAppBinding, type CloudAppController, type CloudAppEnd } from "../../../packages/adapters/src/cloud-app-session.js";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { setImmediate as deferTurn } from "node:timers/promises";
import { recordDesktopDiagnostic, desktopExceptionFields } from "./diagnostics.js";
import type { DesktopFailureCode } from "@mycellios/contracts";
import type { UpdateResumeBinding } from "./update-resume.js";
import type { PairedAntseedSecrets } from "./paired-antseed-secrets.js";
import type {
  DesktopExecutorOperation,
  DesktopExecutorPoll,
} from "../../../../contracts/desktop-executor.js";
import {DESKTOP_WORKSPACE_REPORT_LIMIT, parseDesktopBinding, parseDesktopUpcoming, type DesktopLeaveReason, type DesktopPlatform} from "../../../../contracts/desktop-executor.js";
import {
  HOST_COMPUTER_MAX_BYTES,
  hostComputerRequest,
} from "../../../packages/adapters/src/host-computer-protocol.js";
import {
  NATIVE_OBSERVER_GRACE_MS,
  NATIVE_OBSERVER_ID,
  NATIVE_OBSERVER_OFFSET,
  NATIVE_OBSERVER_ROUTE,
  canObserveNativeOperation,
  nativeObserverId,
} from "../../../packages/adapters/src/host-computer-observer.js";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Below this silence the PC still shows as connected. */
const ONLINE_MS = 40_000;
/**
 * Running work survives a server stall this long. A busy API can hold relay
 * requests for 20-40 s; the server's presence lease (90 s) outlasts this.
 */
const RELAY_STALL_MS = 85_000;
const RESULT_ATTEMPT_MS = 15_000;
/**
 * Bytes of native output per result POST. Base64 keeps it under the server's
 * 350,000-character frame and 360,000-byte body bounds.
 */
export const RESULT_FRAME_BYTES = 240 * 1024;
const POLL_RETRY_BASE_MS = 250;
/** The server writes at least every 15 s; a channel silent this long is gone. */
const CHANNEL_IDLE_MS = 45_000;
/** The server writes its first line at once; a channel slower than this is being held back. */
const CHANNEL_FIRST_LINE_MS = 5_000;
/** After a held-back channel, this PC keeps to the poll for this long. */
const CHANNEL_PAUSE_MS = 10 * 60_000;
/** The most bytes one agent channel line may hold (one PC request and its envelope). */
const CHANNEL_LINE_BYTES = HOST_COMPUTER_MAX_BYTES + 64 * 1024;
const POLL_RETRY_MAX_MS = 5_000;
/**
 * A resumable agent run outlasts the stall by this long while its relay restarts or this PC
 * reconnects, matching the server grace (specs/desktop-relay-resume/spec.md).
 */
const RESUME_GRACE_MS = 120_000;
/** Bytes of a resumable run's acknowledged frames kept to send again to a relay that restarted. */
const RESUME_REPLAY_BYTES = 8 * 1024 * 1024;
/** Rewinds one frame may ask for before the run is given up, so two peers can never loop. */
const RESUME_REWINDS = 8;
const RESUME_HEADERS = { "x-mycellios-desktop-resume": "1" };

/**
 * Delay before the next poll. A failed poll (usually the API restarting) waits 250 ms,
 * doubling up to 5 s, instead of retrying at once; every Desktop doing that at the same
 * moment floods the server while it starts. The cap stays far inside RELAY_STALL_MS.
 */
export function pollRetryDelayMs(failures: number, held: boolean): number {
  // A held poll already waits on the server; a plain one asks every 2 s.
  const idle = held ? 0 : 2_000;
  if (failures <= 0) return idle;
  return Math.max(idle, Math.min(POLL_RETRY_MAX_MS, POLL_RETRY_BASE_MS * 2 ** (failures - 1)));
}

const RELAY_CONFLICT_MESSAGE = "The PC connection changed. Try again.";

/** The server's short reason for a 409, or a neutral sentence; never asks to sign in again. */
export async function relayConflictMessage(response: Response): Promise<string> {
  return (await relayConflict(response)).message;
}

/** A 409's reason and, when a resumed run asks for earlier frames, the first one it needs. */
async function relayConflict(response: Response): Promise<{ message: string; expected?: number }> {
  try {
    const body = (await response.json()) as { error?: unknown; code?: unknown; expected?: unknown };
    const text = typeof body.error === "string" ? body.error.trim() : "";
    const expected = body.code === "desktop_resume" && typeof body.expected === "number" && Number.isSafeInteger(body.expected) && body.expected >= 0 ? body.expected : undefined;
    return { message: text && text.length <= 200 && !/[\r\n]/.test(text) ? text : RELAY_CONFLICT_MESSAGE, ...(expected !== undefined ? { expected } : {}) };
  } catch {
    return { message: RELAY_CONFLICT_MESSAGE };
  }
}

/** A delivery the broker has already accepted must be forgotten, never aborted or replayed. */
export function missingOperationAction(
  id: string,
  active: readonly string[],
  settled: ReadonlySet<string>,
): "keep" | "forget" | "abort" {
  if (active.includes(id)) return "keep";
  if (settled.has(id)) return "forget";
  return "abort";
}
/** Native-only outbound transport. The renderer never receives the host bearer. */
export class DesktopRelayClient {
  private deviceId: string = randomUUID();
  private grants = new Map<string, { generation: string }>();
  private active = new Map<string, AbortController>();
  private observingNative = new Set<string>();
  private settled = new Set<string>();
  private pollController?: AbortController;
  private stopped = true;
  private timer?: ReturnType<typeof setTimeout>;
  private lastContact = 0;
  private pollFailures = 0;
  private lastBindingCheck = 0;
  /** The last poll listed every grant of this PC, so the server can hold the next one open. */
  private serverHolds = false;
  private owner?: string;
  private accountGeneration?: string;
  private accountIdentity?: {userId:string;spaceId:string;connectionId:string};
  private intent=0;
  private updating = false;
  /** The server said it accepts this PC's Mico folder keys; older servers refuse unknown fields. */
  private reportWorkspaces = false;
  /**
   * The server keeps each Mico on its home PC (`homes: 1`): it accepts this PC's name and
   * system in registrations and `move: 1` in binds. Older servers refuse both fields.
   */
  private homesOffered = false;
  /**
   * The server records why this PC leaves (`presence: 1`, specs/pc-away-work/spec.md §5): only
   * then does a release carry its reason. Older servers refuse the field.
   */
  private presenceOffered = false;
  /** The server lists when the routines of the Micos homed here run next (`upcoming: 1`). */
  private upcomingOffered = false;
  /** The server keeps this PC's next wake for routines (`wake: 1`) and accepts `nextWakeAt`. */
  private wakeOffered = false;
  private updateNotices = new Map<string, () => Promise<void>>();
  /** The server offered an agent channel (specs/desktop-agent-channel/spec.md phase 3). */
  private channelOffered = false;
  private channelRunning = false;
  private channelController?: AbortController;
  /** Operations received on the agent channel: acknowledged by their result, never by a poll. */
  private channelOps = new Set<string>();
  /** Until then the poll carries everything: a proxy held the last channel's lines back. */
  private channelPausedUntil = 0;
  /** The server keeps resumable agent runs (specs/desktop-relay-resume/spec.md). */
  private resumeOffered = false;
  private appsOffered = false;
  private appSession?: {
    binding: CloudAppBinding;
    controller: AbortController;
    pending: boolean;
    end(reason: CloudAppEnd, report?: boolean): void;
  };
  private pairedAntseedOffered = false;
  private nativeScreenOffered = false;
  /** The relay process that answered the last poll. */
  private boot?: string;
  /** Resumable agent runs: the relay that last listed each, and since when one is missing. */
  private resumable = new Map<string, { boot?: string; missingSince?: number }>();
  constructor(
    private readonly options: {
      base: string;
      fetch: Fetch;
      localUrl: string;
      localToken: string;
      /** Aborts when this generation of the local listener stops; renewed after a successful bind. */
      executorUnavailable?: () => AbortSignal;
      revoked(): void;
      now?: () => number;
      deviceId?:string;
      agentExecution?: 1;
      nativeScreen?: 1;
      pairedAntseed?: PairedAntseedSecrets;
      cloudApps?: CloudAppController;
      /** Keeps the OS from suspending the app while an operation runs; returns its release. */
      awake?: () => () => void;
      restoreUpdate?: (identity: {userId:string;spaceId:string;connectionId:string}, botId?: string) => Promise<UpdateResumeBinding | undefined>;
      /** Keys of the Mico folders on this PC, reported with account presence. */
      workspaces?: () => string[];
      /** The wake timer set for routines (ms since the epoch), null for none; absent where none can be set. */
      wakeAt?: () => number | null;
      /** Optional display name override (e.g. headless Linux server `mycellios-server name`). */
      deviceName?: () => string | undefined;
    },
  ) { if(options.deviceId)this.deviceId=options.deviceId; }
  private async post(action: string, input: unknown, signal?: AbortSignal, headers?: Record<string, string>) {
    const response = await this.options.fetch(`${this.options.base}/api/desktop-relay/${action}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1", ...headers },
      body: JSON.stringify(input),
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(10_000),
    });
    if (!response.ok) recordDesktopDiagnostic("relay_http_failure",{httpStatus:response.status,stage:action === "result" ? "result_ack" : "poll",
      code:response.status === 401 || response.status === 403 ? "access_revoked" : response.status === 429 ? "desktop_busy" : "relay_stream_failure"});
    if (response.status === 401 || response.status === 403) {
      this.stop();
      this.options.revoked();
    }
    if (!response.ok) {
      // The PC connection changed (another PC runs this Mico, or this PC reconnected).
      // The server's own short sentence says which; signing in again would not help.
      const conflict = response.status === 409 ? await relayConflict(response) : undefined;
      throw Object.assign(new Error(response.status >= 500
        // A server restart or overload, not an account problem: signing in again would not help.
        ? "The server is temporarily unavailable."
        : conflict
          ? conflict.message
          : "Desktop connection is unavailable. Sign in again or reconnect the project."), { status: response.status,
        ...(conflict?.expected !== undefined ? { resumeExpected: conflict.expected } : {}) });
    }
    return response;
  }
  async identity() {
    const read = async () => (await (await this.post("identity", {})).json()) as {
      userId: string; spaceId: string; connectionId: string;
    };
    let identity: Awaited<ReturnType<typeof read>>;
    try {
      identity = await read();
    } catch (error) {
      // This is an identity read, never a command or a permission fallback.
      // A single slow round trip must not abort an otherwise owned local startup.
      if (!error || typeof error !== "object" || !("name" in error) || error.name !== "TimeoutError") throw error;
      identity = await read();
    }
    if (
      typeof identity.userId !== "string" ||
      typeof identity.spaceId !== "string" ||
      typeof identity.connectionId !== "string"
    )
      throw new Error("Invalid Desktop identity");
    if (this.owner && this.owner !== JSON.stringify(identity)) {
      this.stop();
      this.options.revoked();
    }
    this.owner = JSON.stringify(identity);
    return identity;
  }
  /**
   * Binds a Mico to this PC. False when the server kept it on its home, another PC
   * (specs/desktop-mico-ownership/spec.md): then this PC holds no grant for it. `move`
   * makes this PC its home; it is sent only to a server that offered `homes: 1`.
   */
  async bind(botId: string, renew = false, move = false): Promise<boolean> {
    if (this.options.executorUnavailable?.().aborted) throw Error("Local computer unavailable");
    const intent=this.intent;
    const identity = await this.identity();
    const existing = this.grants.get(botId);
    const planned = !renew && !existing ? await this.options.restoreUpdate?.(identity, botId) : undefined;
    if(intent!==this.intent)throw Error("The local session changed");
    if (this.options.executorUnavailable?.().aborted) throw Error("Local computer unavailable");
    const restored = planned && (!this.options.deviceId || planned.deviceId === this.options.deviceId) &&
      (!this.grants.size || planned.deviceId === this.deviceId) ? planned : undefined;
    if (restored) this.deviceId = restored.deviceId;
    // Reassert the same grant after an API restart; never replay an operation.
    const generation =
      existing && !renew ? existing.generation : restored?.generation ?? this.accountGeneration ?? randomUUID();
    const response = await this.post("bind", {
      deviceId: this.deviceId,
      botId,
      generation,
      ...(move && this.homesOffered ? { move: 1 } : {}),
    });
    // Older servers answer { ok: true } only: the Mico is bound here. The answer is read even
    // when this client has not seen `homes: 1` (yet, or again after a restart), so a Mico
    // that stays on its home never leaves a grant here.
    const answer = await Promise.resolve().then(() => response.json()).catch(() => null) as { home?: unknown } | null;
    if(intent!==this.intent)throw Error("The local session changed");
    if (answer?.home === "elsewhere") return false;
    this.grants.set(botId, { generation });
    if (!this.lastBindingCheck) this.lastBindingCheck = (this.options.now ?? Date.now)();
    if (this.stopped) {
      this.stopped = false;
      this.lastContact = (this.options.now ?? Date.now)();
      void this.poll();
    }
    return true;
  }
  async spaces(): Promise<string[]> {
    const data=await(await this.post("spaces",{})).json() as {spaces?:unknown};
    if(!Array.isArray(data.spaces)||data.spaces.length>128||data.spaces.some(x=>typeof x!=="string"||!x||x.length>256))throw Error("Invalid account spaces");
    return data.spaces;
  }
  async registerAccount(expected: {userId:string;spaceId:string;connectionId:string}) {
    const intent=this.intent;
    const identity=await this.identity();
    if(intent!==this.intent)throw Error("The local session changed");
    if(identity.userId!==expected.userId||identity.spaceId!==expected.spaceId||identity.connectionId!==expected.connectionId)throw Error("The account session changed");
    const restored = !this.accountGeneration ? await this.options.restoreUpdate?.(identity) : undefined;
    if (restored && (!this.options.deviceId || restored.deviceId === this.options.deviceId)) {
      this.deviceId = restored.deviceId;
      this.accountGeneration = restored.generation;
    }
    if (intent !== this.intent) throw Error("The local session changed");
    this.accountIdentity=identity;
    this.accountGeneration ??= randomUUID();
    // The first poll registers and checks the account before it can receive work.
    if(this.stopped){this.stopped=false;this.lastContact=0;await this.poll();}
  }
  async revoke() {
    this.stop();
    try {
      await this.post("revoke", { deviceId: this.deviceId });
    } catch {
      /* API lease expires without another poll */
    }
  }
  /**
   * Stops and tells the server this PC is going offline now, so new messages
   * are not handed to a poll that will never come. Consent stays; a failed or
   * refused notice is ignored and the server's presence lease still expires.
   */
  release(reason?: DesktopLeaveReason): Promise<void> | undefined {
    const online = !this.stopped && this.lastContact > 0;
    const deviceId = this.deviceId;
    const said = this.presenceOffered ? reason : undefined;
    this.stop();
    return online ? this.notifyReleased(deviceId, said) : undefined;
  }
  /**
   * The operating system is suspending: tell a server that records presence, without stopping.
   * A best effort; the lease still ends the session if the PC does not wake within it.
   */
  announceSleep(): Promise<void> | undefined {
    this.appSession?.end("disconnected");
    if (this.stopped || this.lastContact <= 0 || !this.presenceOffered) return undefined;
    return this.notifyReleased(this.deviceId, "sleep");
  }

  /**
   * When the routines of the Micos homed on this PC run next, in ms since the epoch, one list per
   * routine (specs/pc-away-work/spec.md §7). Undefined from a server that does not offer it, or
   * before this account session's first answer.
   */
  async upcoming(): Promise<number[][] | undefined> {
    if (this.stopped || !this.accountGeneration || !this.upcomingOffered) return undefined;
    const answer = parseDesktopUpcoming(await (await this.post("upcoming", { deviceId: this.deviceId })).json());
    return answer.routines.map(routine => routine.times.map(time => Date.parse(time)));
  }

  private async notifyReleased(deviceId: string, reason?: DesktopLeaveReason) {
    try {
      const response = await this.options.fetch(`${this.options.base}/api/desktop-relay/release`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
        body: JSON.stringify({ deviceId, ...(reason ? { reason } : {}) }),
        redirect: "error",
        signal: AbortSignal.timeout(2_000),
      });
      await response.body?.cancel();
    } catch {
      /* the presence lease expires on the server */
    }
  }
  connected(botId: string) {
    return this.online() && this.grants.has(botId);
  }
  online() {
    return !this.stopped && !this.options.executorUnavailable?.().aborted &&
      this.lastContact > 0 && (this.options.now ?? Date.now)() - this.lastContact < ONLINE_MS;
  }
  resumeBindings(): UpdateResumeBinding[] {
    const identity = this.accountIdentity ?? (this.owner ? JSON.parse(this.owner) : undefined);
    if (!identity) return [];
    const binding = { base: this.options.base, ...identity, deviceId: this.deviceId };
    return this.accountGeneration ? [{ ...binding, generation: this.accountGeneration }] :
      [...this.grants].map(([botId, grant]) => ({ ...binding, generation: grant.generation, botId }));
  }
  async beginUpdate() {
    recordDesktopDiagnostic("update_started", {active:this.active.size});
    this.updating = true;
    this.appSession?.end("stopped");
    await Promise.all([...this.updateNotices.values()].map(notice => notice()));
  }
  cancelUpdate() { this.updating = false; }
  busy() {
    return this.active.size > 0;
  }
  stop() {
    if (!this.stopped) recordDesktopDiagnostic("relay_stopped", {active:this.active.size});
    this.pollController?.abort();
    ++this.intent;
    this.stopped = true;
    clearTimeout(this.timer);
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    this.grants.clear();
    this.accountGeneration=undefined;
    this.accountIdentity=undefined;
    this.reportWorkspaces=false;
    this.homesOffered=false;
    this.presenceOffered=false;
    this.upcomingOffered=false;
    this.wakeOffered=false;
    this.serverHolds=false;
    this.channelOffered=false;
    this.channelController?.abort();
    this.channelOps.clear();
    this.resumeOffered=false;
    this.pairedAntseedOffered=false;
    this.appsOffered=false;
    this.boot=undefined;
    this.resumable.clear();
  }
  /** The wake time as the account registration carries it: an ISO instant or null; undefined when not reported. */
  private nextWake(): string | null | undefined {
    if (!this.options.wakeAt) return undefined;
    try {
      const at = this.options.wakeAt();
      return at === null || !Number.isFinite(at) ? null : new Date(at).toISOString();
    } catch {
      return undefined; // The server keeps the last report from this PC.
    }
  }
  private ownedWorkspaces() {
    if (!this.accountGeneration || !this.reportWorkspaces || !this.options.workspaces) return undefined;
    try {
      return this.options.workspaces().filter(key => /^[a-f0-9]{64}$/.test(key)).slice(0, DESKTOP_WORKSPACE_REPORT_LIMIT);
    } catch {
      return undefined; // The server keeps the last report from this PC.
    }
  }
  private async poll() {
    if (this.stopped) return;
    const intent = this.intent;
    const executor = this.options.executorUnavailable?.();
    const pollController = new AbortController(); this.pollController = pollController;
    const signals = [pollController.signal, AbortSignal.timeout(25_000)];
    if (executor) signals.push(executor);
    const previousActive = new Set(this.active.keys());
    const workspaces = this.ownedWorkspaces();
    // A held poll returns at once when work arrives, so idle PCs ask about four times a minute.
    const wait = Boolean(this.lastContact) && (Boolean(this.options.agentExecution) || this.serverHolds);
    // Offered only after the server said it keeps resumable runs; older servers refuse the field.
    const agentResume = Boolean(this.accountGeneration && this.options.agentExecution && this.resumeOffered);
    const pairedAntseedDeviceName = this.pairedAntseedOffered && this.options.pairedAntseed
      ? hostname().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 128) || "Desktop"
      : undefined;
    // The PC's name and system, so the owner can tell the home PCs of their Micos apart.
    const device = this.accountGeneration && this.homesOffered ? desktopDeviceDescription(this.options.deviceName?.() || hostname()) : undefined;
    const apps = device?.platform === "windows" && this.appsAvailable();
    if (!apps) this.appSession?.end("revoked");
    const wake = this.accountGeneration && this.wakeOffered ? this.nextWake() : undefined;
    let advertised = this.lastContact > 0;
    try {
      executor?.throwIfAborted();
      advertised = true;
      const state = (await (
        await this.post(this.accountGeneration ? "account" : "poll", { deviceId: this.deviceId,...(this.accountGeneration ? {generation:this.accountGeneration,identity:this.accountIdentity,...(this.options.agentExecution ? {agentExecution:this.options.agentExecution} : {}),...(agentResume ? {agentResume:1} : {}),...(apps ? {cloudApps:1,arch:"x64"} : {}),...(this.nativeScreenOffered && this.options.nativeScreen ? { nativeScreen: 1 } : {}),...(pairedAntseedDeviceName ? {pairedAntseed:1,pairedAntseedDeviceName} : {}),...(workspaces ? {workspaces} : {}),...(device ?? {}),...(wake !== undefined ? {nextWakeAt:wake} : {})} : {}),...(wait ? {wait:true,active:[...previousActive].filter(id => !this.channelOps.has(id))} : {}) }, AbortSignal.any(signals))
      ).json()) as DesktopExecutorPoll & { identity?: unknown; cloudApps?: 1 };
      if (this.stopped || intent !== this.intent) return;
      executor?.throwIfAborted();
      // Report Mico folders only to a server that asked for them, from its next poll on.
      if (this.accountGeneration) this.reportWorkspaces = state.ownership === 1;
      if (this.accountGeneration) this.homesOffered = state.homes === 1;
      if (this.accountGeneration) this.presenceOffered = state.presence === 1;
      if (this.accountGeneration) this.upcomingOffered = state.upcoming === 1;
      if (this.accountGeneration) this.wakeOffered = state.wake === 1;
      if (this.accountGeneration) this.resumeOffered = state.agentResume === 1 && Boolean(this.options.agentExecution);
      this.appsOffered = Boolean(this.accountGeneration && state.cloudApps === 1 && state.agentChannel === 1);
      if (!this.appsOffered) this.appSession?.end("disconnected");
      this.pairedAntseedOffered = state.pairedAntseed === 1;
      this.nativeScreenOffered = state.nativeScreen === 1;
      this.boot = typeof state.boot === "string" && state.boot.length <= 64 ? state.boot : undefined;
      if (!this.owner || JSON.stringify(state.identity) !== this.owner) {
        this.stop();
        this.options.revoked();
        return;
      }
      if (
        !Array.isArray(state.active) ||
        !Array.isArray(state.operations) ||
          state.operations.length > (this.options.agentExecution ? 20 : 8)
      )
        throw new Error("Invalid Desktop poll");
      // Bindings are volatile on the API. Reassert only the same owner-approved
      // generation after a restart; commands/results are never resubmitted here.
      const now = (this.options.now ?? Date.now)();
      if (!this.accountGeneration) {
        // A server that lists this PC's bindings shows exactly which ones a restart lost;
        // without that list, keep reasserting every grant periodically.
        const listed = Array.isArray(state.bindings) && state.bindings.length <= 128
          ? new Set(state.bindings.filter(b => b?.deviceId === this.deviceId).map(b => `${b.botId}\n${b.generation}`))
          : undefined;
        const missing = [...this.grants].filter(([botId, grant]) => !listed?.has(`${botId}\n${grant.generation}`));
        this.serverHolds = false;
        if (listed ? missing.length > 0 : now - this.lastBindingCheck >= 15_000) {
          for (const [botId, grant] of missing) {
            await this.post("bind", { deviceId: this.deviceId, botId, generation: grant.generation }, executor);
            if (this.stopped || intent !== this.intent) return;
            executor?.throwIfAborted();
          }
          this.lastBindingCheck = now;
        }
        this.serverHolds = Boolean(listed) && this.grants.size > 0;
      }
      if(this.accountGeneration){
        if(!Array.isArray(state.bindings)||state.bindings.length>128)throw Error("Invalid account bindings");
        const grants=new Map<string,{generation:string}>();
        for(const raw of state.bindings){const b=parseDesktopBinding(raw);if(b.deviceId!==this.deviceId)continue;grants.set(b.botId,{generation:b.generation});}
        this.grants=grants;
      }
      if (!this.lastContact || (this.options.now ?? Date.now)() - this.lastContact >= ONLINE_MS) recordDesktopDiagnostic("relay_connected");
      this.lastContact = (this.options.now ?? Date.now)();
      this.pollFailures = 0;
      // Messages for agent runs travel on the agent channel while the server offers it.
      this.channelOffered = state.agentChannel === 1 && Boolean(this.options.agentExecution);
      if (this.channelOffered && (this.options.now ?? Date.now)() >= this.channelPausedUntil) void this.runChannel();
      for (const [id, controller] of this.active) {
        // The server never lists channel operations in a poll; their result settles them.
        if (this.channelOps.has(id)) continue;
        const resume = this.resumable.get(id);
        if (resume && state.active.includes(id)) { resume.boot = this.boot; resume.missingSince = undefined; }
        // A relay that restarted lists a resumable run only once its worker reattaches: keep the
        // local run for the grace instead of stopping it. The same relay missing it means it ended.
        if (resume && !state.active.includes(id) && !this.settled.has(id) && this.boot && resume.boot && this.boot !== resume.boot) {
          resume.missingSince ??= now;
          if (now - resume.missingSince <= RESUME_GRACE_MS) continue;
        }
        const action = missingOperationAction(id, state.active, this.settled);
        if (action === "keep") continue;
        this.active.delete(id);
        if (action === "forget") { this.settled.delete(id); continue; }
        controller.abort();
      }
      for (const id of state.active)
        if (!previousActive.has(id) && !this.active.has(id) && !state.operations.some((op) => op.id === id)) {
          recordDesktopDiagnostic("delivery_lost", {operationId:id,code:"delivery_lost",stage:"poll"});
          // A lost poll is an uncertain delivery, never a reason to replay an effectful command.
          try {
            await this.post("result", {
              deviceId: this.deviceId,
              id,
              seq: 0,
              data: Buffer.from(
                JSON.stringify({
                  error: "Desktop delivery was interrupted. Check results before retrying.",
                }) + "\n",
              ).toString("base64"),
              done: true,
            });
          } catch {
            // The orphan may have expired on the API. Other operations in this
            // authenticated batch still have their own valid delivery.
            if (this.stopped) return;
          }
        }
      for (const operation of state.operations) this.startOperation(operation, false);
    } catch (error) {
      if (this.stopped || intent !== this.intent) return;
      if (executor?.aborted) {
        this.lastContact = 0;
        this.serverHolds = false;
        // Releasing a device also ends its claimed operations at the broker.
        // Let a native observer reconnect while its original dispatch is alive.
        if (this.observingNative.size === 0) {
          this.channelOffered = false;
          this.channelController?.abort();
          if (advertised) await this.notifyReleased(this.deviceId);
        }
        if (!this.stopped && intent === this.intent) this.schedulePoll(500);
        return;
      }
      // An older API behind the same address refuses the extra field; the next poll
      // goes without it until a server offers the report again.
      if (workspaces) this.reportWorkspaces = false;
      // The same for the resume offer and the home PC, but only on a refusal: a restarting
      // server (5xx or no answer) must not make the next registration forget them.
      const refused = relayStatus(error);
      if (device && refused !== undefined && refused < 500) this.homesOffered = false;
      if (wake !== undefined && refused !== undefined && refused < 500) this.wakeOffered = false;
      if (agentResume && refused !== undefined && refused < 500) this.resumeOffered = false;
      if (refused !== undefined && refused < 500) {
        this.nativeScreenOffered = false;
        this.pairedAntseedOffered = false;
        this.appsOffered = false;
        this.appSession?.end("disconnected");
      }
      // After a failure (often an API restart) poll without waiting so lost bindings are listed first.
      this.serverHolds = false;
      if (!this.stopped && !pollController.signal.aborted) {
        this.pollFailures++;
        recordDesktopDiagnostic("relay_poll_failed", {stage:"poll",...desktopExceptionFields(error)});
      }
      // A slow server is not an outage: running work keeps its operations until
      // the stall outlasts what the server's own presence lease tolerates.
      const silent = (this.options.now ?? Date.now)() - this.lastContact;
      if (silent > RELAY_STALL_MS) {
        // A resumable agent run keeps going for the grace: its relay keeps it as long.
        const holds = (id: string) => this.resumable.has(id) && silent <= RELAY_STALL_MS + RESUME_GRACE_MS;
        const stopping = [...this.active].filter(([id]) => !holds(id));
        if (stopping.length) recordDesktopDiagnostic("relay_expired", {active:stopping.length,code:"desktop_disconnected",stage:"poll"});
        // Stop uncertain commands, but retain the approved binding while the
        // network is unavailable. A fresh authenticated poll must precede work.
        // Explicit 401/403 or an identity change still revokes everything.
        for (const [id, controller] of stopping) { controller.abort(); this.active.delete(id); }
      }
    }
    if (!this.stopped && intent === this.intent)
      this.schedulePoll(pollRetryDelayMs(this.pollFailures, Boolean(this.options.agentExecution) || this.serverHolds));
  }
  private schedulePoll(ms: number) {
    this.timer = setTimeout(() => void this.poll(), ms);
    this.timer.unref();
  }
  /** Runs one delivered operation once; a redelivered one already started here is skipped. */
  private startOperation(operation: DesktopExecutorOperation, channel: boolean) {
    // A channel message that went back to the poll arrives again: never start it twice.
    if (this.active.has(operation.id) || this.settled.has(operation.id)) return;
    const input = hostComputerRequest.safeParse(operation.request);
    if (
      !input.success ||
      operation.binding?.deviceId !== this.deviceId ||
      operation.binding.generation !== this.grants.get(input.data.botId)?.generation ||
      input.data.botId !== operation.binding.botId ||
      (channel && input.data.method !== "agentMessage")
    )
      return;
    const controller = new AbortController();
    recordDesktopDiagnostic("operation_received", {operationId:operation.id,runId:"runId" in input.data ? input.data.runId : undefined,method:input.data.method,...(channel ? {stage:"channel"} : {})});
    this.active.set(operation.id, controller);
    if (channel) this.channelOps.add(operation.id);
    // The relay marks a run resumable only for a PC that offered agentResume.
    if (input.data.method === "agentRun" && input.data.resumable === 1) this.resumable.set(operation.id, { boot: this.boot });
    const release = this.options.awake?.();
    const request = input.data;
    if (request.method === "agentRun") {
      delete request.pairedAntseedOwner;
      if (request.targetDesktopDeviceKey) {
        const identity = this.accountIdentity;
        const deviceKey = createHash("sha256").update(`mycellios-desktop-device-v1\n${this.deviceId}`).digest("hex");
        if (this.options.pairedAntseed && identity && request.targetDesktopDeviceKey === deviceKey) {
          request.pairedAntseedOwner = { userId: identity.userId, spaceId: identity.spaceId, deviceId: this.deviceId };
        }
      }
    }
    void this.execute({ ...operation, request }, controller).finally(() => {
      release?.(); this.active.delete(operation.id); this.settled.delete(operation.id); this.channelOps.delete(operation.id); this.resumable.delete(operation.id);
    });
  }
  /**
   * Keeps one agent channel open while the server offers it: each message for an agent run
   * arrives on it as soon as it is dispatched, instead of through a poll answered and re-armed
   * per message. A channel that ends or goes quiet is opened again; the server delivers again
   * what was not acknowledged, and startOperation skips anything already started.
   */
  private async runChannel() {
    if (this.channelRunning) return;
    this.channelRunning = true;
    const intent = this.intent;
    let failures = 0;
    try {
      while (!this.stopped && intent === this.intent && this.channelOffered) {
        const controller = new AbortController();
        this.channelController = controller;
        try {
          const opening = setTimeout(() => controller.abort(), CHANNEL_IDLE_MS);
          const channelId = this.appsOffered && this.options.cloudApps ? randomUUID() : undefined;
          const headers = channelId && this.accountGeneration ?
            { "x-mycellios-app-channel": channelId, "x-mycellios-app-generation": this.accountGeneration } : undefined;
          const response = await this.post("channel", { deviceId: this.deviceId }, controller.signal, headers).finally(() => clearTimeout(opening));
          failures = 0;
          await this.readChannel(response, controller, channelId);
        } catch (error) {
          if (error instanceof ChannelHeldBack) {
            // Something between this PC and the server buffers the stream: keep to the poll.
            this.channelPausedUntil = (this.options.now ?? Date.now)() + CHANNEL_PAUSE_MS;
            recordDesktopDiagnostic("relay_poll_failed", {stage:"channel",code:"relay_stream_failure"});
            break;
          }
          if (!this.stopped && intent === this.intent && !controller.signal.aborted) {
            failures++;
            recordDesktopDiagnostic("relay_poll_failed", {stage:"channel",...desktopExceptionFields(error)});
          }
        } finally { controller.abort(); }
        if (this.stopped || intent !== this.intent) break;
        await pause(pollRetryDelayMs(failures, true), new AbortController().signal);
      }
    } finally { this.channelRunning = false; }
  }
  private async readChannel(response: Response, controller: AbortController, channelId?: string) {
    const seen = new Set<string>();
    if (!response.body) throw Error("Agent channel unavailable");
    const reader = response.body.getReader();
    let idle: ReturnType<typeof setTimeout> | undefined;
    const watch = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(), CHANNEL_IDLE_MS); idle.unref?.(); };
    controller.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { once: true });
    let pending: Buffer = Buffer.alloc(0);
    let heldBack = false;
    clearTimeout(idle);
    idle = setTimeout(() => { heldBack = true; controller.abort(); }, CHANNEL_FIRST_LINE_MS);
    try {
      for (;;) {
        const { value, done } = await reader.read().catch((error: unknown) => {
          if (heldBack) throw new ChannelHeldBack();
          throw error;
        });
        if (heldBack) throw new ChannelHeldBack();
        if (done) return;
        watch();
        this.lastContact = (this.options.now ?? Date.now)();
        pending = Buffer.concat([pending, value]);
        for (let end = pending.indexOf(10); end >= 0; end = pending.indexOf(10)) {
          const line = pending.subarray(0, end).toString("utf8");
          pending = pending.subarray(end + 1);
          if (!line.trim()) continue;
          const message = JSON.parse(line) as { keepalive?: unknown; pairedAntseed?: unknown } & Partial<DesktopExecutorOperation>;
          if ("cloudApps" in message) {
            if (channelId && !controller.signal.aborted) this.handleAppFrame(message, channelId, controller, seen);
            continue;
          }
          if (message.keepalive === 1) continue;
          if (message.pairedAntseed === 1) {
            void this.handlePairedAntseed(message, controller.signal);
            continue;
          }
          if (typeof message.id !== "string" || !/^[a-f0-9-]{36}$/.test(message.id)) throw Error("Invalid agent channel message");
          this.startOperation(message as DesktopExecutorOperation, true);
        }
        if (pending.byteLength > CHANNEL_LINE_BYTES) throw Error("Agent channel line exceeds its limit");
      }
    } finally {
      clearTimeout(idle);
      await reader.cancel().catch(() => undefined);
    }
  }
  private appsAvailable() {
    try {
      return this.appsOffered && !this.updating && !this.stopped && this.options.agentExecution === 1 &&
        process.platform === "win32" && process.arch === "x64" && this.options.cloudApps?.available() === true;
    } catch { return false; }
  }
  private handleAppFrame(raw: unknown, channelId: string, channel: AbortController, seen: Set<string>) {
    let frame: ReturnType<typeof parseCloudAppFrame>;
    try { frame = parseCloudAppFrame(raw); } catch { return; }
    const { route, message } = frame;
    const identity = this.accountIdentity;
    const local = this.options.cloudApps;
    if (!identity || !local || route.channelId !== channelId || route.deviceId !== this.deviceId ||
        route.connectionId !== identity.connectionId || route.generation !== this.accountGeneration ||
        message.userId !== identity.userId || message.spaceId !== identity.spaceId ||
        message.deviceKey !== createHash("sha256").update(`mycellios-desktop-device-v1\n${this.deviceId}`).digest("hex") ||
        seen.has(route.id)) return;
    // The set dies with this channel. Never evict an id while a duplicate could still arrive.
    if (seen.size >= 4096) { channel.abort(); return; }
    seen.add(route.id);
    const report = async (result: CloudAppResult) => {
      try {
        parseCloudAppResult(result);
        await this.post("cloud-app-result", result, AbortSignal.any([channel.signal, AbortSignal.timeout(10_000)]));
      } catch (error) {
        // An uncertain result cannot be replayed or leave the PC accessible.
        if (!channel.signal.aborted && this.appSession?.binding.sessionId === route.sessionId)
          this.appSession.end("disconnected", false);
        if (!channel.signal.aborted && relayStatus(error) !== 409) channel.abort();
      }
    };
    let active = this.appSession;
    if (message.kind === "close") {
      if (active && sameAppBinding(active.binding, message)) active.end(message.reason, false);
      return;
    }
    const ttl = message.expiresAt - (this.options.now ?? Date.now)();
    if (!this.appsAvailable() || ttl <= 0 || ttl > CLOUD_APP_TTL_MS) {
      if (active && sameAppBinding(active.binding, message)) active.end(ttl <= 0 ? "expired" : "revoked");
      else void report({ ...route, reply: { ok: false, code: "unavailable", error: "Desktop unavailable.", ended: "unavailable" } });
      return;
    }
    if (message.kind === "open") {
      if (seen.has(`session:${message.sessionId}`)) return;
      if (active) {
        // One session per PC. Answer, so the chat does not wait until this request expires.
        void report({ ...route, reply: { ok: false, code: "busy", error: "Desktop is in use.", retry: "safe", ended: "unavailable" } });
        return;
      }
      seen.add(`session:${message.sessionId}`);
      const controller = new AbortController();
      const disconnected = () => session.end("disconnected", false);
      const timer = setTimeout(() => session.end("expired"), ttl);
      timer.unref();
      const session = { binding: appBinding(message), controller, pending: false,
        end: (reason: CloudAppEnd, notify = true) => {
          if (this.appSession !== session) return;
          this.appSession = undefined;
          clearTimeout(timer);
          channel.signal.removeEventListener("abort", disconnected);
          controller.abort(reason);
          if (notify && !channel.signal.aborted) void report({ ...route, end: reason });
        } };
      channel.signal.addEventListener("abort", disconnected, { once: true });
      active = this.appSession = session;
    }
    if (!active || active.pending || !sameAppBinding(active.binding, message)) return;
    const session = active;
    session.pending = true;
    void (async () => {
      try {
        const reply = await local.handle(message, session.controller.signal, reason => session.end(reason));
        if (this.appSession !== session) return;
        session.pending = false;
        if (!reply.ok && (reply.ended || message.kind === "open")) session.end(reply.ended ?? "declined", false);
        if (message.kind === "open" && reply.ok && !confirmedAppOpen(reply)) session.end("declined", false);
        await report({ ...route, reply });
      } catch { session.end("unavailable"); }
    })();
  }
  private async handlePairedAntseed(
    message: { id?: unknown; action?: unknown; reference?: unknown; apiKey?: unknown },
    channelSignal: AbortSignal,
  ) {
    const store = this.options.pairedAntseed;
    const identity = this.accountIdentity;
    const deviceId = this.deviceId;
    if (!store || !identity || !this.pairedAntseedOffered || typeof message.id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(message.id) || typeof message.reference !== "string") return;
    const owner = { ...identity, deviceId };
    const signal = AbortSignal.any([channelSignal, AbortSignal.timeout(27_000)]);
    let reply: unknown;
    try {
      signal.throwIfAborted();
      if (message.action === "connect" && typeof message.apiKey === "string")
        reply = { catalog: await store.connect(owner, message.reference, message.apiKey, signal) };
      else if (message.action === "remove") {
        await store.remove(owner, message.reference);
        reply = { removed: true };
      } else return;
    } catch (error) {
      reply = { error: error instanceof Error && error.message === "AntSeed rejected the gateway key."
        ? "key_rejected" : "gateway_unavailable" };
    }
    if (!signal.aborted && this.accountIdentity === identity)
      await this.post("paired-antseed-result", { deviceId, id: message.id, reply }, signal).catch(() => undefined);
  }
  private async execute(operation: DesktopExecutorOperation, controller: AbortController) {
    let seq = 0, closed = false, discarded = false;
    const started = (this.options.now ?? Date.now)();
    let stage: "native_request" | "native_stream" | "result_ack" = "native_request";
    let failureCode: DesktopFailureCode = "native_transport_interrupted";
    let httpStatus: number | undefined;
    const request = operation.request as {runId?:unknown;method?:unknown};
    const correlation = {operationId:operation.id,runId:request.runId,method:request.method};
    const observeNative = nativeObserverId(operation.id) && canObserveNativeOperation(operation.request);
    const nativeHeaders = {
      authorization: `Bearer ${this.options.localToken}`,
      ...(observeNative ? { [NATIVE_OBSERVER_ID]: operation.id } : {}),
    };
    let nativeOffset = 0;
    let observerReconnections = 0;
    const recoverNative = async (failure: unknown) => {
      if (!observeNative || observerReconnections++ >= 3) throw failure;
      const deadline = Date.now() + NATIVE_OBSERVER_GRACE_MS;
      while (!controller.signal.aborted) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        let response: Response | undefined;
        try {
          response = await fetchObserverHeaders(`${this.options.localUrl}${NATIVE_OBSERVER_ROUTE}`, {
            headers: { ...nativeHeaders, [NATIVE_OBSERVER_OFFSET]: String(nativeOffset) },
            redirect: "error",
            signal: controller.signal,
          }, remaining);
        } catch {
          // The same listener may still be rebinding its port.
        }
        if (response?.ok && response.body) {
          recordDesktopDiagnostic("operation_resumed", { ...correlation, lastSequence: seq - 1 });
          return response;
        }
        if (response) {
          void response.body?.cancel().catch(() => undefined);
          if (response.status !== 409) throw failure;
        }
        const retryDelay = Math.min(250, deadline - Date.now());
        if (retryDelay <= 0 || controller.signal.aborted) break;
        await pause(retryDelay, controller.signal);
      }
      throw failure;
    };
    let delivery = Promise.resolve();
    // A resumable run (specs/desktop-relay-resume/spec.md) survives a relay restart: it waits
    // the grace for the relay, and keeps recent acknowledged frames to send again to a relay
    // whose worker had not read them. A frame is never run again; only its bytes travel again.
    const resumable = this.resumable.has(operation.id);
    const headers = resumable ? RESUME_HEADERS : undefined;
    type Sent = {deviceId:string;id:string;seq:number;data:string;done:boolean};
    const retained: Sent[] = [];
    let retainedBytes = 0;
    const attemptSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(RESULT_ATTEMPT_MS)]);
    const replay = async (from: number) => {
      const start = retained.findIndex(frame => frame.seq === from);
      if (start < 0) throw new ResumeGap(from);
      for (const frame of retained.slice(start)) await this.post("result", frame, attemptSignal(), headers);
      recordDesktopDiagnostic("operation_resumed", {...correlation,lastSequence:from});
    };
    const send = (data: Uint8Array, done: boolean): Promise<void> => {
      const next = delivery.then(async () => {
        if (closed) return;
        const body: Sent = {deviceId:this.deviceId,id:operation.id,seq,data:Buffer.from(data).toString("base64"),done};
        // The server accepts the same sequence and bytes again as a lost
        // acknowledgement, so a stalled API delays this frame instead of ending the run.
        const deadline = (this.options.now ?? Date.now)() + RELAY_STALL_MS + (resumable ? RESUME_GRACE_MS : 0);
        let rewind: number | undefined, rewinds = 0;
        for (let attempt = 0; ; attempt++) {
          if (done) this.settled.add(operation.id);
          try {
            if (rewind !== undefined) { const from = rewind; rewind = undefined; await replay(from); }
            await this.post("result", body, attemptSignal(), headers);
            this.lastContact = (this.options.now ?? Date.now)();
            break;
          }
          catch (error) {
            // The worker missed frames this PC already sent (its relay restarted): a frame it
            // cannot send again leaves a gap, so the run ends there as interrupted, never skipped.
            if (error instanceof ResumeGap) { if (done) this.settled.delete(operation.id); seq = error.expected; stage = "result_ack"; throw error; }
            const expected = resumable ? (error as { resumeExpected?: unknown }).resumeExpected : undefined;
            if (typeof expected === "number" && expected < seq && rewinds++ < RESUME_REWINDS) { rewind = expected; continue; }
            const status = relayStatus(error);
            const wait = Math.min(1_000 * 2 ** attempt, 5_000);
            // 409: the server no longer holds this operation (cancelled, timed out or
            // already closed). Retrying cannot deliver it, and nobody reads the output:
            // stop the local work instead of finishing it unobserved.
            const discard = status === 409;
            // A final frame the server may already hold stays settled while it is resent,
            // so a poll in between does not abort it as an orphan.
            if (discard || (status !== undefined && status < 500 && status !== 429) || controller.signal.aborted || this.stopped ||
                (this.options.now ?? Date.now)() + wait >= deadline) {
              if (done) this.settled.delete(operation.id);
              stage = "result_ack";
              if (discard) { discarded = true; controller.abort(); }
              throw error;
            }
            await pause(wait, controller.signal);
            if (controller.signal.aborted || this.stopped) {if (done) this.settled.delete(operation.id);stage="result_ack";throw error;}
          }
        }
        if (resumable) {
          retained.push(body); retainedBytes += body.data.length;
          while (retainedBytes > RESUME_REPLAY_BYTES && retained.length > 1) retainedBytes -= retained.shift()!.data.length;
        }
        seq++;
        closed = done;
        if (done) this.settled.add(operation.id);
        if (done) recordDesktopDiagnostic("operation_confirmed", {...correlation,lastSequence:seq-1,elapsedMs:(this.options.now ?? Date.now)()-started});
      });
      delivery = next;
      return next;
    };
    // Complete NDJSON lines wait here while a result POST is in flight; the next POST
    // carries all of them. One POST per line made every engine event, callback and model
    // read wait for the previous round trip. Only complete lines enter, so an
    // interruption never splits a frame.
    let outgoing: Buffer = Buffer.alloc(0), ending = false, ended = false;
    let sendFailure: unknown;
    let frames = Promise.resolve();
    const drain = () => {
      frames = frames.then(async () => {
        // Let an end of stream that is already arriving travel with the last lines.
        await deferTurn();
        while (outgoing.byteLength || (ending && !ended)) {
          const data = outgoing.subarray(0, RESULT_FRAME_BYTES);
          outgoing = outgoing.subarray(data.byteLength);
          const last = ending && !outgoing.byteLength;
          await send(data, last);
          if (last) ended = true;
        }
      });
      // The reader keeps going without awaiting; it checks sendFailure instead.
      frames.catch((error: unknown) => { sendFailure ??= error; controller.abort(); });
      return frames;
    };
    const append = (data: Uint8Array) => {
      if (data.byteLength) outgoing = outgoing.byteLength ? Buffer.concat([outgoing, data]) : Buffer.from(data);
    };
    const forward = (data: Uint8Array, done: boolean) => {
      append(data);
      if (done) ending = true;
      return drain();
    };
    const interrupt = async (dispatched = true) => {
      await forward(Buffer.from(JSON.stringify({error:"The PC is updating; pending work will resume after reconnecting.",code:"desktop_updating",dispatched}) + "\n"), true);
      controller.abort();
    };
    this.updateNotices.set(operation.id, interrupt);
    try {
      if (this.updating) { await interrupt(false); return; }
      if (this.options.executorUnavailable?.().aborted) {
        failureCode = "desktop_disconnected";
        throw Error("Local computer unavailable");
      }
      recordDesktopDiagnostic("operation_native_started", {...correlation,stage});
      const body = JSON.stringify(operation.request);
      if (Buffer.byteLength(body) > HOST_COMPUTER_MAX_BYTES) { failureCode="desktop_request_too_large";throw new Error("Request too large"); }
      if (observeNative) this.observingNative.add(operation.id);
      let response = await fetch(`${this.options.localUrl}/computer`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...nativeHeaders,
        },
        body,
        redirect: "error",
        signal: controller.signal,
      }).catch(recoverNative);
      if (response.headers.get("x-mycellios-desktop-error") === "desktop_updating") { await interrupt(false); return; }
      httpStatus=response.status;
      if (!response.ok || !response.body) {failureCode="native_host_failure";throw new Error("Local computer unavailable");}
      stage = "native_stream";
      let reader = response.body.getReader();
      let pending: Buffer = Buffer.alloc(0);
      try {
        for (;;) {
          if (sendFailure) throw sendFailure;
          let next: ReadableStreamReadResult<Uint8Array>;
          try {
            next = await reader.read();
          } catch (error) {
            if (sendFailure) throw sendFailure;
            const recovered = await recoverNative(error);
            reader.releaseLock();
            reader = recovered.body!.getReader();
            pending = Buffer.alloc(0);
            continue;
          }
          const { value, done } = next;
          if (sendFailure) throw sendFailure;
          if (done) {
            if (pending.byteLength) {failureCode="stream_incomplete";throw Error("Incomplete native frame");}
            await forward(new Uint8Array(), true);
            break;
          }
          pending = Buffer.concat([pending, value]);
          if (pending.byteLength > HOST_COMPUTER_MAX_BYTES) {failureCode="invalid_frame";throw Error("Native frame exceeds its limit");}
          const end = pending.lastIndexOf(10);
          if (end >= 0) {
            void forward(pending.subarray(0, end + 1), false).catch(() => undefined);
            nativeOffset += end + 1;
            pending = pending.subarray(end + 1);
            // Bound what waits for the relay: past one frame's worth, let the POSTs catch up.
            if (outgoing.byteLength > HOST_COMPUTER_MAX_BYTES) await frames;
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch (error) {
      recordDesktopDiagnostic("operation_failed", {...correlation,stage,code:failureCode,httpStatus,lastSequence:seq-1,elapsedMs:(this.options.now ?? Date.now)()-started,...desktopExceptionFields(error)});
      controller.abort();
      if (!this.stopped && !closed && !discarded) {
        try {
          await this.post("result", {
            deviceId: this.deviceId,
            id: operation.id,
            seq,
            data: Buffer.from(
              JSON.stringify({
                error: "Desktop operation interrupted. Check results before retrying.",
                code: failureCode,
                stage,
                operationId: operation.id,
              }) + "\n",
            ).toString("base64"),
            done: true,
          });
        } catch {
          /* lease/dispatch deadline reports disconnected work */
        }
      }
    } finally {
      this.observingNative.delete(operation.id);
      this.updateNotices.delete(operation.id);
    }
  }
}

class ChannelHeldBack extends Error {
  constructor() { super("Agent channel held back"); }
}

/** A resumed relay asks for frames this PC no longer keeps. */
class ResumeGap extends Error {
  constructor(readonly expected: number) { super("Desktop frames to resume are no longer available"); }
}

/** Keep operation cancellation on the stream, but bound only the wait for headers. */
export async function fetchObserverHeaders(url: string, init: RequestInit & { signal: AbortSignal }, timeoutMs: number) {
  const headers = new AbortController();
  const timer = setTimeout(() => headers.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([init.signal, headers.signal]) });
  } finally {
    clearTimeout(timer);
  }
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function relayStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** This PC's host name and system for the account's PC list; never a path or account data. */
export function desktopDeviceDescription(
  name = hostname(),
  platform: NodeJS.Platform = process.platform,
): { deviceName?: string; platform?: DesktopPlatform } {
  const deviceName = name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 128);
  const system = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform === "linux" ? "linux" : undefined;
  return { ...(deviceName ? { deviceName } : {}), ...(system ? { platform: system } : {}) };
}
