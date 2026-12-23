import type {
  AdapterContext,
  GeneratedMedia,
  MediaGenerationProvider,
  MediaVideoJob,
} from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import type { ImageAspectRatio, MessageBlock } from "@mycellios/contracts";
import { DEMO_VIDEO_MODEL_ID, MediaApprovalChoice } from "@mycellios/contracts";
import { messageBlockForArtifact } from "@mycellios/core";
import type { ExternalEffect, PrismaClient } from "@mycellios/db";
import { z } from "zod";
import {
  demoVideoPollInputSchema,
  demoVideoRequestFromInput,
  demoVideoToolInputSchema,
} from "./demo-video-tool.js";
import { imageAspectRatioOf, pngPixelSize } from "./image-generation-card.js";
import {
  mediaPromptSchema,
  mediaToolInputSchema,
  validateGeneratedMedia,
} from "./media-generation-provider.js";

const JOB_KIND = "media_generation_job";
const savedJob = z.object({
  provider: z.string(),
  jobId: z.string().optional(),
  artifactId: z.string().optional(),
  /** The chat message holding the image_generation card, once it is shown. */
  messageId: z.string().optional(),
});
type ImageGenerationBlock = Extract<MessageBlock, { kind: "image_generation" }>;
const savedRequest = z.object({
  prompt: z.string().optional(),
  aspectRatio: z.enum(["square", "portrait", "landscape"]).optional(),
});

/** Errors where the service confirmed nothing was submitted, so nothing was charged. */
const NOT_SUBMITTED: Partial<Record<MediaGenerationError["code"], string>> = {
  price_changed:
    "The live price is now above what the person approved. Nothing was submitted or charged. Tell the person; do not retry automatically.",
  insufficient_credits:
    "Not enough Credits for this generation. Nothing was submitted or charged. Ask the person to add Credits; do not retry automatically.",
  price_unavailable:
    "No verifiable price is available right now. Nothing was submitted or charged. Tell the person; do not retry automatically.",
};
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** The purchase key of one reservation: the managed purchase key, the recorder's Idempotency-Key and the job id polled. */
const mediaPurchaseKey = (reservationId: string) => `mico-media-${reservationId}`;

/**
 * The approval a Credit-priced provider runs: only what the person chose on the price card
 * (stored on the approved request), for this tool kind.
 */
export function approvedMediaChoice(
  args: Record<string, unknown>,
  video: boolean,
): MediaApprovalChoice | null {
  const parsed = MediaApprovalChoice.safeParse(args.mediaApproval);
  if (!parsed.success || video !== (parsed.data.duration !== undefined)) return null;
  return parsed.data;
}

/**
 * The approval a demo-video recording runs: the one demo-video model chosen on its price card,
 * with no duration, at the ceiling the person saw quoted.
 */
export function approvedDemoVideoChoice(args: Record<string, unknown>): MediaApprovalChoice | null {
  const parsed = MediaApprovalChoice.safeParse(args.mediaApproval);
  if (!parsed.success || parsed.data.duration !== undefined || parsed.data.model !== DEMO_VIDEO_MODEL_ID)
    return null;
  return parsed.data;
}

