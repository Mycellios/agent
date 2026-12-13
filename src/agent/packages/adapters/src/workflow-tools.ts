import { createHash } from "node:crypto";
import type { ConnectorTool } from "@mycellios/adapter-kit";
import { WorkflowGraphSchema, workflowPlan, type MessageBlock } from "@mycellios/contracts";
import { eventWaitState, openEventWaitInTransaction, withTransactionRetry, type PrismaClient } from "@mycellios/db";
import { z } from "zod";
import {
  createWorkflowExecution,
  ownedWorkflow,
  scheduledWorkflow,
  saveWorkflowRevision,
  snapshotWorkflow,
  workflowDto,
  workflowExecutionDto,
  type ExecutionRow,
  type WorkflowRow,
} from "./workflows.js";
import { nextCronDate } from "@mycellios/core";
import { resolveWorkflowAttachments, workflowAttachmentIds } from "./workflow-attachments.js";

export const WORKFLOW_TOOL_NAMES = ["list_workflows", "read_workflow_run", "save_workflow", "run_workflow"] as const;
const workflowKey = z.string().trim().min(1).max(160);
const listInput = z.object({ name: workflowKey.optional() });
const readInput = z.object({ executionId: workflowKey });

/** The Workflows page with this execution open, in the Mico's own app route. */
export function workflowExecutionLink(botId: string, workflowId: string, executionId: string) {
  const search = new URLSearchParams({ view: "workflows", workflow: workflowId, execution: executionId });
  return `/app/${encodeURIComponent(botId)}?${search}`;
}

/**
 * Whether the person's message asks to run this saved workflow by name. A mention, a question,
 * a negation, a quote or a code block is not an instruction; a conditional step ("if both match,
 * run X") is, and the Mico verifies the condition before calling run_workflow.
 */
export function requestedWorkflowRun(request: string, workflowName: string): boolean {
  const name = workflowName.normalize("NFKC").toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = request.normalize("NFKC").toLowerCase()
    .replace(/\r\n/g, "\n")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gmu, "")
    .replace(/^\s*>[^\n]*/gmu, "");
  const invoke = "(?:ejecuta(?:r)?|lanza(?:r)?|inicia(?:r)?|pasa(?:r)?|procesa(?:r)?|run|start|launch)";
  const prefix = "(?:(?:el flujo(?: de trabajo)?|el workflow|the workflow|flujo|workflow)\\s+)?";
  const target = "(?:[«\"“]" + name + "[»\"”]|" + name + ")";
  const end = "(?=$|\\s*[,.;!?]|\\s+(?:y|and|si|if|cuando|when|para|then)\\b)";
  const denied = new RegExp("\\b(?:no|nunca|never|do not|don't)\\s+(?:ejecutes?|lances?|inicies?|pases?|proceses?|run|start|launch)\\s+" + prefix + target + end, "u");
  if (denied.test(words)) return false;
  const command = new RegExp("^\\s*¿?(?:(?:sí|yes),\\s*)?(?:(?:por favor|please)[, ]+)?(?:(?:puedes|podrías|can you|could you)\\s+)?" + invoke + "\\s+" + prefix + target + end, "u");
  // The saved name must be the target of an affirmative instruction, not just a mention.
  const clauses = words.replace(/(por favor|please),\s+/gu, "$1 ")
    .split(/\r?\n|(?<=[.!?;])\s+|\s+(?:(?:y|and),?\s+(?=(?:si|if)\s)|(?:(?:y )?(?:luego|después)|(?:and )?then)\s+)/u);
  return clauses.some(clause => command.test(clause) ||
    command.test(clause.match(/^\s*(?:si|if|cuando|when|once)\s+[^,]+,\s*(.+)$/u)?.[1] ?? ""));
}
const saveInput = z.object({
  id: z.string().min(1).max(160).optional(),
  expectedVersion: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(160),
  graph: WorkflowGraphSchema,
  active: z.boolean().default(false),
});
const runInput = z.object({
  id: z.string().min(1).max(160),
  expectedVersion: z.number().int().positive(),
  triggerId: z.string().min(1).max(160),
});

function toolInputSchema(schema: z.ZodType) {
  // Providers take the parameter schema inline, so it needs no standalone dialect declaration.
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema, {
    io: "input",
    override: ({ jsonSchema }) => {
      // Keep argument shape and choices visible. The parsers still enforce length limits.
      delete jsonSchema.minLength;
      delete jsonSchema.maxLength;
      delete jsonSchema.maxItems;
    },
  });
  return parameters;
}

