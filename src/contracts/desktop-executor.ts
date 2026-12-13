/** Outbound Desktop execution transport. Local OS credentials never cross this protocol. */
export interface DesktopExecutorOwner { userId: string; spaceId: string; sessionId: string }
export interface DesktopExecutorBinding { deviceId: string; botId: string; generation: string }
export interface DesktopExecutorOperation {
  id: string;
  binding: DesktopExecutorBinding;
  request: unknown;
}
export interface DesktopExecutorPoll {
  bindings?: DesktopExecutorBinding[];
  operations: DesktopExecutorOperation[];
  active: string[];
  /** Account responses only: this server accepts `workspaces` in later registrations. */
  ownership?: 1;
  /** This server carries agent messages on an agent channel (POST /api/desktop-relay/channel). */
  agentChannel?: 1;
  /**
   * This server keeps a resumable agent run through a lost PC connection or a relay restart
   * (specs/desktop-relay-resume/spec.md). A PC that sees it sends `agentResume: 1` in later
   * account registrations.
   */
  agentResume?: 1;
  /** The relay supports the versioned paired AntSeed control message. */
  pairedAntseed?: 1;
  /** The account relay accepts native screen capability registration. */
  nativeScreen?: 1;
  /**
   * Account responses only: this server keeps each Mico on its home PC
   * (specs/desktop-mico-ownership/spec.md). It accepts `deviceName`/`platform` in later
   * registrations and `move: 1` in binds; without `move` a bind from another PC leaves
   * the Mico on its home.
   */
  homes?: 1;
  /**
   * Account responses only: this server records why a PC leaves (specs/pc-away-work/spec.md).
   * It accepts `reason` in `release`; older servers refuse the field.
   */
  presence?: 1;
  /**
   * Account responses only: `POST /api/desktop-relay/upcoming` lists when the routines of the
   * Micos homed on this PC run next (specs/pc-away-work/spec.md §7).
   */
  upcoming?: 1;
  /**
   * Account responses only: this server keeps the PC's next wake for routines. It accepts
   * `nextWakeAt` (an ISO instant, or null for none) in later registrations.
   */
  wake?: 1;
  /** The relay process that answered; it changes when the API restarts. */
  boot?: string;
}
/**
 * The worker reattaches to an agent run it already started, after its stream to the relay broke
 * (the API restarted, or the internal connection dropped). It never starts anything on the PC:
 * only a PC that still runs `operationId` can continue it, from `fromSeq`. `cancel` ends it.
 */
