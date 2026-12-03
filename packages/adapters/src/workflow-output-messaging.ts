import type { WorkflowOutputDestination, WorkflowOutputDestinationOption, WorkflowStep } from "@mycellios/contracts";
import { WorkflowGraphSchema } from "@mycellios/contracts";
import { sanitizeMessagingLabel } from "@mycellios/core";
import type { Prisma } from "@mycellios/db";
import { redactSensitiveText } from "@mycellios/logging";
import type { ExecutionRow } from "./workflows.js";

type Scope = { userId: string; spaceId: string };
const outputKeyPrefix = "workflow-output:";
const telegramProvider = /^telegram(?:-[a-z0-9]+)?$/;

export const workflowOutputDestinationError = "A workflow messaging destination is no longer authorized in this Space.";
const destinationKey = ({ kind, id }: WorkflowOutputDestination) => `${kind}:${id}`;

/** Resolve only owner-approved bindings. Provider credentials never leave the messaging surface. */
async function resolveDestinations(
  tx: Prisma.TransactionClient,
  { userId, spaceId }: Scope,
  refs?: readonly WorkflowOutputDestination[],
) {
  const resolved = new Map<string, WorkflowOutputDestinationOption & { threadId: string; platform: string }>();
  if (refs?.length === 0) return resolved;
  const scope = { userId, spaceId };
  const owner = await tx.spaceMember.findFirst({ where: { ...scope, role: "owner" }, select: { id: true } });
  if (!owner) return resolved;
  const [identities, installations, bots] = await Promise.all([
    tx.messagingIdentity.findMany({
      where: { ...scope, OR: [{ provider: "slack" }, { provider: "telegram" }, { provider: { startsWith: "telegram-" } }] },
      select: { id: true, provider: true, address: true, botId: true, dmThreadId: true, installationId: true },
    }),
    tx.messagingInstallation.findMany({ where: { ...scope, provider: "slack" }, select: { id: true, botId: true } }),
    tx.bot.findMany({ where: { ...scope, archivedAt: null }, select: { id: true } }),
  ]);
  const botIds = new Set(bots.map(bot => bot.id));
  const slackInstalls = new Map(installations.map(installation => [installation.id, installation.botId]));
  const linked = new Map(identities.filter(identity => botIds.has(identity.botId) && (
    identity.provider === "slack"
      ? identity.installationId && slackInstalls.get(identity.installationId) === identity.botId
      : !identity.installationId && telegramProvider.test(identity.provider)
  )).map(identity => [identity.id, identity]));
  if (!linked.size) return resolved;

  const remember = (option: WorkflowOutputDestinationOption, threadId: string, platform: string) => {
    if (!refs || refs.some(ref => ref.kind === option.kind && ref.id === option.id))
      resolved.set(destinationKey(option), { ...option, threadId, platform });
  };
  for (const identity of linked.values()) {
    if (telegramProvider.test(identity.provider) && /^\d{1,20}$/.test(identity.address) &&
        identity.dmThreadId === `${identity.provider}:${identity.address}`) {
      remember({ id: identity.id, kind: "direct", provider: "telegram", label: identity.address }, identity.dmThreadId, identity.provider);
    }
  }
  const channelIds = refs?.filter(ref => ref.kind === "channel").map(ref => ref.id);
  if (channelIds?.length === 0) return resolved;
  const members = await tx.messagingChannelMember.findMany({
    where: { ...(channelIds ? { id: { in: channelIds } } : {}), status: "approved", identityId: { in: [...linked.keys()] } },
    orderBy: { id: "asc" },
    select: { id: true, identityId: true, address: true, channel: { select: { provider: true, name: true, threadId: true } } },
  });
  for (const member of members) {
    const identity = linked.get(member.identityId ?? "");
    const { channel } = member;
    if (!identity || member.address !== identity.address || channel.provider !== identity.provider) continue;
    const prefix = identity.provider === "slack" ? `slack~${identity.installationId}:` : `${identity.provider}:`;
    if (!channel.threadId.startsWith(prefix)) continue;
    const address = channel.threadId.slice(prefix.length);
    const slack = identity.provider === "slack";
    if (!(slack ? /^[CG][A-Z0-9]{1,31}:(?:\d{1,16}\.\d{1,10})?$/ : /^-\d{1,20}(?::\d{1,20})?$/).test(address)) continue;
    remember({
      id: member.id, kind: "channel", provider: slack ? "slack" : "telegram",
      label: sanitizeMessagingLabel(channel.name ?? "") || address.replace(/:$/, ""),
    }, channel.threadId, identity.provider);
  }
  return resolved;
}

