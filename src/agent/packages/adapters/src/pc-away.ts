import type { AdapterContext, JobPublisher, SandboxProvider } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import { PC_AWAY_WAIT_MS } from "@mycellios/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@mycellios/db";
import {
  admitParkedWorkRun,
  appendEventInTransaction,
  clearEndedRunState,
  createThreadMessageInTransaction,
  runAsSystem,
  withTransactionRetry,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { DesktopUnreachableError } from "./computer-errors.js";
import type { DesktopPresence } from "./desktop-relay.js";
import { expireWaitingForPcRuns, skipWaitingForPcRun } from "./stuck-work.js";

/**
 * Unattended work of a This PC Mico waits for its home PC (specs/pc-away-work, phase 1). A fresh
 * run whose PC is away goes back to the queue before its first attempt, parked until the PC
 * returns or the wait ends, instead of failing or moving to a server workspace.
 */

/** Unattended turns: routines, webhooks, Mico-to-Mico messages, task reports and work returns. */
const WAITING_TRIGGERS: ReadonlySet<string> = new Set([
  "routine",
  "webhook",
  "bot_message",
  "delegated_task",
  "task_return",
  "agent_task",
  "task_report",
]);

/**
 * The person's own turns in a chat: a message, a reaction or a queued message (phase 5). A Pi
 * Mico answers them from the server while its PC is away and pauses at its first computer call.
 */
export const PERSON_PC_TURN_TRIGGERS = ["user", "reaction", "follow_up"] as const;
const PERSON_TRIGGERS: ReadonlySet<string> = new Set(PERSON_PC_TURN_TRIGGERS);

/** Whether this trigger is one of the person's own turns in a chat (specs/pc-away-work phase 5). */
export function isPersonPcTurn(trigger: string | null | undefined): boolean {
  return PERSON_TRIGGERS.has(trigger ?? "");
}

/** A Mico without a saved home PC waits for any of its owner's PCs in the Space. */
export const ANY_PC = "*";

/** The reconciler looks at the PCs that work waits for this often. */
export const PC_WAIT_CHECK_MS = 5 * 60_000;

/** A returning PC gets this long to settle before the work that waited for it starts. */
export const PC_RETURN_SETTLE_MS = 90_000;

/** A server turn that paused for a PC that is back after all starts again this long later. */
const PAUSED_RESTART_MS = 5_000;

/** A run whose wait ran out while its PC is still away comes back this long later, for its expiry. */
const EXPIRED_RECHECK_MS = 10 * 60_000;

/** Waiting runs released at once per PC; the rest follow on the next check. */
const RELEASE_LIMIT = 200;

/** Waiting PCs the reconciler checks per pass, and how many at once. */
const CHECK_LIMIT = 200;
const CHECK_CONCURRENCY = 8;

type PcRun = {
  id: string;
  spaceId: string;
  userId: string;
  botId: string;
  threadId: string;
  trigger: string;
  clientNonce: string | null;
  startedAt: Date | null;
  checkpoint: string | null;
  cloudComputerId: string | null;
  waitingForDevice: string | null;
  waitingSince: Date | null;
  /** A Pi turn that started on the server while its PC was away (phase 2). */
  serverLoop?: boolean | null;
  /** The person chose to answer this turn with the backup model while the PC is away (phase 5). */
  pcAwayBackup?: boolean | null;
};

type PcAwayInput = {
  run: PcRun;
  routine: { isolatedBrowser: boolean; whenPcAway?: string | null } | null;
  computer: { kind: string; scope: string } | null;
  /** The engine this turn would run with. */
  agentEngine: string;
  /** The run continues an earlier attempt (a takeover or a saved checkpoint). */
  resuming: boolean;
  /**
   * The turn can start without its PC: a Pi Mico whose model the server serves (not a model on
   * the PC). It then starts on the server and pauses at its first computer call (phase 2).
   */
  serverStart?: boolean;
  /**
   * Whether the server can answer this native turn with its backup model (the Mico's saved model,
   * else the account's main model, never a model on the PC). Asked only when the backup applies.
   */
  backupServed?: () => Promise<boolean>;
};

/**
 * Whether this run waits for its PC while the PC is away: a fresh unattended turn or a person's
 * own turn (phase 5) of a This PC Mico. A Pi turn whose model the server serves starts on the
 * server instead. Test and Run, resumed turns and separate-browser routines (which run in their
 * own server workspace) never wait.
 */
export function waitsForPc(input: PcAwayInput): boolean {
  const { run } = input;
  if (input.resuming || run.startedAt || run.checkpoint || run.cloudComputerId) return false;
  if (input.computer?.kind !== "desktop" || input.computer.scope !== "dedicated") return false;
  if (!WAITING_TRIGGERS.has(run.trigger) && !isPersonPcTurn(run.trigger)) return false;
  if (run.clientNonce?.startsWith("routine-test:")) return false;
  return !(run.trigger === "routine" && input.routine?.isolatedBrowser);
}

/** A Pi turn whose model the server serves can start without its PC (phase 2). */
function serverStarts(input: Pick<PcAwayInput, "serverStart" | "agentEngine">): boolean {
  return Boolean(input.serverStart) && input.agentEngine === "pi";
}

/**
 * A server turn that paused at a computer call while its PC was away, then was released: it goes
 * on only with its PC, from the saved call.
 */
export function pausedForPc(run: Pick<PcRun, "serverLoop" | "startedAt" | "waitingForDevice">): boolean {
  return Boolean(run.serverLoop && run.startedAt && run.waitingForDevice);
}

/**
 * run: the turn goes on (presence says what the PC answered, when it was asked). parked: it went
 * back to the queue to wait for its PC. skipped: the PC is away and the routine skips such times,
 * so the run ended without starting. server: the PC (`device`) is away and this turn starts on
 * the server, recorded on the run: a Pi turn, or (`backup`) a native turn whose routine or person
 * chose the backup model, which then runs as a Pi turn. requeued: a delegated task's first turn
 * waited for its PC, and another task now holds a conflicting reservation, so the turn ended
 * unstarted and the task went back to the delegation queue (admitParkedWorkRun). lost: the run's
 * lease moved on meanwhile.
 */
export type PcAwayDecision =
  | { action: "run"; presence?: DesktopPresence }
  | { action: "parked" }
  | { action: "skipped" }
  | { action: "server"; device: string; backup?: true }
  | { action: "requeued" }
  | { action: "lost" };

/**
 * The routine's choice for its own runs (scheduled or signed events), or the person's choice for
 * one of their own turns ("Answer with the backup this time", phase 5). Other turns that happen to
 * name a routine, and Test or Run, keep the default wait.
 */
function whenPcAway(input: PcAwayInput): string | null | undefined {
  if (isPersonPcTurn(input.run.trigger)) return input.run.pcAwayBackup ? "backup" : undefined;
  return input.run.trigger === "routine" || input.run.trigger === "webhook"
    ? input.routine?.whenPcAway
    : undefined;
}

/**
 * Called by the executor right after it claims a run, before any attempt, workspace or engine.
 * Throws DesktopUnreachableError when the relay gives no answer: that is never an away PC.
 */
export async function checkPcAway(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider; jobs: JobPublisher; events?: ThreadEvents },
  input: PcAwayInput & { lease: { workerId: string; fence: number }; now?: Date },
): Promise<PcAwayDecision> {
  const { run, lease } = input;
  const owned = { id: run.id, status: "running", leaseOwner: lease.workerId, leaseFence: lease.fence };
  // A delegated task's first turn held no work reservation while it waited for its PC. It takes
  // them again, under the work lock, before it leaves the wait (specs/mico-progress).
  const parkedWork = run.trigger === "delegated_task" && Boolean(run.waitingForDevice) && !run.startedAt;
  const admitWork = async (data?: { serverLoop: true }): Promise<PcAwayDecision | undefined> => {
    const admission = await admitParkedWorkRun(deps.prisma, run, lease, data);
    if (admission === "admitted") return undefined;
    if (admission === "requeued") getLogger().info("run.pc_return_work_busy", { "run.id": run.id });
    return { action: admission };
  };
  /** Leaves the wait; returns a decision only when the run must not go on. */
  const stopWaiting = async (): Promise<PcAwayDecision | undefined> => {
    if (parkedWork) return await admitWork();
    if (run.waitingForDevice)
      await deps.prisma.run.updateMany({ where: owned, data: { waitingForDevice: null } });
    return undefined;
  };
  // Released after a pause at its first computer call: it continues only with its PC.
  const paused = !input.resuming && pausedForPc(run);
  if ((!waitsForPc(input) && !paused) || !deps.sandbox.hostPresence) {
    return (await stopWaiting()) ?? { action: "run" };
  }
  const scope = { spaceId: run.spaceId, userId: run.userId };
  const home = (await deps.prisma.desktopBotDevice.findUnique({
    where: { spaceId_userId_botId: { ...scope, botId: run.botId } },
    select: { deviceKey: true },
  }))?.deviceKey ?? ANY_PC;
  const signal = AbortSignal.timeout(5_000);
  const context: AdapterContext = {
    operationId: run.id, traceId: run.id, runId: run.id, ...scope, botId: run.botId, signal,
  };
  const presence = await deps.sandbox.hostPresence(context).catch((error: unknown) => {
    // Running out of time is no answer: the PC may be online.
    throw signal.aborted && !(error instanceof DesktopUnreachableError)
      ? new DesktopUnreachableError({ cause: error })
      : error;
  });
  if (presence === "connected") {
    const held = await stopWaiting();
    // The PC is here, so whatever else waits for it can start too, even if its return was missed.
    await releasePcWaitingRuns(deps, { ...scope, devices: [home, ANY_PC], exceptRunId: run.id })
      .catch((error: unknown) => getLogger().warn("run.pc_release_failed", { error: errorName(error) }));
    return held ?? { action: "run", presence };
  }
  // Several online PCs, none of them this Mico's: the owner's choice, not an away PC. The
  // person's turn keeps asking them to choose its PC (unattended work waits, as before).
  if (presence === "unresolved" && home === ANY_PC && isPersonPcTurn(run.trigger) && !paused) {
    return (await stopWaiting()) ?? { action: "run", presence };
  }
  const now = input.now ?? new Date();
  if (paused) {
    // Still away (a move, or a release that came too early): it waits again, the same wait.
    return (await parkPcAwayRun(deps.prisma, run, lease, home, now, { started: true }))
      ? { action: "parked" } : { action: "lost" };
  }
  const choice = whenPcAway(input);
  // The backup answers on the server as a Pi turn and pauses at its first computer call like
  // one; a backup the server cannot serve waits for the PC below.
  if (choice === "backup" && input.agentEngine !== "pi" &&
    await (input.backupServed?.() ?? Promise.resolve(false)).catch(() => false)) {
    if (!(await startBackupOnServer(deps, run, owned, home, input.agentEngine))) return { action: "lost" };
    getLogger().info("run.pc_away_backup_start", { "run.id": run.id, trigger: run.trigger, "pc.any": home === ANY_PC });
    return { action: "server", device: home, backup: true };
  }
  if (choice === "skip") {
    await skipPcAwayRun(deps, run, lease, home, now);
    return { action: "skipped" };
  }
  if (serverStarts(input)) {
    // Recorded before the turn starts, so every later attempt keeps the loop on the server.
    if (parkedWork) {
      const held = await admitWork({ serverLoop: true });
      if (held) return held;
    } else {
      const started = await deps.prisma.run.updateMany({
        where: owned,
        data: { waitingForDevice: null, serverLoop: true },
      });
      if (started.count !== 1) return { action: "lost" };
    }
    getLogger().info("run.pc_away_server_start", { "run.id": run.id, trigger: run.trigger, "pc.any": home === ANY_PC });
    return { action: "server", device: home };
  }
  if (await parkPcAwayRun(deps.prisma, run, lease, home, now))
    await announcePcWait(deps, run, home, run.waitingSince ?? now);
  return { action: "parked" };
}

