import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { MessagingInboundMessage } from "@mycellios/adapter-kit";
import { createWorkflowExecution, type WorkflowRow } from "@mycellios/adapters";
import { workflowPlan, type WorkflowGraph } from "@mycellios/contracts";
import { runAsTenant, type Prisma, type PrismaClient } from "@mycellios/db";
import { redactSensitiveText } from "@mycellios/logging";
import { formatUntrustedDeliveryPayload } from "./webhook-inbound.js";

export const slackWorkflowNoncePrefix = "workflow-slack:";
const teamId = /^T[A-Z0-9]{1,31}$/;
const channelId = /^[CG][A-Z0-9]{1,31}$/;
const messageTs = /^\d{1,16}\.\d{1,10}$/;
type Owner = { userId: string; spaceId: string };

function slackGraphMatch(workspaceId: string, channel: string) {
  return JSON.stringify({ nodes: [{
    kind: "trigger", trigger: "slack", slackWorkspaceId: workspaceId, slackChannelId: channel,
  }] });
}

export async function validateSlackWorkflowActivation(
  tx: Prisma.TransactionClient, { userId, spaceId }: Owner, workflowId: string, graph: WorkflowGraph,
) {
  const owner = { userId, spaceId };
  const triggers = graph.nodes.filter(node => node.kind === "trigger" && node.trigger === "slack");
  if (!triggers.length) return;
  const [trigger] = triggers;
  const workspaceId = trigger?.slackWorkspaceId;
  const channel = trigger?.slackChannelId;
  if (!trigger || triggers.length !== 1 || graph.nodes.some(node => node.kind === "trigger" && node.trigger === "schedule") ||
      !workspaceId || !teamId.test(workspaceId) || !channel || !channelId.test(channel)) {
    throw new ORPCError("BAD_REQUEST", { message: "Use one Slack trigger with a workspace and channel ID, without a schedule." });
  }
  try {
    if (!workflowPlan(graph, trigger.id).some(node => node.kind === "output")) {
      throw new Error("Connect the Slack trigger to an Output step for its reply.");
    }
  } catch (error) {
    throw new ORPCError("BAD_REQUEST", { message: error instanceof Error ? error.message : "Invalid Slack workflow" });
  }
  const [installation] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM messaging_installations WHERE provider='slack' AND "workspaceId"=${workspaceId}
      AND "userId"=${owner.userId} AND "spaceId"=${owner.spaceId} FOR UPDATE`;
  const membership = await tx.spaceMember.findFirst({ where: { ...owner, role: "owner" }, select: { id: true } });
  if (!installation || !membership) {
    throw new ORPCError("FORBIDDEN", { message: "Connect Slack to this Space as its owner before activating this workflow." });
  }
  const linked = await tx.messagingIdentity.findFirst({
    where: { ...owner, installationId: installation.id, provider: "slack" }, select: { id: true },
  });
  if (!linked) throw new ORPCError("BAD_REQUEST", { message: "Link your Slack account to this installation before activating this workflow." });
  const [existing] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM workflows WHERE active=true AND "archivedAt" IS NULL AND id<>${workflowId}
      AND "userId"=${owner.userId} AND "spaceId"=${owner.spaceId}
      AND graph @> ${slackGraphMatch(workspaceId, channel)}::jsonb LIMIT 1`;
  if (existing) throw new ORPCError("CONFLICT", { message: "This Slack channel already has an active workflow." });
}

/** Called only with a normalized event from the verified installation webhook. */
export async function receiveSlackWorkflowMention(prisma: PrismaClient, event: MessagingInboundMessage): Promise<boolean> {
  const { installationId, installationSpaceId, installationBotId, workspaceId } = event;
  if (event.provider !== "slack" || event.kind !== "mention" || event.isDirect || event.senderIsBot ||
      !installationId || !installationSpaceId || !installationBotId || !workspaceId || !teamId.test(workspaceId)) return false;

  const prefix = `slack~${installationId}:`;
  const [, rawChannel, incomingThread] = event.threadId.split(":");
  const ts = event.handle.startsWith(`${workspaceId}:`) ? event.handle.slice(workspaceId.length + 1) : "";
  const replyTs = event.replyThreadId ?? ts;
  if (!event.threadId.startsWith(prefix) || !rawChannel || !channelId.test(rawChannel) ||
      !messageTs.test(ts) || !messageTs.test(replyTs) ||
      (incomingThread && !messageTs.test(incomingThread)) || !event.content.trim()) return false;
  const installation = await prisma.messagingInstallation.findFirst({
    where: { id: installationId, provider: "slack", workspaceId, spaceId: installationSpaceId, botId: installationBotId },
    select: { userId: true, spaceId: true },
  });
  if (!installation) return false;
  const scope: Owner = installation;
  const nonce = slackWorkflowNoncePrefix + createHash("sha256")
    .update(JSON.stringify([installationId, rawChannel, ts])).digest("hex");
  const payload = redactSensitiveText(formatUntrustedDeliveryPayload("Slack mention", { text: event.content.slice(0, 8000) }));
  return runAsTenant(scope, () => prisma.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM messaging_installations WHERE id=${installationId} AND provider='slack'
        AND "workspaceId"=${workspaceId} AND "userId"=${scope.userId} AND "spaceId"=${scope.spaceId} FOR UPDATE`;
    if (!locked) return false;
    const [linked, owner] = await Promise.all([
      tx.messagingIdentity.findFirst({
        where: { ...scope, provider: "slack", installationId, address: event.from }, select: { id: true },
      }),
      tx.spaceMember.findFirst({ where: { ...scope, role: "owner" }, select: { id: true } }),
    ]);
    if (!linked || !owner) return false;
    if (await tx.workflowExecution.findFirst({ where: { ...scope, clientNonce: nonce }, select: { id: true } })) return true;
    const [workflow] = await tx.$queryRaw<WorkflowRow[]>`
      SELECT * FROM workflows WHERE active=true AND "archivedAt" IS NULL AND "nextRunAt" IS NULL
        AND "spaceId"=${scope.spaceId} AND "userId"=${scope.userId}
        AND graph @> ${slackGraphMatch(workspaceId, rawChannel)}::jsonb LIMIT 1 FOR UPDATE`;
    if (!workflow) return false;
    const trigger = workflow.graph.nodes.find(node => node.kind === "trigger" && node.trigger === "slack" &&
      node.slackWorkspaceId === workspaceId && node.slackChannelId === rawChannel);
    if (!trigger) return false;
    const open = await tx.workflowExecution.count({ where: { ...scope, workflowId: workflow.id, status: { in: ["queued", "running"] } } });
    if (open) return true;
    const recent = await tx.workflowExecution.count({ where: {
      ...scope, workflowId: workflow.id, clientNonce: { startsWith: slackWorkflowNoncePrefix },
      createdAt: { gt: new Date(Date.now() - 3600_000) },
    } });
    if (recent >= 60) return true;
    await createWorkflowExecution(tx, workflow, trigger.id, nonce, payload, `${prefix}${rawChannel}:${replyTs}`);
    return true;
  }));
}
