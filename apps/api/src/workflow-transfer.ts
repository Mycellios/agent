import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { ORPCError } from "@orpc/server";
import type { ArtifactStore } from "@mycellios/adapter-kit";
import { resolveWorkflowAttachments, snapshotWorkflow, workflowAttachmentIds, workflowDto, type WorkflowRow } from "@mycellios/adapters";
import {
  ATTACHMENT_MAX_BYTES, parseWorkflowFile, portableWorkflowGraph, WorkflowFileSchema, WorkflowGraphSchema,
  type Workflow, type WorkflowFile, type WorkflowGraph,
} from "@mycellios/contracts";
import { AttachmentValidationError, decodeAttachmentBase64 } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { getLogger, redactSensitiveText } from "@mycellios/logging";

type Owner = { userId: string; spaceId: string };
type Deps = { prisma: PrismaClient; artifacts: ArtifactStore; maxUploadSizeBytes: number };
type Draft = Pick<Workflow, "name" | "graph">;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const invalid = (message: string) => new ORPCError("BAD_REQUEST", { message });

function artifactContext(owner: Owner, operationId: string, botId?: string) {
  return { ...owner, botId, operationId, traceId: operationId, signal: new AbortController().signal };
}

function replaceFileIds(graph: WorkflowGraph, keys: Map<string, string>): WorkflowGraph {
  return { ...graph, nodes: graph.nodes.map(node => {
    if (!node.attachmentIds?.length) return node;
    const ids = node.attachmentIds.map(id => {
      const key = keys.get(id);
      if (!key) throw invalid("A workflow attachment is missing.");
      return key;
    });
    return { ...node, attachmentIds: [...new Set(ids)] };
  }) };
}

