import type { WorkflowStep } from "@mycellios/contracts";
import type { Prisma } from "@mycellios/db";
import { redactSensitiveText } from "@mycellios/logging";
import type { ExecutionRow } from "./workflows.js";

/** The destination is server-owned. Only an explicit Output step is shared with Slack. */
export async function enqueueSlackWorkflowOutput(
  tx: Prisma.TransactionClient,
  run: ExecutionRow,
  steps: Record<string, WorkflowStep>,
): Promise<boolean> {
  const threadId = run.slackReplyThreadId;
  const installationId = threadId?.match(/^slack~([A-Za-z0-9_-]+):[CG][A-Z0-9]+:\d+\.\d+$/)?.[1];
  if (!threadId || !installationId) return false;
  const text = run.graph.nodes.flatMap(node => {
    const step = steps[node.id];
    return node.kind === "output" && step?.status === "completed" && step.output
      ? [step.output]
      : [];
  }).join("\n\n").trim();
  if (!text) return false;
  const scope = { userId: run.userId, spaceId: run.spaceId };
  const [installation, workflow, owner] = await Promise.all([
    tx.messagingInstallation.findFirst({ where: { ...scope, id: installationId, provider: "slack" }, select: { id: true } }),
    tx.workflow.findFirst({ where: { ...scope, id: run.workflowId, version: run.version, active: true, archivedAt: null }, select: { id: true } }),
    tx.spaceMember.findFirst({ where: { ...scope, role: "owner" }, select: { id: true } }),
  ]);
  if (!installation || !workflow || !owner) return false;
  const body = redactSensitiveText(text).slice(0, 3500).replaceAll("<", "‹").replaceAll(">", "›");
  const result = await tx.messagingOutbound.createMany({
    data: { idempotencyKey: `workflow-slack-reply:${run.id}`, kind: "group", threadId, body },
    skipDuplicates: true,
  });
  return result.count > 0;
}