const ENGINE_NAMES: Record<string, string> = {
  claude: "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", cursor: "Cursor",
  kimi: "Kimi Code", acp: "the PC's agent",
};

/** Shown in the chat when a native turn answers with its backup model while its PC is away. */
export function pcAwayBackupNotice(engine: string, pcName: string | undefined): string {
  const pc = pcName ?? "This PC";
  return `${pc} is away, so this turn answers with this Mico's saved model instead of ` +
    `${ENGINE_NAMES[engine] ?? "the PC's agent"}. It waits for ${pc} at its first step that needs it.`;
}

/**
 * Records, under the claim's fence, that a native turn answers with its backup model on the server
 * (serverLoop plus pcAwayBackup, so every later attempt and the resume after a pause stay a Pi
 * turn), and says so in the chat once.
 */
async function startBackupOnServer(
  deps: { prisma: PrismaClient },
  run: PcRun,
  owned: Prisma.RunWhereInput,
  home: string,
  engine: string,
): Promise<boolean> {
  const pcName = await pcDisplayName(deps.prisma, { spaceId: run.spaceId, userId: run.userId }, home)
    .catch(() => undefined);
  return await withTransactionRetry(() => deps.prisma.$transaction(async (tx) => {
    const started = await tx.run.updateMany({
      where: owned,
      data: { waitingForDevice: null, serverLoop: true, pcAwayBackup: true },
    });
    if (started.count !== 1) return false;
    const blocks = [{ kind: "meta" as const, text: pcAwayBackupNotice(engine, pcName) }];
    const message = await createThreadMessageInTransaction(tx, {
      threadId: run.threadId, botId: run.botId, role: "system", blocks,
      clientNonce: `pc-away-backup:${run.id}`, markUnread: false,
    });
    await appendEventInTransaction(tx, {
      spaceId: run.spaceId, threadId: run.threadId, botId: run.botId, type: "thread.message.created",
      payload: { messageId: message.id, role: "system", blocks },
    });
    return true;
  }));
}

