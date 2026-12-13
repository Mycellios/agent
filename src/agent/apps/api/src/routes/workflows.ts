import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  createWorkflowExecution,
  decideWorkflowApproval,
  ownedWorkflow,
  restartWorkflowExecution,
  workflowRestartNoncePrefix,
  scheduledWorkflow,
  saveWorkflowRevision,
  restoreWorkflowVersion,
  snapshotWorkflow,
  workflowDto,
  workflowExecutionDto,
  resolveWorkflowAttachments,
  workflowAttachmentIds,
  workflowOutputDestinationError,
  workflowOutputDestinations,
  workflowOutputDestinationsAuthorized,
  waitingWorkflowVideo,
  recordWorkflowVideoQuote,
  workflowVideoContext,
  workflowVideoProvider,
} from "@mycellios/adapters";
import type { ExecutionRow, WorkflowRow } from "@mycellios/adapters";
import { ATTACHMENT_STORED_MIME_TYPES, ATTACHMENT_MAX_BYTES, attachmentMaxBytes, workflowBindingsNeeded, type Actor, type WorkflowGraph, type WorkflowOutputDestination } from "@mycellios/contracts";
import { AttachmentValidationError, nextCronDate } from "@mycellios/core";
import { type Prisma, stopWorkflowExecution } from "@mycellios/db";
import type { RouterContext } from "./context.js";
import { replaceWorkflowWebhook, revokeWorkflowWebhook, workflowWebhookPath } from "../workflow-webhooks.js";
import { slackWorkflowNoncePrefix, validateSlackWorkflowActivation } from "../workflow-slack.js";
import { exportWorkflowDraft, importWorkflowDraft } from "../workflow-transfer.js";