/** A provider error worth showing on the card; generic codes stay localized in the client. */
function cardError(error: unknown): string | undefined {
  if (!(error instanceof MediaGenerationError) || error.message.startsWith("Media generation:"))
    return undefined;
  return error.message.slice(0, 500);
}
export async function generateMediaFromTool(options: {
  name: "generate_image" | "generate_video" | "make_demo_video";
  args: Record<string, unknown>;
  executionId: string;
  /** Recover only persisted state; never submit a new billed generation. */
  recoverOnly?: boolean;
  beforeImageReservation?: () => Promise<{ error: string; code: string } | undefined>;
  firstFrame?: string;
  provider: MediaGenerationProvider;
  prisma: PrismaClient;
  context: AdapterContext;
  run: { id: string; threadId: string; botId: string; userId: string; spaceId: string };
  attach: (
    output: GeneratedMedia,
    name: string,
    job: { id: string; result: { provider: string; jobId?: string } },
  ) => Promise<{ artifactId: string; block: MessageBlock }>;
  /** Posts the finished media, replacing the image card message when there is one. */
  publish: (
    blocks: MessageBlock[],
    jobId: string,
    artifactId: string,
    messageId?: string,
  ) => Promise<unknown>;
  /** Shows and settles the image card. Omitted where there is no chat to show it in. */
  card?: {
    start: (block: ImageGenerationBlock) => Promise<string>;
    settle: (messageId: string, block: ImageGenerationBlock, cancelled: boolean) => Promise<void>;
  };
}) {
  const { provider, prisma, context, run, args } = options;
  // The approved ceiling comes only from the price card, never from what the model wrote.
  const { mediaApproval: _approval, ...modelArgs } = args;
  // A demo video is a job like a generated video: submitted once, polled by job id, attached as MP4.
  const demo = options.name === "make_demo_video";
  const video = options.name !== "generate_image";
  const demoVideo = demo ? provider.demoVideo : undefined;
  if (demo ? !demoVideo : !(video ? provider.capabilities.video : provider.capabilities.images))
    return { error: "Media generation is unavailable." };
  const priced = demo ? Boolean(demoVideo) : Boolean(provider.pricing);
  // A Credit-priced submission runs only with the price the person approved on its card.
  const approval =
    priced && args.jobId === undefined
      ? demo
        ? approvedDemoVideoChoice(args)
        : approvedMediaChoice(args, video)
      : null;
  if (priced && args.jobId === undefined && !approval && !options.recoverOnly)
    return {
      error:
        "This generation spends Credits and needs the person to approve its price first. Nothing was submitted or charged.",
    };
  // The image card: shown once a submission is reserved, then settled exactly once here.
  let card: { messageId: string; prompt?: string; aspectRatio: ImageAspectRatio } | undefined;
  const settleCard = async (
    status: "failed" | "interrupted",
    error?: string,
    cancelled = false,
  ) => {
    const shown = card;
    card = undefined;
    if (!shown || !options.card) return;
    await options.card
      .settle(
        shown.messageId,
        {
          kind: "image_generation",
          status,
          aspectRatio: shown.aspectRatio,
          ...(shown.prompt ? { prompt: shown.prompt } : {}),
          ...(error ? { error } : {}),
        },
        cancelled,
      )
      .catch(() => undefined);
  };
  const cardFor = (reservation: ExternalEffect, messageId: string | undefined) => {
    if (video || !messageId) return undefined;
    const request = savedRequest.safeParse(reservation.request);
    return {
      messageId,
      prompt: request.success ? request.data.prompt : undefined,
      aspectRatio: (request.success && request.data.aspectRatio) || "square",
    };
  };
  try {
    if (
      args.jobId !== undefined &&
      (!video ||
        typeof args.jobId !== "string" ||
        !args.jobId ||
        args.jobId.length > 200 ||
        (demo ? !demoVideoPollInputSchema.safeParse(modelArgs).success : args.prompt !== undefined))
    ) {
      return {
        error: demo
          ? "Use url and scenes to record, or jobId alone to poll a recording."
          : "Use a prompt to submit or jobId alone to poll a video.",
      };
    }
    let reservation: ExternalEffect | null = null;
    let polling = false;
    // True only in the call that just reserved a demo recording: the one call that submits it.
    let submitting = false;
    if (video && typeof args.jobId === "string") {
      reservation = await prisma.externalEffect.findFirst({
        where: {
          id: args.jobId,
          kind: JOB_KIND,
          spaceId: run.spaceId,
          run: { userId: run.userId, botId: run.botId, threadId: run.threadId },
        },
      });
      if (!reservation) return { error: "Video job is unavailable." };
      // A job is polled only by the tool that submitted it: each uses its own service route.
      const submittedBy = (reservation.request as { tool?: unknown } | null)?.tool;
      if (typeof submittedBy === "string" && submittedBy !== options.name)
        return { error: "Video job is unavailable." };
      const saved = savedJob.safeParse(reservation.result);
      if (!saved.success || saved.data.provider !== provider.id)
        return {
          error:
            "Video job provider changed or submission is uncertain. Do not resubmit automatically.",
        };
      if (saved.data.artifactId && reservation.status === "media_completed")
        return { status: "completed", artifactId: saved.data.artifactId };
      if (reservation.status === "media_failed") return { status: "failed" };
      if (!saved.data.jobId && !saved.data.artifactId)
        return { error: "Submission is uncertain. Do not resubmit automatically." };
    } else {
      const prior = await prisma.externalEffect.findFirst({
        where: {
          runId: run.id,
          kind: JOB_KIND,
          request: { path: ["executionId"], equals: options.executionId },
        },
      });
      if (prior) {
        const saved = savedJob.safeParse(prior.result);
        if (saved.success && saved.data.artifactId) {
          if (prior.status === "media_completed")
            return { status: "completed", artifactId: saved.data.artifactId };
          reservation = prior;
        } else {
          if (video && saved.success && saved.data.jobId) {
            // The call that was submitting is gone: its saved key is read back like any pending job, so the
            // model's next poll does not wait for the stale-submission window.
            if (demo && prior.status === "media_submitting")
              await prisma.externalEffect.updateMany({
                where: { id: prior.id, status: "media_submitting" },
                data: { status: "media_pending" },
              });
            return {
              jobId: prior.id,
              status: prior.status === "media_failed" ? "failed" : "queued",
            };
          }
          // The earlier attempt never finished here: its card cannot keep spinning.
          card = cardFor(prior, saved.success ? saved.data.messageId : undefined);
          await settleCard("interrupted");
          if (options.recoverOnly) return undefined;
          return {
            jobId: prior.id,
            error: "Submission already attempted. Poll a video job; do not resubmit automatically.",
          };
        }
      }
      if (!reservation) {
        if (options.recoverOnly) return undefined;
        let submitted: Record<string, unknown>;
        let image: { prompt: string; aspectRatio: ImageAspectRatio } | undefined;
        if (demo) {
          const demoInput = demoVideoToolInputSchema.safeParse(modelArgs);
          if (!demoInput.success)
            return {
              error: `The recording request is not valid (${demoInput.error.issues
                .slice(0, 3)
                .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
                .join("; ")}). Nothing was submitted or charged.`,
            };
          submitted = { url: demoInput.data.url, format: demoInput.data.format ?? "16x9" };
        } else {
          const input = mediaToolInputSchema.safeParse(args);
          if (!input.success)
            return {
              error:
                "A prompt of 1–4000 characters is required; aspect_ratio is square, portrait or landscape.",
            };
          submitted = {
            prompt: input.data.prompt,
            ...(video ? {} : { aspectRatio: input.data.aspectRatio ?? "square" }),
          };
          if (!video)
            image = { prompt: input.data.prompt, aspectRatio: input.data.aspectRatio ?? "square" };
        }
        if (image && options.beforeImageReservation) {
          const busy = await options.beforeImageReservation();
          if (busy) return busy;
        }
        // A unique slot makes the per-run cap durable even across concurrent calls/restarts.
        for (let slot = 0; slot < 2; slot++) {
          try {
            reservation = await prisma.externalEffect.create({
              data: {
                spaceId: run.spaceId,
                runId: run.id,
                kind: JOB_KIND,
                idempotencyKey: `media:${run.id}:${slot}`,
                status: "media_submitting",
                request: {
                  tool: options.name,
                  ...submitted,
                  ...(approval ? { approval } : {}),
                  executionId: options.executionId,
                },
                result: { provider: provider.id },
              },
            });
            break;
          } catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "P2002"))
              throw error;
          }
        }
        if (!reservation)
          return { error: "Media generation limit reached (two submissions per run)." };
        if (demo) {
          // The purchase key is deterministic, so it is saved before anything is sent: after a crash the
          // recording is read back by that key, never resubmitted and never orphaned.
          const result = { provider: provider.id, jobId: mediaPurchaseKey(reservation.id) };
          await prisma.externalEffect.updateMany({
            where: { id: reservation.id, result: { equals: { provider: provider.id } } },
            data: { result },
          });
          reservation = { ...reservation, result };
          submitting = true;
        }
        if (image && options.card) {
          const messageId = await options.card.start({
            kind: "image_generation",
            status: "generating",
            aspectRatio: image.aspectRatio,
            prompt: image.prompt,
          });
          // Remember the card with the reservation so recovery settles the same message.
          const result = { provider: provider.id, messageId };
          await prisma.externalEffect.updateMany({
            where: { id: reservation.id, result: { equals: { provider: provider.id } } },
            data: { result },
          });
          reservation = { ...reservation, result };
        }
      }
    }
    const saved = savedJob.parse(reservation.result);
    card = cardFor(reservation, saved.messageId);
    if (saved.artifactId) {
      const artifact = await prisma.artifact.findFirst({
        where: { id: saved.artifactId, spaceId: run.spaceId, userId: run.userId, botId: run.botId },
      });
      if (!artifact) {
        await settleCard("failed");
        return { error: "Generated attachment is unavailable." };
      }
      const block = messageBlockForArtifact(artifact);
      await options.publish(
        card && block.kind === "image"
          ? [{ ...completedCard(card), artifactId: artifact.id }, block]
          : [block],
        reservation.id,
        artifact.id,
        card?.messageId,
      );
      // A lost acknowledgement is repeated here, on the next look at the finished recording.
      if (demo) await demoVideo!.done(mediaPurchaseKey(reservation.id), context).catch(() => undefined);
      return { status: "completed", artifactId: artifact.id };
    }
    if (video && typeof args.jobId === "string") {
      const claim = await prisma.externalEffect.updateMany({
        where: {
          id: reservation.id,
          OR: [
            { status: "media_pending" },
            { status: "media_polling", updatedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
            // A recording whose submitting call died: its key is saved, so the status can say what happened.
            ...(demo
              ? [{ status: "media_submitting", updatedAt: { lt: new Date(Date.now() - 3 * 60_000) } }]
              : []),
          ],
        },
        data: { status: "media_polling" },
      });
      if (!claim.count)
        return options.recoverOnly
          ? { jobId: reservation.id, status: "running" }
          : {
              error:
                "Video job is already being checked or needs recovery. Do not resubmit automatically.",
            };
      polling = true;
    }
    let output: MediaVideoJob | { status: "completed"; output: GeneratedMedia };
    // One stable purchase key per reservation: a recovered call can only read the same purchase.
    const paid = approval ? { approval: { ...approval, idempotencyKey: mediaPurchaseKey(reservation.id) } } : {};
    try {
      output = demo
        ? saved.jobId && !submitting
          ? await demoVideo!.poll(saved.jobId, context)
          : await demoVideo!.submit(
              demoVideoRequestFromInput(demoVideoToolInputSchema.parse(modelArgs)),
              (paid as { approval: MediaApprovalChoice & { idempotencyKey: string } }).approval,
              context,
            )
        : video
        ? saved.jobId
          ? await provider.pollVideo(saved.jobId, context)
          : await provider.generateVideo({ ...mediaPromptSchema.parse(args), ...paid,
              ...(options.firstFrame ? { firstFrame: options.firstFrame } : {}) }, context)
        : {
            status: "completed" as const,
            output: await provider.generateImage({ ...mediaToolInputSchema.parse(args), ...paid }, context),
          };
    } catch (error) {
      if (
        error instanceof MediaGenerationError &&
        (NOT_SUBMITTED[error.code] || (demo && error.notSubmitted))
      )
        await prisma.externalEffect.updateMany({
          where: { id: reservation.id, status: "media_submitting" },
          data: { status: "media_failed" },
        });
      if (polling)
        await prisma.externalEffect.updateMany({
          where: { id: reservation.id, status: { not: "media_completed" } },
          data: { status: "media_pending" },
        });
      throw error;
    }
    if (video && "id" in output) {
      await prisma.externalEffect.updateMany({
        where: {
          id: reservation.id,
          // A late submission answer never overwrites what a poll or a refusal has since decided.
          status: demo && submitting ? "media_submitting" : { not: "media_completed" },
          result: { equals: saved },
        },
        data: {
          status:
            output.status === "failed"
              ? "media_failed"
              : output.status === "completed"
                ? "media_polling"
                : "media_pending",
          result: { provider: provider.id, jobId: output.id },
        },
      });
    }
    if (output.status !== "completed")
      return {
        jobId: reservation.id,
        status: output.status,
        ...("progress" in output ? { progress: output.progress } : {}),
      };
    const extension = video ? "mp4" : IMAGE_EXTENSIONS[output.output.mimeType];
    if (!extension) throw new MediaGenerationError("provider_failure");
    let attached: Awaited<ReturnType<typeof options.attach>>;
    try {
      validateGeneratedMedia(output.output, video ? "video/mp4" : output.output.mimeType);
      context.signal.throwIfAborted();
      attached = await options.attach(
        output.output,
        `${demo ? "demo" : "generated"}-${reservation.id}.${extension}`,
        {
          id: reservation.id,
          result: {
            provider: provider.id,
            ...("id" in output ? { jobId: output.id } : {}),
            ...(saved.messageId ? { messageId: saved.messageId } : {}),
          },
        },
      );
    } catch (error) {
      // The paid recording stays on the recorder until acknowledged: let the next poll fetch it again
      // at once instead of waiting out the polling claim.
      if (demo)
        await prisma.externalEffect.updateMany({
          where: { id: reservation.id, status: "media_polling" },
          data: { status: "media_pending" },
        });
      throw error;
    }
    // The artifact is stored: the recorder may free its copy. Best effort, repeated on any later retry.
    if (demo) await demoVideo!.done(mediaPurchaseKey(reservation.id), context).catch(() => undefined);
    const size = video ? null : pngPixelSize(output.output.bytes);
    await options.publish(
      card && attached.block.kind === "image"
        ? [
            {
              ...completedCard(card),
              artifactId: attached.artifactId,
              ...(size
                ? { aspectRatio: imageAspectRatioOf(size), width: size.width, height: size.height }
                : {}),
            },
            attached.block,
          ]
        : [attached.block],
      reservation.id,
      attached.artifactId,
      card?.messageId,
    );
    card = undefined;
    return { status: "completed", artifactId: attached.artifactId };
  } catch (error) {
    if (context.signal.aborted) {
      await settleCard("interrupted", undefined, true);
      context.signal.throwIfAborted();
    }
    await settleCard("failed", cardError(error));
    const notSubmitted = error instanceof MediaGenerationError ? NOT_SUBMITTED[error.code] : undefined;
    if (notSubmitted) return { error: notSubmitted };
    return {
      error:
        error instanceof MediaGenerationError
          ? error.message
          : "Media generation failed. Submission may have been accepted; do not retry automatically.",
    };
  }
}

function completedCard(card: {
  prompt?: string;
  aspectRatio: ImageAspectRatio;
}): ImageGenerationBlock {
  return {
    kind: "image_generation",
    status: "completed",
    aspectRatio: card.aspectRatio,
    ...(card.prompt ? { prompt: card.prompt } : {}),
  };
}
