import * as z from "zod";

/**
 * A Mico's home PC (specs/desktop-mico-ownership/spec.md, at the repository root). A PC is
 * named by its device key: a SHA-256 of the Desktop's id, never the id itself.
 */
export const DesktopDeviceKey = z.string().regex(/^[a-f0-9]{64}$/);

export const DesktopHomeDeviceSchema = z.object({
  deviceKey: DesktopDeviceKey,
  /** The PC's host name as it last reported it; null for a PC from before names were kept. */
  name: z.string().max(128).nullable(),
  platform: z.enum(["windows", "macos", "linux"]).nullable(),
  online: z.boolean(),
  lastSeenAt: z.string().nullable(),
});
export type DesktopHomeDevice = z.infer<typeof DesktopHomeDeviceSchema>;

export const DesktopHomesSchema = z.object({
  /** The PC this Mico stays on; null until one is chosen. */
  home: DesktopDeviceKey.nullable(),
  /** The PC it is connected to now, if any. */
  bound: DesktopDeviceKey.nullable(),
  devices: z.array(DesktopHomeDeviceSchema).max(32),
});
export type DesktopHomes = z.infer<typeof DesktopHomesSchema>;

/**
 * Micos of this Space whose home PC is offline while their work waits for it
 * (specs/pc-away-work/spec.md). Older servers listed every Mico of an offline home, and only
 * while another PC of the owner was online. Nothing moves them by itself; the owner sees them
 * and moves them (specs/desktop-mico-ownership/spec.md).
 */
export const DesktopHomeAlertsSchema = z.object({
  blocked: z.array(z.object({
    botId: z.string(),
    home: DesktopDeviceKey,
    /** The home's last reported name; null when it never reported one. */
    name: z.string().max(128).nullable(),
    lastSeenAt: z.string().nullable(),
    /** Runs of this Mico waiting for that PC; older servers omit it. */
    waiting: z.number().int().positive().optional(),
    /**
     * From when this PC's absence needs the person: its usual absence plus 2 h after it was
     * last seen (else a day), as its `pc_away` push (specs/pc-away-work, phase 3). Older
     * servers and PCs that never registered omit it.
     */
    alertAfter: z.string().optional(),
  })).max(500),
  /** The owner's PCs online now, where those Micos can move. */
  online: z.array(z.object({
    deviceKey: DesktopDeviceKey,
    name: z.string().max(128).nullable(),
    platform: z.enum(["windows", "macos", "linux"]).nullable(),
  })).max(32),
});
export type DesktopHomeAlerts = z.infer<typeof DesktopHomeAlertsSchema>;

/**
 * The owner's PCs in this Space for the Devices panel (specs/pc-away-work/spec.md §5): each
 * PC's state, its Micos and what waits for it.
 */
export const DesktopDeviceStateSchema = z.object({
  deviceKey: DesktopDeviceKey,
  name: z.string().max(128).nullable(),
  platform: z.enum(["windows", "macos", "linux"]).nullable(),
  /**
   * `online` while connected; `offline` when it said why it left (`reason`, null from an older
   * Desktop); `away` when it went quiet or nothing recorded why (since its last-seen time).
   */
  state: z.enum(["online", "offline", "away"]),
  reason: z.enum(["quit", "update", "sleep"]).nullable(),
  /** When it reached this state; null when unknown. */
  since: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  /** The next time Desktop wakes it for a routine (phase 4); null until then. */
  nextWakeAt: z.string().nullable(),
  /** Micos whose home is this PC, with the runs of each that wait for it. */
  micos: z.array(z.object({ botId: z.string(), waiting: z.number().int().nonnegative() })).max(500),
  /** Every run waiting for this PC, including those of Micos homed elsewhere now. */
  waiting: z.number().int().nonnegative(),
  /** True when this PC is authenticated with a revocable headless device credential. */
  revocable: z.boolean().optional(),
});
export type DesktopDeviceState = z.infer<typeof DesktopDeviceStateSchema>;
export const DesktopDevicesSchema = z.object({ devices: z.array(DesktopDeviceStateSchema).max(32) });
export type DesktopDevices = z.infer<typeof DesktopDevicesSchema>;

/**
 * One-time enrollment claim issued for a headless Linux server
 * (specs/headless-linux-server/spec.md).
 */
export const ServerEnrollmentClaimSchema = z.object({
  claim: z.string().min(16).max(256),
  expiresAt: z.string(),
  serverUrl: z.string().url().max(2048),
  installUrl: z.string().url().max(2048),
  /** Copyable shell command passing the claim on stdin so sudo logs and ps never see it. */
  command: z.string().min(1).max(4096),
});
export type ServerEnrollmentClaim = z.infer<typeof ServerEnrollmentClaimSchema>;

export const RevokeDesktopDeviceResultSchema = z.object({
  ok: z.literal(true),
  revoked: z.boolean(),
});
export type RevokeDesktopDeviceResult = z.infer<typeof RevokeDesktopDeviceResultSchema>;
