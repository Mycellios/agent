import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { LookupStatusError, lookupFailureReason } from "@mycellios/adapters";
import { readBoundedJsonResponse } from "@mycellios/core";
import {
  ContributionAutoUpdatePreferenceSchema, ContributionEnrollmentSchema, ContributionStateSchema, ContributionOwnedNodesSchema,
  ContributionOwnerSchema, type ContributionPower, type ContributionUpdates,
} from "@mycellios/contracts";
import { CONTRIBUTION_POWER_PRESETS, contributionGpuMemoryMiB } from "../../../../contracts/contribution-power.js";

const origin = "https://www.mycellios.com";

/** The node's owner limits, as its snapshot reports and `set-limits` accepts them. */
export type NodeOwnerLimits = {
  maxConcurrency: number; maxCpuPercent: number; maxRamMiB: number;
  maxVramMiB: number; maxDiskMiB: number; maxTemperatureC: number;
};

function observedLimits(observed: unknown): NodeOwnerLimits | null {
  const limits = (observed as { limits?: Partial<NodeOwnerLimits> } | null)?.limits;
  if (!limits) return null;
  const keys = ["maxConcurrency", "maxCpuPercent", "maxRamMiB", "maxVramMiB", "maxDiskMiB", "maxTemperatureC"] as const;
  return keys.every(key => Number.isInteger(limits[key])) ? limits as NodeOwnerLimits : null;
}

function acceleratorMemoryMiB(observed: unknown): number {
  const total = (observed as { diagnostics?: { capacity?: { primaryAccelerator?: { totalMemoryMiB?: unknown } | null } } } | null)
    ?.diagnostics?.capacity?.primaryAccelerator?.totalMemoryMiB;
  return typeof total === "number" && Number.isInteger(total) && total > 0 ? total : 0;
}

/** The node's execution backend and accelerator, as its snapshot reports them. */
export function workingDevice(observed: unknown): { kind: "gpu" | "cpu"; name: string | null } | null {
  const snapshot = observed as { runtime?: { backend?: unknown }; diagnostics?: { capacity?: { primaryAccelerator?: { name?: unknown } | null } } } | null;
  const backend = typeof snapshot?.runtime?.backend === "string" ? snapshot.runtime.backend : null;
  const accelerator = snapshot?.diagnostics?.capacity?.primaryAccelerator?.name;
  const name = typeof accelerator === "string" && accelerator.trim() ? accelerator.trim().slice(0, 200) : null;
  if (!backend) return null;
  return /cpu/i.test(backend) ? { kind: "cpu", name: null } : { kind: "gpu", name };
}

/** The limits for a level. RAM, disk and temperature stay as the owner set them. */
export function powerLimits(level: ContributionPower, current: NodeOwnerLimits, gpuMemoryMiB: number): NodeOwnerLimits {
  // CPU ceiling, share of the GPU's memory offered and parallel work, shared with the node.
  const preset = CONTRIBUTION_POWER_PRESETS[level];
  return {
    ...current,
    maxCpuPercent: preset.maxCpuPercent,
    maxConcurrency: preset.maxConcurrency,
    // Without a known accelerator the offered GPU memory is left unchanged.
    maxVramMiB: gpuMemoryMiB > 0 ? contributionGpuMemoryMiB(level, gpuMemoryMiB) : current.maxVramMiB,
  };
}

/** The level whose CPU ceiling the observed limits are closest to. */
export function powerLevelOf(limits: NodeOwnerLimits | null): ContributionPower | null {
  if (!limits) return null;
  if (limits.maxCpuPercent <= 45) return "light";
  if (limits.maxCpuPercent <= 75) return "balanced";
  return "max";
}

/**
 * After its ACK the node restarts with the new limits and only then reports them. A
 * change applied this recently whose limits are not observed yet is still on its way.
 */
const POWER_OBSERVATION_GRACE_MS = 3 * 60_000;

type OwnedNode = {
  observed: unknown; desired?: unknown;
  commands: { type: string; state: string; completedAt?: string | null }[];
};

/**
 * The power level as the node reports it, the level last asked for (the coordinator's
 * desired limits), whether that change is still on its way, and whether the node
 * refused it or it expired before delivery.
 */
