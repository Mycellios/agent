import * as z from "zod";

/** Credit microunits; 1 Credit = 1 USD = 1,000,000 microunits (credit-units.ts). */
const Microunits = z.number().int().nonnegative().safe();
const MediaModelId = z.string().min(1).max(300);
const MediaDuration = z.number().int().min(1).max(30);

export const MEDIA_APPROVAL_MAX_MODELS = 24;

/** The one model of the first-party demo-video service; it has no selectable duration or model. */
export const DEMO_VIDEO_MODEL_ID = "mycellios/demo-video";

/** One Credit-funded media model as the authenticated catalog lists it. */
export const MediaApprovalModel = z.object({
  id: MediaModelId,
  name: z.string().min(1).max(200),
  /** Allowed video durations in seconds; empty for images. */
  durations: z.array(MediaDuration).max(16),
  requiresFirstFrame: z.boolean().optional(),
  /** The catalog's listed price bound, including the service fee; a real quote may differ. */
  maximumCreditsMicrounits: Microunits,
});
export type MediaApprovalModel = z.infer<typeof MediaApprovalModel>;

/** What the person approved: exactly this model and options, never above this Credit ceiling. */
export const MediaApprovalChoice = z
  .object({
    model: MediaModelId,
    duration: MediaDuration.optional(),
    maximumMicrounits: Microunits,
  })
  .strict();
export type MediaApprovalChoice = z.infer<typeof MediaApprovalChoice>;

/**
 * The price card of a Credit-funded generate_image/generate_video/make_demo_video approval. The
 * server writes it from the live catalog and a real quote; the person can change the model or
 * duration of an image or video, which the client re-quotes before the approval is sent. A
 * demo_video card has the one demo-video model and a quote for exactly the recording it describes;
 * its `prompt` is that description.
 */
export const MediaApprovalCard = z.object({
  kind: z.enum(["image", "video", "demo_video"]),
  prompt: z.string().max(4000),
  models: z.array(MediaApprovalModel).min(1).max(MEDIA_APPROVAL_MAX_MODELS),
  model: MediaModelId,
  duration: MediaDuration.optional(),
  /** The quoted upper bound for the selection above. Absent: no verifiable price right now. */
  quote: z.object({ maximumMicrounits: Microunits }).optional(),
  /** Available Credits when the card was made. Absent: the balance could not be read. */
  availableMicrounits: Microunits.optional(),
  /** Set when the card is answered with an approval. */
  approved: MediaApprovalChoice.optional(),
});
export type MediaApprovalCard = z.infer<typeof MediaApprovalCard>;

/** The structured answer a media price card sends instead of a bare "allow". */
export const MediaApprovalAnswer = z.object({ media: MediaApprovalChoice }).strict();

/**
 * The approval an answer gives on a media card, or null when it is not a valid approval of
 * one of the card's models and options. A bare "allow" approves the card's own quoted
 * selection; there is nothing to approve while the price is unavailable.
 */
export function resolveMediaApprovalAnswer(
  card: MediaApprovalCard,
  answer: string,
): MediaApprovalChoice | null {
  let choice: MediaApprovalChoice;
  if (answer === "allow") {
    if (!card.quote) return null;
    choice = {
      model: card.model,
      ...(card.duration !== undefined ? { duration: card.duration } : {}),
      maximumMicrounits: card.quote.maximumMicrounits,
    };
  } else {
    if (!answer.startsWith("{")) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(answer);
    } catch {
      return null;
    }
    const result = MediaApprovalAnswer.safeParse(parsed);
    if (!result.success) return null;
    choice = result.data.media;
  }
  const model = card.models.find((item) => item.id === choice.model);
  if (!model) return null;
  if (card.kind === "video") {
    if (choice.duration === undefined || !model.durations.includes(choice.duration)) return null;
  } else if (choice.duration !== undefined) return null;
  // The ceiling is what the person saw quoted; the worker re-quotes and never spends above it.
  return choice;
}