export interface DesktopAgentResume {
  targetDesktopDeviceKey?: string;
  botId: string;
  runId: string;
  sessionId: string;
  operationId: string;
  fromSeq: number;
  segmentId?: string;
  projectSessionId?: string;
  cancel?: true;
}
/** The most Mico folder keys one Desktop reports in a registration. */
export const DESKTOP_WORKSPACE_REPORT_LIMIT = 256;
/** The operating systems a Desktop reports with its name. */
export const DESKTOP_PLATFORMS = ["windows", "macos", "linux"] as const;
export type DesktopPlatform = typeof DESKTOP_PLATFORMS[number];
export function parseDesktopAccount(value: unknown): {deviceId: string; generation: string; agentExecution?: 1; agentResume?: 1; pairedAntseed?: 1; pairedAntseedDeviceName?: string; nativeScreen?: 1; wait?: boolean; active?: string[]; workspaces?: string[]; deviceName?: string; platform?: DesktopPlatform; nextWakeAt?: Date | null; identity:{userId:string;spaceId:string;connectionId:string}} {
  const input = object(value, ["deviceId", "generation", "identity", "agentExecution", "agentResume", "pairedAntseed", "pairedAntseedDeviceName", "nativeScreen", "wait", "active", "workspaces", "deviceName", "platform", "nextWakeAt"]);
  // The wake timer set for routines, sent only after the server's `wake: 1`; null when none.
  if (input.nextWakeAt !== undefined && input.nextWakeAt !== null &&
      (typeof input.nextWakeAt !== "string" || input.nextWakeAt.length > 40 || !Number.isFinite(Date.parse(input.nextWakeAt))))
    throw Error("Invalid Desktop wake time");
  // The PC's own name (its host name) and system, sent only after the server's `homes: 1`.
  if (input.deviceName !== undefined && (typeof input.deviceName !== "string" || !/^[^\x00-\x1f\x7f]{1,128}$/.test(input.deviceName)))
    throw Error("Invalid Desktop device name");
  if (input.platform !== undefined && !DESKTOP_PLATFORMS.includes(input.platform as DesktopPlatform))
    throw Error("Invalid Desktop platform");
  const waiting = parseDesktopWait(input);
  if (input.agentExecution !== undefined && input.agentExecution !== 1) throw Error("Unsupported Desktop execution version");
  if (input.agentResume !== undefined && input.agentResume !== 1) throw Error("Unsupported Desktop resume version");
  if (input.pairedAntseed !== undefined && input.pairedAntseed !== 1) throw Error("Unsupported Desktop AntSeed version");
  if (input.nativeScreen !== undefined && input.nativeScreen !== 1) throw Error("Unsupported Desktop screen version");
  if (input.pairedAntseedDeviceName !== undefined &&
      (input.pairedAntseed !== 1 || typeof input.pairedAntseedDeviceName !== "string" ||
        !/^[^\x00-\x1f\x7f]{1,128}$/.test(input.pairedAntseedDeviceName)))
    throw Error("Invalid Desktop AntSeed device name");
  if (!uuid(input.deviceId) || !uuid(input.generation)) throw new Error("Invalid Desktop account grant");
  // SHA-256 keys of the Mico folders that exist on this PC; never paths or names.
  if (input.workspaces !== undefined && (!Array.isArray(input.workspaces) || input.workspaces.length > DESKTOP_WORKSPACE_REPORT_LIMIT ||
      input.workspaces.some(key => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))))
    throw Error("Invalid Desktop workspaces");
  const owner=object(input.identity,["userId","spaceId","connectionId"]);
  if(!id(owner.userId)||!id(owner.spaceId)||!id(owner.connectionId))throw Error("Invalid account identity");
  return {deviceId:input.deviceId,generation:input.generation,...waiting,...(input.agentExecution === 1 ? { agentExecution: 1 as const } : {}),
    ...(input.agentResume === 1 ? { agentResume: 1 as const } : {}),
    ...(input.pairedAntseed === 1 ? { pairedAntseed: 1 as const } : {}),
    ...(input.nativeScreen === 1 ? { nativeScreen: 1 as const } : {}),
    ...(typeof input.pairedAntseedDeviceName === "string" ? { pairedAntseedDeviceName: input.pairedAntseedDeviceName } : {}),
    ...(input.workspaces !== undefined ? { workspaces: [...new Set(input.workspaces as string[])] } : {}),
    ...(typeof input.deviceName === "string" ? { deviceName: input.deviceName } : {}),
    ...(input.platform !== undefined ? { platform: input.platform as DesktopPlatform } : {}),
    ...(input.nextWakeAt !== undefined ? { nextWakeAt: input.nextWakeAt === null ? null : new Date(input.nextWakeAt as string) } : {}),
    identity:{userId:owner.userId,spaceId:owner.spaceId,connectionId:owner.connectionId}};
}
export interface DesktopExecutorResult { deviceId: string; id: string; seq: number; data: string; done: boolean }
const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new Error("Invalid Desktop message");
  return value as Record<string, unknown>;
}
export function parseDesktopBinding(value: unknown): DesktopExecutorBinding {
  const input = object(value, ["deviceId", "botId", "generation"]);
  if (!uuid(input.deviceId) || !id(input.botId) || !uuid(input.generation)) throw new Error("Invalid Desktop binding");
  return { deviceId: input.deviceId, botId: input.botId, generation: input.generation };
}
/**
 * A bind request. `move: 1` (sent only to a server that answered `homes: 1`) makes this PC
 * the Mico's home PC; without it a Mico whose home is another PC stays there.
 */