export function powerState(node: OwnedNode, now: number): {
  power: ContributionPower | null; powerTarget: ContributionPower | null; powerPending: boolean; powerRejected: boolean;
} {
  const observed = powerLevelOf(observedLimits(node.observed));
  const desired = powerLevelOf(observedLimits(node.desired));
  const command = node.commands.find(item => item.type === "set-limits");
  const target = command ? desired : null;
  const completedAt = Date.parse(command?.completedAt ?? "");
  const inFlight = Boolean(command && ["queued", "delivered"].includes(command.state));
  // ACK and telemetry travel separately: the snapshot taken before the restart still
  // shows the previous limits. Past the grace period the observed level stands.
  const awaitingObservation = command?.state === "applied" && target !== null && target !== observed &&
    Number.isFinite(completedAt) && now - completedAt < POWER_OBSERVATION_GRACE_MS;
  const refused = Boolean(command && ["rejected", "expired"].includes(command.state)) && target !== null && target !== observed;
  return { power: observed, powerTarget: target, powerPending: inFlight || awaitingObservation, powerRejected: refused };
}

/** How the node takes verified runtime updates, from its own snapshot's `updates` field. */
export function updateRuntime(observed: unknown): ContributionUpdates["runtime"] | null {
  if (!observed || typeof observed !== "object") return null;
  const updates = (observed as { updates?: unknown }).updates;
  // Builds without the signed component updater omit the field: one manual update first.
  if (updates === undefined || updates === null) return "manual";
  return (updates as { capable?: unknown }).capable === true ? "ready" : "unsupported";
}

/**
 * The node's verified-update state. `automatic` is the owner's own consent (null when it
 * could not be read); a refused or expired update keeps the current runtime.
 */
export function updatesState(node: OwnedNode, preference: { enabled: boolean; available: boolean } | null): ContributionUpdates | null {
  const runtime = updateRuntime(node.observed);
  if (!runtime) return null;
  const command = node.commands.find(item => item.type === "update");
  return {
    runtime,
    automatic: preference?.enabled ?? null,
    available: preference?.available ?? false,
    updating: Boolean(command && ["queued", "delivered"].includes(command.state)),
    failed: Boolean(command && ["rejected", "expired"].includes(command.state)),
  };
}

