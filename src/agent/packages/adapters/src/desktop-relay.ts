import { appBinding, confirmedAppOpen, parseCloudAppMessage, sameAppBinding, type CloudAppResult } from "./cloud-app-session.js";
import { CLOUD_APP_TTL_MS, type CloudAppBinding, type CloudAppEnd, type CloudAppMessage, type CloudAppReply, type CloudAppScope } from "./cloud-app-session.js";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AdapterContext } from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { desktopLegacyFailureCode } from "@mycellios/contracts";
import { ComputerUpdatingError, DesktopUnreachableError } from "./computer-errors.js";
import type { DesktopAgentResume, DesktopExecutorBinding, DesktopExecutorOwner, DesktopExecutorPoll, DesktopPlatform } from "../../../../contracts/desktop-executor.js";
import { HOST_COMPUTER_MAX_BYTES, MAX_DESKTOP_AGENT_RUN_MS, hostComputerDeadlineMs, hostComputerRequest, type HostComputerRequest } from "./host-computer-protocol.js";

// Presence outlasts a stalled API: relay requests can wait 20-40 s for a busy
// database, and Desktop keeps running work through stalls up to 85 s.
const LEASE_MS = 90_000;
const MAX_OPERATIONS = 8;
const MAX_WAITING_OPERATIONS = 32;
const MAX_BOT_OPERATIONS = 8;
const MAX_REQUEST_BUFFER = MAX_OPERATIONS * HOST_COMPUTER_MAX_BYTES;
const MAX_STREAM_BUFFER = 2 * 1024 * 1024;
/** A handoff nobody renews ends by itself, so a lost deployment never leaves PCs refused. */
export const DESKTOP_RELAY_HANDOFF_MS = 15 * 60_000;
const HANDOFF_REFUSAL = "The server is moving to a new version. This operation was not dispatched; it continues once the PC reconnects.";
const LOST_DELIVERY = Buffer.from(JSON.stringify({
  error: "Desktop delivery was interrupted. Check results before retrying.",
}) + "\n").toString("base64");
/**
 * How long a resumable agent run waits for its PC (after the presence lease) or its worker to
 * come back before it fails as it did before resume existed (specs/desktop-relay-resume/spec.md).
 */
export const DESKTOP_RESUME_GRACE_MS = 120_000;
/** The longest grace an operator may configure. */
export const DESKTOP_RESUME_GRACE_MAX_MS = 10 * 60_000;
/** A resumable run's final frame is acknowledged once the worker has read it, or after this long. */
const RESUME_DONE_ACK_MS = 10_000;
/** Ended operations are remembered this long, so a late frame for one is refused, never held. */
const ENDED_MS = 10 * 60_000;
const ENDED_LIMIT = 8_192;
const RESUME_PENDING = "The relay is waiting for this run to be resumed. Send it again shortly.";
const RESUME_REFUSED = "This Desktop run cannot be resumed here. Check existing results before retrying.";

export class DesktopRelayError extends Error {
  constructor(readonly code: "desktop_disconnected" | "desktop_busy" | "desktop_connection_changed" | "desktop_request_too_large" | "desktop_updating" | "desktop_resume_pending", message: string, readonly status: 409 | 429 | 413 | 503 = 409) {
    super(message);
    this.name = "DesktopRelayError";
  }
}
/**
 * A resumed run holds an earlier frame than the PC sent: the PC sends its frames again from
 * `expected`. Frames before it are already with the worker; nothing runs again.
 */
export class DesktopResumeConflict extends Error {
  constructor(readonly expected: number) {
    super("Desktop result is ahead of the resumed run");
    this.name = "DesktopResumeConflict";
  }
}
/** `automatic`: the relay placed the Mico here; an explicit bind on it is still a new owner choice. */
type Binding = DesktopExecutorBinding & DesktopExecutorOwner & { seen: number; held?: boolean; automatic?: boolean };
type DesktopDisconnectCause = "heartbeat_expired" | "device_released" | "resume_timeout";
/** A unique Team/This PC assignment the server confirmed for exactly this set of online PCs. */
type ModeMatch = { device: string; candidates: ReadonlySet<string> };
type Operation = {
  id: string; binding: Binding; request: HostComputerRequest; claimed: boolean;
  method: HostComputerRequest["method"]; runId?: string;
  controller: ReadableStreamDefaultController<Uint8Array>; timer: ReturnType<typeof setTimeout>;
  seq: number; digest: string; closed: boolean; requestBytes: number; dispose(): void;
  /** Removes the current answer stream's cancellation listener. */
  release(): void;
  /** Delivered on the PC's agent channel instead of a poll; redelivered there until acknowledged. */
  channel?: boolean;
  /**
   * An agent run whose worker can reattach and whose PC resends from a sequence
   * (specs/desktop-relay-resume/spec.md). Its answer carries `{seq,data}` lines.
   */
  resumable?: boolean;
  /** Since when no worker reads this resumable run's answer. */
  detachedAt?: number;
  /** Since when a reattached run waits for its PC to show it still runs it. */
  awaitingPcSince?: number;
  /** Resolves once the worker has read the current answer to its end. */
  read?: Promise<void>;
};
/** How long one agent channel stays open before the PC opens the next one. */
export const DESKTOP_CHANNEL_MS = 4 * 60_000;
/** A line at least this often keeps proxies and the PC's idle watchdog from closing a quiet channel. */
export const DESKTOP_CHANNEL_KEEPALIVE_MS = 15_000;
const CHANNEL_BUFFER = 16 * 1024 * 1024;
type AppSession = {
  binding: CloudAppBinding;
  openId: string;
  end(reason: CloudAppEnd, notifyPc?: boolean): void;
  pending?: { id: string; resolve(reply: CloudAppReply): void };
};
function appFailure(ended: CloudAppEnd): CloudAppReply {
  return { ok: false, code: ended, ended, error: "Desktop app access ended.", retry: "unsafe" };
}
type Channel = { apps?: { channelId: string; generation: string }; owner: DesktopExecutorOwner; deviceId: string; write(line: unknown): boolean; close(): void };
const sameOwner = (a: DesktopExecutorOwner, b: DesktopExecutorOwner) =>
  a.userId === b.userId && a.spaceId === b.spaceId && a.sessionId === b.sessionId;