export function parseDesktopBindRequest(value: unknown): DesktopExecutorBinding & { move?: 1 } {
  const input = object(value, ["deviceId", "botId", "generation", "move"]);
  if (input.move !== undefined && input.move !== 1) throw new Error("Invalid Desktop binding");
  const { move: _move, ...binding } = input;
  return { ...parseDesktopBinding(binding), ...(input.move === 1 ? { move: 1 as const } : {}) };
}
/** A bind answer: `home: "elsewhere"` when the Mico's home is another PC and it stayed there. */
export interface DesktopBindResult { ok: true; home?: "here" | "elsewhere" }
function parseDesktopWait(input: Record<string, unknown>): { wait?: boolean; active?: string[] } {
  if (input.wait !== undefined && typeof input.wait !== "boolean") throw Error("Invalid Desktop wait");
  if (input.active !== undefined && (!Array.isArray(input.active) || input.active.length > 20 || input.active.some(x => !uuid(x)))) throw Error("Invalid active Desktop operations");
  return { ...(input.wait !== undefined ? {wait:input.wait as boolean} : {}), ...(input.active !== undefined ? {active:input.active as string[]} : {}) };
}
export function parseDesktopPoll(value: unknown): { deviceId: string; wait?: boolean; active?: string[] } {
  const input = object(value, ["deviceId", "wait", "active"]);
  if (!uuid(input.deviceId)) throw new Error("Invalid Desktop device");
  return { deviceId: input.deviceId, ...parseDesktopWait(input) };
}
/**
 * Why a PC leaves, sent with `release` only to a server that answered `presence: 1`: Desktop
 * quits, restarts to install an update, or the operating system suspends (a best effort).
 */
export const DESKTOP_LEAVE_REASONS = ["quit", "update", "sleep"] as const;
export type DesktopLeaveReason = typeof DESKTOP_LEAVE_REASONS[number];
export function parseDesktopRelease(value: unknown): { deviceId: string; reason?: DesktopLeaveReason } {
  const input = object(value, ["deviceId", "reason"]);
  if (!uuid(input.deviceId)) throw new Error("Invalid Desktop device");
  if (input.reason !== undefined && !DESKTOP_LEAVE_REASONS.includes(input.reason as DesktopLeaveReason))
    throw new Error("Invalid Desktop leave reason");
  return { deviceId: input.deviceId, ...(input.reason !== undefined ? { reason: input.reason as DesktopLeaveReason } : {}) };
}
/** How far ahead `upcoming` looks, and the most run times one answer carries in all. */
export const DESKTOP_UPCOMING_HORIZON_MS = 48 * 3_600_000;
export const DESKTOP_UPCOMING_RUN_LIMIT = 64;
/**
 * The answer to `upcoming`: one entry per routine of a Mico homed on the PC, with its run times
 * (ISO instants, ascending) within DESKTOP_UPCOMING_HORIZON_MS. No names, ids or prompts.
 */