export async function workflowOutputDestinations(
  tx: Prisma.TransactionClient,
  scope: Scope,
  platforms: readonly string[],
): Promise<WorkflowOutputDestinationOption[]> {
  if (!platforms.length) return [];
  const options = await resolveDestinations(tx, scope);
  return [...options.values()].filter(option => platforms.includes(option.platform))
    .map(({ id, kind, provider, label }) => ({ id, kind, provider, label }));
}

export async function workflowOutputDestinationsAuthorized(
  tx: Prisma.TransactionClient, scope: Scope, refs: readonly WorkflowOutputDestination[], platforms: readonly string[],
): Promise<boolean> {
  const options = await resolveDestinations(tx, scope, refs);
  return refs.every(ref => platforms.includes(options.get(destinationKey(ref))?.platform ?? ""));
}

/** A null result fails the execution before any Output is queued. */
export async function enqueueWorkflowMessagingOutputs(
  tx: Prisma.TransactionClient, run: ExecutionRow, steps: Record<string, WorkflowStep>,
): Promise<boolean | null> {
  const outputs = run.graph.nodes.flatMap(node => {
    const step = steps[node.id];
    return node.kind === "output" && node.outputDestination && step?.status === "completed" && step.deliverOutput && step.output?.trim()
      ? [{ id: node.id, ref: node.outputDestination, text: step.output.trim() }] : [];
  });
  if (!outputs.length) return false;
  const scope = { userId: run.userId, spaceId: run.spaceId };
  const current = await tx.workflow.findFirst({
    where: { ...scope, id: run.workflowId, version: run.version, archivedAt: null }, select: { id: true },
  });
  if (!current) return null;
  const authorized = await resolveDestinations(tx, scope, outputs.map(output => output.ref));
  const rows = [];
  for (const output of outputs) {
    const destination = authorized.get(destinationKey(output.ref));
    if (!destination) return null;
    const body = redactSensitiveText(output.text).slice(0, 3500);
    rows.push({
      idempotencyKey: `${outputKeyPrefix}${run.id}:${output.id}`,
      kind: "workflow-output",
      threadId: destination.threadId,
      body: destination.platform === "slack" ? body.replaceAll("<", "‹").replaceAll(">", "›") : body,
    });
  }
  await tx.messagingOutbound.createMany({ data: rows, skipDuplicates: true });
  return true;
}

export async function authorizeWorkflowOutputDelivery(
  tx: Prisma.TransactionClient,
  row: { idempotencyKey: string; threadId: string | null },
  platforms: readonly string[],
) {
  const match = /^workflow-output:([a-f0-9-]{36}):(.+)$/s.exec(row.idempotencyKey);
  if (!match || !row.threadId) return null;
  const source = await tx.workflowExecution.findFirst({
    where: { id: match[1]!, status: "completed" },
    select: { graph: true, userId: true, spaceId: true, workflowId: true, version: true },
  });
  if (!source) return null;
  const graph = WorkflowGraphSchema.safeParse(source.graph);
  const ref = graph.success
    ? graph.data.nodes.find(node => node.id === match[2] && node.kind === "output")?.outputDestination
    : undefined;
  if (!ref) return null;
  const scope = { userId: source.userId, spaceId: source.spaceId };
  const current = await tx.workflow.findFirst({
    where: { ...scope, id: source.workflowId, version: source.version, archivedAt: null }, select: { id: true },
  });
  if (!current) return null;
  const targets = await resolveDestinations(tx, scope, [ref]);
  const target = targets.get(destinationKey(ref));
  return target?.threadId === row.threadId && platforms.includes(target.platform) ? { ...scope, threadId: target.threadId } : null;
}