const key = (scope: { userId: string; spaceId: string }, botId: string) => JSON.stringify([scope.userId, scope.spaceId, botId]);
/** A PC as remembered at rest: never the raw device id Desktop reports. */
export function desktopDeviceKey(deviceId: string) {
  return createHash("sha256").update(`mycellios-desktop-device-v1\n${deviceId}`).digest("hex");
}
export function desktopRelayKey(secret: string) {
  return createHmac("sha256", secret).update("mycellios-desktop-executor-v1").digest("hex");
}
export function signDesktopRelay(secret: string, timestamp: string, body: string) {
  return createHmac("sha256", secret).update(`${timestamp}\n${body}`).digest("hex");
}
export function verifyDesktopRelay(secret: string, timestamp: string, body: string, signature: string, now = Date.now()) {
  if (!/^\d{13}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 30_000 || !/^[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(signDesktopRelay(secret, timestamp, body)));
}

/**
 * A single API instance owns the volatile relay. A restart fails work; it never replays it. A
 * resumable agent run is the exception: its worker and its PC both survive a restart and carry
 * what the next relay needs to continue it (specs/desktop-relay-resume/spec.md).
 */
export class DesktopRelayBroker {
  /** `workspaces`: SHA-256 keys of the Mico folders this PC reported; absent from older Desktops. */
  private accounts = new Map<string, DesktopExecutorOwner & {deviceId:string; generation:string; seen:number; agentExecution?:1; agentResume?:1;cloudApps?:1;arch?:"x64"; pairedAntseed?:1; pairedAntseedDeviceName?:string; nativeScreen?:1; workspaces?: ReadonlySet<string>; deviceName?: string; platform?: DesktopPlatform}>();
  private bindings = new Map<string, Binding>();
  private operations = new Map<string, Operation>();
  private runs = new Map<string, {
    generation: string; until: number; agentSessions?: Record<string, string>;
    origin?: DesktopExecutorOwner & { deviceId: string; botId: string; projectSessionId?: string };
  }>();
  private sweep: ReturnType<typeof setInterval>;
  private waiting = new Map<string, Set<() => void>>();
  private polling = new Set<string>();
  /** Open agent channels, one per signed-in PC session (see attachChannel). */
  private channels = new Map<string, Channel>();
  private appSessions = new Map<Channel, AppSession>();
  private usedAppIds = new Map<string, number>();
  private pairedAntseedReplies = new Map<Channel, {
    id: string;
    finish: (reply?: unknown) => void;
  }>();
  private handoffUntil = 0;
  private handoffSince = 0;
  /** A handoff began and was not rolled back: this relay's PCs belong to the newer version. */
  private handedOver = false;
  private openStreams = 0;
  /** Operations that ended here, so a late frame or resume for one is refused instead of held. */
  private ended = new Map<string, number>();
  private stopped = false;
  /** This relay process; a PC that sees another one knows the API restarted. */
  readonly boot = randomUUID();
  private readonly startedAt: number;
  private readonly resumeGraceMs: number;
  /** Told when a PC's last session here expired without a release (specs/pc-away-work/spec.md §5). */
  private readonly onDeviceExpired?: (scope: { userId: string; spaceId: string }, deviceKey: string) => void;
  private pollKey(owner: DesktopExecutorOwner, deviceId: string) { return JSON.stringify([owner.userId, owner.spaceId, owner.sessionId, deviceId]); }
  private wake(owner: DesktopExecutorOwner, deviceId: string) { for (const finish of this.waiting.get(this.pollKey(owner, deviceId)) ?? []) finish(); }
  constructor(
    private readonly now = Date.now,
    options: { resumeGraceMs?: number; onDeviceExpired?: (scope: { userId: string; spaceId: string }, deviceKey: string) => void } = {},
  ) {
    this.startedAt = now();
    this.onDeviceExpired = options.onDeviceExpired;
    const grace = options.resumeGraceMs ?? DESKTOP_RESUME_GRACE_MS;
    this.resumeGraceMs = Number.isFinite(grace) ? Math.min(Math.max(0, Math.floor(grace)), DESKTOP_RESUME_GRACE_MAX_MS) : DESKTOP_RESUME_GRACE_MS;
    this.sweep = setInterval(() => this.expire(), 5_000);
    this.sweep.unref();
  }
  /**
   * A relay that is shutting down answers nothing as if it were current: an empty poll would
   * read as "your runs ended" to a PC that should wait for the next relay.
   */
  private assertRunning() {
    if (this.stopped) throw new DesktopRelayError("desktop_updating", HANDOFF_REFUSAL, 503);
  }
  /** An authenticated request from this PC session proves it is present, as a poll does. */
  private touch(owner: DesktopExecutorOwner, deviceId: string) {
    const now = this.now();
    const account = this.accounts.get(this.accountKey(owner, deviceId));
    if (account) account.seen = now;
    for (const binding of this.bindings.values()) if (sameOwner(owner, binding) && binding.deviceId === deviceId) {
      if (binding.held) getLogger().info("desktop.relay.agent_run_reconnected", { "desktop.silent_ms": now - binding.seen });
      binding.seen = now; binding.held = false;
    }
  }
  /** A resumable agent run open on this binding: the binding outlives its lease by the grace. */
  private holdsResumable(binding: Binding) {
    for (const op of this.operations.values())
      if (op.binding === binding && !op.closed && op.resumable && op.method === "agentRun") return true;
    return false;
  }
  /** Work that waits through the grace: the resumable run and its own messages. */
  private keptThroughGrace(op: Operation) {
    if (op.resumable) return true;
    if (op.method !== "agentMessage") return false;
    for (const run of this.operations.values())
      if (run.resumable && !run.closed && run.binding === op.binding && run.runId === op.runId) return true;
    return false;
  }
  private expire() {
    const now = this.now();
    for (const [id, account] of this.accounts) if (now - account.seen > LEASE_MS) {
      this.stopApps(account, account.deviceId, "disconnected");
      this.accounts.delete(id);
      this.deviceExpired(account);
    }
    for (const [id, until] of this.usedAppIds) if (until <= now) this.usedAppIds.delete(id);
    for (const session of this.appSessions.values()) if (session.binding.expiresAt <= now) session.end("expired");
    for (const [id, run] of this.runs) if (run.until < this.now()) this.runs.delete(id);
    for (const [id, until] of this.ended) if (until < now) this.ended.delete(id);
    for (const [id, binding] of this.bindings) if (this.now() - binding.seen > LEASE_MS) {
      // The PC went quiet while it runs a resumable agent run: keep that run and its messages
      // for the grace, so a PC that comes back continues it. Everything else fails as before.
      if (this.now() - binding.seen <= LEASE_MS + this.resumeGraceMs && this.holdsResumable(binding)) {
        if (!binding.held) {
          binding.held = true;
          getLogger().warn("desktop.relay.agent_run_held", { "desktop.silent_ms": this.now() - binding.seen, "desktop.grace_ms": this.resumeGraceMs });
        }
        for (const op of this.operations.values()) if (op.binding === binding && !this.keptThroughGrace(op)) this.fail(op, "Desktop disconnected. Check results before retrying.", "heartbeat_expired");
        continue;
      }
      this.bindings.delete(id);
      for (const op of this.operations.values()) if (op.binding === binding) this.fail(op, "Desktop disconnected. Check results before retrying.", "heartbeat_expired");
    }
    for (const op of this.operations.values()) {
      if (op.closed || !op.resumable) continue;
      // Nobody came back for the run within the grace: it fails exactly as it did before.
      if (op.detachedAt !== undefined && now - op.detachedAt > this.resumeGraceMs) this.fail(op, "Desktop response disconnected. Check results before retrying.");
      else if (op.awaitingPcSince !== undefined && now - op.awaitingPcSince > this.resumeGraceMs) this.fail(op, "Desktop disconnected. Check results before retrying.", "resume_timeout");
    }
  }
  /**
   * The PC went quiet: its last session in this account and Space expired. A relay that handed its
   * PCs to a newer version stays quiet, since they are online there.
   */
  private deviceExpired(account: { userId: string; spaceId: string; deviceId: string }) {
    if (!this.onDeviceExpired || this.stopped || this.handedOver) return;
    if (this.liveAccounts(account).some(other => other.deviceId === account.deviceId)) return;
    try {
      this.onDeviceExpired({ userId: account.userId, spaceId: account.spaceId }, desktopDeviceKey(account.deviceId));
    } catch (error) {
      getLogger().warn("desktop.relay.presence_hook_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
  private accountKey(scope: {userId:string;spaceId:string;sessionId:string}, deviceId: string) {
    return JSON.stringify([scope.userId, scope.spaceId, deviceId, scope.sessionId]);
  }
  register(owner: DesktopExecutorOwner, input: {deviceId:string;generation:string;agentExecution?:1;agentResume?:1;cloudApps?:1;arch?:"x64";pairedAntseed?:1;pairedAntseedDeviceName?:string;nativeScreen?:1;workspaces?:readonly string[];deviceName?:string;platform?:DesktopPlatform}) {
    this.assertRunning();
    this.expire();
    for (const prior of [...this.accounts.values()]) {
      if (prior.userId !== owner.userId || prior.spaceId !== owner.spaceId || prior.deviceId !== input.deviceId) continue;
      if (sameOwner(prior, owner) && prior.generation === input.generation) continue;
      this.stopApps(prior, input.deviceId, "revoked");
      delete prior.cloudApps;
      if (this.polling.has(this.pollKey(prior, input.deviceId))) continue;
      this.disconnectDevice(prior, input.deviceId, prior.generation !== input.generation);
    }
    const id = this.accountKey(owner, input.deviceId);
    const current = this.accounts.get(id);
    if (current && current.generation !== input.generation && this.polling.has(this.pollKey(owner, input.deviceId))) {
      current.seen = this.now();
      if (input.agentExecution === 1) current.agentExecution = 1;
      return;
    }
    if (!current && this.accounts.size >= 128) throw new Error("Desktop relay is busy");
    const devices = new Set([...this.accounts.values()].filter(account => account.userId === owner.userId && account.spaceId === owner.spaceId).map(account => account.deviceId));
    if (!devices.has(input.deviceId) && devices.size >= 8) throw new Error("Desktop relay is busy");
    const samePc = !!current && current.generation === input.generation;
    const agentExecution = input.agentExecution ?? (samePc ? current.agentExecution : undefined);
    const agentResume = input.agentResume ?? (samePc ? current.agentResume : undefined);
    const workspaces = input.workspaces ? new Set(input.workspaces) : samePc ? current.workspaces : undefined;
    const deviceName = input.deviceName ?? (samePc ? current.deviceName : undefined);
    const platform = input.platform ?? (samePc ? current.platform : undefined);
    const apps = input.cloudApps === 1 && input.agentExecution === 1 && input.platform === "windows" && input.arch === "x64";
    if (!apps) this.stopApps(owner, input.deviceId, "revoked");
    this.accounts.set(id,{...owner,deviceId:input.deviceId,generation:input.generation,...(apps ? {cloudApps: 1 as const} : {}),...(agentExecution ? {agentExecution} : {}),...(agentResume ? {agentResume} : {}),...(input.pairedAntseed ? {pairedAntseed:input.pairedAntseed,pairedAntseedDeviceName:input.pairedAntseedDeviceName} : {}),...(input.nativeScreen ? { nativeScreen: input.nativeScreen } : {}),...(workspaces ? {workspaces} : {}),...(deviceName ? {deviceName} : {}),...(platform ? {platform} : {}),seen:this.now()});
    // A registration is as much proof of presence as the poll it precedes, which may be refused.
    this.touch(owner, input.deviceId);
  }
  private liveAccounts(scope: {userId:string;spaceId:string}) {
    return [...this.accounts.values()].filter(account => account.userId === scope.userId && account.spaceId === scope.spaceId);
  }
  /**
   * The PC that runs a Mico nobody connected explicitly. The PC the owner last chose
   * for it (`chosen`, a desktopDeviceKey remembered across restarts) is the only one
   * that may take it, even when a different PC is the only one online. Without a
   * choice, the one PC reporting this Mico's folder takes it; without a folder
   * report, a server-confirmed Team/This PC match for exactly the online PCs, or the
   * only online PC. Sessions of one PC count once; anything else stays unresolved.
   */
  private owningAccount(scope: {userId:string;spaceId:string}, botId: string, chosen?: string, match?: ModeMatch) {
    const live = this.liveAccounts(scope);
    const soleDevice = (accounts: typeof live) => {
      if (new Set(accounts.map(account => account.deviceId)).size !== 1) return undefined;
      return accounts.reduce((latest, account) => account.seen > latest.seen ? account : latest);
    };
    if (chosen) return soleDevice(live.filter(account => desktopDeviceKey(account.deviceId) === chosen));
    const folder = createHash("sha256").update(botId).digest("hex");
    const holders = live.filter(account => account.workspaces?.has(folder));
    if (holders.length) return soleDevice(holders);
    const devices = new Set(live.map(account => desktopDeviceKey(account.deviceId)));
    if (match && match.candidates.size === devices.size && [...devices].every(device => match.candidates.has(device)))
      return soleDevice(live.filter(account => desktopDeviceKey(account.deviceId) === match.device));
    return soleDevice(live);
  }
  needsExecutionPreference(owner: DesktopExecutorOwner, input: {deviceId:string;generation:string}) {
    const account = this.accounts.get(this.accountKey(owner, input.deviceId));
    return !account || !sameOwner(owner, account) || account.generation !== input.generation || account.agentExecution !== 1;
  }
  /**
   * A PC of this account and Space is online and none holds this Mico: a remembered
   * owner choice decides, even when only a different PC is online.
   */
  needsChoice(scope: {userId:string;spaceId:string}, botId: string) {
    this.expire();
    return !this.bindings.has(key(scope, botId)) && this.liveAccounts(scope).length > 0;
  }
  /**
   * The online PCs (desktopDeviceKeys) a saved Team/This PC assignment could settle.
   * Empty when the Mico is bound or a PC reports its workspace: that report decides.
   */
  modeCandidates(scope: {userId:string;spaceId:string}, botId: string) {
    this.expire();
    const live = this.liveAccounts(scope);
    const folder = createHash("sha256").update(botId).digest("hex");
    if (this.bindings.has(key(scope, botId)) || live.some(account => account.workspaces?.has(folder))) return [];
    return [...new Set(live.map(account => desktopDeviceKey(account.deviceId)))];
  }
  /** Called only after the API rechecks ownership of this particular bot. */
  connectAccountBot(scope: {userId:string;spaceId:string}, botId: string, chosen?: string, match?: ModeMatch) {
    this.expire();
    if (this.bindings.has(key(scope,botId))) return;
    const account = this.owningAccount(scope, botId, chosen, match);
    if (account) this.bind(account, { deviceId: account.deviceId, generation: account.generation, botId }, { seen: account.seen, automatic: true });
  }
  /** The online PCs of this account and Space, one per PC, with the name each reported. */
  onlineDevices(scope: {userId:string;spaceId:string}): Array<{ deviceKey: string; name?: string; platform?: DesktopPlatform }> {
    this.expire();
    const devices = new Map<string, { deviceKey: string; name?: string; platform?: DesktopPlatform; seen: number }>();
    for (const account of this.liveAccounts(scope)) {
      const deviceKey = desktopDeviceKey(account.deviceId);
      const known = devices.get(deviceKey);
      if (known && known.seen >= account.seen) continue;
      devices.set(deviceKey, { deviceKey, seen: account.seen, ...(account.deviceName ? { name: account.deviceName } : {}), ...(account.platform ? { platform: account.platform } : {}) });
    }
    return [...devices.values()].map(({ seen: _seen, ...device }) => device);
  }
  /** The PC (desktopDeviceKey) this Mico is bound to now, if any. */
  boundDevice(scope: {userId:string;spaceId:string}, botId: string) {
    this.expire();
    const binding = this.bindings.get(key(scope, botId));
    return binding ? desktopDeviceKey(binding.deviceId) : undefined;
  }
  /**
   * The owner moved this Mico's home to `deviceKey` (specs/desktop-mico-ownership/spec.md).
   * A binding to another PC ends (refused while it has open work); the Mico binds to that PC
   * at once when it is online, otherwise it waits for it and stays unresolved meanwhile.
   */
  moveBot(scope: {userId:string;spaceId:string}, botId: string, deviceKey: string): "bound" | "offline" {
    this.expire();
    const id = key(scope, botId);
    const existing = this.bindings.get(id);
    if (existing && desktopDeviceKey(existing.deviceId) !== deviceKey) {
      if ([...this.operations.values()].some(op => op.binding === existing && !op.closed)) throw new Error("Agent busy on another computer");
      this.bindings.delete(id);
    }
    const current = this.bindings.get(id);
    if (current) {
      current.automatic = false;
      return "bound";
    }
    const accounts = this.liveAccounts(scope).filter(account => desktopDeviceKey(account.deviceId) === deviceKey);
    if (!accounts.length) return "offline";
    const account = accounts.reduce((latest, candidate) => candidate.seen > latest.seen ? candidate : latest);
    this.bind(account, { deviceId: account.deviceId, generation: account.generation, botId }, { seen: account.seen });
    return this.bindings.has(id) ? "bound" : "offline";
  }
  /**
   * A PC of this account and Space is online, but none could take this Mico.
   * That is a choice for the owner to make, not an offline PC.
   */
  unresolved(scope: { userId: string; spaceId: string }, botId: string) {
    this.expire();
    return !this.bindings.has(key(scope, botId)) && this.liveAccounts(scope).length > 0;
  }
  /**
   * True when an explicit bind is a new owner choice: the Mico was not on this PC
   * before, or only the relay had placed it there. Automatic binds never are.
   */
  bind(owner: DesktopExecutorOwner, input: DesktopExecutorBinding, placement?: { seen: number; automatic?: true }): boolean {
    this.expire();
    // A server placement inherits the last contact from the PC. Assigning a Mico is not a heartbeat.
    const seen = placement?.seen ?? this.now();
    if (this.now() - seen > LEASE_MS) return false;
    const automatic = placement?.automatic;
    const id = key(owner, input.botId);
    const existing = this.bindings.get(id);
    const sameAccount = !!existing && existing.userId === owner.userId && existing.spaceId === owner.spaceId;
    if (existing && !sameAccount) throw new Error("This agent is already connected to a computer. Disconnect it first.");
    if (existing && (!sameOwner(owner, existing) || existing.deviceId !== input.deviceId || existing.generation !== input.generation)) {
      const busy = [...this.operations.values()].some(op => op.binding === existing && !op.closed);
      if (busy) throw new Error("Agent busy on another computer");
      this.bindings.set(id, { ...owner, ...input, seen, ...(automatic ? { automatic } : {}) });
      return !automatic && (existing.automatic === true || existing.deviceId !== input.deviceId);
    }
    if (this.bindings.size >= 128 && !existing) throw new Error("Desktop relay is busy");
    if (existing) {
      if (automatic || !existing.automatic) return false;
      existing.automatic = false;
      return true;
    }
    this.bindings.set(id, { ...owner, ...input, seen, ...(automatic ? { automatic } : {}) });
    return !automatic;
  }
  available(scope: { userId: string; spaceId: string }, botId: string) {
    this.expire();
    const binding = this.bindings.get(key(scope, botId));
    // A binding kept only for a resumable run's grace is not a present PC.
    return !!binding && this.now() - binding.seen <= LEASE_MS;
  }
  agentAvailable(scope: { userId: string; spaceId: string }, botId: string) {
    if (!this.available(scope, botId)) return false;
    const binding = this.bindings.get(key(scope, botId));
    if (!binding) return false;
    const account = this.accounts.get(this.accountKey(binding, binding.deviceId));
    return !!account && account.agentExecution === 1 && account.deviceId === binding.deviceId && account.generation === binding.generation && sameOwner(account, binding);
  }
  hasAgentDevice(scope: { userId: string; spaceId: string }) {
    return this.liveAccounts(scope).some(account => account.agentExecution === 1);
  }
  private appTargets(scope: CloudAppScope) {
    this.expire();
    if (this.stopped || this.handingOff()) return [];
    const accounts = this.liveAccounts(scope);
    return accounts.flatMap(account => {
      if (!account.cloudApps || account.agentExecution !== 1 ||
          accounts.some(other => other !== account && other.deviceId === account.deviceId)) return [];
      const channel = this.channels.get(this.pollKey(account, account.deviceId));
      if (!channel?.apps || channel.apps.generation !== account.generation) return [];
      const deviceKey = desktopDeviceKey(account.deviceId);
      return [{ channel, deviceKey, name: account.deviceName ?? deviceKey.slice(0, 8) }];
    });
  }
  cloudAppDevices(scope: CloudAppScope) {
    return this.appTargets(scope).map(({ deviceKey, name }) => ({ deviceKey, name }));
  }
  stopApps(owner: DesktopExecutorOwner, deviceId: string, reason: CloudAppEnd) {
    const channel = this.channels.get(this.pollKey(owner, deviceId));
    if (channel) this.appSessions.get(channel)?.end(reason);
  }
  private sendApp(channel: Channel, id: string, message: CloudAppMessage) {
    return channel.write({ cloudApps: 1, ...channel.apps, id, deviceId: channel.deviceId,
      connectionId: createHash("sha256").update(channel.owner.sessionId).digest("hex"),
      sessionId: message.sessionId, message });
  }
  async cloudAppRequest(scope: CloudAppScope, message: CloudAppMessage, signal: AbortSignal,
    onEnd: (reason: CloudAppEnd) => void): Promise<CloudAppReply> {
    try { parseCloudAppMessage(message); } catch { return appFailure("unavailable"); }
    if (scope.userId !== message.userId || scope.spaceId !== message.spaceId) return appFailure("unavailable");
    const target = this.appTargets(scope).find(device => device.deviceKey === message.deviceKey);
    if (!target) return appFailure("disconnected");
    const { channel } = target;
    const id = randomUUID();
    let session = this.appSessions.get(channel);
    if (message.kind === "open") {
      if (session || this.usedAppIds.has(message.sessionId) || this.usedAppIds.size >= ENDED_LIMIT ||
          message.deviceName !== target.name) return appFailure("unavailable");
      if (signal.aborted) return appFailure("stopped");
      const ttl = message.expiresAt - this.now();
      if (ttl <= 0 || ttl > CLOUD_APP_TTL_MS) return appFailure("expired");
      const binding = appBinding(message);
      const stop = () => active.end("stopped");
      const timer = setTimeout(() => active.end("expired"), ttl);
      timer.unref();
      const active: AppSession = { binding, openId: id, end: (reason, notifyPc = true) => {
        if (this.appSessions.get(channel) !== active) return;
        this.appSessions.delete(channel);
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        active.pending?.resolve(appFailure(reason));
        if (notifyPc) this.sendApp(channel, randomUUID(), { ...binding, kind: "close", reason });
        onEnd(reason);
      } };
      this.usedAppIds.set(binding.sessionId, binding.expiresAt);
      this.appSessions.set(channel, active);
      signal.addEventListener("abort", stop, { once: true });
      session = active;
    } else {
      if (!session || !sameAppBinding(session.binding, message)) return appFailure("unavailable");
      if (message.kind === "close") {
        session.end(message.reason);
        return { ok: true, data: null };
      }
      if (signal.aborted) { session.end("stopped"); return appFailure("stopped"); }
      if (session.pending) return { ok: false, code: "busy", error: "A Desktop request is pending. Nothing was done.", retry: "safe" };
    }
    const active = session;
    return new Promise(resolve => {
      const stop = () => active.end("stopped");
      active.pending = { id, resolve: reply => {
        signal.removeEventListener("abort", stop);
        delete active.pending;
        resolve(reply);
      } };
      signal.addEventListener("abort", stop, { once: true });
      if (!this.sendApp(channel, id, message)) active.end("disconnected", false);
    });
  }
  cloudAppResult(owner: DesktopExecutorOwner, result: CloudAppResult): boolean {
    const channel = this.appTargets(owner).find(target => target.channel.deviceId === result.deviceId)?.channel;
    if (!channel?.apps || !sameOwner(owner, channel.owner) || result.channelId !== channel.apps.channelId ||
        result.generation !== channel.apps.generation ||
        result.connectionId !== createHash("sha256").update(owner.sessionId).digest("hex")) return false;
    const session = this.appSessions.get(channel);
    if (!session || session.binding.sessionId !== result.sessionId) return false;
    if ("end" in result) {
      if (result.id !== session.openId) return false;
      session.end(result.end, false);
    } else {
      if (session.pending?.id !== result.id) return false;
      const reply = result.reply;
      if (result.id === session.openId && reply.ok && !confirmedAppOpen(reply)) {
        session.end("declined");
      } else {
        session.pending.resolve(reply);
        if (!reply.ok && (reply.ended || result.id === session.openId)) session.end(reply.ended ?? "declined");
      }
    }
    return true;
  }
  pairedAntseedDevices(scope: { userId: string; spaceId: string }): string[] {
    this.expire();
    const eligible = this.liveAccounts(scope).filter(account =>
      account.agentExecution === 1 && account.pairedAntseed === 1 &&
      this.channels.has(this.pollKey(account, account.deviceId)));
    const devices = eligible.map(account => desktopDeviceKey(account.deviceId));
    // Registration rollover can temporarily leave two sessions for one device.
    // An ambiguous target is ineligible until there is one authenticated session.
    return devices.filter(device => devices.indexOf(device) === devices.lastIndexOf(device));
  }
  pairedAntseedDeviceChoices(scope: { userId: string; spaceId: string }) {
    const eligible = new Set(this.pairedAntseedDevices(scope));
    return this.liveAccounts(scope).flatMap(account => {
      const deviceKey = desktopDeviceKey(account.deviceId);
      if (!eligible.has(deviceKey) || account.agentExecution !== 1 || !account.pairedAntseed ||
          !this.channels.has(this.pollKey(account, account.deviceId))) return [];
      return [{ deviceKey, name: account.pairedAntseedDeviceName ?? deviceKey.slice(0, 8) }];
    });
  }
  connectPairedAntseedBot(scope: { userId: string; spaceId: string }, botId: string, deviceKey: string): boolean {
    if (!this.pairedAntseedDevices(scope).includes(deviceKey)) return false;
    const existing = this.bindings.get(key(scope, botId));
    if (existing) return desktopDeviceKey(existing.deviceId) === deviceKey && this.agentAvailable(scope, botId);
    const account = this.liveAccounts(scope).find(candidate =>
      candidate.agentExecution === 1 && candidate.pairedAntseed === 1 &&
      desktopDeviceKey(candidate.deviceId) === deviceKey &&
      this.channels.has(this.pollKey(candidate, candidate.deviceId)));
    return !!account && this.bind(account, { botId, deviceId: account.deviceId, generation: account.generation }, { seen: account.seen });
  }
  async pairedAntseedRequest(
    scope: { userId: string; spaceId: string },
    deviceKey: string,
    request: { action: "connect"; reference: string; apiKey: string } | { action: "remove"; reference: string },
    signal: AbortSignal,
  ): Promise<unknown> {
    this.assertRunning();
    signal.throwIfAborted();
    if (!this.pairedAntseedDevices(scope).includes(deviceKey))
      throw new DesktopRelayError("desktop_disconnected", "Open Mycellios Desktop on the selected computer.");
    const account = this.liveAccounts(scope).find(candidate =>
      candidate.agentExecution === 1 && candidate.pairedAntseed === 1 &&
      desktopDeviceKey(candidate.deviceId) === deviceKey &&
      this.channels.has(this.pollKey(candidate, candidate.deviceId)));
    const channel = account && this.channels.get(this.pollKey(account, account.deviceId));
    if (!channel) throw new DesktopRelayError("desktop_disconnected", "Open Mycellios Desktop on the selected computer.");
    if (this.pairedAntseedReplies.has(channel))
      throw new DesktopRelayError("desktop_busy", "An AntSeed request is already pending on this computer.", 429);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = () => finish();
      const timer = setTimeout(cancel, 30_000);
      const finish = (reply?: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        this.pairedAntseedReplies.delete(channel);
        if (reply === undefined)
          reject(new DesktopRelayError("desktop_disconnected", "The selected Desktop did not confirm the AntSeed request."));
        else resolve(reply);
      };
      this.pairedAntseedReplies.set(channel, { id, finish });
      signal.addEventListener("abort", cancel, { once: true });
      if (!channel.write({ pairedAntseed: 1, id, ...request })) cancel();
    });
  }
  pairedAntseedResult(owner: DesktopExecutorOwner, deviceId: string, id: string, reply: unknown): boolean {
    const channel = this.channels.get(this.pollKey(owner, deviceId));
    const pending = channel && this.pairedAntseedReplies.get(channel);
    if (!pending || pending.id !== id) return false;
    pending.finish(reply);
    return true;
  }
  revoke(owner: DesktopExecutorOwner, deviceId: string) {
    for (const run of this.runs.values()) {
      if (run.origin?.deviceId === deviceId && sameOwner(owner, run.origin)) delete run.origin;
    }
    this.stopApps(owner, deviceId, "revoked");
    this.disconnectDevice(owner, deviceId, false);
  }
  private disconnectDevice(owner: DesktopExecutorOwner, deviceId: string, rotating: boolean) {
    const accountKey=this.accountKey(owner, deviceId);
    const account=this.accounts.get(accountKey);
    if(account && sameOwner(account,owner))this.accounts.delete(accountKey);
    this.closeChannel(owner, deviceId);
    this.wake(owner, deviceId);
    for (const [id, binding] of this.bindings) if (sameOwner(owner, binding) && binding.deviceId === deviceId) {
      this.bindings.delete(id);
      for (const op of this.operations.values()) if (op.binding === binding) {
        // Only a read-only status probe can wait for the original run binding after a restart.
        // Revocations and dispatched actions retain their existing terminal behavior.
        const probe = rotating && op.runId && op.method === "environment";
        this.fail(op, probe ? "Desktop disconnected. Check results before retrying." : "Local computer access was revoked.");
      }
    }
  }
  /**
   * Revokes every active relay session and binding for `(userId, deviceKey)` across all Spaces,
   * immediately ending open polls, channels and in-flight operations. Returns the distinct
   * `{ userId, spaceId }` scopes that had an online session for that device.
   */
  revokeDevice(userId: string, deviceKey: string): Array<{ userId: string; spaceId: string }> {
    for (const run of this.runs.values()) {
      if (run.origin?.userId === userId && desktopDeviceKey(run.origin.deviceId) === deviceKey) delete run.origin;
    }
    const targets: Array<{ owner: DesktopExecutorOwner; deviceId: string }> = [];
    const seen = new Set<string>();
    const scopes = new Map<string, { userId: string; spaceId: string }>();
    for (const account of this.accounts.values()) {
      if (account.userId !== userId || desktopDeviceKey(account.deviceId) !== deviceKey) continue;
      const owner: DesktopExecutorOwner = { userId: account.userId, spaceId: account.spaceId, sessionId: account.sessionId };
      const id = this.accountKey(owner, account.deviceId);
      if (!seen.has(id)) {
        seen.add(id);
        targets.push({ owner, deviceId: account.deviceId });
      }
      scopes.set(account.spaceId, { userId: account.userId, spaceId: account.spaceId });
    }
    for (const binding of this.bindings.values()) {
      if (binding.userId !== userId || desktopDeviceKey(binding.deviceId) !== deviceKey) continue;
      const owner: DesktopExecutorOwner = { userId: binding.userId, spaceId: binding.spaceId, sessionId: binding.sessionId };
      const id = this.accountKey(owner, binding.deviceId);
      if (!seen.has(id)) {
        seen.add(id);
        targets.push({ owner, deviceId: binding.deviceId });
      }
      scopes.set(binding.spaceId, { userId: binding.userId, spaceId: binding.spaceId });
    }
    for (const target of targets) this.revoke(target.owner, target.deviceId);
    return [...scopes.values()];
  }
  /**
   * The PC is quitting or restarting: end its presence now instead of after the
   * lease expires, so no new work waits for a poll that will never come. Unlike
   * revoke, this keeps the owner's consent and execution preference.
   */
  release(owner: DesktopExecutorOwner, deviceId: string) {
    const accountKey = this.accountKey(owner, deviceId);
    const account = this.accounts.get(accountKey);
    if (account && sameOwner(account, owner)) this.accounts.delete(accountKey);
    this.closeChannel(owner, deviceId);
    for (const [id, binding] of this.bindings) if (sameOwner(owner, binding) && binding.deviceId === deviceId) {
      this.bindings.delete(id);
      for (const op of this.operations.values()) if (op.binding === binding) this.fail(op, "Desktop disconnected. Check results before retrying.", "device_released");
    }
  }
  ownedBindings(owner: DesktopExecutorOwner, deviceId: string) {
    return [...this.bindings.values()].filter(binding => sameOwner(owner, binding) && binding.deviceId === deviceId).map(binding => binding.botId);
  }
  revokeBot(owner: DesktopExecutorOwner, botId: string) {
    for (const run of this.runs.values()) {
      if (run.origin?.botId === botId && sameOwner(owner, run.origin)) delete run.origin;
    }
    const binding = this.bindings.get(key(owner, botId));
    if (!binding || !sameOwner(owner, binding)) return;
    this.bindings.delete(key(owner, botId));
    for (const op of this.operations.values()) if (op.binding === binding) this.fail(op, "Project access was revoked.");
  }
  poll(owner: DesktopExecutorOwner, deviceId: string): DesktopExecutorPoll {
    return this.pollState(owner, deviceId, true);
  }
  private pollState(owner: DesktopExecutorOwner, deviceId: string, claim: boolean, verifiedBots?: ReadonlySet<string>): DesktopExecutorPoll {
    this.expire();
    this.touch(owner, deviceId);
    // Channel operations travel on the agent channel and are acknowledged there, never through a poll.
    const current = [...this.operations.values()].filter(op => sameOwner(owner, op.binding) && op.binding.deviceId === deviceId && !op.closed && !op.channel);
    const lane = (op: Operation) => op.request.method === "agentMessage" ? "control" : op.request.method === "agentRun" ? "agent" : "computer";
    const limits = { control: 8, agent: 4, computer: MAX_OPERATIONS };
    // A callback reply stays claimed until the PC acknowledges it, so two per Mico made a
    // third reply wait a whole round trip. Control matches its dispatch bound per Mico.
    const perMico = { control: 4, agent: 2, computer: 2 };
    const claimed = { control: 0, agent: 0, computer: 0 };
    for (const op of this.operations.values()) if (op.claimed && !op.closed && !op.channel) claimed[lane(op)]++;
    const pending: Operation[] = [];
    const perBinding = new Map<Binding, Record<ReturnType<typeof lane>, number>>();
    for (const op of current) {
      if (!op.claimed) continue;
      const slots = perBinding.get(op.binding) ?? { control: 0, agent: 0, computer: 0 };
      slots[lane(op)]++;
      perBinding.set(op.binding, slots);
    }
    for (const op of current) {
      const group = lane(op);
      if (op.claimed || (verifiedBots && !verifiedBots.has(op.binding.botId)) || claimed[group] >= limits[group]) continue;
      const slots = perBinding.get(op.binding) ?? { control: 0, agent: 0, computer: 0 };
      if (slots[group] >= perMico[group]) continue;
      if (claim) op.claimed = true;
      claimed[group]++;
      slots[group]++;
      perBinding.set(op.binding, slots);
      pending.push(op);
    }
    // Never advertise queued work as delivered: native recovery treats missing delivered
    // operation IDs as uncertain work and must not execute them again.
    return { bindings:[...this.bindings.values()].filter(b=>sameOwner(owner,b)&&b.deviceId===deviceId).map(b=>({deviceId,botId:b.botId,generation:b.generation})), operations: pending.map(op => ({ id: op.id, binding: { deviceId, botId: op.binding.botId, generation: op.binding.generation }, request: op.request })), active: current.filter(op => op.claimed).map(op => op.id) };
  }
  async waitPoll(owner: DesktopExecutorOwner, deviceId: string, signal: AbortSignal, wait?: boolean, active: string[] = [], authorize?: () => Promise<ReadonlySet<string> | void>): Promise<DesktopExecutorPoll> {
    const id = this.pollKey(owner, deviceId);
    this.assertRunning();
    if (this.polling.has(id) || this.polling.size >= 128) {
      // A slow server can still hold this PC's previous poll; the PC is present all the same.
      if (this.polling.has(id)) this.touch(owner, deviceId);
      throw Error("Desktop poll is already pending");
    }
    this.polling.add(id);
    try {
      signal.throwIfAborted();
      const state = this.pollState(owner, deviceId, false);
      this.confirmRunning(owner, deviceId, active);
      // After a restart this relay has not yet seen a run the PC still keeps for its worker to
      // resume: that is no reason to answer at once and have the PC ask again in a loop.
      const known = (op: string) => state.active.includes(op) || (!this.operations.has(op) && this.mayResume(op));
      if (wait && !state.operations.length && active.every(known)) {
        const account = this.accounts.get(this.accountKey(owner, deviceId));
        if (!(account && sameOwner(owner,account)) && !this.ownedBindings(owner,deviceId).length) throw Error("Desktop device is not connected");
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); this.waiting.delete(id); resolve(); };
          const timer = setTimeout(finish, 15_000); timer.unref();
          this.waiting.set(id, new Set([finish])); signal.addEventListener("abort", finish, {once:true});
          if (signal.aborted) finish();
        });
      }
      const verifiedBots = authorize && !signal.aborted ? await authorize() : undefined;
      this.assertRunning();
      if (signal.aborted) return { ...state, operations: [] };
      // Only the response that can deliver the batch gets to claim it.
      return this.pollState(owner, deviceId, true, verifiedBots ?? undefined);
    } finally { this.polling.delete(id); }
  }
  /**
   * Opens this PC's agent channel (specs/desktop-agent-channel/spec.md phase 3): one streamed
   * response that carries every message for its agent runs as it is dispatched, instead of a
   * held poll answering, then being re-armed, once per message. The PC acknowledges each one
   * with its result, as before. A newer channel replaces an older one. When a channel ends,
   * operations it delivered that the PC has not acknowledged go back to the poll, which the PC
   * already holds; the PC skips any operation id it started, so none runs twice. The caller authenticates the PC when it opens the channel
   * and again while it stays open.
   */
  attachChannel(owner: DesktopExecutorOwner, deviceId: string, signal: AbortSignal, apps?: { channelId: string; generation: string }): ReadableStream<Uint8Array> {
    this.assertRunning();
    this.expire();
    const account = this.accounts.get(this.accountKey(owner, deviceId));
    if (!(account && sameOwner(owner, account)) && !this.ownedBindings(owner, deviceId).length) throw Error("Desktop device is not connected");
    const id = this.pollKey(owner, deviceId);
    if (!this.channels.has(id) && this.channels.size >= 128) throw Error("Desktop relay is busy");
    this.channels.get(id)?.close();
    const encoder = new TextEncoder();
    let channel!: Channel;
    let keepalive: ReturnType<typeof setInterval> | undefined;
    let lifetime: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearInterval(keepalive); clearTimeout(lifetime); signal.removeEventListener("abort", channel.close);
      this.appSessions.get(channel)?.end("disconnected", false);
      this.pairedAntseedReplies.get(channel)?.finish();
      if (this.channels.get(id) !== channel) return;
      this.channels.delete(id);
      // What it carried and the PC has not acknowledged goes back to the poll. The PC skips any
      // operation it already started, so a message is never run twice.
      let returned = false;
      for (const op of this.operations.values())
        if (op.channel && !op.closed && sameOwner(owner, op.binding) && op.binding.deviceId === deviceId) {
          op.channel = false; op.claimed = false; returned = true;
        }
      if (returned) this.wake(owner, deviceId);
    };
    return new ReadableStream<Uint8Array>({
      start: controller => {
        let open = true;
        channel = {
          owner, deviceId, apps: account && apps?.generation === account.generation ? apps : undefined,
          write: line => {
            if (!open) return false;
            const bytes = encoder.encode(JSON.stringify(line) + "\n");
            // A PC that stops reading loses this channel; its messages wait for the next one.
            if ((controller.desiredSize ?? 0) < bytes.byteLength) { channel.close(); return false; }
            controller.enqueue(bytes);
            return true;
          },
          close: () => {
            if (!open) return;
            open = false; end();
            try { controller.close(); } catch { /* the PC already went away */ }
          },
        };
        this.channels.set(id, channel);
        keepalive = setInterval(() => channel.write({ keepalive: 1 }), DESKTOP_CHANNEL_KEEPALIVE_MS); keepalive.unref();
        lifetime = setTimeout(() => channel.close(), DESKTOP_CHANNEL_MS); lifetime.unref();
        signal.addEventListener("abort", channel.close, { once: true });
        if (signal.aborted) { channel.close(); return; }
        channel.write({ keepalive: 1 });
      },
      cancel: () => channel.close(),
    }, { highWaterMark: CHANNEL_BUFFER, size: chunk => chunk.byteLength });
  }
  private channelLine(op: Operation) {
    return { id: op.id, binding: { deviceId: op.binding.deviceId, botId: op.binding.botId, generation: op.binding.generation }, request: op.request };
  }
  /**
   * Whether this message belongs to an agent run that is open here, on the binding it started on:
   * that run was admitted after an ownership check, and revoking the Mico (revokeBot, on every
   * poll and channel recheck) ends it. Messages of such a run need no ownership query of their
   * own (specs/desktop-agent-channel/spec.md phase 4).
   */
  admittedMessage(scope: { userId: string; spaceId: string }, input: HostComputerRequest) {
    if (input.method !== "agentMessage") return false;
    this.expire();
    const binding = this.bindings.get(key(scope, input.botId));
    if (!binding) return false;
    for (const op of this.operations.values())
      if (!op.closed && op.method === "agentRun" && op.binding === binding && op.runId === input.runId &&
        op.request.method === "agentRun" && op.request.sessionId === input.sessionId) return true;
    return false;
  }
  /** Hands a message to the PC's open agent channel; false leaves it for the poll. */
  private sendOnChannel(op: Operation) {
    const channel = this.channels.get(this.pollKey(op.binding, op.binding.deviceId));
    if (!channel || !sameOwner(channel.owner, op.binding)) return false;
    op.claimed = true; op.channel = true;
    // A channel that closed meanwhile keeps the message for the next one.
    channel.write(this.channelLine(op));
    return true;
  }
  /** Ends this PC's agent channel (a signed-out or revoked session). */
  closeChannel(owner: DesktopExecutorOwner, deviceId: string) {
    this.channels.get(this.pollKey(owner, deviceId))?.close();
  }
  /**
   * A new API version takes over the PC connections (a deploy's handoff, see the API's
   * /internal/desktop-relay/handoff). Until it ends, nothing new reaches a PC through this
   * instance: new work hears "updating", so its turn pauses and continues once the PC has
   * reconnected to the new version. Requests of agent runs already open here (their
   * callbacks) still pass, so those runs finish where they started. A handoff lasts DESKTOP_RELAY_HANDOFF_MS
   * unless renewed; `false` ends it now (a rollback).
   */
  handOff(start: boolean) {
    // Renewing keeps the original start: a drain's age is measured from its first request.
    if (start && !this.handingOff()) this.handoffSince = this.now();
    if (!start) this.handoffSince = 0;
    this.handedOver = start;
    this.handoffUntil = start ? this.now() + DESKTOP_RELAY_HANDOFF_MS : 0;
    if (start) for (const session of this.appSessions.values()) session.end("disconnected");
  }
  handingOff() {
    return this.handoffUntil > this.now();
  }
  /** What a handoff waits for: the operations still open here and the PCs connected to it. */
  handoffState() {
    this.expire();
    const open = [...this.operations.values()].filter(op => !op.closed);
    const handingOff = this.handingOff();
    return {
      handingOff,
      ...(handingOff ? {
        handoffSince: new Date(this.handoffSince).toISOString(),
        handoffEndsAt: new Date(this.handoffUntil).toISOString(),
      } : {}),
      openOperations: open.length,
      /** Operation answers the worker has not finished reading (a closed operation may still be in flight). */
      openStreams: this.openStreams,
      deliveredOperations: open.filter(op => op.claimed).length,
      agentRuns: open.filter(op => op.method === "agentRun").length,
      /** Agent runs that a restart hands to the next relay instead of failing them. */
      resumableAgentRuns: open.filter(op => op.method === "agentRun" && op.resumable && op.claimed).length,
      agentChannels: this.channels.size,
      connectedComputers: new Set([...this.accounts.values()].map(account =>
        JSON.stringify([account.userId, account.spaceId, account.deviceId]))).size,
    };
  }
  private runOrigin(binding: Binding, projectSessionId?: string) {
    return { userId: binding.userId, spaceId: binding.spaceId, sessionId: binding.sessionId,
      deviceId: binding.deviceId, botId: binding.botId, projectSessionId };
  }
  dispatch(input: HostComputerRequest, context: AdapterContext): Response {
    this.expire();
    if (this.handingOff() && !(input.runId && [...this.operations.values()].some(op =>
      !op.closed && op.method === "agentRun" && op.runId === input.runId && op.binding.botId === input.botId &&
      op.binding.userId === context.userId && op.binding.spaceId === context.spaceId)))
      throw new DesktopRelayError("desktop_updating", HANDOFF_REFUSAL, 503);
    const binding = this.bindings.get(key(context, input.botId));
    const started = input.runId ? this.runs.get(key(context, `${input.botId}:${input.runId}`)) : undefined;
    if (input.method === "agentRun" && !this.agentAvailable(context, input.botId))
      throw new DesktopRelayError("desktop_disconnected", "Desktop agent execution is unavailable");
    if (input.method === "agentMessage" && !this.agentAvailable(context, input.botId)) {
      // The command already ran inside this dispatch. A missed heartbeat must not
      // drop the result or make the cloud report the executor as unavailable.
      if (!started || !binding) throw new DesktopRelayError("desktop_disconnected", "Desktop agent execution is unavailable");
      getLogger().warn("desktop.agent.result_while_unavailable", { "run.id": input.runId, "desktop.method": input.method });
    }
    if (!binding) throw new DesktopRelayError("desktop_disconnected", "The paired PC is disconnected. Start Mycellios Desktop on that computer.");
    if (input.method === "nativeScreen" && this.accounts.get(this.accountKey(binding, binding.deviceId))?.nativeScreen !== 1) {
      return new Response('{"value":{"state":"unsupported"}}\n{"done":true}\n', {
        headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
      });
    }
    if (input.method === "agentRun" && input.targetDesktopDeviceKey &&
        (desktopDeviceKey(binding.deviceId) !== input.targetDesktopDeviceKey ||
          !this.pairedAntseedDevices(context).includes(input.targetDesktopDeviceKey)))
      throw new DesktopRelayError("desktop_disconnected", "This Mico must run on the Desktop selected for AntSeed.");
    const requestBytes = Buffer.byteLength(JSON.stringify(input));
    if (requestBytes > HOST_COMPUTER_MAX_BYTES) throw new DesktopRelayError("desktop_request_too_large", "The PC request is too large.", 413);
    const open = [...this.operations.values()].filter(op => !op.closed);
    const control = input.method === "agentMessage";
    const peers = open.filter(op => (op.request.method === "agentMessage") === control);
    // Messages to a PC with an agent channel go straight to it, so they no longer wait for the
    // shared poll slots: only that PC's own bound applies to them.
    const viaChannel = control && this.channels.has(this.pollKey(binding, binding.deviceId));
    if ((viaChannel ? false : peers.filter(op => !op.channel).length >= (control ? 8 : MAX_WAITING_OPERATIONS)) || peers.filter(op => op.binding === binding).length >= (control ? 4 : MAX_BOT_OPERATIONS) || peers.reduce((bytes, op) => bytes + op.requestBytes, requestBytes) > (control ? 16 * 1024 * 1024 : MAX_REQUEST_BUFFER))
      throw new DesktopRelayError("desktop_busy", "The PC request queue is full. Wait for current work to finish; this operation was not dispatched.", 429);
    if (input.runId) {
      const runKey = key(context, `${input.botId}:${input.runId}`);
      const previous = this.runs.get(runKey);
      const segment = input.method === "agentRun" ? input.segmentId ?? "initial" : undefined;
      if (segment && (previous?.agentSessions?.[segment] || open.some(op => op.binding === binding && op.method === "agentRun" && op.runId === input.runId)))
        throw new DesktopRelayError("desktop_connection_changed", "This Desktop run was already dispatched. Check existing results before retrying.");
      if (segment && Object.keys(previous?.agentSessions ?? {}).length >= 256)
        throw new DesktopRelayError("desktop_busy", "The PC request queue is full. Wait for current work to finish; this operation was not dispatched.", 429);
      if (previous && previous.generation !== binding.generation) {
        // A saved turn can follow its own Desktop through restart. Never clear its
        // agentSessions: a delivered segment must stay fenced across generations.
        const origin = previous.origin;
        const reconnect = input.method === "environment" && input.resumeQuotaCheckpoint === true &&
          input.engines !== false && !input.groupId && !input.groupFolders && origin &&
          sameOwner(origin, binding) && origin.deviceId === binding.deviceId && origin.botId === input.botId &&
          origin.projectSessionId === input.projectSessionId && this.agentAvailable(context, input.botId) &&
          !open.some(op => op.runId === input.runId && op.binding.botId === input.botId &&
            op.binding.userId === context.userId && op.binding.spaceId === context.spaceId);
        if (!reconnect) throw new DesktopRelayError("desktop_connection_changed", "This run belongs to a previous project connection. Start a new request.");
      }
      if (!previous && this.runs.size >= 4096) throw new DesktopRelayError("desktop_busy", "The PC request queue is full. Wait for current work to finish; this operation was not dispatched.", 429);
      // Keep the session fence at least as long as its turn. Shorter callback
      // requests must not bring forward the expiry of a persistent run.
      const keepMs = input.method === "agentRun" ? hostComputerDeadlineMs(input) : 24 * 60 * 60_000;
      this.runs.set(runKey, { ...previous, generation: binding.generation, until: Math.max(previous?.until ?? 0, this.now() + keepMs),
        ...(!previous && !input.groupId && !input.groupFolders && this.agentAvailable(context, input.botId) ? {
          origin: this.runOrigin(binding, input.projectSessionId),
        } : {}),
        ...(input.method === "agentRun" ? { agentSessions: { ...previous?.agentSessions, [segment!]: input.sessionId } } : {}) });
    }
    // Resumable only when the worker asked and this PC said it can resend by sequence; the PC
    // learns it from the field, and an older PC never sees it.
    let request: HostComputerRequest = input, resumable = false;
    if (input.method === "agentRun") {
      const account = this.accounts.get(this.accountKey(binding, binding.deviceId));
      resumable = input.resumable === 1 && account?.agentResume === 1 && this.resumeGraceMs > 0;
      const { resumable: _asked, ...plain } = input;
      request = resumable ? { ...plain, resumable: 1 } : plain;
    }
    const op = this.operation(randomUUID(), binding, request, requestBytes, resumable);
    this.operations.set(op.id, op);
    const response = this.attach(op, context.signal);
    if (!(control && this.sendOnChannel(op))) this.wake(binding, binding.deviceId);
    return response;
  }
  private operation(id: string, binding: Binding, request: HostComputerRequest, requestBytes: number, resumable: boolean,
    deadlineMs = hostComputerDeadlineMs(request)): Operation {
    const op: Operation = {
      id, binding, request, method: request.method, runId: request.runId, requestBytes, claimed: false,
      controller: undefined as unknown as ReadableStreamDefaultController<Uint8Array>,
      timer: setTimeout(() => this.fail(op, op.claimed ? "Desktop command timed out. Check results before retrying." : "The PC request timed out before dispatch. No command was started."), deadlineMs),
      seq: -1, digest: "", closed: false, release: () => undefined,
      dispose: () => { clearTimeout(op.timer); op.release(); },
      ...(resumable ? { resumable: true } : {}),
    };
    op.timer.unref();
    return op;
  }
  /**
   * Gives the operation a new answer stream for the worker. A plain operation fails when its
   * worker goes away; a resumable run only detaches and waits the grace for it to reattach.
   */
  private attach(op: Operation, signal: AbortSignal): Response {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: started => { controller = started; },
      cancel: () => this.workerGone(op, controller, "Desktop response disconnected. Check results before retrying."),
    }, { highWaterMark: MAX_STREAM_BUFFER, size: chunk => chunk.byteLength });
    op.release();
    op.controller = controller;
    const abort = () => this.workerGone(op, controller, "Desktop command cancelled. Check results before retrying.");
    signal.addEventListener("abort", abort, { once: true });
    op.release = () => signal.removeEventListener("abort", abort);
    let read!: () => void;
    op.read = new Promise<void>(resolve => { read = resolve; });
    const response = new Response(this.countedStream(body, read), { headers: {
      "content-type": "application/x-ndjson", "cache-control": "no-store", "x-mycellios-desktop-operation": op.id,
      ...(op.resumable ? { "x-mycellios-desktop-resume": "1" } : {}),
    } });
    if (signal.aborted) abort();
    return response;
  }
  private workerGone(op: Operation, controller: ReadableStreamDefaultController<Uint8Array>, message: string) {
    if (!op || op.closed || op.controller !== controller) return; // an answer stream a reattach replaced
    if (!op.resumable) { this.fail(op, message); return; }
    op.release(); op.release = () => undefined;
    op.detachedAt = this.now();
    try { controller.close(); } catch { /* the worker already went away */ }
    getLogger().warn("desktop.relay.agent_run_detached", { "desktop.operation.id": op.id, "run.id": op.runId, "desktop.last_sequence": op.seq });
  }
  /** After a restart this relay may not know a run its worker and PC are about to resume. */
  private mayResume(id: string) {
    return this.resumeGraceMs > 0 && !this.ended.has(id) && this.now() - this.startedAt <= LEASE_MS + this.resumeGraceMs;
  }
  /** The PC lists the run as still running: a reattached run need not wait for a frame to know. */
  private confirmRunning(owner: DesktopExecutorOwner, deviceId: string, active: readonly string[]) {
    for (const id of active) {
      const op = this.operations.get(id);
      if (op?.awaitingPcSince !== undefined && !op.closed && sameOwner(owner, op.binding) && op.binding.deviceId === deviceId) op.awaitingPcSince = undefined;
    }
  }
  /**
   * The worker reattaches to a resumable agent run after its answer stream broke
   * (specs/desktop-relay-resume/spec.md). On this relay it continues the open run; on a relay
   * that restarted it admits the run again, already delivered, so it is never handed to the PC
   * as a start: only the PC that still runs that operation can continue it, from `fromSeq`. The
   * caller has checked that the account owns the Mico. `cancel` ends the run instead.
   */
  resume(input: DesktopAgentResume, context: AdapterContext): Response {
    this.assertRunning();
    this.expire();
    const existing = this.operations.get(input.operationId);
    const same = (op: Operation) => op.method === "agentRun" && op.runId === input.runId && op.request.method === "agentRun" &&
      op.request.sessionId === input.sessionId && op.binding.botId === input.botId &&
      op.binding.userId === context.userId && op.binding.spaceId === context.spaceId &&
      (!input.targetDesktopDeviceKey || desktopDeviceKey(op.binding.deviceId) === input.targetDesktopDeviceKey);
    if (input.cancel) {
      if (existing && same(existing)) this.fail(existing, "Desktop command cancelled. Check results before retrying.");
      return Response.json({ ok: true });
    }
    if (existing) {
      // Asking for frames this relay never accepted would skip work: never resume that.
      if (!same(existing) || !existing.resumable || existing.closed || !existing.claimed || input.fromSeq > existing.seq + 1)
        throw new DesktopRelayError("desktop_connection_changed", RESUME_REFUSED);
      if (existing.detachedAt === undefined) this.workerGone(existing, existing.controller, "");
      const replay = input.fromSeq <= existing.seq;
      existing.seq = input.fromSeq - 1; existing.digest = ""; existing.detachedAt = undefined;
      // Frames the old stream carried but the worker never read come again from the PC.
      if (replay) existing.awaitingPcSince = this.now();
      getLogger().info("desktop.relay.agent_run_resumed", { "desktop.operation.id": existing.id, "run.id": existing.runId, "desktop.from_sequence": input.fromSeq, "desktop.restarted": false });
      return this.attach(existing, context.signal);
    }
    if (this.ended.has(input.operationId) || this.resumeGraceMs <= 0) throw new DesktopRelayError("desktop_connection_changed", RESUME_REFUSED);
    if (this.handingOff()) throw new DesktopRelayError("desktop_updating", HANDOFF_REFUSAL, 503);
    // The PC has not reconnected to this relay yet: the worker asks again within its grace.
    const binding = this.bindings.get(key(context, input.botId));
    if (!binding || !this.agentAvailable(context, input.botId) ||
        (input.targetDesktopDeviceKey && desktopDeviceKey(binding.deviceId) !== input.targetDesktopDeviceKey))
      throw new DesktopRelayError("desktop_resume_pending", RESUME_PENDING, 503);
    const runKey = key(context, `${input.botId}:${input.runId}`);
    const segment = input.segmentId ?? "initial";
    const previous = this.runs.get(runKey);
    if ((previous && previous.generation !== binding.generation) || (previous?.agentSessions?.[segment] && previous.agentSessions[segment] !== input.sessionId) ||
        [...this.operations.values()].some(op => !op.closed && op.method === "agentRun" && op.binding === binding && op.runId === input.runId))
      throw new DesktopRelayError("desktop_connection_changed", RESUME_REFUSED);
    if (!previous && this.runs.size >= 4096) throw new DesktopRelayError("desktop_busy", "The PC request queue is full. Wait for current work to finish; this operation was not dispatched.", 429);
    // The segment stays fenced on this relay as it was on the one that started it.
    this.runs.set(runKey, { ...previous, generation: binding.generation, until: this.now() + MAX_DESKTOP_AGENT_RUN_MS,
      // The relay may learn of the run through resume after an API restart.
      // Never recreate an origin removed by an explicit revocation.
      ...(!previous ? { origin: this.runOrigin(binding, input.projectSessionId) } : {}),
      agentSessions: { ...previous?.agentSessions, [segment]: input.sessionId } });
    const request: HostComputerRequest = { method: "agentRun", botId: input.botId, runId: input.runId, sessionId: input.sessionId,
      ...(input.segmentId ? { segmentId: input.segmentId } : {}), ...(input.projectSessionId ? { projectSessionId: input.projectSessionId } : {}),
      ...(input.targetDesktopDeviceKey ? { targetDesktopDeviceKey: input.targetDesktopDeviceKey } : {}),
      request: null, resumable: 1 };
    // A restarted relay has no original request. The PC still enforces its original
    // deadline. Keep the reattached stream open for the longest possible turn.
    const op = this.operation(input.operationId, binding, request, 0, true, MAX_DESKTOP_AGENT_RUN_MS);
    op.claimed = true; op.seq = input.fromSeq - 1; op.awaitingPcSince = this.now();
    this.operations.set(op.id, op);
    getLogger().info("desktop.relay.agent_run_resumed", { "desktop.operation.id": op.id, "run.id": op.runId, "desktop.from_sequence": input.fromSeq, "desktop.restarted": true });
    return this.attach(op, context.signal);
  }
  /**
   * A PC's frame of an operation. `resumable` is the PC saying it keeps that run for a resume:
   * a relay that restarted moments ago holds such a frame (503) until the worker reattaches,
   * instead of refusing it. Resolves, for a resumable run's final frame, once the worker read it.
   */
  result(owner: DesktopExecutorOwner, deviceId: string, id: string, seq: number, data: string, done: boolean, resumable = false): void | Promise<void> {
    if (this.stopped) throw new DesktopRelayError("desktop_resume_pending", RESUME_PENDING, 503);
    const op = this.operations.get(id);
    if (!op && resumable && this.mayResume(id)) throw new DesktopRelayError("desktop_resume_pending", RESUME_PENDING, 503);
    if (!op || !sameOwner(owner, op.binding) || op.binding.deviceId !== deviceId) throw new Error("Operation unavailable");
    const digest = createHash("sha256").update(data).update(String(done)).digest("hex");
    if (seq === op.seq && digest === op.digest) return; // Lost acknowledgement, not re-execution.
    // Desktop 0.3.24 can report an orphan from a poll snapshot taken just
    // before this operation finished. It must not lose the rest of that batch.
    const lostDelivery = seq === 0 && done && data === LOST_DELIVERY;
    if (op.closed && lostDelivery) return;
    // The PC no longer has an operation that had already sent frames (it restarted): nothing can
    // continue it, so it fails now instead of at its lease or deadline.
    if (lostDelivery && op.claimed && op.seq >= 0) { this.fail(op, "Desktop disconnected. Check results before retrying."); return; }
    if (op.resumable && op.claimed && !op.closed && Number.isSafeInteger(seq)) {
      if (op.detachedAt !== undefined) throw new DesktopRelayError("desktop_resume_pending", RESUME_PENDING, 503);
      // A frame the worker already has, sent again after a lost acknowledgement and a resume.
      if (seq <= op.seq) return;
      if (seq > op.seq + 1) throw new DesktopResumeConflict(op.seq + 1);
    }
    if (op.closed || !op.claimed || !Number.isSafeInteger(seq) || seq !== op.seq + 1 || data.length > 350_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      this.logFailure(op, op.closed ? "result_after_close" : !op.claimed ? "result_before_dispatch" : "invalid_result_sequence_or_frame");
      throw new Error("Invalid Desktop result");
    }
    if (lostDelivery) this.logFailure(op, "delivery_lost");
    // A resumable run numbers its frames for the worker, which resumes from the last one it read.
    const bytes = op.resumable ? Buffer.from(JSON.stringify({ seq, data }) + "\n") : Buffer.from(data, "base64");
    if ((op.controller.desiredSize ?? 0) < bytes.length) { this.fail(op, "Desktop result exceeded its buffer"); throw new Error("Slow consumer"); }
    op.controller.enqueue(bytes);
    op.seq = seq; op.digest = digest; op.awaitingPcSince = undefined;
    // An accepted, owner-checked result proves the PC is alive as much as a poll does.
    const now = this.now();
    op.binding.seen = now; op.binding.held = false;
    const account = this.accounts.get(this.accountKey(owner, deviceId));
    if (account?.generation === op.binding.generation) account.seen = now;
    if (done) {
      op.closed = true; op.dispose(); op.controller.close();
      // A held poll only needs waking for work it delivers; channel work never re-arms it.
      if (!op.channel) this.wake(op.binding, op.binding.deviceId);
      // Keep only the final acknowledgement briefly; no command or output retention.
      op.request = { method: "isRunning", botId: op.binding.botId };
      const timer = setTimeout(() => { this.operations.delete(id); this.ended.set(id, this.now() + ENDED_MS); }, 30_000); timer.unref();
      // The PC forgets a run once its last frame is acknowledged; acknowledge it only when the
      // worker has it, so a restart in between cannot lose the end of the run.
      if (op.resumable && op.read) return new Promise<void>(resolve => {
        const wait = setTimeout(resolve, RESUME_DONE_ACK_MS); wait.unref();
        void op.read!.then(() => { clearTimeout(wait); resolve(); });
      });
    }
  }
  private fail(op: Operation, message: string, disconnectCause?: DesktopDisconnectCause) {
    if (!op || op.closed) return;
    // All messages passed by the broker are static and contain no request data.
    this.logFailure(op, message, disconnectCause);
    op.closed = true; op.dispose(); this.operations.delete(op.id);
    this.ended.set(op.id, this.now() + ENDED_MS);
    if (this.ended.size > ENDED_LIMIT) this.ended.delete(this.ended.keys().next().value!);
    // A start the PC never received may be dispatched again once it reconnects.
    if (!op.claimed && op.request.method === "agentRun" && op.runId) {
      const runKey = key(op.binding, `${op.binding.botId}:${op.runId}`);
      const run = this.runs.get(runKey), segment = op.request.segmentId ?? "initial";
      if (run?.agentSessions && run.agentSessions[segment] === op.request.sessionId) {
        const agentSessions = { ...run.agentSessions };
        delete agentSessions[segment];
        this.runs.set(runKey, { ...run, agentSessions });
      }
    }
    this.wake(op.binding, op.binding.deviceId);
    try { op.controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: message, code: desktopLegacyFailureCode(message), operationId: op.id, dispatched: op.claimed }) + "\n")); op.controller.close(); } catch { /* consumer already gone */ }
  }
  /**
   * Counts an operation's answer until the worker has read it to the end (or dropped it), so a
   * drain is not reported complete while a finished result is still on its way. It pulls only
   * on demand, leaving the operation's own buffer and slow-consumer check unchanged.
   */
  private countedStream(body: ReadableStream<Uint8Array>, finished?: () => void): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    let open = true;
    this.openStreams++;
    const settle = () => { if (open) { open = false; this.openStreams--; finished?.(); } };
    return new ReadableStream<Uint8Array>({
      pull: async controller => {
        try {
          const { done, value } = await reader.read();
          if (done) { settle(); controller.close(); } else controller.enqueue(value);
        } catch (error) {
          settle();
          controller.error(error);
        }
      },
      cancel: reason => { settle(); return reader.cancel(reason); },
    }, { highWaterMark: 0 });
  }
  private logFailure(op: Operation, reason: string, disconnectCause?: DesktopDisconnectCause) {
    getLogger().warn("desktop.relay.operation_failed", {
      "desktop.operation.id": op.id, "desktop.method": op.method, "run.id": op.runId,
      "desktop.reason": reason, "desktop.claimed": op.claimed, "desktop.last_sequence": op.seq,
      "desktop.disconnect_cause": disconnectCause,
    });
  }
  close() {
    for (const callbacks of this.waiting.values()) for (const finish of callbacks) finish();
    this.waiting.clear();
    clearInterval(this.sweep);
    for (const channel of [...this.channels.values()]) channel.close();
    this.stopped = true;
    for (const op of this.operations.values()) {
      // A resumable run the PC is running goes on through the next relay: its worker reattaches
      // there and the PC resends what this one had not passed on. Everything else fails.
      if (op.resumable && op.claimed && !op.closed) {
        op.closed = true; op.dispose();
        if (op.detachedAt === undefined) try { op.controller.enqueue(Buffer.from(JSON.stringify({ detached: 1 }) + "\n")); op.controller.close(); } catch { /* the worker already went away */ }
        getLogger().info("desktop.relay.agent_run_handed_over", { "desktop.operation.id": op.id, "run.id": op.runId, "desktop.last_sequence": op.seq });
        continue;
      }
      this.fail(op, "Desktop relay restarted. Check results before retrying.");
    }
    this.operations.clear(); this.bindings.clear(); this.runs.clear(); this.accounts.clear();
  }
}

