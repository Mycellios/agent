import { createHash } from "node:crypto";
import type { AdapterContext, ArtifactStore, GeneratedMedia, SecretStore } from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import type { WorkflowStep } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { MycelliosCreditMediaProvider, mycelliosCreditMediaEnabled, ownedMycelliosApiKey } from "./mycellios-media-provider.js";
import type { ExecutionRow } from "./workflows.js";

export type StoredWorkflowStep = WorkflowStep & {
  video?: NonNullable<WorkflowStep["video"]> & {
    quote?: { id: string; maximumMicrounits: number; payerFingerprint: string; expiresAt: number };
    maximumMicrounits?: number;
    submittedAt?: number;
    leaseUntil?: number;
  };
};
type Scope = { userId: string; spaceId: string };
const leaseMs = 120_000;
const recoveryMs = 30 * 60_000;

export interface WorkflowVideoDependencies {
  artifacts: ArtifactStore;
  secretStore: SecretStore;
  maxUploadSizeBytes: number;
  fetch?: typeof fetch;
}

export async function workflowVideoProvider(
  deps: { prisma: PrismaClient; secretStore: SecretStore; fetch?: typeof fetch },
  userId: string, approvedPayer?: string,
) {
  if (!mycelliosCreditMediaEnabled()) return null;
  const fingerprint = (key: string) => createHash("sha256").update(key).digest("hex");
  const apiKey = await ownedMycelliosApiKey(deps, userId, approvedPayer ? key => fingerprint(key) === approvedPayer : undefined);
  if (!apiKey) return null;
  return {
    provider: new MycelliosCreditMediaProvider({ apiKey, fetch: deps.fetch }),
    payerFingerprint: fingerprint(apiKey),
  };
}

export function workflowVideoContext(scope: Scope, operationId: string, signal: AbortSignal): AdapterContext {
  return { userId: scope.userId, spaceId: scope.spaceId, operationId, traceId: operationId, signal };
}

export async function waitingWorkflowVideo(
  prisma: PrismaClient, scope: Scope, input: { executionId: string; stepId: string; approvalId: string },
) {
  const row = await prisma.workflowExecution.findFirst({
    where: { id: input.executionId, userId: scope.userId, spaceId: scope.spaceId, status: "running" },
    select: { steps: true },
  });
  const steps = row?.steps as Record<string, WorkflowStep> | undefined;
  const step = steps && Object.hasOwn(steps, input.stepId) ? steps[input.stepId] : undefined;
  return step?.status === "running" && step.approval?.state === "waiting" &&
    step.video?.approvalId === input.approvalId ? step.video : undefined;
}

/** Persist the actual quote against the frozen step and payer before returning it to the UI. */
export async function recordWorkflowVideoQuote(
  prisma: PrismaClient, scope: Scope,
  input: { executionId: string; stepId: string; approvalId: string },
  quote: NonNullable<NonNullable<StoredWorkflowStep["video"]>["quote"]>,
) {
  return prisma.$transaction(async tx => {
    const [row] = await tx.$queryRaw<ExecutionRow[]>`
      SELECT * FROM workflow_executions WHERE id=${input.executionId} AND "userId"=${scope.userId}
        AND "spaceId"=${scope.spaceId} AND status='running' FOR UPDATE`;
    const step = row && Object.hasOwn(row.steps, input.stepId) ? row.steps[input.stepId] : undefined;
    if (step?.status !== "running" || step.approval?.state !== "waiting" ||
      step.video?.approvalId !== input.approvalId) return false;
    const steps = { ...row!.steps, [input.stepId]: { ...step, video: { ...step.video, quote } } };
    await tx.$executeRaw`UPDATE workflow_executions SET steps=${JSON.stringify(steps)}::jsonb WHERE id=${input.executionId}`;
    return true;
  });
}

function pendingVideo(row: Pick<ExecutionRow, "status">, step: StoredWorkflowStep) {
  return step.approval?.state === "approved" && step.video?.maximumMicrounits !== undefined &&
    (row.status === "running" && step.status === "running" ||
      step.status === "cancelled" && step.video.submittedAt !== undefined);
}

