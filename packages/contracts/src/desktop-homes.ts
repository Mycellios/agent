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