export function desktopRelayTransport(url: string, secret: string) {
  return async (request: HostComputerRequest, context: AdapterContext) => {
    const body = JSON.stringify({ request, scope: { userId: context.userId, spaceId: context.spaceId }, nonce: randomUUID() });
    const timestamp = String(Date.now());
    return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-desktop-time": timestamp, "x-desktop-signature": signDesktopRelay(secret, timestamp, body) }, body, signal: context.signal, redirect: "error" });
  };
}
/** Reattaches the worker to a resumable agent run (specs/desktop-relay-resume/spec.md). */
export function desktopRelayResume(url: string, secret: string) {
  return async (resume: DesktopAgentResume, context: AdapterContext) => {
    const body = JSON.stringify({ resume, scope: { userId: context.userId, spaceId: context.spaceId }, nonce: randomUUID() });
    const timestamp = String(Date.now());
    return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-desktop-time": timestamp, "x-desktop-signature": signDesktopRelay(secret, timestamp, body) }, body, signal: context.signal, redirect: "error" });
  };
}
/**
 * Ask the relay whether this Mico's PC is available: its JSON answer, or null when it
 * refused the probe (404 when the relay or the Mico is unavailable, or a rejected
 * request). A timeout, a lost connection or a busy relay (a failed lookup answers 409,
 * then 429 and 5xx) is no answer at all: it throws DesktopUnreachableError, never
 * "offline". The caller's own cancellation stays a cancellation.
 */
