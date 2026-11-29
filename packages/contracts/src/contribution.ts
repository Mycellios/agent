import * as z from "zod";

export const ContributionNodeInput = z.object({ nodeId: z.string().min(1).max(128) });
/**
 * How much of this PC contribution may use. Each level is a preset of the node's
 * existing owner limits (CPU ceiling, offered GPU memory, parallel work); RAM, disk
 * and temperature keep the owner's current values.
 */
export const CONTRIBUTION_POWER_LEVELS = ["light", "balanced", "max"] as const;
export const ContributionPowerSchema = z.enum(CONTRIBUTION_POWER_LEVELS);
export type ContributionPower = z.infer<typeof ContributionPowerSchema>;
/**
 * Verified runtime updates of this node (specs/node-runtime-auto-update), from its own
 * snapshot and its owner's consent. Packages are never installed automatically: only
 * signed components reach a node that carries the updater, after the owner opts in.
 */
export const ContributionUpdatesSchema = z.object({
  /**
   * `manual`: an older runtime without the signed updater; it needs one explicit runtime
   * update first. `unsupported`: this node cannot take signed updates (no supervisor or no
   * pinned key). `ready`: it carries the updater and updates itself once its owner agrees.
   */
  runtime: z.enum(["manual", "unsupported", "ready"]),
  /** The owner's consent for all of their own nodes; null when it could not be read. */
  automatic: z.boolean().nullable(),
  /** The server publishes a signed release feed; false until one exists. */
  available: z.boolean(),
  /** A verified update is on its way to this node or being applied. */
  updating: z.boolean(),
  /** The last update was refused or expired; the node kept its current runtime. */
  failed: z.boolean(),
});
export type ContributionUpdates = z.infer<typeof ContributionUpdatesSchema>;
export const ContributionStateSchema = z.object({
  nodeId: z.string(), connected: z.boolean(), enabled: z.boolean().nullable(),
  pending: z.enum(["pause", "resume"]).nullable(), rejected: z.boolean(),
  /** The level the node's observed limits match; absent from older servers, null when unknown. */
  power: ContributionPowerSchema.nullable().optional(),
  /** The level last asked for; it differs from `power` while a change is on its way or after it failed. */
  powerTarget: ContributionPowerSchema.nullable().optional(),
  /** A power change is still on its way to the node (queued, delivered, or applied but not yet observed). */
  powerPending: z.boolean().optional(),
  /** The last power change was refused by the node or expired before it arrived. */
  powerRejected: z.boolean().optional(),
  /** What runs the work, from the node's own report: its GPU (preferred) or the CPU. */
  device: z.object({ kind: z.enum(["gpu", "cpu"]), name: z.string().max(200).nullable() }).nullable().optional(),
  /** Verified runtime updates; absent from older servers, null before the node reported. */
  updates: ContributionUpdatesSchema.nullable().optional(),
});
/** Upstream consent record for verified updates of the account's own nodes. */
export const ContributionAutoUpdatePreferenceSchema = z.object({
  enabled: z.boolean(), available: z.boolean(),
}).passthrough();
export const ContributionEnrollmentSchema = z.object({
  schema: z.literal("mycellios-node-enrollment-bundle/1"),
  coordinatorUrl: z.literal("https://www.mycellios.com"),
  enrollmentId: z.string().uuid(), enrollmentToken: z.string().min(32).max(512),
  nonce: z.string().min(16).max(512), expiresAt: z.string().datetime(),
});

/** Upstream account API validation; route handlers return only the reduced state above. */
export const ContributionOwnerSchema = z.object({ user_id: z.string().min(1).max(256) });
export const ContributionOwnedNodesSchema = z.object({ data: z.array(z.object({
  nodeId: z.string(), status: z.enum(["active", "revoked"]), generation: z.number().int().positive(),
  connected: z.boolean(), observed: z.object({ contributionEnabled: z.boolean(), observedAt: z.string().datetime().optional() }).passthrough().nullable(),
  commands: z.array(z.object({ type: z.string(), state: z.string(), completedAt: z.string().datetime().nullable().optional() }).passthrough()),
}).passthrough()).max(10_000) });