export interface DesktopUpcomingRoutines { routines: { times: string[] }[] }
export function parseDesktopUpcoming(value: unknown): DesktopUpcomingRoutines {
  const input = object(value, ["routines"]);
  if (!Array.isArray(input.routines) || input.routines.length > DESKTOP_UPCOMING_RUN_LIMIT) throw new Error("Invalid upcoming routines");
  let total = 0;
  const routines = input.routines.map((raw) => {
    const routine = object(raw, ["times"]);
    if (!Array.isArray(routine.times) || !routine.times.length) throw new Error("Invalid upcoming routines");
    total += routine.times.length;
    if (total > DESKTOP_UPCOMING_RUN_LIMIT) throw new Error("Invalid upcoming routines");
    for (const time of routine.times)
      if (typeof time !== "string" || time.length > 40 || !Number.isFinite(Date.parse(time))) throw new Error("Invalid upcoming routines");
    return { times: routine.times as string[] };
  });
  return { routines };
}
export function parseDesktopResult(value: unknown): DesktopExecutorResult {
  const input = object(value, ["deviceId", "id", "seq", "data", "done"]);
  if (!uuid(input.deviceId) || !uuid(input.id) || typeof input.seq !== "number" || !Number.isSafeInteger(input.seq) || input.seq < 0 || typeof input.data !== "string" || input.data.length > 350_000 || typeof input.done !== "boolean") throw new Error("Invalid Desktop result");
  return { deviceId: input.deviceId, id: input.id, seq: input.seq, data: input.data, done: input.done };
}
export function parseDesktopDispatch(value: unknown): { scope: { userId: string; spaceId: string }; nonce: string; request?: unknown; probe?: string; agentExecution?: 1; resume?: DesktopAgentResume; targetDesktopDeviceKey?: string } {
  // An older API refuses the unknown `resume` field, so a worker can never resume through one.
  const input = object(value, ["scope", "nonce", "request", "probe", "agentExecution", "resume", "targetDesktopDeviceKey"]);
  if (input.agentExecution !== undefined && input.agentExecution !== 1) throw Error("Unsupported Desktop execution version");
  const scope = object(input.scope, ["userId", "spaceId"]);
  if (!id(scope.userId) || !id(scope.spaceId) || !uuid(input.nonce) || (input.probe !== undefined && !id(input.probe))) throw new Error("Invalid Desktop dispatch");
  const resume = input.resume === undefined ? undefined : parseDesktopAgentResume(input.resume);
  if (resume && (input.request !== undefined || input.probe !== undefined)) throw new Error("Invalid Desktop dispatch");
  return { scope: { userId: scope.userId, spaceId: scope.spaceId }, nonce: input.nonce, request: input.request,
    ...(input.agentExecution === 1 ? {agentExecution: 1 as const} : {}),
    ...(resume ? { resume } : {}),
    ...parseTargetDesktopDevice(input),
    ...(input.probe === undefined ? {} : { probe: input.probe as string }) };
}
export function parseDesktopAgentResume(value: unknown): DesktopAgentResume {
  const input = object(value, ["botId", "runId", "sessionId", "operationId", "fromSeq", "segmentId", "projectSessionId", "cancel", "targetDesktopDeviceKey"]);
  if (!id(input.botId) || !id(input.runId) || !uuid(input.sessionId) || !uuid(input.operationId) ||
      typeof input.fromSeq !== "number" || !Number.isSafeInteger(input.fromSeq) || input.fromSeq < 0 || input.fromSeq > 2 ** 31 ||
      (input.segmentId !== undefined && (typeof input.segmentId !== "string" || !/^[a-f0-9]{64}$/.test(input.segmentId))) ||
      (input.projectSessionId !== undefined && !id(input.projectSessionId)) || (input.cancel !== undefined && input.cancel !== true))
    throw new Error("Invalid Desktop resume");
  return {
    botId: input.botId, runId: input.runId, sessionId: input.sessionId, operationId: input.operationId.toLowerCase(), fromSeq: input.fromSeq,
    ...(input.segmentId !== undefined ? { segmentId: input.segmentId as string } : {}),
    ...(input.projectSessionId !== undefined ? { projectSessionId: input.projectSessionId as string } : {}),
    ...(input.cancel ? { cancel: true as const } : {}),
    ...parseTargetDesktopDevice(input),
  };
}
function parseTargetDesktopDevice(input: Record<string, unknown>): { targetDesktopDeviceKey?: string } {
  const value = input.targetDesktopDeviceKey;
  if (value === undefined) return {};
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid target Desktop");
  return { targetDesktopDeviceKey: value };
}