async function probeDesktopRelay(url: string, secret: string, context: AdapterContext, extra: { agentExecution?: 1; targetDesktopDeviceKey?: string } = {}): Promise<unknown> {
  const body = JSON.stringify({ probe: context.botId, ...extra, scope: { userId: context.userId, spaceId: context.spaceId }, nonce: randomUUID() });
  const timestamp = String(Date.now());
  let response: Response;
  let state: unknown = null;
  try {
    response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-desktop-time": timestamp, "x-desktop-signature": signDesktopRelay(secret, timestamp, body) }, body, signal: AbortSignal.any([context.signal, AbortSignal.timeout(5_000)]), redirect: "error" });
    if (response.ok) state = await response.json();
    else await response.body?.cancel();
  } catch (error) {
    if (context.signal.aborted) throw error;
    throw new DesktopUnreachableError({ cause: error });
  }
  // A relay handing its PCs to a new server version: the turn waits for it, as for a PC update.
  if (response.headers.get("x-mycellios-desktop-error") === "desktop_updating") throw new ComputerUpdatingError(false);
  if (response.status === 409 || response.status === 429 || response.status >= 500) throw new DesktopUnreachableError();
  return state;
}
/**
 * connected: a PC holds this Mico. unresolved: a PC of the account and Space is
 * online but none could take this Mico (an older API never reports it). offline: the
 * relay answered that no PC holds it. A relay that gives no answer throws
 * DesktopUnreachableError (see probeDesktopRelay): it is never "offline".
 */