/**
 * Tells an open chat that the person's own turn waits for its PC (phase 5), so it shows
 * "Waiting for MAC" instead of a queued turn. Unattended work never says so in the chat.
 */
export async function announcePcWait(
  deps: { prisma: PrismaClient; events?: ThreadEvents },
  run: Pick<PcRun, "id" | "spaceId" | "userId" | "botId" | "threadId" | "trigger">,
  device: string,
  since: Date,
): Promise<void> {
  if (!deps.events || !isPersonPcTurn(run.trigger)) return;
  const pcName = await pcDisplayName(deps.prisma, { spaceId: run.spaceId, userId: run.userId }, device)
    .catch(() => undefined);
  await deps.events.append({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    type: "run.checkpointed",
    runId: run.id,
    payload: { reason: "pc_away", pcName: pcName ?? null, waitingSince: since.toISOString() },
  }).catch((error: unknown) => getLogger().warn("run.pc_away_event_failed", { "run.id": run.id, error: errorName(error) }));
}

/**
 * Ends a run whose routine skips times while its PC is away. It goes back to the queue first, so
 * the cancellation takes the same fenced path as an expired wait and wakes what queued behind it.
 */
async function skipPcAwayRun(
  deps: { prisma: PrismaClient; jobs: JobPublisher; events?: ThreadEvents },
  run: PcRun,
  lease: { workerId: string; fence: number },
  home: string,
  now: Date,
) {
  if (!(await parkPcAwayRun(deps.prisma, run, lease, home, now, { log: false }))) return;
  const parked = await deps.prisma.run.findUnique({
    where: { id: run.id },
    select: { status: true, updatedAt: true, waitingForDevice: true },
  });
  // Released and claimed again since: that claim decides.
  if (parked?.status !== "queued" || !parked.waitingForDevice) return;
  if (await skipWaitingForPcRun({ ...deps, now }, { id: run.id, threadId: run.threadId, updatedAt: parked.updatedAt }))
    getLogger().info("run.pc_away_skipped", { "run.id": run.id, trigger: run.trigger });
}

