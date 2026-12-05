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
  })).max(500),
  /** The owner's PCs online now, where those Micos can move. */
  online: z.array(z.object({
    deviceKey: DesktopDeviceKey,
    name: z.string().max(128).nullable(),
    platform: z.enum(["windows", "macos", "linux"]).nullable(),
  })).max(32),
});
export type DesktopHomeAlerts = z.infer<typeof DesktopHomeAlertsSchema>;