/** Uses the current linked account session, never a model key or a browser-supplied account ID. */
export function contributionAccount(token: string, transport: typeof fetch = fetch, signal?: AbortSignal) {
  async function request(route: string, body?: unknown, method?: "PUT") {
    const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
    try {
    const response = await transport(`${origin}/v1${route}`, {
      method: method ?? (body === undefined ? "GET" : "POST"), redirect: "error", cache: "no-store", signal: bounded,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ORPCError(response.status === 401 ? "UNAUTHORIZED" : response.status === 404 ? "NOT_FOUND" : "SERVICE_UNAVAILABLE", {
        message: "Contribution could not be confirmed. Refresh before trying again.",
        cause: new LookupStatusError(response.status),
      });
    }
    if (response.status === 204) { await response.body?.cancel(); return null; }
    return await readBoundedJsonResponse<unknown>(response, 2 * 1024 * 1024, bounded);
    } catch (error) {
      if (error instanceof ORPCError) throw error;
      // Network messages can carry credentials: keep only a fixed reason for the server log.
      throw new ORPCError("SERVICE_UNAVAILABLE", {
        message: "Contribution could not be confirmed. Refresh before trying again.",
        cause: new Error(lookupFailureReason(error, bounded)),
      });
    }
  }
  async function ownedNode(nodeId: string) {
    const nodes = ContributionOwnedNodesSchema.parse(await request("/nodes"));
    const node = nodes.data.find(item => item.nodeId === nodeId && item.status === "active");
    if (!node) throw new ORPCError("NOT_FOUND", { message: "This computer is not linked to your account. Manage its existing identity in Mycellios." });
    return node;
  }
  async function accountId() {
    return ContributionOwnerSchema.parse(await request("/account")).user_id;
  }
  /** The owner's consent; an older or unconfigured server answers nothing usable (null). */
  async function autoUpdatePreference() {
    try { return ContributionAutoUpdatePreferenceSchema.parse(await request("/nodes/auto-update")); }
    catch { return null; }
  }
  return {
    async status(nodeId: string) {
      const node = await ownedNode(nodeId);
      // Consent matters only to a node that carries the signed updater.
      const preference = updateRuntime(node.observed) === "ready" ? await autoUpdatePreference() : null;
      // Only the latest Play/Pause command describes this control. A rejected
      // update or limits command must not leave Pause stuck on an error.
      const command = node.commands.find(item => item.type === "pause" || item.type === "resume");
      const enabled = node.observed?.contributionEnabled ?? null;
      // ACK and telemetry travel separately. Do not turn a completed pause back
      // into a Play/Pause toggle from the snapshot captured before that ACK.
      const awaitingObservation = command?.state === "applied" && command.completedAt &&
        (!node.observed || (node.observed.observedAt && Date.parse(node.observed.observedAt) < Date.parse(command.completedAt))) &&
        enabled !== (command.type === "resume");
      const power = powerState(node, Date.now());
      return ContributionStateSchema.parse({
        nodeId, connected: node.connected, enabled,
        pending: command && (["queued", "delivered"].includes(command.state) || awaitingObservation) ? command.type : null,
        // A rejected command whose intended state is already observed needs no retry.
        rejected: command?.state === "rejected" && enabled !== (command.type === "resume"),
        ...power,
        device: workingDevice(node.observed),
        updates: updatesState(node, preference),
      });
    },
    /**
     * Records the owner's consent for verified updates. It covers only this account's own
     * nodes (the coordinator rechecks ownership per node) and installs no package: the
     * coordinator queues one exact signed component update when the node is idle.
     */
    async autoUpdate(nodeId: string, enabled: boolean) {
      await ownedNode(nodeId);
      ContributionAutoUpdatePreferenceSchema.parse(await request("/nodes/auto-update", { enabled }, "PUT"));
      return this.status(nodeId);
    },
    /** Applies a power level through the node's own owner limits; never replays an uncertain command. */
    async power(nodeId: string, level: ContributionPower) {
      const node = await ownedNode(nodeId);
      const latest = node.commands[0];
      if (latest && ["queued", "delivered"].includes(latest.state))
        throw new ORPCError("CONFLICT", { message: "A contribution command is still pending. Wait for confirmation." });
      const current = observedLimits(node.observed);
      if (!current) throw new ORPCError("PRECONDITION_FAILED", { message: "This computer has not reported its limits yet. Try again in a moment." });
      const owner = await accountId();
      const now = Date.now();
      await request(`/nodes/${encodeURIComponent(nodeId)}/commands`, {
        schema: "mycellios-node-command/1", id: randomUUID(), nodeId,
        actor: { kind: "account", id: owner, scopes: ["node:limits"] }, generation: node.generation,
        issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 300_000).toISOString(),
        nonce: `nonce_${randomUUID().replaceAll("-", "")}`, type: "set-limits",
        payload: { version: 1, ...powerLimits(level, current, acceleratorMemoryMiB(node.observed)) },
      });
      return this.status(nodeId);
    },
    async control(nodeId: string, action: "pause" | "resume") {
      const node = await ownedNode(nodeId);
      const latest = node.commands[0];
      // A timeout is uncertain: consult the durable command queue before issuing another effect.
      if (latest && ["queued", "delivered"].includes(latest.state))
        throw new ORPCError("CONFLICT", { message: "A contribution command is still pending. Wait for confirmation." });
      const owner = await accountId();
      const now = Date.now();
      await request(`/nodes/${encodeURIComponent(nodeId)}/commands`, {
        schema: "mycellios-node-command/1", id: randomUUID(), nodeId,
        actor: { kind: "account", id: owner, scopes: ["node:control"] }, generation: node.generation,
        issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 300_000).toISOString(),
        nonce: `nonce_${randomUUID().replaceAll("-", "")}`, type: action,
        // The coordinator's node-command contract requires a versioned payload; `{}` is a 400.
        payload: { version: 1 },
      });
      return this.status(nodeId);
    },
    async enroll() {
      const owner = await accountId();
      const issued = ContributionEnrollmentSchema.omit({ schema: true, coordinatorUrl: true }).parse(await request("/nodes/enrollments", {
        schema: "mycellios-node-enrollment-create/1", accountId: owner,
        requestedBy: { kind: "account", id: owner, scopes: ["node:identity"] }, expiresInSeconds: 900,
      }));
      await request(`/nodes/enrollments/${encodeURIComponent(issued.enrollmentId)}/confirm`, {});
      return ContributionEnrollmentSchema.parse({ ...issued, schema: "mycellios-node-enrollment-bundle/1", coordinatorUrl: origin });
    },
  };
}