/**
 * Puts a claimed run back in the queue to wait for its PC. It stays untouched (no attempt, no
 * error), so routine coalescing can still fold later scheduled times into it, and its wakeAt
 * holds the end of the wait, which older workers also respect. `started` parks a server turn
 * that paused at a computer call (its saved turn continues from that call); without it only a
 * run that never started is parked.
 */
export async function parkPcAwayRun(
  prisma: PrismaClient,
  run: Pick<PcRun, "id" | "trigger" | "waitingForDevice" | "waitingSince">,
  lease: { workerId: string; fence: number },
  device: string,
  now: Date,
  options: { log?: boolean; started?: boolean } = {},
): Promise<boolean> {
  const since = run.waitingSince ?? now;
  const wakeAt = new Date(Math.max(since.getTime() + PC_AWAY_WAIT_MS, now.getTime() + EXPIRED_RECHECK_MS));
  const parked = await prisma.run.updateMany({
    where: {
      id: run.id, status: "running", leaseOwner: lease.workerId, leaseFence: lease.fence,
      ...(options.started ? {} : { startedAt: null }),
    },
    data: {
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      error: null,
      waitingForDevice: device,
      waitingSince: since,
      wakeAt,
    },
  });
  if (parked.count === 1 && !run.waitingForDevice && options.log !== false)
    getLogger().info("run.pc_away_wait", {
      "run.id": run.id, trigger: run.trigger, "pc.any": device === ANY_PC, "run.paused": Boolean(options.started),
    });
  return parked.count === 1;
}