export const workflowTools: ConnectorTool[] = [
  {
    name: "list_workflows",
    description: "Find owned workflows by name. Returns graphs and versions.",
    readOnly: true,
    inputSchema: toolInputSchema(listInput),
  },
  {
    name: "read_workflow_run",
    description: "Read an owned workflow execution's status, error and completed outputs.",
    readOnly: true,
    inputSchema: toolInputSchema(readInput),
  },
  {
    name: "save_workflow",
    description:
      "Save on owner request. Include a trigger and an existing Mico. Branch on yes/no. Keep credentials out. Read and pass expectedVersion for edits. Saving never runs it.",
    inputSchema: toolInputSchema(saveInput),
  },
  {
    name: "run_workflow",
    description:
      "Run the workflow named by the owner. Check any condition on return. The result wakes this chat. Repeats reuse the execution. Mico permissions and billing apply.",
    inputSchema: toolInputSchema(runInput),
  },
];

export async function executeWorkflowTool(
  prisma: PrismaClient,
  actorInput: { userId: string; spaceId: string; botId?: string },
  name: string,
  input: unknown,
  effectKey: string,
  /** The fenced chat run that may start a workflow and wait for its result. */
  source?: Parameters<typeof openEventWaitInTransaction>[1],
) {
  const actor = { userId: actorInput.userId, spaceId: actorInput.spaceId };
  if (name === "list_workflows") {
    const { name: query } = listInput.parse(input ?? {});
    return (
      await prisma.$queryRaw<
        WorkflowRow[]
      >`SELECT * FROM workflows WHERE "userId"=${actor.userId} AND "spaceId"=${actor.spaceId} AND "archivedAt" IS NULL
          AND (${query ?? null}::text IS NULL OR strpos(lower(name), lower(${query ?? ""})) > 0)
          ORDER BY "updatedAt" DESC LIMIT 100`
    ).map(workflowDto);
  }
  if (name === "read_workflow_run") {
    const { executionId } = readInput.parse(input);
    const [execution] = await prisma.$queryRaw<ExecutionRow[]>`
      SELECT * FROM workflow_executions WHERE id=${executionId} AND "userId"=${actor.userId} AND "spaceId"=${actor.spaceId}
    `;
    if (!execution) throw new Error("Workflow execution unavailable");
    // Output steps are the result; a workflow without them reports its Mico steps.
    const outputNodes = execution.graph.nodes.filter(node =>
      node.kind === "output" && execution.steps[node.id]?.status === "completed");
    const resultNodes = outputNodes.length ? outputNodes : execution.graph.nodes.filter(node => node.kind === "agent");
    const outputs = resultNodes.slice(0, 8).flatMap(node => {
      const step = execution.steps[node.id];
      return step?.status === "completed" && step.output
        ? [{ nodeId: node.id, output: step.output.slice(0, 4_000) }] : [];
    });
    return {
      id: execution.id, workflowId: execution.workflowId, status: execution.status, error: execution.error, outputs,
      ...(actorInput.botId ? { link: workflowExecutionLink(actorInput.botId, execution.workflowId, execution.id) } : {}),
    };
  }
  if (name === "save_workflow") {
    const args = saveInput.parse(input);
    const triggers = args.graph.nodes.filter((node) => node.kind === "trigger");
    if (!triggers.length) throw new Error("A workflow needs a trigger");
    if (args.active && triggers.some(node => node.trigger === "slack"))
      throw new Error("The owner must activate Slack triggers in the Workflows editor.");
    for (const trigger of triggers) workflowPlan(args.graph, trigger.id);
    for (const id of new Set(args.graph.nodes.flatMap((node) => (node.botId ? [node.botId] : []))))
      if (
        !(await prisma.bot.findFirst({
          where: { id, ...actor, archivedAt: null },
          select: { id: true },
        }))
      )
        throw new Error("The selected Mico is unavailable in this Space");
    await resolveWorkflowAttachments(prisma, actor, workflowAttachmentIds(args.graph));
    const id =
      args.id ??
      `workflow-${createHash("sha256")
        .update(JSON.stringify([actor, effectKey]))
        .digest("hex")
        .slice(0, 32)}`;
    const nextRunAt = args.active
      ? (() => {
          const trigger = scheduledWorkflow(args.graph);
          return nextCronDate(trigger.cron!, new Date(), trigger.timezone || "UTC");
        })()
      : null;
    if (!args.id) {
      return prisma.$transaction(async tx => {
        await tx.$executeRaw`INSERT INTO workflows (id,"spaceId","userId",name,graph,active,"nextRunAt") VALUES (${id},${actor.spaceId},${actor.userId},${args.name},${JSON.stringify(args.graph)}::jsonb,${args.active},${nextRunAt}) ON CONFLICT (id) DO NOTHING`;
        const row = await ownedWorkflow(tx, actor, id);
        if (!row) throw new Error("Workflow unavailable");
        if (row.version === 1) await snapshotWorkflow(tx, row, true);
        return workflowDto(row);
      });
    } else {
      if (!args.expectedVersion)
        throw new Error("Read the saved workflow and provide expectedVersion");
      const expectedVersion = args.expectedVersion;
      const changed = await prisma.$transaction(tx => saveWorkflowRevision(tx, actor, {
        ...args, id, expectedVersion, nextRunAt,
      }));
      if (!changed)
        throw new Error("The workflow changed or is unavailable. Reload before editing.");
    }
    const row = await ownedWorkflow(prisma, actor, id);
    if (!row) throw new Error("Workflow unavailable");
    return workflowDto(row);
  }
  if (name === "run_workflow") {
    if (!source) throw new Error("Workflow execution needs the owner's direct request in a Mico conversation");
    const args = runInput.parse(input);
    return withTransactionRetry(() => prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`work:${actor.spaceId}:${actor.userId}`}, 0))`;
      // The person's own message authorizes the run: this turn's, or the one whose work returns here.
      const origin = await tx.run.findFirst({
        where: { ...actor, taskId: source.taskId, botId: source.botId, threadId: source.threadId,
          trigger: { in: ["user", "follow_up"] }, requestedByUserId: null, sourceMessageId: { not: null },
          OR: [{ id: source.id }, { status: { in: ["completed", "failed"] }, task: { parentTaskId: null, returnRunId: source.id } }],
        }, select: { id: true, sourceMessageId: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const request = origin?.sourceMessageId ? await tx.message.findFirst({
        where: { id: origin.sourceMessageId, threadId: source.threadId, role: "user", authorUserId: null },
        select: { id: true, createdAt: true, blocks: true },
      }) : null;
      if (!request) throw new Error("No original owner request can authorize this workflow");
      const flow = (
        await tx.$queryRaw<
          WorkflowRow[]
        >`SELECT * FROM workflows WHERE id=${args.id} AND "spaceId"=${actor.spaceId} AND "userId"=${actor.userId} AND "archivedAt" IS NULL FOR UPDATE`
      )[0];
      const words = (request.blocks as MessageBlock[]).flatMap(block => block.kind === "text" ? [block.text] : []).join("\n");
      if (!flow || !requestedWorkflowRun(words, flow.name))
        throw new Error("The owner must request execution of this workflow by name");
      // One execution per request and workflow: a repeat reads it instead of starting another.
      const existing = await tx.task.findFirst({ where: { ...actor, parentTaskId: source.taskId,
        delegationKey: { startsWith: "event-wait:" }, workPlan: { path: ["workflowId"], equals: flow.id } },
        select: { id: true, workPlan: true, delegationState: true },
      });
      const priorWait = eventWaitState(existing?.workPlan);
      if (existing && priorWait?.workflowExecutionId) {
        const [execution] = await tx.$queryRaw<ExecutionRow[]>`
          SELECT * FROM workflow_executions WHERE id=${priorWait.workflowExecutionId} AND "workflowId"=${flow.id}
          AND "userId"=${actor.userId} AND "spaceId"=${actor.spaceId}`;
        if (!execution) throw new Error("The previous execution is unavailable. It was not started again.");
        return { ...workflowExecutionDto(execution), waitId: existing.id, replayed: true,
          waitingForTasks: existing.delegationState === "waiting_event" && !priorWait.closedAt,
          link: workflowExecutionLink(source.botId, flow.id, execution.id) };
      }
      if (await tx.task.count({ where: { ...actor, parentTaskId: source.taskId, returnedToParentAt: null } }))
        throw new Error("This request still has unreported dependencies. Check their results on the automatic return before launching the workflow.");
      if (flow.version !== args.expectedVersion) throw new Error("Reload the saved workflow before executing it");
      // On a return, the version the person named must already have existed when they asked.
      if (origin?.id !== source.id && flow.updatedAt > request.createdAt && !await tx.workflowVersion.findFirst({
        where: { ...actor, workflowId: flow.id, version: flow.version, createdAt: { lte: request.createdAt } },
        select: { version: true },
      })) throw new Error("This saved workflow changed after the original request. Ask the owner to confirm its new version.");
      const matchingNames = await tx.workflow.count({ where: { ...actor, archivedAt: null, name: { equals: flow.name, mode: "insensitive" } } });
      if (matchingNames !== 1) throw new Error("Several saved workflows have this name. Ask the owner which one to run.");
      const key = createHash("sha256").update(JSON.stringify([source.taskId, request.id, flow.id])).digest("hex");
      const execution = await createWorkflowExecution(tx, flow, args.triggerId, `tool:${key}`);
      const wait = await openEventWaitInTransaction(tx, source, {
        key, workflowExecutionId: execution.id,
        note: `Read workflow execution ${execution.id} with read_workflow_run. Check its status and outputs against the original request, then report the outcome with the execution link. Do not start it again.`,
      });
      return { ...workflowExecutionDto(execution), ...wait, link: workflowExecutionLink(source.botId, flow.id, execution.id) };
    }, { maxWait: 5000, timeout: 20000 }));
  }
  throw new Error("Unknown workflow tool");
}
