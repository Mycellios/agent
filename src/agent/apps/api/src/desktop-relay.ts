import { parseCloudAppAccount, parseCloudAppResult } from "../../../packages/adapters/src/cloud-app-session.js";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { Actor } from "@mycellios/contracts";
import { getLogger } from "@mycellios/logging";
import type { Context, Hono } from "hono";
import {
  DESKTOP_PLATFORMS,
  DESKTOP_UPCOMING_RUN_LIMIT,
  type DesktopUpcomingRoutines,
  parseDesktopBindRequest,
  type DesktopLeaveReason,
  type DesktopPlatform,
  parseDesktopDispatch,
  parseDesktopPoll,
  parseDesktopRelease,
  parseDesktopResult,
} from "../../../../contracts/desktop-executor.js";
import {
  DesktopRelayBroker,
  DesktopRelayError,
  DesktopResumeConflict,
  desktopDeviceKey,
  desktopRelayKey,
  hostComputerRequest,
  verifyDesktopRelay,
} from "../../../packages/adapters/src/desktop-relay.js";
import { HOST_COMPUTER_MAX_BYTES } from "../../../packages/adapters/src/host-computer-protocol.js";
import { PRIVATE_MODEL_MAX_BODY_BYTES, PrivateModelRefusal, type PrivateModelService } from "./desktop-private-model.js";
import { readBoundedBody } from "./http-body.js";

/** `nextWakeAt`: the wake timer the PC set for routines, null for none; absent when not reported. */
export type DesktopDeviceReport = { deviceKey: string; name?: string; platform?: DesktopPlatform; nextWakeAt?: Date | null };
/** A PC's presence transition (specs/pc-away-work/spec.md §5). */
export type DesktopPresenceTransition = { state: "online" | "offline" | "away"; reason?: DesktopLeaveReason; at: Date };
export type DesktopDeviceRecord = {
  deviceKey: string; name: string | null; platform: string | null; lastSeenAt: Date;
  /** Presence (specs/pc-away-work §5); absent from older readers and null before it was recorded. */
  state?: string | null; stateReason?: string | null; stateAt?: Date | null; nextWakeAt?: Date | null;
};
/** One PC of the owner as the Mico's computer settings show it. */
export type DesktopHomeDevice = { deviceKey: string; name: string | null; platform: DesktopPlatform | null; online: boolean; lastSeenAt: string | null };
/** A PC's registry row is written again only after this long, or when its name changes. */
const DEVICE_SEEN_WRITE_MS = 15 * 60_000;
/** How often an open agent channel rechecks the PC's session and its Micos. */
const DESKTOP_CHANNEL_RECHECK_MS = 60_000;
/** A refused Desktop operation during a drain asks again after this long (an HTTP Retry-After). */
const DRAIN_RETRY_AFTER_SECONDS = "5";