async function advanceVideo(prisma: PrismaClient, deps: WorkflowVideoDependencies, executionId: string) {
  // Commit the submit intent before contacting the provider. A crash can only recover by reading
  // the original purchase, even when it happened between recording intent and sending the request.
  const claim = await prisma.$transaction(async tx => {
    const [row] = await tx.$queryRaw<ExecutionRow[]>`SELECT * FROM workflow_executions WHERE id=${executionId} FOR UPDATE SKIP LOCKED`;
    if (!row) return;
    const now = Date.now();
    const candidate = Object.entries(row.steps).find(([, step]) =>
      pendingVideo(row, step) && (step.video?.leaseUntil ?? 0) <= now);
    if (!candidate) return;
    const [stepId, step] = candidate;
    const submit = step.video!.submittedAt === undefined;
    const video = { ...step.video!, submittedAt: step.video!.submittedAt ?? now, leaseUntil: now + leaseMs };
    const steps = { ...row.steps, [stepId]: { ...step, video } };
    await tx.$executeRaw`UPDATE workflow_executions SET steps=${JSON.stringify(steps)}::jsonb,"updatedAt"=now() WHERE id=${executionId}`;
    return { row, stepId, video, submit };
  });
  if (!claim) return;

  const { row, stepId, video, submit } = claim;
  const context = workflowVideoContext(row, video.approvalId, AbortSignal.timeout(85_000));
  let output: GeneratedMedia | undefined;
  let failure: string | undefined;
  try {
    const member = await prisma.spaceMember.findFirst({
      where: { userId: row.userId, spaceId: row.spaceId }, select: { userId: true },
    });
    const payer = member && video.quote && await workflowVideoProvider(
      { prisma, secretStore: deps.secretStore, fetch: deps.fetch }, row.userId, video.quote.payerFingerprint,
    );
    if (!payer) {
      failure = "Video generation is unavailable for this workflow owner.";
    } else {
      const { provider } = payer;
      const job = submit
        ? await provider.generateVideo({
            prompt: video.prompt,
            approval: {
              model: video.model,
              duration: video.duration,
              maximumMicrounits: video.maximumMicrounits!,
              idempotencyKey: video.approvalId,
            },
          }, context)
        : await provider.pollVideo(video.approvalId, context);
      if (job.status === "completed") output = job.output;
      if (job.status === "failed" && Date.now() - video.submittedAt >= leaseMs)
        failure = "The video result is unavailable. Check your Credit activity before starting a new generation.";
    }
  } catch (error) {
    if (error instanceof MediaGenerationError) {
      if (error.code === "price_changed" || error.code === "price_unavailable")
        failure = "The video price changed or is unavailable. Run the step again to review a new quote.";
      if (error.code === "insufficient_credits") failure = "There are not enough Credits for this video.";
      if (error.code === "authentication") failure = "Reconnect your Mycellios account to generate videos.";
      if (error.code === "output_limit") failure = "The generated video exceeds the attachment size limit.";
    }
  }
  if (!output && !failure && Date.now() - video.submittedAt >= recoveryMs)
    failure = "The video could not be recovered. Check your Credit activity before starting a new generation.";
  if (output && output.bytes.byteLength > deps.maxUploadSizeBytes) {
    output = undefined;
    failure = "The generated video exceeds the attachment size limit.";
  }

  // Upload outside the row lock. The final transaction fences the claim and publishes the
  // owner-scoped file and completed step together, including after a workflow was stopped.
  const name = `Workflow video ${video.approvalId.slice(0, 8)}.mp4`;
  const stored = output && await deps.artifacts.put({ ...output, name }, context);
  let attached = false;
  try {
    attached = await prisma.$transaction(async tx => {
      const [current] = await tx.$queryRaw<ExecutionRow[]>`SELECT * FROM workflow_executions WHERE id=${executionId} FOR UPDATE`;
      const step = current?.steps[stepId];
      if (!current || !step || step.video?.approvalId !== video.approvalId || step.video.leaseUntil !== video.leaseUntil)
        return false;
      const { leaseUntil, ...recoverable } = video;
      const { approval, video: _video, ...base } = step;
      let next: StoredWorkflowStep = { ...step, video: recoverable };
      if (failure) next = { ...base, status: step.status === "cancelled" ? "cancelled" : "failed", error: failure };
      if (stored && output) {
        const artifact = await tx.artifact.create({ data: {
          userId: row.userId, spaceId: row.spaceId, name, mimeType: output.mimeType,
          size: output.bytes.byteLength, hash: stored.hash, storageKey: stored.id,
        } });
        next = { ...base, status: step.status === "cancelled" ? "cancelled" : "completed", artifactId: artifact.id };
      }
      const steps = { ...current.steps, [stepId]: next };
      await tx.$executeRaw`UPDATE workflow_executions SET steps=${JSON.stringify(steps)}::jsonb,"updatedAt"=now() WHERE id=${executionId}`;
      return Boolean(stored);
    });
  } finally {
    if (stored && !attached) await deps.artifacts.remove(stored.id, workflowVideoContext(row, video.approvalId, AbortSignal.timeout(15_000)));
  }
}

export async function reconcileWorkflowVideo(prisma: PrismaClient, deps: WorkflowVideoDependencies) {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM workflow_executions
    WHERE status IN ('running','cancelled','failed') AND EXISTS (
      SELECT 1 FROM jsonb_each(steps) AS entry
      WHERE entry.value->'approval'->>'state'='approved'
        AND entry.value->'video' ? 'maximumMicrounits'
        AND (entry.value->>'status'='running' AND status='running' OR
             entry.value->>'status'='cancelled' AND entry.value->'video' ? 'submittedAt')
        AND COALESCE((entry.value->'video'->>'leaseUntil')::bigint, 0) <= ${Date.now()}
    )
    ORDER BY "updatedAt" LIMIT 4`;
  const results = await Promise.allSettled(rows.map(({ id }) => advanceVideo(prisma, deps, id)));
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected")
      getLogger().error("Workflow video reconciliation failed", { executionId: rows[index]!.id });
  }
}
