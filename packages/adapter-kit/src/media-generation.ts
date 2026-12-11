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
/** The one recording a make_demo_video call describes; the coordinator re-validates every field. */
export type DemoVideoFormat = "16x9" | "9x16" | "1x1";
export type DemoVideoRequest = {
  /** The public https site that is recorded. */
  url: string;
  /** The render service's screenplay (no storage, never third-party loading). */
  screenplay: Record<string, unknown>;
  formats: DemoVideoFormat[];
  voice: boolean;
  /** Per-file size ceiling, so the MP4 fits a chat attachment. */
  maxBytes: number;
};
/**
 * Credit-priced recording of a public site. Like image and video generation it only runs what the
 * person approved on its price card, under one purchase key, and recovery only reads that key's
 * status: it never submits a second recording.
 */
export interface DemoVideoProvider {
  quote(request: DemoVideoRequest, context: AdapterContext): Promise<MediaPriceQuote>;
  /** Available Credits, or null when the balance cannot be read (never a guessed zero). */
  availableMicrounits(context: AdapterContext): Promise<number | null>;
  submit(
    request: DemoVideoRequest,
    approval: MediaApprovalChoice & { idempotencyKey: string },
    context: AdapterContext,
  ): Promise<MediaVideoJob>;
  poll(id: string, context: AdapterContext): Promise<MediaVideoJob>;
  /**
   * Best effort: tells the recorder the finished video is safely stored, so it can free its copy.
   * Called only after the artifact is persisted; never throws, safe to repeat.
   */
  done(id: string, context: AdapterContext): Promise<void>;
}
export interface MediaGenerationProvider {
  readonly id: string;
  readonly capabilities: { images: boolean; video: boolean; offline: boolean };
  /** Present only on providers that spend the person's Credits for each generation. */
  readonly pricing?: MediaPricing;
  /** Present only when the first-party demo-video recording is enabled for this provider. */
  readonly demoVideo?: DemoVideoProvider;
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
  /** Set when the provider proved nothing was submitted, so the reservation may be closed. */
  notSubmitted?: boolean;
  constructor(public readonly code: MediaGenerationErrorCode) {
    super(`Media generation: ${code}`);
    this.name = "MediaGenerationError";
  }
}
