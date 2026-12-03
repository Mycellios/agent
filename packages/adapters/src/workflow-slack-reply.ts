import type { WorkflowStep } from "@mycellios/contracts";
import type { Prisma } from "@mycellios/db";
import { redactSensitiveText } from "@mycellios/logging";
import type { ExecutionRow } from "./workflows.js";

const replyKeyPrefix = "workflow-slack-reply:";
const replyThreadPattern = /^slack~([A-Za-z0-9_-]+):[CG][A-Z0-9]+:\d+\.\d+$/;
type ReplySource = Pick<ExecutionRow, "userId" | "spaceId" | "workflowId" | "version" | "slackReplyThreadId">;

async function authorizedReply(tx: Prisma.TransactionClient, run: ReplySource) {
  const threadId = run.slackReplyThreadId;
  const installationId = threadId?.match(replyThreadPattern)?.[1];
  if (!threadId || !installationId) return null;
  const scope = { userId: run.userId, spaceId: run.spaceId };
  const [installation, identity, workflow, owner] = await Promise.all([
    tx.messagingInstallation.findFirst({ where: { ...scope, id: installationId, provider: "slack" }, select: { id: true } }),
    tx.messagingIdentity.findFirst({ where: { ...scope, installationId, provider: "slack" }, select: { id: true } }),
    tx.workflow.findFirst({ where: { ...scope, id: run.workflowId, version: run.version, active: true, archivedAt: null }, select: { id: true } }),
    tx.spaceMember.findFirst({ where: { ...scope, role: "owner" }, select: { id: true } }),
  ]);
  return installation && identity && workflow && owner ? { ...scope, threadId } : null;
}

/** Returns undefined for ordinary outbox rows and null for a revoked reply. */
export async function authorizeMentionsReplyDelivery(
  tx: Prisma.TransactionClient,
  row: { idempotencyKey: string; threadId: string | null },
) {
  if (!row.idempotencyKey.startsWith(replyKeyPrefix)) return undefined;
  const source = await tx.workflowExecution.findFirst({
    where: { id: row.idempotencyKey.slice(replyKeyPrefix.length), status: "completed" },
    select: { userId: true, spaceId: true, workflowId: true, version: true, slackReplyThreadId: true },
  });
  return source && source.slackReplyThreadId === row.threadId ? authorizedReply(tx, source) : null;
}

/** The destination is server-owned. Only an explicit Output step is shared with Slack. */
export async function enqueueSlackWorkflowOutput(
  tx: Prisma.TransactionClient,
  run: ExecutionRow,
  steps: Record<string, WorkflowStep>,
): Promise<boolean> {
  const text = run.graph.nodes.flatMap(node => {
    const step = steps[node.id];
    return node.kind === "output" && !node.outputDestination && step?.status === "completed" && step.output
      ? [step.output]
      : [];
  }).join("\n\n").trim();
  if (!text) return false;
  const target = await authorizedReply(tx, run);
  if (!target) return false;
  const body = redactSensitiveText(text).slice(0, 3500).replaceAll("<", "‹").replaceAll(">", "›");
  const result = await tx.messagingOutbound.createMany({
    data: { idempotencyKey: `${replyKeyPrefix}${run.id}`, kind: "group", threadId: target.threadId, body },
    skipDuplicates: true,
  });
  return result.count > 0;
}
