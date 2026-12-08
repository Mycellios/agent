import type { ImageAspectRatio, MediaApprovalChoice, MediaApprovalModel } from "@mycellios/contracts";
import type { AdapterContext } from "./types.js";

/** `aspectRatio` applies to images; providers treat a missing value as square. */
export type MediaGenerationInput = {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  firstFrame?: string;
  /**
   * A Credit-priced provider runs only what the person approved on the price card: that model
   * and duration, never above that ceiling, under one stable purchase key.
   */
  approval?: MediaApprovalChoice & { idempotencyKey: string };
};
export type GeneratedMedia = {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "video/mp4";
};
export type MediaVideoJob =
  | { id: string; status: "queued" | "running"; progress?: number }
  | { id: string; status: "completed"; output: GeneratedMedia }
  | { id: string; status: "failed" };
export type MediaPriceQuote = { maximumMicrounits: number };
/**
 * The price path of a provider that charges the person's Credits. Catalog reads and quotes
 * never submit a generation; a missing quote means the price is unavailable.
 */
export interface MediaPricing {
  catalog(kind: "image" | "video", context: AdapterContext): Promise<MediaApprovalModel[]>;
  quote(
    request: { kind: "image" | "video"; prompt: string; model: string; duration?: number; firstFrame?: string },
    context: AdapterContext,
  ): Promise<MediaPriceQuote>;
  /** Available Credits, or null when the balance cannot be read (never a guessed zero). */
  availableMicrounits(context: AdapterContext): Promise<number | null>;
}
export interface MediaGenerationProvider {
  readonly id: string;
  readonly capabilities: { images: boolean; video: boolean; offline: boolean };
  /** Present only on providers that spend the person's Credits for each generation. */
  readonly pricing?: MediaPricing;
  generateImage(input: MediaGenerationInput, context: AdapterContext): Promise<GeneratedMedia>;
  generateVideo(input: MediaGenerationInput, context: AdapterContext): Promise<MediaVideoJob>;
  pollVideo(id: string, context: AdapterContext): Promise<MediaVideoJob>;
}
export type MediaGenerationErrorCode =
  | "invalid_input"
  | "unsupported"
  | "authentication"
  | "rate_limit"
  | "provider_failure"
  | "output_limit"
  /** The live price rose above the approved ceiling; nothing was submitted or charged. */
  | "price_changed"
  /** The wallet cannot cover the approved quote; nothing was submitted or charged. */
  | "insufficient_credits"
  /** No verifiable quote is available; nothing was submitted or charged. */
  | "price_unavailable";
export class MediaGenerationError extends Error {
  constructor(public readonly code: MediaGenerationErrorCode) {
    super(`Media generation: ${code}`);
    this.name = "MediaGenerationError";
  }
}
