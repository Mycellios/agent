import * as z from "zod";
import {
  ARTIFACT_NAME_MAX_LENGTH, ATTACHMENT_ALLOWED_MIME_TYPES, ATTACHMENT_MAX_BASE64_LENGTH,
  ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT,
} from "./attachments.js";
import { WorkflowGraphSchema, WorkflowNodeSchema, WorkflowSchema, type WorkflowGraph } from "./workflows.js";

export const WORKFLOW_FILE_MAX_BYTES = ATTACHMENT_MAX_BASE64_LENGTH + 1024 * 1024;
export const WorkflowNameSchema = z.string().trim().min(1).max(160);

// Portable drafts carry binding requirements without their source Space's live IDs.
const PortableNode = WorkflowNodeSchema.pick({
  id: true, kind: true, x: true, y: true, title: true, text: true, trigger: true,
  answerFields: true, fieldCondition: true, cron: true, timezone: true,
  condition: true, points: true, attachmentIds: true, outputNeedsDestination: true,
});

export function portableWorkflowGraph(graph: WorkflowGraph): WorkflowGraph {
  return { edges: graph.edges, nodes: graph.nodes.map(node => PortableNode.parse({
    ...node,
    ...(node.outputDestination ? { outputNeedsDestination: true } : {}),
  })) };
}

export function workflowBindingsNeeded(graph: Pick<WorkflowGraph, "nodes">) {
  return {
    micos: graph.nodes.filter(node => node.kind === "agent" && !node.botId).map(node => node.id),
    channels: graph.nodes.filter(node =>
      node.kind === "output" && node.outputNeedsDestination ||
      node.kind === "trigger" && node.trigger === "slack" && (!node.slackWorkspaceId || !node.slackChannelId)
    ).map(node => node.id),
  };
}

const AssetKey = z.string().regex(/^file-[1-9][0-9]?$/);
const Asset = z.strictObject({
  key: AssetKey,
  name: z.string().min(1).max(ARTIFACT_NAME_MAX_LENGTH)
    .refine(name => !/[/\\\x00-\x1f]/.test(name) && name !== "." && name !== ".."),
  mimeType: z.enum(ATTACHMENT_ALLOWED_MIME_TYPES),
  size: z.number().int().positive().max(ATTACHMENT_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  contentBase64: z.string().min(4).max(ATTACHMENT_MAX_BASE64_LENGTH),
});
const MicoNames = z.record(z.string().min(1).max(160), z.string().min(1).max(160));
const Fields = { name: WorkflowNameSchema, graph: WorkflowGraphSchema, micos: MicoNames };
export const WorkflowFileSchema = z.strictObject({
  format: z.literal("mycellios-workflow/2"),
  ...Fields,
  assets: z.array(Asset).max(ATTACHMENT_MAX_COUNT),
}).superRefine((doc, ctx) => {
  const ids = new Set(doc.graph.nodes.flatMap(node => node.attachmentIds ?? []));
  const keys = new Set(doc.assets.map(asset => asset.key));
  const micos = new Set(doc.graph.nodes.filter(node => node.kind === "agent").map(node => node.id));
  if (
    keys.size !== doc.assets.length || ids.size !== keys.size || [...ids].some(id => !keys.has(id)) ||
    doc.assets.reduce((total, asset) => total + asset.size, 0) > ATTACHMENT_MAX_BYTES ||
    doc.assets.some(asset => asset.contentBase64.length !== Math.ceil(asset.size / 3) * 4) ||
    Object.keys(doc.micos).some(id => !micos.has(id))
  ) ctx.addIssue({ code: "custom", message: "Invalid workflow file references or attachment sizes" });
});
export type WorkflowFile = z.infer<typeof WorkflowFileSchema>;

const V1 = z.object({ format: z.literal("mycellios-workflow/1"), ...Fields, micos: MicoNames.optional() });

export function parseWorkflowFile(value: unknown): WorkflowFile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if ("format" in value && value.format === "mycellios-workflow/2") {
    const parsed = WorkflowFileSchema.safeParse(value);
    return parsed.success ? { ...parsed.data, graph: portableWorkflowGraph(parsed.data.graph) } : null;
  }
  const old = ("format" in value ? V1 : WorkflowSchema).safeParse(value);
  if (!old.success || old.data.graph.nodes.some(node => node.attachmentIds?.length)) return null;
  const name = WorkflowNameSchema.safeParse(old.data.name);
  if (!name.success) return null;
  const graph = portableWorkflowGraph(old.data.graph);
  const hints = "micos" in old.data ? old.data.micos : undefined;
  const micos = Object.fromEntries(graph.nodes.flatMap(node =>
    node.kind === "agent" && hints && Object.hasOwn(hints, node.id) ? [[node.id, hints[node.id]!]] : [],
  ));
  return { format: "mycellios-workflow/2", name: name.data, graph, micos, assets: [] };
}