function hasPrivateLink(text: string) {
  if (/\b(?:file|blob|data):(?:\/|[^\s]*,)|\/(?:api\/(?:artifacts|shared|webhooks?|private|v1\/workflows)|rpc\/artifacts)\//i.test(text))
    return true;
  for (const [link] of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    try {
      const url = new URL(link);
      const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
      if (url.username || url.password || isIP(host) || !host.includes(".") ||
          /\.(?:localhost|local|internal|lan|onion|test)$/i.test(host) ||
          /^(?:hooks\.slack\.com|api\.telegram\.org)$/i.test(host) ||
          [...url.searchParams.keys()].some(key => /token|secret|signature|credential|password|^sig$|^key$|^auth$|^x-amz-|^x-goog-/i.test(key)))
        return true;
    } catch {
      return true;
    }
  }
  return false;
}

function assertPortableText(file: Omit<WorkflowFile, "assets">, fileNames: string[]) {
  function inspect(value: unknown): boolean {
    if (typeof value === "string") return redactSensitiveText(value) !== value || hasPrivateLink(value);
    return value !== null && typeof value === "object" && Object.values(value).some(inspect);
  }
  if (inspect(file) || inspect(fileNames))
    throw invalid("Remove private links or credentials from the workflow text, names or file names before transferring it.");
}

export async function exportWorkflowDraft(deps: Deps, { userId, spaceId }: Owner, draft: Draft): Promise<WorkflowFile> {
  const owner = { userId, spaceId };
  const ids = workflowAttachmentIds(draft.graph);
  const rows = await resolveWorkflowAttachments(deps.prisma, owner, ids, deps.maxUploadSizeBytes);
  const keys = new Map(ids.map((id, index) => [id, `file-${index + 1}`]));
  const botIds = draft.graph.nodes.flatMap(node => node.kind === "agent" && node.botId ? [node.botId] : []);
  const bots = botIds.length ? await deps.prisma.bot.findMany({
    where: { ...owner, id: { in: botIds }, archivedAt: null }, select: { id: true, name: true },
  }) : [];
  const names = new Map(bots.map(bot => [bot.id, bot.name.slice(0, 160)]));
  const file = {
    format: "mycellios-workflow/2" as const,
    name: draft.name,
    graph: replaceFileIds(portableWorkflowGraph(draft.graph), keys),
    micos: Object.fromEntries(draft.graph.nodes.flatMap(node => {
      const name = node.kind === "agent" && node.botId ? names.get(node.botId) : undefined;
      return name ? [[node.id, name]] : [];
    })),
  };
  assertPortableText(file, rows.map(row => row.name));
  const assets: WorkflowFile["assets"] = [];
  for (const row of rows) {
    const bytes = await deps.artifacts.get(row.storageKey, artifactContext(owner, "workflow-export", row.botId ?? undefined));
    const hash = sha256(bytes);
    if (row.size !== bytes.byteLength || (row.hash && row.hash !== hash))
      throw invalid("A stored workflow attachment has changed or is incomplete.");
    assets.push({
      key: keys.get(row.id)!, name: row.name, mimeType: row.mimeType as WorkflowFile["assets"][number]["mimeType"],
      size: row.size, sha256: hash, contentBase64: Buffer.from(bytes).toString("base64"),
    });
  }
  const result = WorkflowFileSchema.safeParse({ ...file, assets });
  if (!result.success) throw invalid("The workflow or one of its files cannot be exported.");
  return result.data;
}

export async function importWorkflowDraft(deps: Deps, { userId, spaceId }: Owner, input: unknown): Promise<Workflow> {
  const owner = { userId, spaceId };
  const document = parseWorkflowFile(input);
  if (!document) throw invalid("Invalid or unsupported workflow file.");
  const { assets, ...draft } = document;
  assertPortableText(draft, assets.map(asset => asset.name));
  const max = Math.min(deps.maxUploadSizeBytes, ATTACHMENT_MAX_BYTES);
  const files = assets.map(asset => {
    try {
      const bytes = decodeAttachmentBase64(asset.contentBase64, max);
      if (bytes.byteLength !== asset.size || sha256(bytes) !== asset.sha256 ||
          Buffer.from(bytes).toString("base64") !== asset.contentBase64)
        throw invalid("A workflow attachment has invalid content or checksum.");
      return { asset, bytes, id: randomUUID() };
    } catch (error) {
      if (error instanceof AttachmentValidationError) throw invalid(error.message);
      throw error;
    }
  });
  const graph = WorkflowGraphSchema.safeParse(replaceFileIds(draft.graph, new Map(files.map(file => [file.asset.key, file.id]))));
  if (!graph.success) throw invalid("The imported workflow is too large.");

  const id = randomUUID();
  const context = artifactContext(owner, "workflow-import");
  const staged: { id: string; storageKey: string; name: string; mimeType: string; size: number; hash: string }[] = [];
  let startedTransaction = false;
  try {
    for (const { asset, bytes, id: fileId } of files) {
      const stored = await deps.artifacts.put({ name: asset.name, mimeType: asset.mimeType, bytes }, context);
      staged.push({ id: fileId, storageKey: stored.id, name: asset.name, mimeType: asset.mimeType, size: asset.size, hash: asset.sha256 });
    }
    startedTransaction = true;
    return await deps.prisma.$transaction(async tx => {
      if (staged.length) await tx.artifact.createMany({ data: staged.map(file => ({ ...file, ...owner })) });
      const row = await tx.workflow.create({ data: { ...owner, id, name: draft.name, graph: graph.data, active: false } });
      const flow: WorkflowRow = { ...row, graph: graph.data };
      await snapshotWorkflow(tx, flow, true);
      return workflowDto(flow);
    });
  } catch (error) {
    // Blob storage and PostgreSQL cannot share a transaction. Preserve a committed
    // draft if the connection dropped while acknowledging COMMIT.
    if (staged.length) {
      if (startedTransaction) {
        const current = await deps.prisma.workflow.findFirst({ where: { ...owner, id } }).catch(() => undefined);
        if (current) return workflowDto({ ...current, graph: WorkflowGraphSchema.parse(current.graph) });
        if (current === undefined) {
          getLogger().error("Workflow import could not confirm whether the transaction committed", { workflowId: id });
          throw error;
        }
      }
      const removed = await Promise.allSettled(staged.map(file => deps.artifacts.remove(file.storageKey, context)));
      if (removed.some(result => result.status === "rejected"))
        getLogger().error("Workflow import could not clean up all staged attachments", { workflowId: id });
    }
    throw error;
  }
}
