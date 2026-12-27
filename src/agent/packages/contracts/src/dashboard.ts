import { z } from "zod";

const label = z.string().trim().min(1).max(100);
const point = z.strictObject({ label, value: z.number().min(-1e15).max(1e15) });
const report = {
  body: z.string().trim().min(1).max(48000),
  choices: z.array(label).max(12).optional(),
};
export const DashboardWrite = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  title: label,
  content: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("number"), value: z.number(), unit: label.optional() }),
    z.strictObject({ kind: z.literal("note"), body: z.string().trim().min(1).max(4000) }),
    z.strictObject({
      kind: z.literal("chart"),
      style: z.enum(["bars", "line"]),
      points: z.array(point).min(2).max(60),
    }),
    z.strictObject({ kind: z.literal("live"), source: z.enum(["messages", "completed_runs"]) }),
    z.strictObject({ kind: z.literal("markdown"), ...report }),
    z.strictObject({ kind: z.literal("html"), ...report }),
  ]),
});
export type DashboardWrite = z.infer<typeof DashboardWrite>;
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
