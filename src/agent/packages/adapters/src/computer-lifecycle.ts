import { ComputerBusyError } from "./computer-errors.js";
import { mkdir } from "node:fs/promises";
import type {
  AdapterContext,
  AgentHomeStore,
  ComputerRef,
  JobPublisher,
  SandboxProvider,
} from "@mycellios/adapter-kit";
import { computerControlExpireJobKey } from "@mycellios/adapter-kit";
import type { ComputerUpdate } from "@mycellios/contracts";
import { ACTIVE_RUN_STATUSES, parseScreenLeaseId, screenLeaseId } from "@mycellios/core";
import {
  expireComputerExecutionLeases,
  type PrismaClient,
  parseComputerMode,
  recordComputerRunEnd,
  recordComputerRunStart,
  type ThreadEvents,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { BoatBudgetHold } from "./boat-budget.js";
import {
  clearInactiveUserComputerControl,
  expireComputerControl,
  hasActiveComputerControl,
  isIdleOwnComputerTakeover,
  revokeScreenControl,
} from "./computer-control.js";
import { toComputerRef } from "./computer-support.js";
import { ComputerStartup } from "./computer-startup.js";
import { withAbort } from "./web-ssrf.js";
import { freeSpaceComputerSlot, isSpaceComputerLimitError } from "./computer-idle.js";
import {
  checkpointComputerWorkspace,
  deletedTeamBotFolders,
  ensureComputerWorkspaceLayout,
  removeDeletedBotWorkspaces,
  restoreComputerWorkspace,
} from "./computer-workspace.js";
import { resolveAgentHomePath } from "./home.js";
import { ObjectAgentHomeStore } from "./home-object-store.js";
import { isSandboxGoneError } from "./sandbox-errors.js";

type ComputerUpdateProgress = (
  stage: Exclude<ComputerUpdate["stage"], "preparing">,
) => Promise<void>;

const EXECUTION_LEASE_MS = 5 * 60_000;
const BOOT_WAIT_ATTEMPTS = 40;
const BOOT_WAIT_MS = 250;
/**
 * A booting claim newer than an execution-lease TTL is treated as live, not abandoned.
 * Dedicated / lease-less boots never write an execution-lease row, so this stamp age is the
 * lower bound before reclaim/Reset may treat a lease-less claim as abandoned. Align with
 * EXECUTION_LEASE_MS (a crashed team worker's lease would expire then). Slow dedicated boots
 * past this window stay protected while their run worker lease still heartbeats.
 */
const BOOT_CLAIM_STALE_MS = EXECUTION_LEASE_MS;

/**
 * Booting and suspending claims newer than an execution-lease TTL are live.
 * Older ones are abandoned: the worker died mid-transition, and Reset or a later
 * provision may reclaim them. Missing stamps fail closed (treated as live).
 */
function isAbandonedLifecycleClaim(updatedAt: Date | null | undefined, now = Date.now()): boolean {
  return updatedAt instanceof Date && now - updatedAt.getTime() >= BOOT_CLAIM_STALE_MS;
}

function isLiveSuspending(
  computer: { state: string; updatedAt?: Date | null },
  now = Date.now(),
): boolean {
  return computer.state === "suspending" && !isAbandonedLifecycleClaim(computer.updatedAt, now);
}

/**
 * "Nobody but us holds this computer."
 *
 * Whoever moves a computer to "booting" holds its execution lease for the whole provision,
 * renewed on the run heartbeat, so a booting row whose only live lease is our own belongs to
 * a worker that died between the claim and its own failure handler. Before this nothing
 * cleared that state -- the claim took only stopped/suspended/error rows and replaceComputer
 * refused a booting one -- so the computer stayed wedged for good and every run on its bot
 * retried forever.
 *
 * Used only when claiming an abandoned "booting" row. End-of-boot writes fence on the claim
 * stamp (updatedAt) instead: fencing them with this predicate too would let a second Team bot
 * lease that appears mid-provision block both activation and the failure write, leave the row
 * stuck in "booting", and destroy the valid winner's sandbox. A lease that merely expired
 * without being taken still passes, so a slow manual boot that never heartbeats keeps working.
 *
 * When screenLeaseId is absent, require that no live execution lease exists at all. Booting
 * reclaim compare-and-swaps the pre-wait updatedAt so two lease-less callers cannot both
 * match even if one re-reads the other's claim stamp during the boot wait.
 */
function heldByNobodyElse(lease: { ownerId: string; fence: number } | null) {
  return {
    executionLeases: {
      none: {
        expiresAt: { gt: new Date() },
        ...(lease ? { NOT: { runId: lease.ownerId, fence: lease.fence } } : {}),
      },
    },
  };
}

/**
 * A live execution lease held by some OTHER bot on this computer.
 *
 * replaceComputer already holds the lease for its own bot, so "any live lease" would always
 * be true there; a shared Team Computer mid-boot for a different bot must still be refused.
 */
async function hasForeignExecutionLease(
  prisma: PrismaClient,
  computerId: string,
  botId: string,
): Promise<boolean> {
  const live = await prisma.computerExecutionLease.findFirst({
    where: { computerId, botId: { not: botId }, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return live !== null;
}

/**
 * A live worker lease on another run that uses this computer.
 *
 * Dedicated boots never take a computer execution lease, so after BOOT_CLAIM_STALE_MS the
 * claim stamp alone would look abandoned while provision is still running. A heartbeating
 * run lease proves the provisioner is alive. exceptRunId lets a recovering continueRun
 * reclaim its own abandoned boot without treating itself as foreign.
 */
async function hasLiveForeignRunLease(
  prisma: PrismaClient,
  computerId: string,
  exceptRunId?: string,
): Promise<boolean> {
  const live = await prisma.run.findFirst({
    where: {
      status: { in: [...ACTIVE_RUN_STATUSES] },
      bot: { computerId },
      leaseExpiresAt: { gt: new Date() },
      ...(exceptRunId ? { id: { not: exceptRunId } } : {}),
    },
    select: { id: true },
  });
  return live !== null;
}

export { ComputerBusyError, ComputerUpdatingError } from "./computer-errors.js";

export { toComputerRef } from "./computer-support.js";

export async function provisionComputer(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    home: AgentHomeStore;
    jobs: JobPublisher;
    events: ThreadEvents;
    dataDir?: string;
  },
  computerId: string,
  context: AdapterContext,
  controlHolder: "bot" | "none" = "none",
  onProgress?: ComputerUpdateProgress,
): Promise<ComputerRef> {
  const started = performance.now();
  const log = getLogger().child({ "computer.id": computerId, "run.id": context.runId });
  let existing = await deps.prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
  const cloudWorkspace = existing.scopeKey?.startsWith("cloud:");
  const { isolatedWorkspace: _providedIsolation, ...ownedContext } = context;
  context = existing.scope === "isolated" ? { ...ownedContext, isolatedWorkspace: true } : ownedContext;
  if (existing.scope === "isolated") {
    const botId = context.botId;
    if (existing.spaceId !== context.spaceId || existing.userId !== context.userId || !botId)
      throw new Error("The isolated computer is not assigned to this Mico");
    if (!cloudWorkspace && !(await deps.prisma.bot.findFirst({
      where: { id: botId, computerId, spaceId: context.spaceId, userId: context.userId, archivedAt: null },
      select: { id: true },
    }))) throw new Error("The isolated computer is not assigned to this Mico");
    if (["desktop", "none"].includes(deps.sandbox.describe().id))
      throw new Error("An isolated computer provider is not available on this installation");
  }
  if (cloudWorkspace && (!context.cloudWorkspace || !context.runId || !context.botId ||
    existing.spaceId !== context.spaceId || existing.userId !== context.userId)) {
    throw new Error("The server workspace is not assigned to this run");
  }
  const assignment = () => cloudWorkspace
    ? {
        cloudRuns: {
          some: {
            id: context.runId!, botId: context.botId!, spaceId: context.spaceId, userId: context.userId,
            status: "running", leaseExpiresAt: { gt: new Date() },
            leaseOwner: context.cloudWorkspace!.workerId, leaseFence: context.cloudWorkspace!.runFence,
            bot: { archivedAt: null, computerSwitching: false },
          },
        },
      }
    : context.botId ? { bots: { some: { id: context.botId, archivedAt: null } } } : {};
  if (existing.maintenanceId && existing.maintenanceId !== context.operationId)
    throw new ComputerBusyError();
  if (existing.controlLeaseId && !hasActiveComputerControl(existing)) {
    await expireComputerControl(deps, existing.id, existing.controlLeaseId);
    existing = await deps.prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
    if (existing.controlLeaseId && !hasActiveComputerControl(existing)) {
      throw new Error("computer control revocation is still in progress");
    }
  }
  const homePath = resolveAgentHomePath(deps.home, existing.homeKey, deps.dataDir ?? "./data");
  await mkdir(homePath, { recursive: true });

  // During the first migration the stored kind may still be Docker. Bind the
  // guard to the configured provider and keep explicitly local work on its PC.
  const startup =
    existing.kind !== "desktop" &&
    !context.desktopWorkspace &&
    deps.sandbox.describe?.().id === "boat"
      ? new ComputerStartup(context)
      : undefined;
  const boot = startup?.context ?? context;
  const wait = <T>(work: Promise<T>) => (startup ? startup.wait(work) : work);

  // Re-provisioning a live computer enters booting and revokes its screen URLs.
  // A provider-confirmed live reference needs setup, not a new lifecycle claim.
  if (existing.state === "running" && existing.providerRef && deps.sandbox.isRunning) {
    const ref = toComputerRef(existing);
    let running: boolean;
    try {
      startup?.enter("probe");
      running = await wait(deps.sandbox.isRunning(ref, boot));
    } finally {
      startup?.dispose();
    }
    if (running) {
      context.signal.throwIfAborted();
      const runningSince = existing.runningSince ?? new Date();
      const retained = await deps.prisma.computer.updateMany({
        where: {
          id: computerId,
          state: "running",
          providerRef: existing.providerRef,
          kind: existing.kind,
          screenGeneration: existing.screenGeneration,
          maintenanceId: existing.maintenanceId ?? null,
          ...assignment(),
        },
        // A row activated by an older release has no clock yet; start it now.
        data: { updatedAt: new Date(), runningSince },
      });
      if (retained.count !== 1) throw new ComputerBusyError();
      await recordComputerRunStart(deps.prisma, existing, runningSince);
      try {
        startup?.enter("prepare");
        await wait(deps.sandbox.prepare(ref, boot));
        startup?.enter("layout");
        await wait(
          ensureComputerWorkspaceLayout(
            deps.sandbox,
            ref,
            parseComputerMode(existing.scope),
            boot.botId,
            boot,
          ),
        );
      } finally {
        startup?.dispose();
      }
      log.info("computer.provisioned", {
        provider: ref.kind,
        operation: "reuse",
        durationMs: Math.round(performance.now() - started),
      });
      return ref;
    }
  }

  // If we first observe abandoned "booting", remember that stamp before waiting. A concurrent
  // reclaim bumps updatedAt while state stays "booting"; fencing the claim on the pre-wait
  // stamp keeps those callers mutually exclusive. After the wait, a finished boot returns
  // "running" and takes the normal reconnect claim instead.
  //
  // Only reclaim stamps that were already older than an execution-lease TTL when we first
  // saw them. A fresher stamp means another caller may still be provisioning (dedicated and
  // lease-less boots can outlast the short boot-wait poll); stealing would double-provision
  // and roll back their sandbox. Live team boots with an execution lease are already blocked
  // by heldByNobodyElse; this guards the lease-less path (and expired-lease gaps).
  const reclaimStamp = existing.state === "booting" ? existing.updatedAt : null;
  const bootClaimIsStale =
    reclaimStamp !== null && Date.now() - reclaimStamp.getTime() >= BOOT_CLAIM_STALE_MS;
  // Idle stop does not refresh updatedAt while checkpointing or waiting on provider stop.
  // A live suspend can therefore age across the TTL during the ready wait; only reclaim
  // stamps that were already abandoned when we first saw them, matching booting reclaim.
  const suspendStamp = existing.state === "suspending" ? existing.updatedAt : null;
  const suspendClaimIsStale = suspendStamp !== null && isAbandonedLifecycleClaim(suspendStamp);
  // A fresh booting claim (or one whose run lease is still live) cannot be reclaimed after
  // the wait either, so do not block workers for the full boot-wait window. Shared Postgres
  // journeys previously hung createApp stop() while continueRun sat in that wait against a
  // wedged mid-boot row left by an earlier suite.
  if (existing.state === "booting" && reclaimStamp !== null && !bootClaimIsStale) {
    throw new ComputerBusyError();
  }
  if (
    existing.state === "booting" &&
    (await hasLiveForeignRunLease(deps.prisma, computerId, context.runId))
  ) {
    throw new ComputerBusyError();
  }
  if (existing.state === "booting" || existing.state === "suspending") {
    existing = await waitForComputerReady(deps.prisma, computerId, context);
  }
  // A booting row whose holder is gone is reclaimable. A suspending row is too once
  // its claim was already older than an execution-lease TTL when first observed and
  // no other run is still alive.
  const staleSuspending =
    existing.state === "suspending" &&
    suspendClaimIsStale &&
    !(await hasLiveForeignRunLease(deps.prisma, computerId, context.runId));
  if (
    !staleSuspending &&
    !["running", "stopped", "suspended", "error", "booting"].includes(existing.state)
  ) {
    throw new ComputerBusyError();
  }
  // Waited for suspending (or similar) and landed on booting we never stamped: another
  // caller owns that boot. Do not adopt its updatedAt / previousRef and double-provision.
  if (existing.state === "booting" && reclaimStamp === null) {
    throw new ComputerBusyError();
  }
  // We came to reclaim abandoned booting; if another caller already activated, do not fall
  // through into reconnect (that would provision again under their providerRef).
  if (reclaimStamp !== null && existing.state === "running") {
    throw new ComputerBusyError();
  }
  // Stamp age is only a lower bound. Dedicated / lease-less boots can provision longer than
  // BOOT_CLAIM_STALE_MS; a heartbeating foreign run lease means the holder is still alive.
  if (
    existing.state === "booting" &&
    reclaimStamp !== null &&
    (await hasLiveForeignRunLease(deps.prisma, computerId, context.runId))
  ) {
    throw new ComputerBusyError();
  }

  const reconnecting =
    Boolean(existing.providerRef) &&
    (existing.state === "running" || existing.state === "suspending");
  // Reconnect can allocate a replacement too. Claim it before any provider call,
  // and compare the observed reference so a delayed caller cannot replace a winner.
  // An abandoned "booting" row is claimed only when no other live execution lease remains,
  // and only when we observed "booting" (never as an OR arm on a running/stopped claim).
  const previousRef = { providerRef: existing.providerRef, kind: existing.kind };
  const bootLease = context.screenLeaseId ? parseScreenLeaseId(context.screenLeaseId) : null;
  // Reclaim "booting" only when we observed it. Always ORing a booting arm lets a second
  // caller match after the first claimed running/stopped/… → booting and double-provision.
  // Stale "suspending" uses the same stamp fence so two recoveries cannot both provision.
  const claimWhere =
    existing.state === "booting" || existing.state === "suspending"
      ? {
          state: existing.state,
          updatedAt: existing.state === "booting" ? reclaimStamp! : suspendStamp!,
          ...(existing.state === "suspending" ? previousRef : {}),
          ...heldByNobodyElse(bootLease),
        }
      : {
          state: existing.state,
          ...previousRef,
        };
  // Choose the claim stamp before writing so a concurrent reclaim cannot make us adopt its
  // updatedAt on a follow-up read (which would let our activation overwrite the newer owner).
  // Advance past the observed stamp even when Date.now() equals it (same ms or clock skew);
  // otherwise a booting self-transition would leave the CAS token unchanged and a second
  // worker that observed the same stamp could also claim and provision.
  const observedStamp = reclaimStamp ?? suspendStamp ?? existing.updatedAt;
  const claimStamp = new Date(Math.max(Date.now(), observedStamp.getTime() + 1));
  startup?.context.signal.throwIfAborted();
  const claimed = await deps.prisma.computer.updateMany({
    where: {
      id: computerId,
      ...claimWhere,
      maintenanceId: existing.maintenanceId ?? null,
      ...assignment(),
    },
    data: { state: "booting", updatedAt: claimStamp },
  });
  if (claimed.count !== 1) throw new ComputerBusyError();
  let provisioned: ComputerRef | undefined;
  let allocation: Promise<ComputerRef> | undefined;
  try {
    // Docker mounts the cached directory, so it must hold the stored revision before boot.
    if (!reconnecting && deps.home instanceof ObjectAgentHomeStore) {
      startup?.enter("hydrate");
      await wait(deps.home.hydrate(existing.homeKey, startup?.context));
    }
    startup?.enter("provision");
    if (onProgress) await wait(onProgress("recreating"));
    allocation = getLogger().withContext(
      { "computer.id": computerId, "run.id": context.runId, previousState: existing.state },
      async () => {
        const provision = () =>
          deps.sandbox.provision(
            {
              botId: existing.homeKey,
              homePath,
              providerRef: existing.providerRef ?? undefined,
              providerKind: existing.kind as ComputerRef["kind"],
              // A save from an older release has no time; the provider keeps its own state then.
              savedAt:
                existing.homeRevision === "empty"
                  ? undefined
                  : (existing.homeRevisionAt ?? undefined),
            },
            boot,
          );
        try {
          return await provision();
        } catch (error) {
          // A full Space waits for nobody: an idle computer of the Space sleeps and frees
          // its slot. Busy computers keep it, and the original refusal is reported.
          if (!isSpaceComputerLimitError(error)) throw error;
          startup?.context.signal.throwIfAborted();
          if (!(await freeSpaceComputerSlot(deps, existing.spaceId, computerId))) throw error;
          startup?.context.signal.throwIfAborted();
          return provision();
        }
      },
    );
    const ref = await wait(allocation);
    provisioned = ref;
    startup?.enter("prepare");
    await wait(deps.sandbox.prepare(ref, boot));
    const replacement =
      ref.fresh === true ||
      !existing.providerRef ||
      existing.providerRef !== ref.providerRef ||
      existing.kind !== ref.kind;
    // A PC workspace belongs to that PC: the server copy only seeds a workspace the
    // PC has just created, and never overwrites files already on the PC.
    if (replacement && (ref.kind !== "desktop" || ref.fresh === true)) {
      startup?.enter("restore");
      if (onProgress) await wait(onProgress("restoring"));
      await wait(restoreComputerWorkspace(deps.home, deps.sandbox, existing.homeKey, ref, boot));
    }
    startup?.enter("layout");
    if (onProgress) await wait(onProgress("reconnecting"));
    await wait(
      ensureComputerWorkspaceLayout(
        deps.sandbox,
        ref,
        parseComputerMode(existing.scope),
        boot.botId,
        boot,
      ),
    );
    // Bots deleted while this computer was not running could not remove their folders then.
    // Skip only plain reconnects; a provider may start or replace the computer during one.
    if (existing.scope === "team" && (!reconnecting || replacement || ref.started === true)) {
      await wait(
        removeDeletedBotWorkspaces(deps, ref, existing.spaceId, boot).catch((error) => {
          getLogger().error("team bot folder cleanup", error);
        }),
      );
    }
    // Never race a DB commit against a timer: after this point the claim fence decides.
    startup?.dispose();
    startup?.context.signal.throwIfAborted();
    const activeControl = hasActiveComputerControl(existing);
    // A reconnect to a computer that stayed up continues its stretch; any start begins one.
    const continued =
      existing.state === "running" && existing.runningSince && !ref.started && !replacement;
    const runningSince = continued ? existing.runningSince! : new Date();
    const activated = await deps.prisma.computer.updateMany({
      where: {
        id: computerId,
        state: "booting",
        updatedAt: claimStamp,
        ...previousRef,
        maintenanceId: existing.maintenanceId ?? null,
        ...assignment(),
      },
      data: {
        state: "running",
        providerRef: ref.providerRef,
        kind: ref.kind,
        runningSince,
        ...(!reconnecting
          ? {
              controlHolder: activeControl ? "user" : controlHolder,
              ...(!activeControl
                ? {
                    controlLeaseId: null,
                    controlLeaseExpiresAt: null,
                    controlBotId: null,
                    controlRunId: null,
                  }
                : {}),
            }
          : {}),
      },
    });
    if (activated.count !== 1) {
      throw new ComputerBusyError();
    }
    // A computer we believed running that the provider had to resume or replace was stopped
    // or lost at the provider without us.
    await recordComputerRunStart(
      deps.prisma,
      { ...existing, kind: ref.kind, providerRef: ref.providerRef },
      runningSince,
      existing.state === "running" ? "gone" : "reconciled",
    );
    log.info("computer.provisioned", {
      provider: ref.kind,
      operation: replacement ? "create" : ref.started ? "resume" : "reuse",
      durationMs: Math.round(performance.now() - started),
    });
    return ref;
  } catch (error) {
    startup?.dispose();
    log.warn("computer.provision_failed", {
      provider: existing.kind,
      durationMs: Math.round(performance.now() - started),
    });
    if (startup && !provisioned && allocation && boot.signal.aborted) {
      // A provider that ignored abort may still return its newly allocated machine.
      // It never acquired the DB row. Leave any reconnected computer to its owner.
      void allocation.then(
        async (late) => {
          if (late.kind !== "boat" || !late.fresh) return;
          if (await rollbackProvisionedComputer(deps.sandbox, late, context, error)) {
            log.warn("computer.late_rollback_failed", { provider: late.kind });
          }
        },
        () => undefined,
      );
    }
    // A failed reconnect never owns an existing workspace, even if setup failed.
    const rollbackError =
      provisioned && (!reconnecting || provisioned.fresh === true)
        ? await rollbackProvisionedComputer(deps.sandbox, provisioned, context, error)
        : undefined;
    try {
      await deps.prisma.computer.updateMany({
        where: {
          id: computerId,
          state: "booting",
          updatedAt: claimStamp,
          ...previousRef,
          maintenanceId: existing.maintenanceId ?? null,
        },
        data: {
          state: reconnecting ? "running" : "error",
          ...(!reconnecting && rollbackError && provisioned
            ? { providerRef: provisioned.providerRef, kind: provisioned.kind }
            : {}),
        },
      });
    } catch (recordError) {
      throw new AggregateError(
        [error, ...(rollbackError ? [rollbackError] : []), recordError],
        "Computer provisioning failed and its failure could not be recorded",
      );
    }
    if (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Computer provisioning failed and its sandbox could not be rolled back",
      );
    }
    throw error;
  }
}

async function waitForComputerReady(
  prisma: PrismaClient,
  computerId: string,
  context: AdapterContext,
) {
  for (let attempt = 0; attempt < BOOT_WAIT_ATTEMPTS; attempt += 1) {
    if (context.signal.aborted) {
      throw context.signal.reason ?? new Error("computer boot aborted");
    }
    const current = await prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
    if (current.state === "running" && current.providerRef) return current;
    if (current.state !== "booting" && current.state !== "suspending") return current;
    await new Promise((resolve) => setTimeout(resolve, BOOT_WAIT_MS));
  }
  return prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
}

async function rollbackProvisionedComputer(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  context: AdapterContext,
  cause: unknown,
): Promise<unknown | undefined> {
  // A cancelled startup must not cancel its own cleanup. Bound each operation
  // independently so a stalled display release cannot prevent VM deletion.
  const cleanup = async (work: (ctx: AdapterContext) => Promise<void>, timeoutMs = 65_000) => {
    if (computer.kind !== "boat") return work(context);
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new Error("Computer cleanup timed out")),
      timeoutMs,
    );
    try {
      await withAbort(
        work({ ...context, signal: deadline.signal, keepScreenWarm: false }),
        deadline.signal,
      );
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    if (sandbox.releaseScreen)
      await cleanup((ctx) => sandbox.releaseScreen!(computer, ctx), 10_000).catch(() => undefined);
    if (computer.fresh) {
      await cleanup((ctx) => sandbox.destroy(computer, ctx));
    } else if (cause instanceof ComputerBusyError) {
      try {
        await cleanup((ctx) => sandbox.stop(computer, ctx));
      } catch {
        await cleanup((ctx) => sandbox.destroy(computer, ctx));
      }
    } else {
      await cleanup((ctx) => sandbox.stop(computer, ctx));
    }
    return undefined;
  } catch (error) {
    return error;
  }
}

export interface ComputerExecutionLease {
  computerId: string;
  botId: string;
  runId: string;
  fence: number;
}

export function screenLeaseIdForRun(
  lease: Pick<ComputerExecutionLease, "runId" | "fence"> | null,
  runId: string,
  fence = 0,
): string {
  return screenLeaseId(lease?.runId ?? runId, lease?.fence ?? fence);
}

/** Dedicated screen leases serialize workers and retain the fence after release. */
export async function acquireDedicatedScreenLeaseFence(
  prisma: PrismaClient,
  input: {
    computerId: string;
    runId: string;
    botId: string;
    workerId: string;
    runFence: number;
    cloudWorkspace?: boolean;
  },
): Promise<ComputerExecutionLease> {
  return prisma.$transaction(async (tx) => {
    // Lock in a fixed order and fail fast if assignment or worker ownership is changing.
    const assignedBot = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM bots
      WHERE id = ${input.botId}
        AND (${input.cloudWorkspace === true} OR "computerId" = ${input.computerId})
        AND "archivedAt" IS NULL
        AND "computerSwitching" = false
      FOR UPDATE SKIP LOCKED`;
    if (assignedBot.length !== 1) throw new ComputerBusyError();

    const computer = await tx.$queryRaw<Array<{ id: string; scope: string }>>`
      SELECT id, scope FROM computers WHERE id = ${input.computerId} FOR UPDATE SKIP LOCKED`;
    if (computer.length !== 1 || !["dedicated", "isolated"].includes(computer[0]?.scope ?? "")) {
      throw new ComputerBusyError();
    }

    const currentRun = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM runs
      WHERE id = ${input.runId}
        AND "botId" = ${input.botId}
        AND status = 'running'
        AND "leaseOwner" = ${input.workerId}
        AND "leaseFence" = ${input.runFence}
        AND (NOT ${input.cloudWorkspace === true} OR "cloudComputerId" = ${input.computerId})
        AND "leaseExpiresAt" > ${new Date()}
      FOR UPDATE SKIP LOCKED`;
    if (currentRun.length !== 1) throw new ComputerBusyError();

    // An unexpired holder owns the screen until release, pause, or expiry. Keep the
    // expired row so explicit release never resets the next worker's screen fence.
    // The current worker ownership check also permits resuming this run's held takeover.
    const now = new Date();
    const expiresAt = new Date(now.getTime() + EXECUTION_LEASE_MS);
    const [existing] = await tx.computerExecutionLease.updateManyAndReturn({
      where: {
        computerId: input.computerId,
        botId: input.botId,
        OR: [{ expiresAt: { lte: now } }, { runId: input.runId }],
      },
      data: { runId: input.runId, expiresAt, fence: { increment: 1 } },
      select: { fence: true },
    });
    if (existing) {
      return {
        computerId: input.computerId,
        botId: input.botId,
        runId: input.runId,
        fence: existing.fence,
      };
    }

    const history = await tx.run.aggregate({
      where: { botId: input.botId },
      _max: { leaseFence: true },
    });
    const fence = Math.max(input.runFence, history._max.leaseFence ?? 0) + 1;
    try {
      const created = await tx.computerExecutionLease.create({
        data: {
          computerId: input.computerId,
          botId: input.botId,
          runId: input.runId,
          fence,
          expiresAt,
        },
        select: { fence: true },
      });
      return {
        computerId: input.computerId,
        botId: input.botId,
        runId: input.runId,
        fence: created.fence,
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new ComputerBusyError();
      throw error;
    }
  });
}

export async function acquireComputerExecutionLease(
  prisma: PrismaClient,
  input: {
    computerId: string;
    runId: string;
    botId: string;
    resumeHeldLease?: boolean;
  },
): Promise<ComputerExecutionLease | null> {
  const computer = await prisma.computer.findUniqueOrThrow({ where: { id: input.computerId } });
  if (computer.maintenanceId && computer.maintenanceId !== input.runId)
    throw new ComputerBusyError();
  if (computer.scope !== "team") return null;
  if (isLiveSuspending(computer)) throw new ComputerBusyError();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXECUTION_LEASE_MS);
  const [reclaimed] = await prisma.computerExecutionLease.updateManyAndReturn({
    where: {
      computerId: input.computerId,
      botId: input.botId,
      OR: [{ expiresAt: { lt: now } }, ...(input.resumeHeldLease ? [{ runId: input.runId }] : [])],
    },
    data: {
      runId: input.runId,
      expiresAt,
      fence: { increment: 1 },
    },
    select: { fence: true },
  });
  if (reclaimed) {
    return validateAcquiredComputerLease(prisma, {
      computerId: input.computerId,
      botId: input.botId,
      runId: input.runId,
      fence: reclaimed.fence,
    });
  }
  try {
    const created = await prisma.computerExecutionLease.create({
      data: {
        computerId: input.computerId,
        botId: input.botId,
        runId: input.runId,
        fence: 1,
        expiresAt,
      },
      select: { fence: true },
    });
    return validateAcquiredComputerLease(prisma, {
      computerId: input.computerId,
      botId: input.botId,
      runId: input.runId,
      fence: created.fence,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ComputerBusyError();
    throw error;
  }
}

async function validateAcquiredComputerLease(
  prisma: PrismaClient,
  lease: ComputerExecutionLease,
): Promise<ComputerExecutionLease> {
  const computer = await prisma.computer.findUniqueOrThrow({
    where: { id: lease.computerId },
    select: { state: true, maintenanceId: true, updatedAt: true },
  });
  if (
    !isLiveSuspending(computer) &&
    (!computer.maintenanceId || computer.maintenanceId === lease.runId)
  )
    return lease;
  await releaseComputerExecutionLease(prisma, lease);
  throw new ComputerBusyError();
}

export async function renewComputerExecutionLease(
  prisma: PrismaClient,
  lease: ComputerExecutionLease | null,
): Promise<boolean> {
  if (!lease) return true;
  const now = new Date();
  const renewed = await prisma.computerExecutionLease.updateMany({
    where: {
      computerId: lease.computerId,
      botId: lease.botId,
      runId: lease.runId,
      fence: lease.fence,
      expiresAt: { gt: now },
    },
    data: { expiresAt: new Date(now.getTime() + EXECUTION_LEASE_MS) },
  });
  return renewed.count === 1;
}

export async function holdComputerExecutionLeaseForTakeover(
  prisma: PrismaClient,
  lease: ComputerExecutionLease | null,
): Promise<boolean> {
  if (!lease) return true;
  const now = new Date();
  const held = await prisma.computerExecutionLease.updateMany({
    where: {
      computerId: lease.computerId,
      botId: lease.botId,
      runId: lease.runId,
      fence: lease.fence,
      expiresAt: { gt: now },
    },
    data: { expiresAt: new Date(now.getTime() + 24 * 60 * 60_000) },
  });
  return held.count === 1;
}

export async function releaseComputerExecutionLease(
  prisma: PrismaClient,
  lease: ComputerExecutionLease | null,
): Promise<void> {
  if (!lease) return;
  // Keep the row as an expired tombstone so the next run for this bot increments
  // its fence. Deleting it resets the fence to 1, which lets a still-open screen
  // session from the previous run reject the new run as stale.
  await expireComputerExecutionLeases(prisma, {
    computerId: lease.computerId,
    botId: lease.botId,
    runId: lease.runId,
    fence: lease.fence,
  });
}

function isUniqueConstraintError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

export type ComputerReplaceMode = "recover" | "reset" | "update";

export function computerSupportsUpdate(kind: string): boolean {
  return kind !== "desktop";
}

/** Kinds whose provider opens a user terminal through the shared Linux screen gateway. */
export function computerSupportsTerminal(kind: string): boolean {
  return (
    kind === "docker" || kind === "e2b" || kind === "daytona" || kind === "boat" || kind === "fake"
  );
}

export async function replaceComputer(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    home: AgentHomeStore;
    jobs: JobPublisher;
    events: ThreadEvents;
    dataDir?: string;
  },
  computerId: string,
  mode: ComputerReplaceMode,
  context: AdapterContext,
  controlHolder: "bot" | "none" = "none",
  onProgress?: ComputerUpdateProgress,
  options?: { handBackIdleTakeover?: boolean },
): Promise<ComputerRef> {
  let existing = await deps.prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
  if (existing.maintenanceId && existing.maintenanceId !== context.operationId)
    throw new ComputerBusyError();
  const botId = context.botId;
  if (!botId) throw new Error("computer replacement requires a bot id");
  // Leave a takeover a run is waiting on. Expiry would resume that run.
  if (
    options?.handBackIdleTakeover &&
    existing.controlHolder === "user" &&
    existing.controlBotId === botId &&
    existing.controlRunId
  ) {
    throw new ComputerBusyError();
  }
  const handBackIdleTakeover =
    options?.handBackIdleTakeover === true && isIdleOwnComputerTakeover(existing, botId);
  // Check before clearing a lease, handing back a screen or claiming a replacement.
  if (existing.providerRef && deps.sandbox.checkReplacement) {
    await deps.sandbox.checkReplacement(toComputerRef(existing), context);
  }
  if (!handBackIdleTakeover && existing.controlLeaseId && !hasActiveComputerControl(existing)) {
    if (options?.handBackIdleTakeover && existing.controlRunId) throw new ComputerBusyError();
    const expired = await expireComputerControl(deps, existing.id, existing.controlLeaseId);
    existing = await deps.prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
    // Failed provider revoke keeps the lease for retry; do not wipe it and continue reset.
    if (!expired && existing.controlLeaseId && !hasActiveComputerControl(existing)) {
      throw new Error("computer control revocation is still in progress");
    }
  }
  // Orphaned controlHolder=user with no lease id can be cleared for reset/recover.
  if (
    !handBackIdleTakeover &&
    existing.controlHolder === "user" &&
    !hasActiveComputerControl(existing) &&
    !existing.controlLeaseId
  ) {
    await clearInactiveUserComputerControl(deps.prisma, existing.id);
    existing = await deps.prisma.computer.findUniqueOrThrow({ where: { id: computerId } });
    if (existing.controlHolder === "user" && !hasActiveComputerControl(existing)) {
      throw new Error("computer control revocation is still in progress");
    }
  }
  if (hasActiveComputerControl(existing) && !handBackIdleTakeover) {
    throw new ComputerBusyError();
  }
  // Reset is the in-product recovery for a hung suspend. Recover and update still refuse
  // so they cannot destroy a computer that is only stuck, not requested as a Reset.
  if (existing.state === "suspending" && mode !== "reset") {
    throw new ComputerBusyError();
  }
  // Allow Reset on a stale "booting" or "suspending" row unless another bot still holds a live
  // lease. Dedicated computers never create an execution-lease row, so the foreign-lease check
  // alone cannot see an in-flight dedicated boot or idle stop. Refuse claim stamps younger than
  // an execution-lease TTL (not merely the boot-wait poll) so a slow dedicated provision or
  // suspend is not destroyed mid-flight. Also refuse while a run still uses the computer —
  // before claiming suspending — so rollback cannot bump @updatedAt under an in-flight boot.
  if (existing.state === "booting" || existing.state === "suspending") {
    if (await hasForeignExecutionLease(deps.prisma, computerId, botId)) {
      throw new ComputerBusyError();
    }
    if (!isAbandonedLifecycleClaim(existing.updatedAt)) {
      throw new ComputerBusyError();
    }
    const activeBootRun = await deps.prisma.run.findFirst({
      where: {
        status: { in: [...ACTIVE_RUN_STATUSES] },
        bot: { computerId },
      },
      select: { id: true },
    });
    if (activeBootRun) throw new ComputerBusyError();
  }

  const previousState = existing.state;
  const previousControl = handBackIdleTakeover
    ? {
        controlHolder: "user" as const,
        controlLeaseId: existing.controlLeaseId,
        controlLeaseExpiresAt: existing.controlLeaseExpiresAt,
        controlBotId: existing.controlBotId,
        controlRunId: null,
      }
    : null;
  const now = new Date();
  const claimStamp = new Date(Math.max(now.getTime(), existing.updatedAt.getTime() + 1));
  const claimed = await deps.prisma.computer.updateMany({
    where: {
      id: computerId,
      state: previousState,
      maintenanceId: existing.maintenanceId ?? null,
      // CAS the booting/suspending stamp so a concurrent live claim cannot be overwritten.
      ...(previousState === "booting" || previousState === "suspending"
        ? { updatedAt: existing.updatedAt }
        : {}),
      executionLeases: { none: { botId: { not: botId }, expiresAt: { gt: now } } },
      ...(handBackIdleTakeover
        ? {
            controlHolder: "user" as const,
            controlBotId: botId,
            controlRunId: null,
            controlLeaseId: existing.controlLeaseId,
          }
        : {
            OR: [
              { controlHolder: { not: "user" } },
              { controlLeaseId: null },
              { controlLeaseExpiresAt: null },
              { controlLeaseExpiresAt: { lte: now } },
            ],
          }),
    },
    data: {
      state: "suspending",
      updatedAt: claimStamp,
      ...(handBackIdleTakeover
        ? {
            controlHolder: "none" as const,
            controlLeaseId: null,
            controlLeaseExpiresAt: null,
            controlBotId: null,
            controlRunId: null,
          }
        : {}),
    },
  });
  if (claimed.count !== 1) throw new ComputerBusyError();
  const releaseClaim = () =>
    deps.prisma.computer.updateMany({
      where: { id: computerId, state: "suspending", updatedAt: claimStamp },
      data: { state: previousState, ...previousControl },
    });
  // Re-check after the claim in case a run started between the pre-check and CAS.
  const activeRun = await deps.prisma.run.findFirst({
    where: {
      status: { in: [...ACTIVE_RUN_STATUSES] },
      bot: { computerId },
    },
    select: { id: true },
  });
  if (activeRun) {
    await releaseClaim();
    throw new ComputerBusyError();
  }

  if (previousControl?.controlLeaseId && existing.providerRef) {
    try {
      await revokeScreenControl(
        deps,
        existing,
        context,
        previousControl.controlLeaseId,
        // The activation compare still names this providerRef; the replacement
        // overwrites it. Clearing it here would strand the in-flight claim.
        { clearGoneRef: false },
      );
    } catch (error) {
      getLogger().error("release own takeover before maintenance", error);
      await releaseClaim();
      throw new ComputerBusyError();
    }
    await deps.jobs
      .cancel(computerControlExpireJobKey(computerId, previousControl.controlLeaseId))
      .catch((error) => {
        getLogger().error("computer control expiry cancellation", error);
      });
  }
  if (previousControl) {
    try {
      const bot = await deps.prisma.bot.findFirst({
        where: { id: botId },
        select: { thread: { select: { id: true } } },
      });
      if (bot?.thread) {
        await deps.events.append({
          spaceId: context.spaceId,
          threadId: bot.thread.id,
          botId,
          type: "computer.takeover.released",
          payload: {
            holder: "none",
            leaseId: previousControl.controlLeaseId,
            reason: "released",
          },
        });
      }
    } catch (error) {
      getLogger().error("maintenance takeover release event", error);
    }
  }

  const oldRef = existing.providerRef ? toComputerRef(existing) : null;
  let previousIntact = true;
  try {
    // Retry the checkpoint even after an earlier update left the row in error.
    if (oldRef && (mode === "update" || (existing.state === "running" && mode === "recover"))) {
      try {
        await onProgress?.("saving");
        const checkpointedAt = new Date();
        const revision = await checkpointComputerWorkspace(
          deps.home,
          deps.sandbox,
          existing.homeKey,
          oldRef,
          context,
          () => deletedTeamBotFolders(deps.prisma, existing),
        );
        const recorded = await deps.prisma.computer.updateMany({
          where: { id: computerId, state: "suspending", updatedAt: claimStamp },
          data: { homeRevision: revision, homeRevisionAt: checkpointedAt, updatedAt: claimStamp },
        });
        if (recorded.count !== 1) throw new ComputerBusyError();
      } catch (error) {
        // A gone sandbox has nothing left to checkpoint; the replacement restores
        // the last recorded revision instead of failing the whole replacement.
        if (
          !isSandboxGoneError(error) &&
          (mode !== "recover" ||
            error instanceof ComputerBusyError ||
            error instanceof BoatBudgetHold)
        )
          throw error;
      }
    }
    await onProgress?.("recreating");
    if (oldRef) {
      // Saving a checkpoint may have taken minutes. Preserve the old workspace on refusal.
      await deps.sandbox.checkReplacement?.(oldRef, context);
      previousIntact = false;
      await deps.sandbox.releaseScreen?.(oldRef, context).catch(() => undefined);
      try {
        await deps.sandbox.destroy(oldRef, context);
      } catch (error) {
        if (mode !== "recover" && !isSandboxGoneError(error)) throw error;
      }
    }
    const stopped = await deps.prisma.computer.updateMany({
      where: {
        id: computerId,
        state: "suspending",
        updatedAt: claimStamp,
        maintenanceId: existing.maintenanceId ?? null,
      },
      data: {
        state: "stopped",
        providerRef: null,
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlRunId: null,
        updatedAt: claimStamp,
      },
    });
    if (stopped.count !== 1) throw new ComputerBusyError();
    await recordComputerRunEnd(deps.prisma, existing, "replaced");
    return provisionComputer(deps, computerId, context, controlHolder, onProgress);
  } catch (error) {
    await deps.prisma.computer
      .updateMany({
        where: {
          id: computerId,
          updatedAt: claimStamp,
          maintenanceId: existing.maintenanceId ?? null,
        },
        data: {
          state: previousIntact && error instanceof BoatBudgetHold ? previousState : "error",
        },
      })
      .catch(() => undefined);
    throw error;
  }
}