/** Fixed routes; no remote URL, path, OS token or account identity comes from the browser. */
export function mountDesktopRelay(
  app: Hono,
  deps: {
    enabled: boolean;
    secret: string;
    authenticate(request: Request): Promise<{
      actor: Actor;
      sessionId: string;
      /** Set when authenticated via a headless device credential bound to this exact deviceKey. */
      deviceKey?: string;
      credentialId?: string;
    } | null>;
    /** Revocable headless server device credentials (specs/headless-linux-server/spec.md). */
    deviceCredentials?: {
      activeKeys(userId: string): Promise<ReadonlySet<string>>;
      revokeDevice(userId: string, deviceKey: string): Promise<boolean>;
      revokeCredential(credentialId: string): Promise<boolean>;
    };
    ownsBot(actor: Pick<Actor,"userId"|"spaceId">, botId: string): Promise<boolean>;
    /**
     * The same check for every Mico bound to a PC, in one database round trip. Each
     * poll and delivery rechecks all of them; one query per Mico made every message
     * to a PC with many Micos wait for dozens of transactions.
     */
    ownedBots?(actor: Pick<Actor,"userId"|"spaceId">, botIds: readonly string[]): Promise<ReadonlySet<string>>;
    spaces?(actor: Actor): Promise<string[]>;
    desktopExecution?(actor: Pick<Actor, "userId" | "spaceId">, enabled?: boolean): Promise<boolean>;
    /**
     * The PC (a desktopDeviceKey) the owner last chose for a Mico. It survives API
     * and Desktop restarts, which forget the volatile binding, so routines and other
     * unattended turns still reach that PC, and no other online PC takes its place.
     */
    chosenDevice?: {
      get(scope: Pick<Actor, "userId" | "spaceId">, botId: string): Promise<string | undefined>;
      remember(scope: Pick<Actor, "userId" | "spaceId">, botId: string, deviceKey: string): Promise<void>;
      /**
       * Without a saved choice or workspace report, the one online PC (of `deviceKeys`,
       * all of them already assigned to owned Team/This PC Micos) whose assignments
       * share this Mico's computer mode. Undefined when that is not unique.
       */
      matchMode?(scope: Pick<Actor, "userId" | "spaceId">, botId: string, deviceKeys: readonly string[]): Promise<string | undefined>;
      /** Every saved home of the scope's unarchived Desktop Micos, for the offline-home alerts. */
      list?(scope: Pick<Actor, "userId" | "spaceId">): Promise<{ botId: string; deviceKey: string }[]>;
    };
    /**
     * The owner's PCs with the name and system each last reported, so a Mico's home PC keeps
     * its name while it is offline (specs/desktop-mico-ownership/spec.md).
     */
    devices?: {
      seen(scope: Pick<Actor, "userId" | "spaceId">, device: DesktopDeviceReport): Promise<void>;
      list(scope: Pick<Actor, "userId" | "spaceId">): Promise<DesktopDeviceRecord[]>;
      /**
       * A PC came online, left saying why (`offline`) or went quiet (`away`); written in
       * order per PC, after its registry row. Absent: presence is not recorded.
       */
      presence?(scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string, transition: DesktopPresenceTransition): Promise<void>;
      /**
       * From when each of these away PCs needs the person, learned from its presence history
       * as its `pc_away` push (pcAwayNoticeAt). Absent, or a PC left out: the alert carries no
       * time and the web keeps its fixed day.
       */
      alertAt?(scope: Pick<Actor, "userId" | "spaceId">, devices: readonly DesktopDeviceRecord[]): Promise<Map<string, Date>>;
    };
    /**
     * Unattended work that waits for a This PC Mico's away PC (specs/pc-away-work). pcReturned
     * runs when a PC opens a new session here; homeMoved after a Mico moves to another PC.
     * Neither is awaited by the PC's request, and a failure leaves the reconciler's check.
     */
    waitingWork?: {
      pcReturned(scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string): Promise<void>;
      homeMoved(scope: Pick<Actor, "userId" | "spaceId">, botId: string): Promise<void>;
      /** How many runs of each Mico wait for which PC, for the away-PC alerts. */
      waiting?(scope: Pick<Actor, "userId" | "spaceId">): Promise<{ botId: string; deviceKey: string; count: number }[]>;
    };
    /**
     * When the routines of the Micos homed on a PC run next, from `now` for
     * DESKTOP_UPCOMING_HORIZON_MS, at most DESKTOP_UPCOMING_RUN_LIMIT times in all, the routine
     * that runs first leading (specs/pc-away-work/spec.md §7). Absent: no `upcoming: 1`.
     */
    upcomingRoutines?(scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string, now: Date): Promise<Date[][]>;
    /** The deployed revision, reported with the handoff state. */
    revision?: string;
    /**
     * How long a resumable agent run waits for its PC or worker to come back
     * (specs/desktop-relay-resume/spec.md); 0 turns resume off. Default 120 s.
     */
    resumeGraceMs?: number;
    /**
     * Credit model calls for Private Micos (specs/private-mico/spec.md). Absent: the route
     * answers 404, as an older server does, and Desktop keeps its refusal.
     */
    privateModel?: PrivateModelService;
  },
) {
  /** Writes for one PC run in order, so its registry row exists before its state, and states never cross. */
  const deviceQueues = new Map<string, Promise<void>>();
  const queueDeviceWrite = (id: string, write: () => Promise<void>, failed: (error: unknown) => void) => {
    const pending = deviceQueues.get(id);
    const start = () => { try { return Promise.resolve(write()); } catch (error) { return Promise.reject(error); } };
    const next = (pending ? pending.then(write) : start()).catch(failed);
    deviceQueues.set(id, next);
    void next.finally(() => { if (deviceQueues.get(id) === next) deviceQueues.delete(id); });
  };
  /**
   * The state this process last recorded for each PC (specs/pc-away-work/spec.md §5). Each
   * account registration repeats while the PC is online, so only a change is written; after a
   * restart the first registration writes `online` again, which the database keeps unchanged.
   */
  const presence = new Map<string, DesktopPresenceTransition["state"]>();
  const recordPresence = (scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string, state: DesktopPresenceTransition["state"], reason?: DesktopLeaveReason) => {
    if (!deps.devices?.presence) return;
    const id = JSON.stringify([scope.userId, scope.spaceId, deviceKey]);
    if (presence.size >= 10_000 && !presence.has(id)) presence.clear();
    presence.set(id, state);
    const transition: DesktopPresenceTransition = { state, ...(reason ? { reason } : {}), at: new Date() };
    queueDeviceWrite(id, () => deps.devices!.presence!(scope, deviceKey, transition), (error) => {
      // A lost `online` is written again by the next registration.
      if (presence.get(id) === state) presence.delete(id);
      getLogger().warn("desktop.relay.presence_not_saved", { error: error instanceof Error ? error.name : "unknown" });
    });
  };
  const presenceOf = (scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string) =>
    presence.get(JSON.stringify([scope.userId, scope.spaceId, deviceKey]));
  const broker = new DesktopRelayBroker(Date.now, {
    resumeGraceMs: deps.resumeGraceMs,
    // A PC that went quiet without saying why is away; one that said it would sleep stays offline.
    onDeviceExpired: (scope, deviceKey) => {
      if (presenceOf(scope, deviceKey) === "online") recordPresence(scope, deviceKey, "away");
    },
  });
  /** Whether a session of this PC is live here, in this account and Space. */
  const deviceOnline = (scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string) =>
    broker.onlineDevices(scope).some(device => device.deviceKey === deviceKey);
  /** This process's relay: a handoff's evidence names the instance it came from. */
  const instance = randomUUID();
  const replay = new Map<string, number>();
  /**
   * Places an unbound Mico on its saved PC, else on the PC its workspace or a unique
   * Team/This PC match points to. A failed lookup leaves it unresolved, never guessed.
   */
  /** Returns the saved PC it looked up, if any: when it stays unresolved, that PC is offline. */
  const connectAccountBot = async (scope: Pick<Actor, "userId" | "spaceId">, botId: string): Promise<string | undefined> => {
    if (!broker.needsChoice(scope, botId)) return undefined;
    let chosen: string | undefined;
    let match: { device: string; candidates: ReadonlySet<string> } | undefined;
    try {
      chosen = await deps.chosenDevice?.get(scope, botId);
      if (!chosen && deps.chosenDevice?.matchMode) {
        const candidates = broker.modeCandidates(scope, botId);
        const device = candidates.length > 1 ? await deps.chosenDevice.matchMode(scope, botId, candidates) : undefined;
        if (device) match = { device, candidates: new Set(candidates) };
      }
    } catch (error) {
      getLogger().warn("desktop.relay.choice_unavailable", { error: error instanceof Error ? error.name : "unknown" });
      return undefined;
    }
    broker.connectAccountBot(scope, botId, chosen, match);
    return chosen;
  };
  /** A Mico got a new home: its waiting work asks again, and waits for that PC if it is away. */
  const releaseMovedWork = (scope: Pick<Actor, "userId" | "spaceId">, botId: string) => {
    void deps.waitingWork?.homeMoved(scope, botId).catch((error: unknown) => {
      getLogger().warn("desktop.relay.waiting_release_failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  };
  /** The PC registry: written at most every DEVICE_SEEN_WRITE_MS per PC, or on a new name. */
  const deviceWrites = new Map<string, { at: number; name?: string; platform?: string; wake?: number | null }>();
  const recordDevice = (scope: Pick<Actor, "userId" | "spaceId">, device: DesktopDeviceReport) => {
    if (!deps.devices) return;
    const id = JSON.stringify([scope.userId, scope.spaceId, device.deviceKey]);
    const last = deviceWrites.get(id);
    const now = Date.now();
    // A wake time the PC did not report leaves the saved one as it is.
    const wake = device.nextWakeAt === undefined ? last?.wake : device.nextWakeAt?.getTime() ?? null;
    if (last && now - last.at < DEVICE_SEEN_WRITE_MS && last.name === device.name && last.platform === device.platform && last.wake === wake) return;
    if (deviceWrites.size >= 10_000) deviceWrites.clear();
    deviceWrites.set(id, { at: now, ...(device.name ? { name: device.name } : {}), ...(device.platform ? { platform: device.platform } : {}),
      ...(wake !== undefined ? { wake } : {}) });
    const devices = deps.devices;
    queueDeviceWrite(id, () => devices.seen(scope, device), (error: unknown) => {
      deviceWrites.delete(id);
      getLogger().warn("desktop.relay.device_not_saved", { error: error instanceof Error ? error.name : "unknown" });
    });
  };
  const ownedOf = async (actor: Pick<Actor, "userId" | "spaceId">, botIds: readonly string[]): Promise<ReadonlySet<string>> => {
    if (!botIds.length) return new Set();
    if (deps.ownedBots) return deps.ownedBots(actor, botIds);
    const owned = new Set<string>();
    for (const botId of botIds) if (await deps.ownsBot(actor, botId)) owned.add(botId);
    return owned;
  };
  /** Drops this PC's bindings to Micos the account no longer owns; returns the ones it does. */
  const recheckBindings = async (actor: Pick<Actor, "userId" | "spaceId">, owner: Parameters<typeof broker.revokeBot>[0], deviceId: string) => {
    const bound = broker.ownedBindings(owner, deviceId);
    const owned = await ownedOf(actor, bound);
    for (const botId of bound) if (!owned.has(botId)) broker.revokeBot(owner, botId);
    return new Set(bound.filter(botId => owned.has(botId)));
  };
  const secret = desktopRelayKey(deps.secret);
  app.post("/api/desktop-relay/internal", async (c) => {
    const body = await readBoundedBody(c.req.raw, HOST_COMPUTER_MAX_BYTES);
    if (body === null) return c.json({ error: "Too large" }, 413);
    if (
      !verifyDesktopRelay(
        secret,
        c.req.header("x-desktop-time") ?? "",
        body,
        c.req.header("x-desktop-signature") ?? "",
      )
    )
      return c.json({ error: "Unauthorized" }, 401);
    try {
      const input = parseDesktopDispatch(JSON.parse(body));
      for (const [nonce, expires] of replay) if (expires < Date.now()) replay.delete(nonce);
      if (replay.has(input.nonce) || replay.size >= 10_000)
        return c.json({ error: "Duplicate request" }, 409);
      replay.set(input.nonce, Date.now() + 60_000);
      if (!deps.enabled) return c.json({ error: "Unavailable" }, 404);
      // Handing its PCs to a new server version: the turn waits instead of reading the PC as
      // offline and moving to the server.
      if (input.probe && !input.request && broker.handingOff()) {
        c.header("x-mycellios-desktop-error", "desktop_updating");
        c.header("retry-after", DRAIN_RETRY_AFTER_SECONDS);
        return c.json({ error: "The server is moving to a new version.", code: "desktop_updating", reason: "desktop_relay_draining" }, 503);
      }
      if (input.resume) {
        // Reattaching to a run never skips the ownership check: the account must still own the Mico.
        const resume = input.resume;
        const scope = { ...input.scope, operationId: input.nonce, traceId: input.nonce, signal: c.req.raw.signal };
        // Ending a run needs no ownership: it only stops work of this account and Space.
        if (resume.cancel) return broker.resume(resume, scope);
        if (!await deps.ownsBot(input.scope, resume.botId)) return c.json({ error: "Unavailable agent" }, 404);
        if (resume.targetDesktopDeviceKey) {
          if (!broker.connectPairedAntseedBot(input.scope, resume.botId, resume.targetDesktopDeviceKey))
            throw new DesktopRelayError("desktop_disconnected", "The Desktop selected for AntSeed is unavailable.");
        } else await connectAccountBot(input.scope, resume.botId);
        return broker.resume(resume, scope);
      }
      const request = input.request && !input.probe ? hostComputerRequest.parse(input.request) : undefined;
      const botId=input.probe ?? request?.botId;
      const targetDesktopDeviceKey = request?.method === "agentRun"
        ? request.targetDesktopDeviceKey : input.targetDesktopDeviceKey;
      // A message of an agent run already admitted here skips the ownership query: that run was
      // checked when it started, and revoking the Mico ends it. Everything else is checked.
      let home: string | undefined;
      if (botId && !(request && broker.admittedMessage(input.scope, request))) {
        if (!await deps.ownsBot(input.scope,botId)) return c.json({available:false,error:"Unavailable agent"},404);
        if (targetDesktopDeviceKey) {
          if (!broker.connectPairedAntseedBot(input.scope, botId, targetDesktopDeviceKey)) {
            if (input.probe) return c.json({ agentExecution: 1, available: false, preferred: true });
            throw new DesktopRelayError("desktop_disconnected", "The Desktop selected for AntSeed is unavailable.");
          }
        } else home = await connectAccountBot(input.scope, botId);
      }
      if (input.probe && !input.request) {
        // A PC is online but none could take this Mico: never report that as an offline PC.
        // With a saved PC that is the Mico's home being offline (homeOffline).
        const unresolved = broker.unresolved(input.scope, input.probe)
          ? { unresolved: true, ...(home ? { homeOffline: true } : {}) } : {};
        if (input.agentExecution === 1) return c.json({ agentExecution: 1, available: broker.agentAvailable(input.scope, input.probe), preferred: await deps.desktopExecution?.(input.scope) ?? false, ...unresolved });
        return c.json({ available: broker.available(input.scope, input.probe), ...unresolved });
      }
      if (!input.request || input.probe) return c.json({ error: "Invalid request" }, 400);
      return broker.dispatch(request!, {
        ...input.scope,
        operationId: input.nonce,
        traceId: input.nonce,
        signal: c.req.raw.signal,
      });
    } catch (error) {
      if (error instanceof DesktopRelayError) {
        c.header("x-mycellios-desktop-error", error.code);
        if (error.code === "desktop_resume_pending") {
          c.header("retry-after", "1");
          return c.json({ error: error.message, code: error.code }, error.status);
        }
        if (error.code === "desktop_updating") {
          c.header("retry-after", DRAIN_RETRY_AFTER_SECONDS);
          return c.json({ error: error.message, code: error.code, reason: "desktop_relay_draining" }, error.status);
        }
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      return c.json(
        {
          error:
            "The PC bridge could not accept this request. Check results before retrying.",
        },
        409,
      );
    }
  });
  /**
   * A deploy hands the PC connections from this API to a new version: `start` stops new work
   * reaching PCs through this instance (renew it before DESKTOP_RELAY_HANDOFF_MS ends),
   * `cancel` ends it (a rollback), `status` only reads. Every answer is the evidence the
   * deployment waits for: this instance, its revision and what is still open here. Never
   * through the public edge, and signed with the relay key like /internal.
   */
  app.post("/internal/desktop-relay/handoff", async (c) => {
    c.header("cache-control", "no-store");
    if (c.req.header("x-forwarded-for") || c.req.header("forwarded")) return c.notFound();
    const body = await readBoundedBody(c.req.raw, 1_024);
    if (body === null) return c.json({ error: "Too large" }, 413);
    if (!verifyDesktopRelay(secret, c.req.header("x-desktop-time") ?? "", body, c.req.header("x-desktop-signature") ?? ""))
      return c.json({ error: "Unauthorized" }, 401);
    let action: unknown;
    try {
      action = (JSON.parse(body) as { action?: unknown } | null)?.action;
    } catch {
      action = undefined;
    }
    if (action !== "status" && action !== "start" && action !== "cancel")
      return c.json({ error: "Invalid request" }, 400);
    if (action !== "status") {
      broker.handOff(action === "start");
      getLogger().info("desktop.relay.handoff", { "desktop.handoff": action, ...broker.handoffState() });
    }
    return c.json({ instance, ...(deps.revision ? { revision: deps.revision } : {}), ...broker.handoffState() });
  });
  /**
   * The deployment's drain signal (specs/mycellios-continuous-deploy in Nucleus): the same
   * state as the handoff above, in the shape the deployment binds to this exact process.
   * `drain` refuses new Desktop operations here (503 desktop_updating with Retry-After) while
   * open ones, their results and streams finish; it is idempotent and lasts
   * DESKTOP_RELAY_HANDOFF_MS from the latest request, so a deployment that stops asking never
   * leaves PCs refused. `undrain` is the rollback. Signed like /internal; never public.
   */
  const drainState = () => {
    const state = broker.handoffState();
    return {
      schemaVersion: 1 as const,
      instanceId: process.env.HOSTNAME?.trim() || hostname(),
      bootId: instance,
      releaseSha: deps.revision && /^[a-f0-9]{40}$/.test(deps.revision) ? deps.revision : null,
      draining: state.handingOff,
      openOperations: state.openOperations,
      openStreams: state.openStreams,
      drainingSince: state.handoffSince ?? null,
      drainingUntil: state.handoffEndsAt ?? null,
      drained: state.handingOff && state.openOperations === 0 && state.openStreams === 0,
    };
  };
  const internalDrain = (handler: () => void) => async (c: Context) => {
    c.header("cache-control", "no-store");
    if (c.req.header("x-forwarded-for") || c.req.header("forwarded")) return c.notFound();
    const body = await readBoundedBody(c.req.raw, 1_024);
    if (body === null) return c.json({ error: "Too large" }, 413);
    if (!verifyDesktopRelay(secret, c.req.header("x-desktop-time") ?? "", body, c.req.header("x-desktop-signature") ?? ""))
      return c.json({ error: "Unauthorized" }, 401);
    handler();
    return c.json(drainState());
  };
  app.get("/internal/desktop-relay/drain", internalDrain(() => undefined));
  app.post("/internal/desktop-relay/drain", internalDrain(() => {
    broker.handOff(true);
    getLogger().info("desktop.relay.drain", { "desktop.handoff": "start", ...broker.handoffState() });
  }));
  app.post("/internal/desktop-relay/undrain", internalDrain(() => {
    broker.handOff(false);
    getLogger().info("desktop.relay.drain", { "desktop.handoff": "cancel", ...broker.handoffState() });
  }));
  // Registered before ":action": the same native-caller and session checks, a larger body for
  // one model context, and nothing about the conversation stored or logged.
  app.post("/api/desktop-relay/private-model", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled || !deps.privateModel) return c.json({ error: "Unavailable" }, 404);
    if (c.req.header("origin") || c.req.header("x-mycellios-desktop") !== "1")
      return c.json({ error: "Native client required" }, 403);
    const session = await deps.authenticate(c.req.raw);
    // Headless device credentials are scoped strictly to the relay protocol, never private-model.
    if (!session || session.deviceKey) return c.json({ error: "Sign in again" }, 401);
    const body = await readBoundedBody(c.req.raw, PRIVATE_MODEL_MAX_BODY_BYTES);
    if (body === null) return c.json({ error: "This conversation is too large for one model call.", code: "too_large" }, 413);
    try {
      const input = JSON.parse(body) as { op?: unknown };
      if (input?.op === "models") return c.json(await deps.privateModel.models(session.actor));
      if (input?.op === "call") return await deps.privateModel.call(session.actor, input, c.req.raw.signal);
      return c.json({ error: "Invalid model request.", code: "invalid_request" }, 400);
    } catch (error) {
      if (error instanceof PrivateModelRefusal) {
        if (error.status === 429) c.header("retry-after", "10");
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      if (error instanceof SyntaxError) return c.json({ error: "Invalid model request.", code: "invalid_request" }, 400);
      getLogger().warn("desktop.private_model.failed", { code: "request_failed", error: error instanceof Error ? error.name : "unknown" });
      return c.json({ error: "The Credits model could not start.", code: "private_model_failed" }, 503);
    }
  });
  app.post("/api/desktop-relay/:action", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return c.json({ error: "Unavailable" }, 404);
    // Native main is the only caller. Do not permit form/CSRF requests from web origins.
    if (c.req.header("origin") || c.req.header("x-mycellios-desktop") !== "1")
      return c.json({ error: "Native client required" }, 403);
    const session = await deps.authenticate(c.req.raw);
    if (!session) return c.json({ error: "Sign in again" }, 401);
    const owner = {
      userId: session.actor.userId,
      spaceId: session.actor.spaceId,
      sessionId: session.sessionId,
    };
    const identity = {
      userId: owner.userId,
      spaceId: owner.spaceId,
      connectionId: createHash("sha256").update(owner.sessionId).digest("hex"),
    };
    const body = await readBoundedBody(c.req.raw, 360_000);
    if (body === null) return c.json({ error: "Too large" }, 413);
    const action = c.req.param("action");
    let resultId: string | undefined;
    const assertDeviceMatch = (deviceId: string) => {
      if (session.deviceKey && desktopDeviceKey(deviceId) !== session.deviceKey) {
        throw new Error("Desktop device credential mismatch");
      }
    };
    try {
      const input = JSON.parse(body);
      const poll = (value: {deviceId:string;wait?:boolean;active?:string[]}) =>
        broker.waitPoll(owner, value.deviceId, c.req.raw.signal, value.wait, value.active, value.wait ? async () => {
          const current = await deps.authenticate(c.req.raw);
          if (!current || current.sessionId !== owner.sessionId || current.actor.userId !== owner.userId || current.actor.spaceId !== owner.spaceId || current.deviceKey !== session.deviceKey) {
            broker.revoke(owner,value.deviceId); throw Error("Desktop session changed while waiting");
          }
          return recheckBindings(current.actor, owner, value.deviceId);
        } : undefined);
      switch (action) {
        case "identity":
          return c.json(identity);
        case "spaces":
          return c.json({spaces:deps.spaces ? await deps.spaces(session.actor) : [owner.spaceId]});
        case "account": {
          const value=parseCloudAppAccount(input);
          assertDeviceMatch(value.deviceId);
          if (value.cloudApps && (session.deviceKey || session.credentialId)) return c.json({ error: "Account required" }, 403);
          if(value.identity.userId!==identity.userId||value.identity.spaceId!==identity.spaceId||value.identity.connectionId!==identity.connectionId)
            return c.json({error:"The account session changed"},403);
          if (value.agentExecution === 1 && broker.needsExecutionPreference(owner, value)) {
            // Capability negotiation must never itself turn on account execution.
            if (value.cloudApps) return c.json({ error: "Register Desktop execution first" }, 409);
            await deps.desktopExecution?.(session.actor, true);
          }
          const deviceKey = desktopDeviceKey(value.deviceId);
          // No session of this PC was live here: it came back (or this server restarted), so the
          // work waiting for it can start. Releasing again is harmless.
          const returned = Boolean(deps.waitingWork) && !broker.onlineDevices(owner).some(device => device.deviceKey === deviceKey);
          broker.register(owner,value);
          if (returned) void deps.waitingWork!.pcReturned(owner, deviceKey).catch((error: unknown) => {
            getLogger().warn("desktop.relay.waiting_release_failed", { error: error instanceof Error ? error.name : "unknown" });
          });
          recordDevice(owner, { deviceKey, ...(value.deviceName ? { name: value.deviceName } : {}), ...(value.platform ? { platform: value.platform } : {}),
            ...(value.nextWakeAt !== undefined ? { nextWakeAt: value.nextWakeAt } : {}) });
          // After the registry row, so a new PC's first state finds it.
          if (presenceOf(owner, deviceKey) !== "online") recordPresence(owner, deviceKey, "online");
          await recheckBindings(session.actor, owner, value.deviceId);
          // ownership: this server accepts the PC's Mico folder keys in later registrations.
          // agentChannel: this server carries agent messages on an agent channel (phase 3).
          // agentResume: it keeps resumable agent runs through lost connections and restarts.
          // homes: it keeps each Mico on its home PC and accepts deviceName, platform and move.
          // presence: it records why the PC leaves, and accepts `reason` in release.
          // upcoming: it lists when the routines of the Micos homed on the PC run next.
          // wake: it keeps the PC's next wake for routines, and accepts `nextWakeAt`.
          return c.json({...await poll(value),identity,ownership:1,agentChannel:1,agentResume:1,pairedAntseed:1,nativeScreen:1,homes:1,presence:1,
            ...(!session.deviceKey && !session.credentialId ? { cloudApps: 1 } : {}),
            ...(deps.upcomingRoutines ? { upcoming: 1 } : {}),...(deps.devices ? { wake: 1 } : {}),boot:broker.boot});
        }
        case "bind": {
          const { move, ...value } = parseDesktopBindRequest(input);
          assertDeviceMatch(value.deviceId);
          if (!(await deps.ownsBot(session.actor, value.botId)))
            return c.json({ error: "Unavailable agent" }, 404);
          const here = desktopDeviceKey(value.deviceId);
          // Home PC (specs/desktop-mico-ownership/spec.md): a Mico stays on the PC saved for it.
          // Sending from or opening it on another PC never moves it; only `move` (choosing This
          // PC, the computer settings) does. Without a saved PC this one becomes its home.
          // An unreadable or unsaved home never guesses a PC: the bind is refused for a retry.
          const unavailable = (error: unknown, event: string) => {
            getLogger().warn(event, { error: error instanceof Error ? error.name : "unknown" });
            c.header("retry-after", DRAIN_RETRY_AFTER_SECONDS);
            return c.json({ error: "Could not check this Mico's PC. Try again.", code: "desktop_home_unavailable" }, 503);
          };
          let home: string | undefined;
          try {
            home = await deps.chosenDevice?.get(owner, value.botId);
          } catch (error) {
            return unavailable(error, "desktop.relay.choice_unavailable");
          }
          if (home && home !== here && move !== 1) return c.json({ ok: true, home: "elsewhere" });
          const changed = broker.bind(owner, value);
          if (deps.chosenDevice && (changed || home !== here)) {
            try {
              await deps.chosenDevice.remember(owner, value.botId, here);
              if (home !== here) releaseMovedWork(owner, value.botId);
            } catch (error) {
              // A first choice keeps the volatile binding, as before; a move must not look done.
              if (move === 1) return unavailable(error, "desktop.relay.choice_not_saved");
              getLogger().warn("desktop.relay.choice_not_saved", { error: error instanceof Error ? error.name : "unknown" });
            }
          }
          return c.json({ ok: true, home: "here" });
        }
        case "poll": {
          const value = parseDesktopPoll(input);
          assertDeviceMatch(value.deviceId);
          await recheckBindings(session.actor, owner, value.deviceId);
          // Membership/session was freshly checked above on every heartbeat.
          return c.json({ ...await poll(value), identity, agentChannel: 1, agentResume: 1, boot: broker.boot });
        }
        case "channel": {
          const value = parseDesktopPoll(input);
          assertDeviceMatch(value.deviceId);
          await recheckBindings(session.actor, owner, value.deviceId);
          const closed = new AbortController();
          const channelId = c.req.header("x-mycellios-app-channel");
          const generation = c.req.header("x-mycellios-app-generation");
          const apps = channelId && generation && !session.deviceKey && !session.credentialId
            ? { channelId: parseDesktopPoll({ deviceId: channelId }).deviceId,
                generation: parseDesktopPoll({ deviceId: generation }).deviceId } : undefined;
          const stream = broker.attachChannel(owner, value.deviceId, AbortSignal.any([c.req.raw.signal, closed.signal]), apps);
          // Checked when it opens and every minute while it stays open, instead of twice per message.
          const recheck = setInterval(() => void (async () => {
            const current = await deps.authenticate(c.req.raw);
            if (!current || current.sessionId !== owner.sessionId || current.actor.userId !== owner.userId || current.actor.spaceId !== owner.spaceId || current.deviceKey !== session.deviceKey) {
              broker.revoke(owner, value.deviceId);
              return;
            }
            await recheckBindings(current.actor, owner, value.deviceId);
          })().catch(() => closed.abort()), DESKTOP_CHANNEL_RECHECK_MS);
          recheck.unref?.();
          const stop = () => { clearInterval(recheck); closed.abort(); };
          c.req.raw.signal.addEventListener("abort", stop, { once: true });
          const body = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ flush: stop }));
          // Proxies must pass each line on at once, as for the event streams of threads.subscribe.
          return new Response(body, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
        }
        case "result": {
          const value = parseDesktopResult(input);
          assertDeviceMatch(value.deviceId);
          resultId = value.id;
          await broker.result(owner, value.deviceId, value.id, value.seq, value.data, value.done, c.req.header("x-mycellios-desktop-resume") === "1");
          return c.json({ ok: true });
        }
        case "cloud-app-result": {
          if (session.deviceKey || session.credentialId) return c.json({ error: "Account required" }, 403);
          const result = parseCloudAppResult(input);
          if (!broker.cloudAppResult(owner, result)) return c.json({ error: "Desktop app request expired" }, 409);
          return c.json({ ok: true });
        }
        case "paired-antseed-result": {
          if (!input || typeof input.id !== "string" || !/^[a-f0-9-]{36}$/.test(input.id))
            return c.json({ error: "Invalid AntSeed result" }, 400);
          const { deviceId } = parseDesktopPoll({ deviceId: input.deviceId });
          assertDeviceMatch(deviceId);
          if (!broker.pairedAntseedResult(owner, deviceId, input.id, input.reply))
            return c.json({ error: "AntSeed request expired" }, 409);
          return c.json({ ok: true });
        }
        case "release": {
          const value = parseDesktopRelease(input);
          assertDeviceMatch(value.deviceId);
          const deviceKey = desktopDeviceKey(value.deviceId);
          const wasOnline = deviceOnline(owner, deviceKey);
          // A PC going to sleep keeps its lease: one that wakes within it carries on with its runs,
          // and the lease ends the rest as before. Its state says why it went quiet.
          if (value.reason === "sleep") {
            broker.stopApps(owner, value.deviceId, "disconnected");
            if (wasOnline) recordPresence(owner, deviceKey, "offline", "sleep");
            return c.json({ ok: true });
          }
          // Quitting or restarting ends presence now; consent and preference stay.
          broker.release(owner, value.deviceId);
          // A closed Desktop's wake timer ends with it.
          if (wasOnline && value.reason === "quit") recordDevice(owner, { deviceKey, nextWakeAt: null });
          if (wasOnline && !deviceOnline(owner, deviceKey)) recordPresence(owner, deviceKey, "offline", value.reason);
          return c.json({ ok: true });
        }
        case "upcoming": {
          // specs/pc-away-work/spec.md §7: the PC warns before quitting and wakes for them. Only
          // times leave the server; the session's own Space and its Micos homed on that PC.
          if (!deps.upcomingRoutines) return c.json({ error: "Unavailable" }, 404);
          const { deviceId } = parseDesktopPoll(input);
          assertDeviceMatch(deviceId);
          const lists = await deps.upcomingRoutines(session.actor, desktopDeviceKey(deviceId), new Date());
          const answer: DesktopUpcomingRoutines = { routines: [] };
          let total = 0;
          for (const times of lists) {
            const part = times.slice(0, DESKTOP_UPCOMING_RUN_LIMIT - total);
            if (!part.length) break;
            answer.routines.push({ times: part.map(time => time.toISOString()) });
            total += part.length;
          }
          return c.json(answer);
        }
        case "revoke": {
          const { deviceId } = parseDesktopPoll(input);
          assertDeviceMatch(deviceId);
          const deviceKey = desktopDeviceKey(deviceId);
          const wasOnline = deviceOnline(owner, deviceKey);
          broker.revoke(owner, deviceId);
          if (session.credentialId && deps.deviceCredentials) {
            await deps.deviceCredentials.revokeCredential(session.credentialId);
            const scopes = broker.revokeDevice(owner.userId, deviceKey);
            for (const disconnected of scopes) {
              if (!deviceOnline(disconnected, deviceKey)) recordPresence(disconnected, deviceKey, "offline");
            }
          }
          if (wasOnline && !deviceOnline(owner, deviceKey)) recordPresence(owner, deviceKey, "offline");
          if (!broker.hasAgentDevice(owner)) await deps.desktopExecution?.(session.actor, false);
          return c.json({ ok: true });
        }
        default:
          return c.json({ error: "Unavailable" }, 404);
      }
    } catch (error) {
      // A resumed run holds an earlier frame: the PC sends again from there (nothing runs twice).
      if (error instanceof DesktopResumeConflict)
        return c.json({ error: "Send this run again from an earlier frame.", code: "desktop_resume", expected: error.expected }, 409);
      // The relay waits for this run to be resumed: the PC sends the frame again shortly.
      if (error instanceof DesktopRelayError && error.status === 503) {
        c.header("retry-after", "1");
        return c.json({ error: error.message, code: error.code }, 503);
      }
      const message = error instanceof Error ? error.message : "";
      if (message === "Desktop device credential mismatch") {
        return c.json({ error: "Device credential does not match this device." }, 403);
      }
      const reason = message === "Desktop poll is already pending" ? "poll_already_pending"
        : message === "Desktop device is not connected" ? "device_not_connected"
        : message === "Desktop session changed while waiting" ? "session_changed"
        : message === "Operation unavailable" ? "operation_unavailable"
        : message === "Invalid Desktop result" ? "invalid_result"
        : message === "Slow consumer" ? "slow_consumer"
        : message === "Agent busy on another computer" ? "busy_elsewhere" : "request_rejected";
      if (!c.req.raw.signal.aborted && (action === "account" || action === "poll" || action === "bind" || resultId)) {
        getLogger().warn("desktop.relay.request_rejected", {
          "desktop.action": action, "desktop.operation.id": resultId, "desktop.reason": reason,
        });
      }
      if (reason === "session_changed") return c.json({error:"Sign in again"},403);
      // Another of the person's PCs is running this Mico now: not an account or project problem.
      if (reason === "busy_elsewhere")
        return c.json({ error: "This Mico is working on another computer. Wait for it to finish there, or stop it, then try again.", code: reason }, 409);
      return c.json({ error: "PC connection changed. Reconnect the paired computer." }, 409);
    }
  });
  return Object.assign(() => broker.close(), {
    /** A connected desktop host that advertises agent execution for this scope. */
    hasAgentDevice: (scope: { userId: string; spaceId: string }) => broker.hasAgentDevice(scope),
    pairedAntseedDevices: (scope: { userId: string; spaceId: string }) => broker.pairedAntseedDeviceChoices(scope),
    pairedAntseedRequest: broker.pairedAntseedRequest.bind(broker),
    cloudAppDevices: broker.cloudAppDevices.bind(broker),
    cloudAppRequest: broker.cloudAppRequest.bind(broker),
    /**
     * The Mico's home PC and the owner's PCs (specs/desktop-mico-ownership/spec.md). The caller
     * has checked that the actor owns the Mico.
     */
    homes: {
      list: async (scope: Pick<Actor, "userId" | "spaceId">, botId: string) => {
        const [home, saved] = await Promise.all([
          deps.chosenDevice?.get(scope, botId),
          deps.devices?.list(scope) ?? Promise.resolve([] as DesktopDeviceRecord[]),
        ]);
        const online = new Map(broker.onlineDevices(scope).map(device => [device.deviceKey, device]));
        const devices = new Map<string, DesktopHomeDevice>();
        const platformOf = (value: string | null | undefined) =>
          DESKTOP_PLATFORMS.includes(value as DesktopPlatform) ? value as DesktopPlatform : null;
        for (const record of saved) devices.set(record.deviceKey, {
          deviceKey: record.deviceKey, name: online.get(record.deviceKey)?.name ?? record.name,
          platform: online.get(record.deviceKey)?.platform ?? platformOf(record.platform),
          online: online.has(record.deviceKey), lastSeenAt: record.lastSeenAt.toISOString(),
        });
        for (const device of online.values()) if (!devices.has(device.deviceKey)) devices.set(device.deviceKey, {
          deviceKey: device.deviceKey, name: device.name ?? null, platform: device.platform ?? null, online: true, lastSeenAt: null,
        });
        // A home PC nobody has seen since PCs were recorded (an old id) still shows, unnamed.
        if (home && !devices.has(home)) devices.set(home, { deviceKey: home, name: null, platform: null, online: false, lastSeenAt: null });
        // The home first, so the 32-PC limit never hides it; then online PCs, then the latest seen.
        const order = [...devices.values()].sort((a, b) =>
          Number(b.deviceKey === home) - Number(a.deviceKey === home) ||
          Number(b.online) - Number(a.online) || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
        return { home: home ?? null, bound: broker.boundDevice(scope, botId) ?? null, devices: order.slice(0, 32) };
      },
      /**
       * Makes `deviceKey` the Mico's home: refused for a PC the account never registered, and
       * while the Mico works on another PC. It binds at once when that PC is online.
       */
      move: async (scope: Pick<Actor, "userId" | "spaceId">, botId: string, deviceKey: string) => {
        if (!deps.chosenDevice) throw new DesktopRelayError("desktop_disconnected", "Desktop homes are unavailable");
        const known = broker.onlineDevices(scope).some(device => device.deviceKey === deviceKey) ||
          (await deps.devices?.list(scope) ?? []).some(device => device.deviceKey === deviceKey);
        if (!known) throw new DesktopRelayError("desktop_disconnected", "That PC is not connected to this account.");
        const state = broker.moveBot(scope, botId, deviceKey);
        await deps.chosenDevice.remember(scope, botId, deviceKey);
        releaseMovedWork(scope, botId);
        return { online: state === "bound" };
      },
      /**
       * Micos whose home is offline and whose work waits for it (specs/pc-away-work), whether or
       * not another of the owner's PCs is online; an idle Mico of an away PC needs nobody. A
       * home that is gone for good and one that is only switched off look the same here, and
       * neither moves without the owner. Without the waiting-work read this keeps the earlier
       * rule: every such Mico, only while another PC is online.
       */
      alerts: async (scope: Pick<Actor, "userId" | "spaceId">) => {
        const online = broker.onlineDevices(scope);
        const waitingRead = deps.waitingWork?.waiting;
        if ((!online.length && !waitingRead) || !deps.chosenDevice?.list) return { blocked: [], online: [] };
        const onlineKeys = new Set(online.map(device => device.deviceKey));
        const [homes, saved, waiting] = await Promise.all([
          deps.chosenDevice.list(scope),
          deps.devices?.list(scope) ?? Promise.resolve([] as DesktopDeviceRecord[]),
          waitingRead?.(scope),
        ]);
        const records = new Map(saved.map(record => [record.deviceKey, record]));
        const waits = new Map(waiting?.map(entry => [`${entry.botId}:${entry.deviceKey}`, entry.count] as const));
        const blocked = homes.flatMap(({ botId, deviceKey }) => {
          if (onlineKeys.has(deviceKey)) return [];
          const bound = broker.boundDevice(scope, botId);
          if (bound && onlineKeys.has(bound)) return [];
          const count = waits.get(`${botId}:${deviceKey}`) ?? 0;
          if (waiting && count < 1) return [];
          return [{
            botId, home: deviceKey,
            name: records.get(deviceKey)?.name ?? null,
            lastSeenAt: records.get(deviceKey)?.lastSeenAt.toISOString() ?? null,
            ...(waiting ? { waiting: count } : {}),
          }];
        }).slice(0, 500);
        // Each away PC's learned threshold, read once per PC; a failed read keeps the alerts
        // without it (the web then waits its fixed day).
        const awayRecords = [...new Set(blocked.map(entry => entry.home))]
          .flatMap(key => records.get(key) ? [records.get(key)!] : []);
        const alertAt = awayRecords.length && deps.devices?.alertAt
          ? await deps.devices.alertAt(scope, awayRecords).catch((error: unknown) => {
              getLogger().warn("desktop.alerts.threshold_failed", { "error.type": error instanceof Error ? error.name : "unknown" });
              return undefined;
            })
          : undefined;
        const withThreshold = blocked.map(entry => {
          const at = alertAt?.get(entry.home);
          return at ? { ...entry, alertAfter: at.toISOString() } : entry;
        });
        const platformOf = (value: string | null | undefined) =>
          DESKTOP_PLATFORMS.includes(value as DesktopPlatform) ? value as DesktopPlatform : null;
        return {
          blocked: withThreshold,
          online: online.slice(0, 32).map(device => ({
            deviceKey: device.deviceKey,
            name: device.name ?? records.get(device.deviceKey)?.name ?? null,
            platform: device.platform ?? platformOf(records.get(device.deviceKey)?.platform),
          })),
        };
      },
      /**
       * The Devices panel (specs/pc-away-work §5): every PC of the scope with its state, its
       * Micos and the work waiting for it. Connected here is `online` whatever the row says;
       * a row still `online` for a PC that is not connected left unrecorded (an API restart),
       * so it reads `away` since it was last seen.
       */
      devices: async (scope: Pick<Actor, "userId" | "spaceId">) => {
        const [homes, saved, waiting, revocableKeys] = await Promise.all([
          deps.chosenDevice?.list?.(scope) ?? Promise.resolve([] as { botId: string; deviceKey: string }[]),
          deps.devices?.list(scope) ?? Promise.resolve([] as DesktopDeviceRecord[]),
          deps.waitingWork?.waiting?.(scope) ?? Promise.resolve([] as { botId: string; deviceKey: string; count: number }[]),
          deps.deviceCredentials?.activeKeys(scope.userId) ?? Promise.resolve(new Set<string>()),
        ]);
        const online = new Map(broker.onlineDevices(scope).map(device => [device.deviceKey, device]));
        const records = new Map(saved.map(record => [record.deviceKey, record]));
        const keys = new Set([...online.keys(), ...records.keys(), ...homes.map(home => home.deviceKey)]);
        const waits = new Map<string, number>();
        for (const entry of waiting) waits.set(`${entry.botId}:${entry.deviceKey}`, entry.count);
        const platformOf = (value: string | null | undefined) =>
          DESKTOP_PLATFORMS.includes(value as DesktopPlatform) ? value as DesktopPlatform : null;
        const reasonOf = (value: string | null | undefined): "quit" | "update" | "sleep" | null =>
          value === "quit" || value === "update" || value === "sleep" ? value : null;
        const devices = [...keys].map((deviceKey) => {
          const live = online.get(deviceKey);
          const record = records.get(deviceKey);
          const lastSeenAt = record?.lastSeenAt.toISOString() ?? null;
          const stateAt = record?.stateAt?.toISOString() ?? null;
          const presence = live
            ? { state: "online" as const, reason: null, since: record?.state === "online" ? stateAt : null }
            : record?.state === "offline"
              ? { state: "offline" as const, reason: reasonOf(record.stateReason), since: stateAt }
              : record?.state === "away"
                ? { state: "away" as const, reason: null, since: stateAt }
                : { state: "away" as const, reason: null, since: lastSeenAt };
          return {
            deviceKey,
            name: live?.name ?? record?.name ?? null,
            platform: live?.platform ?? platformOf(record?.platform),
            ...presence,
            lastSeenAt,
            // Only a wake still ahead; a past one already happened or was missed.
            nextWakeAt: record?.nextWakeAt && record.nextWakeAt.getTime() > Date.now() ? record.nextWakeAt.toISOString() : null,
            micos: homes.filter(home => home.deviceKey === deviceKey)
              .map(home => ({ botId: home.botId, waiting: waits.get(`${home.botId}:${deviceKey}`) ?? 0 })),
            waiting: waiting.reduce((sum, entry) => sum + (entry.deviceKey === deviceKey ? entry.count : 0), 0),
            ...(revocableKeys.has(deviceKey) ? { revocable: true } : {}),
          };
        });
        // Online first, then the most recently seen; PCs nobody has seen go last.
        devices.sort((a, b) => Number(b.state === "online") - Number(a.state === "online") ||
          (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
        return { devices: devices.slice(0, 32) };
      },
      /**
       * Revokes a headless server's device credential and immediately ends every live relay
       * session for `(scope.userId, deviceKey)` across all owned Spaces.
       */
      revokeDevice: async (scope: Pick<Actor, "userId" | "spaceId">, deviceKey: string) => {
        const revokedCred = (await deps.deviceCredentials?.revokeDevice(scope.userId, deviceKey)) ?? false;
        const disconnected = broker.revokeDevice(scope.userId, deviceKey);
        for (const affected of disconnected) {
          if (!deviceOnline(affected, deviceKey)) recordPresence(affected, deviceKey, "offline");
          if (!broker.hasAgentDevice(affected)) await deps.desktopExecution?.(affected, false);
        }
        return { ok: true as const, revoked: revokedCred || disconnected.length > 0 };
      },
    },
  });
}