export function workflowsRoutes({ deps, repos, authed }: RouterContext) {
  const videoDeps = { prisma: deps.prisma, secretStore: deps.secrets, fetch: deps.modelConnectionFetch };
  const platforms = deps.messaging?.enabled
    ? deps.messaging.providers.filter(provider => provider !== "slack" || Boolean(deps.messagingInstallations))
    : [];
  const outputRefs = (graph: WorkflowGraph) => graph.nodes.flatMap(node => node.outputDestination ? [node.outputDestination] : []);

  async function validateOutputs(
    tx: Prisma.TransactionClient,
    actor: Pick<Actor, "userId" | "spaceId">,
    refs: WorkflowOutputDestination[],
  ) {
    if (!(await workflowOutputDestinationsAuthorized(tx, actor, refs, platforms))) {
      throw new ORPCError("BAD_REQUEST", { message: workflowOutputDestinationError });
    }
  }

  const transferDeps = { ...deps, maxUploadSizeBytes: attachmentMaxBytes(deps.env) };
  async function checkedAttachments<T>(resolve: () => Promise<T>) {
    try {
      return await resolve();
    } catch (error) {
      if (error instanceof AttachmentValidationError) throw new ORPCError("BAD_REQUEST", { message: error.message });
      throw error;
    }
  }
  async function validateGraph(actor: Parameters<typeof repos.getBot>[0], graph: WorkflowGraph) {
    for (const id of new Set(graph.nodes.flatMap((node) => (node.botId ? [node.botId] : []))))
      await repos.getBot(actor, id);
    await checkedAttachments(() =>
      resolveWorkflowAttachments(deps.prisma, actor, workflowAttachmentIds(graph), transferDeps.maxUploadSizeBytes));
  }
  return {
    workflows: {
      available: authed.workflows.available.handler(() => ({ enabled: true as const })),
      outputDestinations: authed.workflows.outputDestinations.handler(({ context }) =>
        workflowOutputDestinations(deps.prisma, context.actor, platforms)),
      exportDraft: authed.workflows.exportDraft.handler(({ context, input }) =>
        checkedAttachments(() => exportWorkflowDraft(transferDeps, context.actor, input))),
      importDraft: authed.workflows.importDraft.handler(({ context, input }) =>
        importWorkflowDraft(transferDeps, context.actor, input.draft)),
      attachmentOptions: authed.workflows.attachmentOptions.handler(async ({ context, input }) => {
        const scope = { userId: context.actor.userId, spaceId: context.actor.spaceId, groupId: null, memberUserId: null };
        const select = { id: true, name: true } as const;
        const [recent, selected] = await Promise.all([
          deps.prisma.artifact.findMany({
            where: { ...scope, size: { gt: 0, lte: Math.min(ATTACHMENT_MAX_BYTES, transferDeps.maxUploadSizeBytes) },
              mimeType: { in: [...ATTACHMENT_STORED_MIME_TYPES] } },
            orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 60, select,
          }),
          input.selected.length ? deps.prisma.artifact.findMany({
            where: { ...scope, id: { in: input.selected }, size: { gt: 0 } }, select,
          }) : [],
        ]);
        return [...new Map([...selected, ...recent].map(row => [row.id, row])).values()];
      }),
      list: authed.workflows.list.handler(async ({ context }) => {
        const rows = await deps.prisma.$queryRaw<
          WorkflowRow[]
        >`SELECT * FROM workflows WHERE "userId"=${context.actor.userId} AND "spaceId"=${context.actor.spaceId} AND "archivedAt" IS NULL ORDER BY "updatedAt" DESC LIMIT 100`;
        return rows.map(workflowDto);
      }),
      create: authed.workflows.create.handler(async ({ context, input }) => {
        await validateGraph(context.actor, input.graph);
        const id = input.id ?? randomUUID();
        return deps.prisma.$transaction(async tx => {
          await validateOutputs(tx, context.actor, outputRefs(input.graph));
          await tx.$executeRaw`INSERT INTO workflows (id,"spaceId","userId",name,graph) VALUES (${id},${context.actor.spaceId},${context.actor.userId},${input.name},${JSON.stringify(input.graph)}::jsonb) ON CONFLICT (id) DO NOTHING`;
          const row = await ownedWorkflow(tx, context.actor, id);
          if (!row) throw new ORPCError("CONFLICT");
          if (row.version === 1) await snapshotWorkflow(tx, row, true);
          return workflowDto(row);
        });
      }),
      save: authed.workflows.save.handler(async ({ context, input }) => {
        const flow = await ownedWorkflow(deps.prisma, context.actor, input.id);
        if (!flow) throw new ORPCError("NOT_FOUND");
        await validateGraph(context.actor, input.graph);
        let next: Date | null = null;
        if (input.active && !input.graph.nodes.some(node => node.kind === "trigger" && node.trigger === "slack")) {
          try {
            const trigger = scheduledWorkflow(input.graph);
            const old = flow.graph.nodes.find(
              (node) => node.kind === "trigger" && node.trigger === "schedule",
            );
            next =
              flow.active &&
              old?.cron === trigger.cron &&
              old?.timezone === trigger.timezone &&
              flow.nextRunAt
                ? flow.nextRunAt
                : nextCronDate(trigger.cron!, new Date(), trigger.timezone || "UTC");
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Invalid schedule",
            });
          }
        }
        const saved = await deps.prisma.$transaction(async tx => {
          // Pausing must still work if an existing destination was revoked.
          const previous = new Map(flow.graph.nodes.map(node => [node.id, node.outputDestination]));
          const refs = input.active ? outputRefs(input.graph) : input.graph.nodes.flatMap(node => {
            const ref = node.outputDestination;
            const old = previous.get(node.id);
            return ref && (old?.kind !== ref.kind || old.id !== ref.id) ? [ref] : [];
          });
          await validateOutputs(tx, context.actor, refs);
          if (input.active) {
            const bindings = workflowBindingsNeeded(input.graph);
            if (bindings.micos.length || bindings.channels.length)
              throw new ORPCError("BAD_REQUEST", { message: "Choose the Micos and channels before activating the workflow." });
            await validateSlackWorkflowActivation(tx, context.actor, input.id, input.graph);
          }
          return saveWorkflowRevision(tx, context.actor, { ...input, nextRunAt: next });
        });
        if (!saved)
          throw new ORPCError("CONFLICT", {
            message: "This workflow changed on another device. Reload it before saving.",
          });
        return workflowDto(saved);
      }),
      archive: authed.workflows.archive.handler(async ({ context, input }) => {
        const flow = await ownedWorkflow(deps.prisma, context.actor, input.id);
        if (!flow) throw new ORPCError("NOT_FOUND");
        await deps.prisma
          .$executeRaw`UPDATE workflows SET "archivedAt"=now(),active=false,"nextRunAt"=NULL WHERE id=${flow.id} AND "userId"=${context.actor.userId} AND "spaceId"=${context.actor.spaceId}`;
        return { ok: true as const };
      }),
      execute: authed.workflows.execute.handler(async ({ context, input }) => {
        if (["workflow-event:", slackWorkflowNoncePrefix, workflowRestartNoncePrefix].some(prefix => input.clientNonce.startsWith(prefix))) throw new ORPCError("BAD_REQUEST", { message: "Reserved execution nonce" });
        return deps.prisma.$transaction(async (tx) => {
          const flow = (
            await tx.$queryRaw<
              WorkflowRow[]
            >`SELECT * FROM workflows WHERE id=${input.id} AND "userId"=${context.actor.userId} AND "spaceId"=${context.actor.spaceId} AND "archivedAt" IS NULL FOR UPDATE`
          )[0];
          if (!flow) throw new ORPCError("NOT_FOUND");
          const replay = (
            await tx.$queryRaw<
              ExecutionRow[]
            >`SELECT * FROM workflow_executions WHERE "spaceId"=${context.actor.spaceId} AND "userId"=${context.actor.userId} AND "clientNonce"=${input.clientNonce}`
          )[0];
          if (replay) {
            if (replay.workflowId !== flow.id) throw new ORPCError("CONFLICT");
            return workflowExecutionDto(replay);
          }
          if (flow.version !== input.expectedVersion)
            throw new ORPCError("CONFLICT", {
              message: "Save or reload this workflow before running it",
            });
          const bindings = workflowBindingsNeeded(flow.graph);
          if (bindings.micos.length || bindings.channels.length)
            throw new ORPCError("BAD_REQUEST", { message: "Choose the Micos and channels before running the workflow." });
          try {
            return workflowExecutionDto(
              await createWorkflowExecution(tx, flow, input.triggerId, input.clientNonce),
            );
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Invalid workflow",
            });
          }
        });
      }),
      restart: authed.workflows.restart.handler(async ({ context, input }) => {
        const result = await restartWorkflowExecution(deps.prisma, context.actor, input);
        if (result === "not_found") throw new ORPCError("NOT_FOUND");
        if (result === "conflict") throw new ORPCError("CONFLICT", { message: "Reload the saved workflow and wait for any previous work to stop." });
        if (result === "unavailable") throw new ORPCError("BAD_REQUEST", { message: "This step does not have the saved results needed to restart." });
        return workflowExecutionDto(result);
      }),
      runs: authed.workflows.runs.handler(async ({ context, input }) => {
        if (!(await ownedWorkflow(deps.prisma, context.actor, input.id)))
          throw new ORPCError("NOT_FOUND");
        // The latest 20, plus an older execution of this owned workflow that a chat link opens.
        return (
          await deps.prisma.$queryRaw<
            ExecutionRow[]
          >`WITH recent AS (
              SELECT * FROM workflow_executions
              WHERE "workflowId"=${input.id} AND "userId"=${context.actor.userId} AND "spaceId"=${context.actor.spaceId}
              ORDER BY "createdAt" DESC LIMIT 20
            )
            SELECT * FROM recent
            UNION ALL
            SELECT * FROM workflow_executions
            WHERE id=${input.executionId ?? ""} AND "workflowId"=${input.id}
              AND "userId"=${context.actor.userId} AND "spaceId"=${context.actor.spaceId}
              AND NOT EXISTS (SELECT 1 FROM recent WHERE recent.id=workflow_executions.id)
            ORDER BY "createdAt" DESC`
        ).map(workflowExecutionDto);
      }),
      webhook: authed.workflows.webhook.handler(async ({ context, input }) => {
        const { spaceId, userId } = context.actor;
        if (!(await ownedWorkflow(deps.prisma, context.actor, input.id))) throw new ORPCError("NOT_FOUND");
        const row = await deps.prisma.workflowWebhook.findFirst({
          where: { workflowId: input.id, spaceId, userId }, select: { version: true },
        });
        return { version: row?.version ?? null, path: workflowWebhookPath(input.id) };
      }),
      rotateWebhook: authed.workflows.rotateWebhook.handler(async ({ context, input }) => {
        const { spaceId, userId } = context.actor;
        if (!(await ownedWorkflow(deps.prisma, context.actor, input.id))) throw new ORPCError("NOT_FOUND");
        const result = await replaceWorkflowWebhook(deps, input.id, input.expectedVersion, {
          operationId: "workflows.rotateWebhook", traceId: "workflows.rotateWebhook", userId, spaceId,
          signal: context.signal ?? new AbortController().signal,
        }).catch((error: unknown) => {
          if (error instanceof Error && error.message === "Add exactly one webhook trigger.")
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          throw error;
        });
        if (!result) throw new ORPCError("CONFLICT", { message: "Reload the saved workflow before enabling its webhook." });
        return result;
      }),
      revokeWebhook: authed.workflows.revokeWebhook.handler(async ({ context, input }) => {
        if (!(await revokeWorkflowWebhook(deps.prisma, input.id, context.actor))) throw new ORPCError("NOT_FOUND");
        return { ok: true as const };
      }),
      versions: authed.workflows.versions.handler(async ({ context, input }) => {
        if (!(await ownedWorkflow(deps.prisma, context.actor, input.id))) throw new ORPCError("NOT_FOUND");
        const rows = await deps.prisma.workflowVersion.findMany({
          where: { workflowId: input.id, spaceId: context.actor.spaceId, userId: context.actor.userId },
          select: { version: true, name: true, createdAt: true }, orderBy: { version: "desc" }, take: 50,
        });
        return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
      }),
      restoreVersion: authed.workflows.restoreVersion.handler(async ({ context, input }) => {
        const restored = await restoreWorkflowVersion(deps.prisma, context.actor, input);
        if (restored === "missing") throw new ORPCError("NOT_FOUND");
        if (restored === "conflict") throw new ORPCError("CONFLICT", { message: "This workflow changed on another device. Reload it before restoring." });
        if (restored === "mico_unavailable") throw new ORPCError("BAD_REQUEST", { message: "A Mico in this version is no longer available." });
        return restored;
      }),
      videoModels: authed.workflows.videoModels.handler(async ({ context }) => {
        const payer = await workflowVideoProvider(videoDeps, context.actor.userId);
        if (!payer) return [];
        return payer.provider.catalog("video", workflowVideoContext(context.actor, "workflow-video-models",
          context.signal ?? AbortSignal.timeout(20_000)));
      }),
      videoQuote: authed.workflows.videoQuote.handler(async ({ context, input }) => {
        const step = await waitingWorkflowVideo(deps.prisma, context.actor, input);
        if (!step) throw new ORPCError("CONFLICT", { message: "This video is no longer waiting for approval." });
        const payer = await workflowVideoProvider(videoDeps, context.actor.userId);
        if (!payer) throw new ORPCError("PRECONDITION_FAILED", { message: "Video generation is unavailable." });
        const { provider, payerFingerprint } = payer;
        const scope = workflowVideoContext(context.actor, input.approvalId, context.signal ?? AbortSignal.timeout(35_000));
        try {
          const [price, availableMicrounits] = await Promise.all([
            provider.pricing.quote({ kind: "video", prompt: step.prompt, model: step.model, duration: step.duration }, scope),
            provider.pricing.availableMicrounits(scope),
          ]);
          const expiresAt = Date.now() + 120_000;
          const quoteId = randomUUID();
          if (price.maximumMicrounits === 0 || availableMicrounits != null && availableMicrounits >= price.maximumMicrounits) {
            const saved = await recordWorkflowVideoQuote(deps.prisma, context.actor, input, {
              id: quoteId, maximumMicrounits: price.maximumMicrounits, payerFingerprint, expiresAt,
            });
            if (!saved) throw new ORPCError("CONFLICT", { message: "This video is no longer waiting for approval." });
          }
          return { approvalId: input.approvalId, quoteId, maximumMicrounits: price.maximumMicrounits, availableMicrounits, expiresAt };
        } catch (error) {
          if (error instanceof ORPCError) throw error;
          throw new ORPCError("SERVICE_UNAVAILABLE", { message: "The video price is unavailable." });
        }
      }),
      decideApproval: authed.workflows.decideApproval.handler(async ({ context, input }) => {
        const decision = await decideWorkflowApproval(deps.prisma, context.actor, input);
        if (decision === "not_found") throw new ORPCError("NOT_FOUND");
        if (decision === "conflict") throw new ORPCError("CONFLICT", { message: "This workflow approval is no longer waiting" });
        return decision;
      }),
      stop: authed.workflows.stop.handler(async ({ context, input }) => {
        await stopWorkflowExecution(deps.prisma, context.actor, input.executionId);
        return { ok: true as const };
      }),
    },
  };
}