export type DesktopPresence = "connected" | "unresolved" | "offline";
export function desktopRelayPresence(url: string, secret: string) {
  return async (context?: AdapterContext): Promise<DesktopPresence> => {
    if (!context?.botId) return "offline";
    const state = await probeDesktopRelay(url, secret, context) as { available?: unknown; unresolved?: unknown } | null;
    return state?.available === true ? "connected" : state?.unresolved === true ? "unresolved" : "offline";
  };
}
/** Whether a PC holds this Mico now; a relay that gives no answer still throws. */
export function desktopRelayAvailable(url: string, secret: string) {
  const presence = desktopRelayPresence(url, secret);
  return async (context?: AdapterContext) => await presence(context) === "connected";
}
export function desktopAgentSelection(url: string, secret: string) {
  return async (context: AdapterContext): Promise<{ available: boolean; preferred: boolean; unresolved?: boolean; homeOffline?: boolean }> => {
    if (!context.botId) throw Error("Desktop execution requires an owned Mico");
    const state = await probeDesktopRelay(url, secret, context, { agentExecution: 1,
      ...(context.targetDesktopDeviceKey ? { targetDesktopDeviceKey: context.targetDesktopDeviceKey } : {}),
    }) as { available?: unknown; preferred?: unknown; agentExecution?: unknown; unresolved?: unknown; homeOffline?: unknown } | null;
    if (!state) throw Error("Desktop execution admission could not be checked");
    if (state.agentExecution !== 1 || typeof state.available !== "boolean" || typeof state.preferred !== "boolean") throw Error("Desktop execution protocol unavailable");
    return { available: state.available, preferred: state.preferred,
      ...(state.unresolved === true ? { unresolved: true, ...(state.homeOffline === true ? { homeOffline: true } : {}) } : {}) };
  };
}
export { hostComputerRequest };
