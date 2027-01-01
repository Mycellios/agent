export * from "./dashboard-board.js";
import { z } from "zod";
import { DashboardWrite } from "./dashboard-input.js";
export * from "./dashboard-input.js";
export const DashboardReference = z.strictObject({
  id: z.string(),
  familyId: z.string(),
  version: z.number().int(),
  botId: z.string(),
  threadId: z.string(),
  task: z.boolean(),
  createdAt: z.string(),
  liveValue: z.number().nullable(),
});
export type DashboardReference = z.infer<typeof DashboardReference>;
export type DashboardEntry = DashboardWrite & DashboardReference;

export function readDashboardSnapshot(contentBase64: string): DashboardWrite {
  const html = atob(contentBase64);
  const data = /^<!doctype html><!--mico-panel:([A-Za-z0-9+/=]+)-->/.exec(html)?.[1];
  if (!data) throw new Error("Invalid dashboard snapshot");
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return DashboardWrite.parse(JSON.parse(new TextDecoder().decode(bytes)));
}
export * from "./dashboard-plot.js";

const family = z.string().min(1).max(160);
const revision = z.number().int().nonnegative();
export const PanelLayout = z.strictObject({
  order: z.array(family).max(60),
  sizes: z
    .record(family, z.string().regex(/^(?:[124]x[1234]|normal|wide|large|tall)$/))
    .refine((s) => Object.keys(s).length <= 60),
  main: family.nullable(),
});
const anchor = z.strictObject({
  section: revision,
  title: z.string().max(160),
  version: revision.positive(),
  text: z.string().max(1000),
});
export const PanelDraft = z.strictObject({
  choices: z.array(anchor).max(256),
  notes: z.array(anchor).max(24),
  comment: z.string().max(4000),
  nonce: family,
  pending: z.strictObject({ version: revision.positive(), until: revision }).optional(),
});
export const PanelSync = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("layout"),
    write: z.strictObject({ revision, value: PanelLayout }).optional(),
  }),
  z.strictObject({
    kind: z.literal("draft"),
    familyId: family,
    write: z
      .strictObject({ revision, value: PanelDraft, clearVersion: revision.positive().optional() })
      .optional(),
  }),
]);
export const PanelSnapshot = z.strictObject({
  revision,
  conflict: z.boolean(),
  value: z.union([PanelLayout, PanelDraft]).nullable(),
});
export type PanelSync = z.infer<typeof PanelSync>;
export type PanelSnapshot = z.infer<typeof PanelSnapshot>;

export const PanelSource = z.strictObject({
  install: family,
  tool: family,
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  minutes: z.number().int().min(5).max(1440),
  args: z
    .record(z.string().max(100), z.union([z.string().max(1024), z.number(), z.boolean()]))
    .refine((args) => Object.keys(args).length <= 32 && JSON.stringify(args).length <= 4096),
  path: z
    .string()
    .max(256)
    .regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){0,11}$/)
    .refine(
      (path) =>
        !path.split(".").some((key) => ["__proto__", "prototype", "constructor"].includes(key)),
    ),
});
export type PanelSource = z.infer<typeof PanelSource>;
export const PanelReading = z.strictObject({
  familyId: family,
  source: PanelSource,
  last: z.number().nullable(),
  at: z.string().nullable(),
  failed: z.boolean(),
  paused: z.boolean(),
});
export const PanelSources = z.array(
  z.strictObject({ install: family, tool: family, label: z.string(), signature: z.string() }),
);

const PanelRoutine = z.object({
  id: family, name: z.string(), crons: z.array(z.string()), timezone: z.string(), active: z.boolean(),
});
export const PanelRoutines = z.object({
  options: z.array(PanelRoutine),
  linked: PanelRoutine.extend({ linkId: family }).nullable(),
  scheduled: z.boolean(),
});
export const PanelRoutineChange = z.union([
  z.strictObject({ familyId: family, routineId: family }),
  z.strictObject({ familyId: family, unlink: family }),
]);
export type PanelRoutineChange = z.infer<typeof PanelRoutineChange>;