/**
 * Parks a server turn at its first computer call while its PC is away (phase 2), after its turn
 * was saved with that call still to run: a new wait, with its own week. When the PC answers
 * meanwhile, it starts again at once (the turn sets up again with the PC there).
 */
export async function pauseForAwayPc(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider; jobs: JobPublisher },
  run: Pick<PcRun, "id" | "spaceId" | "userId" | "botId" | "trigger">,
  lease: { workerId: string; fence: number },
  device: string,
  now = new Date(),
): Promise<boolean> {
  const parked = await parkPcAwayRun(
    deps.prisma, { ...run, waitingForDevice: null, waitingSince: null }, lease, device, now, { started: true },
  );
  if (!parked || !deps.sandbox.hostPresence) return parked;
  const scope = { spaceId: run.spaceId, userId: run.userId };
  const presence = await deps.sandbox.hostPresence({
    operationId: run.id, traceId: run.id, runId: run.id, ...scope, botId: run.botId,
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);
  // A few seconds let this attempt let go of its computer before the next one claims the run.
  if (presence === "connected")
    await releasePcWaitingRuns(deps, {
      ...scope, devices: [device, ANY_PC], availableAt: new Date(now.getTime() + PAUSED_RESTART_MS),
    }).catch((error: unknown) => getLogger().warn("run.pc_release_failed", { error: errorName(error) }));
  return parked;
}

/** A PC seen connected this recently is not asked again before the next computer call. */
export const PC_PRESENCE_REUSE_MS = 30_000;

/**
 * Before each computer call of a server-loop turn that its PC was present for (phase 2): asks
 * whether the home PC is still here, so a PC that left again pauses the turn before any effect
 * instead of failing the call. Returns the home key (or `*`) when it is away now. A relay that
 * gives no answer is no away PC: the call goes on and fails as before. A connected answer is
 * reused for PC_PRESENCE_REUSE_MS.
 */
export function createPcPresenceCheck(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider },
  run: Pick<PcRun, "id" | "spaceId" | "userId" | "botId">,
  now: () => number = Date.now,
) {
  let seenAt: number | undefined;
  let home: Promise<string> | undefined;
  return async (): Promise<string | undefined> => {
    if (!deps.sandbox.hostPresence) return undefined;
    if (seenAt !== undefined && now() - seenAt < PC_PRESENCE_REUSE_MS) return undefined;
    const scope = { spaceId: run.spaceId, userId: run.userId };
    home ??= deps.prisma.desktopBotDevice.findUnique({
      where: { spaceId_userId_botId: { ...scope, botId: run.botId } },
      select: { deviceKey: true },
    }).then(row => row?.deviceKey ?? ANY_PC);
    const presence = await deps.sandbox.hostPresence({
      operationId: run.id, traceId: run.id, runId: run.id, ...scope, botId: run.botId,
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
    if (presence === undefined) return undefined;
    if (presence === "connected") { seenAt = now(); return undefined; }
    seenAt = undefined;
    return await home.catch(() => ANY_PC);
  };
}

/** The PC's name for a Mico's notes, or undefined for "any PC" and a PC without a name. */
export async function pcDisplayName(
  prisma: PrismaClient,
  scope: { spaceId: string; userId: string },
  device: string,
): Promise<string | undefined> {
  if (device === ANY_PC) return undefined;
  const row = await prisma.desktopDevice.findUnique({
    where: { spaceId_userId_deviceKey: { ...scope, deviceKey: device } },
    select: { name: true },
  }).catch(() => null);
  // A device names itself: keep it short and on one line inside the instructions.
  const name = row?.name?.replace(/[\u0000-\u001f\u007f"`<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
  return name || undefined;
}

/** For a turn that starts on the server while its PC is away (phase 2). */
export function pcAwayStartInstruction(pcName: string | undefined): string {
  const pc = pcName ? `This Mico's PC, ${pcName},` : "This Mico's PC";
  const back = pcName ? `${pcName} is back` : "the PC is back";
  return `${pc} is away, so this turn runs on the server without it. Do first what does not need the PC, such as connected apps, the web, messages and memory. The first step that needs the PC (its files, shell, browser, screen or apps) pauses this turn until ${back}; the turn then continues from that step. Do not claim you used the PC before then.`;
}

/**
 * For a server turn that continues after it paused at a step that needed its PC (phase 2), so the
 * Mico accounts for the wait. Scheduled times folded into the run meanwhile are counted too.
 */
export function pcStepWaitInstruction(
  waitingSince: Date | null | undefined,
  now: Date,
  pcName: string | undefined,
  missed?: { missedRuns?: number | null; missedReason?: string | null },
): string | undefined {
  if (!waitingSince) return undefined;
  const pc = pcName ?? "this Mico's PC";
  const minutes = Math.max(0, Math.round((now.getTime() - waitingSince.getTime()) / 60_000));
  const waited = minutes < 120
    ? `${minutes} ${minutes === 1 ? "minute" : "minutes"}`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} hours`
      : `${Math.round(minutes / (24 * 60))} days`;
  const count = missed?.missedReason === "pc_away" ? missed.missedRuns ?? 0 : 0;
  return [
    `This turn paused at a step that needed ${pc}, which was away. The step waited ${waited} and runs now that ${pc} is back.`,
    "Take the delay into account and skip steps that no longer make sense.",
    count > 0
      ? `${count} more scheduled ${count === 1 ? "run" : "runs"} did not happen while it waited; this run covers them. Open your answer by saying what was missed while the PC was away and what the owner could change, such as keeping the PC on.`
      : "Mention the delay when it matters to the user.",
  ].join(" ");
}

/**
 * Starts the runs that wait for these PCs (or for one Mico), now or at `availableAt`. Their
 * wakeAt moves to that time, since a claim never takes a run before its wakeAt, and each one asks
 * for its PC again when it is claimed and waits again if the PC left meanwhile. Runs already
 * released for that time are left alone.
 */
export async function releasePcWaitingRuns(
  deps: { prisma: PrismaClient; jobs: JobPublisher },
  where: {
    spaceId: string;
    userId: string;
    devices?: readonly string[];
    botId?: string;
    exceptRunId?: string;
    availableAt?: Date;
  },
): Promise<number> {
  const at = where.availableAt ?? new Date();
  const waiting: Prisma.RunWhereInput = {
    spaceId: where.spaceId,
    userId: where.userId,
    status: "queued",
    waitingForDevice: where.devices ? { in: [...where.devices] } : { not: null },
    wakeAt: { gt: at },
  };
  const runs = await deps.prisma.run.findMany({
    where: {
      ...waiting,
      ...(where.botId ? { botId: where.botId } : {}),
      ...(where.exceptRunId ? { id: { not: where.exceptRunId } } : {}),
    },
    orderBy: [{ waitingSince: "asc" }, { id: "asc" }],
    take: RELEASE_LIMIT,
    select: { id: true },
  });
  if (!runs.length) return 0;
  // The same conditions leave alone a run claimed since the read. The expiry counts from
  // waitingSince, so moving wakeAt never shortens the wait.
  await deps.prisma.run.updateMany({
    where: { ...waiting, id: { in: runs.map((run) => run.id) } },
    data: { wakeAt: at },
  });
  for (const run of runs)
    await deps.jobs.enqueue({ ...runContinueJob(run.id), ...(where.availableAt ? { availableAt: where.availableAt } : {}) });
  return runs.length;
}

/**
 * Cancels a routine's runs that wait for their PC or for a usage limit to reset, when the person
 * pauses or deletes it, so an old turn does not start once the PC returns or the limit resets.
 * Call inside the transaction that pauses or deletes the routine (before the delete, which clears
 * runs.routineId); notify the returned events after.
 */
export async function cancelPcWaitingRoutineRuns(
  tx: Prisma.TransactionClient,
  routine: { id: string; spaceId: string },
  reason: "routine_paused" | "routine_removed",
): Promise<Array<{ threadId: string; seq: number }>> {
  // Runs that wait for a usage limit to reset (whenLimitReached wait, routine-limit.ts) end too.
  const waitingWork: Prisma.RunWhereInput = {
    OR: [{ waitingForDevice: { not: null } }, { limitResetAt: { not: null }, wakeAt: { not: null } }],
  };
  const waiting = await tx.run.findMany({
    where: { routineId: routine.id, spaceId: routine.spaceId, status: "queued", ...waitingWork },
    select: { id: true, taskId: true, threadId: true, botId: true, leaseFence: true, waitingForDevice: true },
    orderBy: { id: "asc" },
    take: 500,
  });
  const events: Array<{ threadId: string; seq: number }> = [];
  for (const run of waiting) {
    // The fence leaves alone a run released and claimed since the read: it is no longer waiting.
    const cancelled = await tx.run.updateMany({
      where: { id: run.id, status: "queued", ...waitingWork, leaseFence: run.leaseFence },
      data: {
        status: "cancelled",
        completedAt: new Date(),
        wakeAt: null,
        waitingForDevice: null,
        leaseFence: { increment: 1 },
      },
    });
    if (cancelled.count !== 1) continue;
    // A server turn that paused at a computer call kept its saved turn for the PC's return.
    await clearEndedRunState(tx, [run.id]);
    await tx.task.updateMany({
      where: { id: run.taskId, status: "queued", runs: { every: { status: "cancelled" } } },
      data: { status: "cancelled" },
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: routine.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      type: "run.cancelled",
      runId: run.id,
      payload: { reason: `${run.waitingForDevice ? "pc_away" : "usage_limit"}_${reason}` },
    });
    events.push({ threadId: run.threadId, seq: event.seq });
  }
  return events;
}

/**
 * The job reconciler's step, at most every PC_WAIT_CHECK_MS: work that waited the full week is
 * skipped, and work whose PC is back but whose return was missed (an API restart in between, a
 * lost release) starts. One presence probe per waiting PC, asked for its oldest run's Mico.
 * `notices` then runs with what is left waiting (the worker's pc_away push, pc-away-notices.ts).
 */
export function createPcWaitReconciler(deps: {
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox?: SandboxProvider;
  events?: ThreadEvents;
  notices?: (now: Date) => Promise<unknown>;
  now?: () => number;
}) {
  const clock = deps.now ?? Date.now;
  let lastAt: number | undefined;
  return async () => {
    const now = clock();
    if (lastAt !== undefined && now - lastAt < PC_WAIT_CHECK_MS) return;
    lastAt = now;
    await runAsSystem("expire and release work waiting for an away PC", async () => {
      await expireWaitingForPcRuns({ ...deps, now: new Date(now), batchSize: 100 });
      await releaseReturnedPcs(deps);
      await deps.notices?.(new Date(now)).catch((error: unknown) =>
        getLogger().warn("pc_away.notice_sweep_failed", { error: errorName(error) }));
    });
  };
}

async function releaseReturnedPcs(deps: { prisma: PrismaClient; jobs: JobPublisher; sandbox?: SandboxProvider }) {
  // Without a presence probe nothing is known about the PCs: the API's return release and the
  // week's expiry still cover the work.
  const hostPresence = deps.sandbox?.hostPresence?.bind(deps.sandbox);
  if (!hostPresence) return;
  const waiting = await deps.prisma.$queryRaw<
    Array<{ id: string; spaceId: string; userId: string; botId: string; waitingForDevice: string }>
  >`
    SELECT DISTINCT ON ("spaceId", "userId", "waitingForDevice") id, "spaceId", "userId", "botId", "waitingForDevice"
    FROM runs
    WHERE status = 'queued' AND "waitingForDevice" IS NOT NULL
    ORDER BY "spaceId", "userId", "waitingForDevice", "waitingSince" ASC NULLS LAST, id
    LIMIT ${CHECK_LIMIT}`;
  for (let index = 0; index < waiting.length; index += CHECK_CONCURRENCY) {
    await Promise.all(waiting.slice(index, index + CHECK_CONCURRENCY).map(async (pc) => {
      const scope = { spaceId: pc.spaceId, userId: pc.userId };
      try {
        const presence = await hostPresence({
          operationId: pc.id, traceId: pc.id, runId: pc.id, ...scope, botId: pc.botId,
          signal: AbortSignal.timeout(5_000),
        });
        if (presence === "connected")
          await releasePcWaitingRuns(deps, { ...scope, devices: [pc.waitingForDevice] });
      } catch (error) {
        getLogger().warn("run.pc_wait_check_failed", { error: errorName(error) });
      }
    }));
  }
}

/** A note for a turn that waited for its PC, so the Mico accounts for the delay. */
export function pcWaitInstruction(waitingSince: Date | null | undefined, now: Date): string | undefined {
  if (!waitingSince) return undefined;
  const minutes = Math.round((now.getTime() - waitingSince.getTime()) / 60_000);
  if (minutes < 15) return undefined;
  const waited = minutes < 120
    ? `${minutes} minutes`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} hours`
      : `${Math.round(minutes / (24 * 60))} days`;
  return `This turn waited ${waited} for this Mico's PC, which was away, before it could start. Take the delay into account, skip steps that no longer make sense, and mention it when it matters to the user.`;
}

function errorName(error: unknown) {
  return error instanceof Error ? error.name : "unknown";
}
