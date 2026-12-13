import type {
  AdapterContext,
  DemoVideoProvider,
  DemoVideoRequest,
  MediaPricing,
} from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import { CREDIT_MICROUNITS, DEMO_VIDEO_MODEL_ID, MediaApprovalCard } from "@mycellios/contracts";
import { describeDemoVideo } from "./demo-video-tool.js";

/** Credits as plain text, e.g. 0.04; exact to the microunit. */
export function formatCreditMicrounits(microunits: number): string {
  const whole = Math.floor(microunits / CREDIT_MICROUNITS);
  const fraction = String(microunits % CREDIT_MICROUNITS)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/**
 * The price card for a Credit-funded generation, from the live catalog and a real quote for its
 * first model. Null when no model can be offered: then nothing is asked, submitted or charged.
 * A failed quote or balance read is shown as unavailable, never as a guessed price or zero.
 */
export async function buildMediaApprovalCard(
  pricing: MediaPricing,
  kind: "image" | "video",
  args: Record<string, unknown>,
  context: AdapterContext,
  firstFrame?: string,
): Promise<MediaApprovalCard | null> {
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt || prompt.length > 4000) return null;
  let models: Awaited<ReturnType<MediaPricing["catalog"]>>;
  try {
    models = (await pricing.catalog(kind, context)).filter(model =>
      kind !== "video" || Boolean(model.requiresFirstFrame) === Boolean(firstFrame));
  } catch {
    context.signal.throwIfAborted();
    return null;
  }
  const model = models[0];
  if (!model) return null;
  const duration = kind === "video" ? model.durations[0] : undefined;
  if (kind === "video" && duration === undefined) return null;
  const [quote, available] = await Promise.all([
    pricing
      .quote({ kind, prompt, model: model.id, ...(firstFrame ? { firstFrame } : {}), ...(duration !== undefined ? { duration } : {}) }, context)
      .catch(() => undefined),
    pricing.availableMicrounits(context).catch(() => null),
  ]);
  context.signal.throwIfAborted();
  const card = MediaApprovalCard.safeParse({
    kind,
    prompt,
    models,
    model: model.id,
    ...(duration !== undefined ? { duration } : {}),
    ...(quote ? { quote: { maximumMicrounits: quote.maximumMicrounits } } : {}),
    ...(available !== null ? { availableMicrounits: available } : {}),
  });
  return card.success ? card.data : null;
}

/**
 * The price card of a demo-video recording: what will be recorded and a real quote for exactly
 * that recording. The card cannot be re-quoted, so without a verifiable quote there is no card
 * (and nothing is asked, submitted or charged). An unreadable balance is shown as unknown, never zero.
 * A quote the recorder refuses outright (a recording over its time limit) throws its own message.
 */
export async function buildDemoVideoApprovalCard(
  demo: DemoVideoProvider,
  request: DemoVideoRequest,
  context: AdapterContext,
): Promise<MediaApprovalCard | null> {
  const [quote, available] = await Promise.all([
    demo.quote(request, context).catch((error) => {
      // A recording the recorder refuses for a reason the model can fix (too long) is said, not hidden
      // as a missing price. Every other failure just means there is no verifiable quote.
      if (error instanceof MediaGenerationError && error.notSubmitted) throw error;
      return undefined;
    }),
    demo.availableMicrounits(context).catch(() => null),
  ]);
  context.signal.throwIfAborted();
  if (!quote) return null;
  const card = MediaApprovalCard.safeParse({
    kind: "demo_video",
    prompt: describeDemoVideo(request),
    models: [
      {
        id: DEMO_VIDEO_MODEL_ID,
        name: "Demo video",
        durations: [],
        maximumCreditsMicrounits: quote.maximumMicrounits,
      },
    ],
    model: DEMO_VIDEO_MODEL_ID,
    quote: { maximumMicrounits: quote.maximumMicrounits },
    ...(available !== null ? { availableMicrounits: available } : {}),
  });
  return card.success ? card.data : null;
}

/** The card's lines for surfaces that show only text (messaging, notifications). */
export function mediaApprovalDetail(card: MediaApprovalCard): string {
  const model = card.models.find((item) => item.id === card.model);
  const lines = card.kind === "demo_video" ? [] : [`Model: ${model?.name ?? card.model}`];
  if (card.duration !== undefined) lines.push(`Duration: ${card.duration} s`);
  lines.push(
    card.quote
      ? card.quote.maximumMicrounits === 0
        ? "Price: free"
        : `Price: up to ${formatCreditMicrounits(card.quote.maximumMicrounits)} Credits`
      : "Price: unavailable right now",
  );
  if (
    card.quote &&
    card.availableMicrounits !== undefined &&
    card.availableMicrounits < card.quote.maximumMicrounits
  )
    lines.push(`Not enough Credits: ${formatCreditMicrounits(card.availableMicrounits)} available`);
  lines.push(card.kind === "demo_video" ? card.prompt : `Prompt: ${card.prompt}`);
  return lines.join("\n");
}
