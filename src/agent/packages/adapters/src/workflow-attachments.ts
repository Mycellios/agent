import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT, type WorkflowGraph, type WorkflowNode, type WorkflowStep } from "@mycellios/contracts";
import { AttachmentValidationError, validateAttachmentMimeType } from "@mycellios/core";
import { IsolationError, type Prisma } from "@mycellios/db";

export function workflowAttachmentIds(graph: WorkflowGraph) {
  return [...new Set(graph.nodes.flatMap(node => node.attachmentIds ?? []))];
}

/** Workflow inputs are private, owner-authored Library files in the same Space. */
export async function resolveWorkflowAttachments(
  db: Pick<Prisma.TransactionClient, "artifact">,
  owner: { userId: string; spaceId: string },
  ids: readonly string[],
  fileLimit = ATTACHMENT_MAX_BYTES,
) {
  if (!ids.length) return [];
  if (ids.length > ATTACHMENT_MAX_COUNT) throw new AttachmentValidationError("Too many workflow attachments.");
  const rows = await db.artifact.findMany({
    where: { id: { in: [...ids] }, userId: owner.userId, spaceId: owner.spaceId, memberUserId: null, groupId: null },
  });
  const byId = new Map(rows.map(row => [row.id, row]));
  let bytes = 0;
  return ids.map(id => {
    const row = byId.get(id);
    if (!row) throw new IsolationError();
    validateAttachmentMimeType(row.mimeType);
    bytes += row.size;
    if (row.size <= 0 || row.size > fileLimit || bytes > ATTACHMENT_MAX_BYTES)
      throw new AttachmentValidationError("Workflow attachments exceed the file or total size limit.");
    return row;
  });
}

/** Only completed, enabled upstream steps contribute files to this Mico. */
export function workflowStepAttachmentIds(graph: WorkflowGraph, target: WorkflowNode, steps: Record<string, WorkflowStep>) {
  const ids = new Set(target.attachmentIds);
  const visited = new Set([target.id]);
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const pending = [target.id];
  while (pending.length) {
    const current = pending.pop();
    for (const edge of graph.edges) {
      if (edge.to !== current || edge.loop || visited.has(edge.from)) continue;
      const step = steps[edge.from];
      if (step?.status !== "completed" || (edge.branch && step.branch !== edge.branch)) continue;
      visited.add(edge.from);
      pending.push(edge.from);
      const node = nodes.get(edge.from);
      if (node?.kind === "prompt") for (const id of node.attachmentIds ?? []) ids.add(id);
      if (node?.kind === "video" && step.artifactId) ids.add(step.artifactId);
    }
  }
  return [...ids];
}
