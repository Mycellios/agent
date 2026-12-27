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
