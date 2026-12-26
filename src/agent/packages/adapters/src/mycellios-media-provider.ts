import { setTimeout as delay } from "node:timers/promises";
import type {
  AdapterContext,
  DemoVideoProvider,
  DemoVideoRequest,
  GeneratedMedia,
  MediaGenerationInput,
  MediaGenerationProvider,
  MediaPricing,
  MediaVideoJob,
  SecretStore,
} from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import {
  ATTACHMENT_MAX_BYTES,
  DEMO_VIDEO_MODEL_ID,
  isMycelliosBaseUrl,
  MEDIA_APPROVAL_MAX_MODELS,
  MediaApprovalModel,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  productBrand,
} from "@mycellios/contracts";
import { readBoundedJsonResponse, readBoundedResponseBytes } from "@mycellios/core";
import { newestModelCredentialOrder, type PrismaClient } from "@mycellios/db";
import { readMycelliosAccount } from "./mycellios-account.js";
import { parseModelSecret } from "./pi-oauth.js";

/** A base64 image of the largest attachment, plus its JSON envelope. */
const MAX_RESULT_JSON_BYTES = Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 200_000;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

type Reply = {
  status?: unknown;
  code?: unknown;
  /** The recorder's own words on a refused recording. */
  message?: unknown;
  response?: Record<string, unknown>;
  maximumMicrounits?: unknown;
  token?: unknown;
};

/** The file signature must match the declared type before a generated file is attached. */
function signatureMatches(bytes: Uint8Array, type: ImageType | "video/mp4"): boolean {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, end));
  if (type === "image/png")
    return bytes.length > 8 && bytes[0] === 0x89 && ascii(1, 4) === "PNG";
  if (type === "image/jpeg")
    return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === "image/webp") return bytes.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  return bytes.length > 12 && ascii(4, 8) === "ftyp";
}

/**
 * Credit-funded generation through the authenticated Mycellios media service: catalog, real
 * quotes, purchase keys and settlement stay on the person's own Credit wallet. It only runs a
 * generation the person approved on the price card, never above the approved ceiling, and it
 * never resubmits: recovery reads the same purchase key's status.
 */
function tooLongRecording(): MediaGenerationError {
  const error = new MediaGenerationError("invalid_input");
  error.message =
    "The recording would run longer than the 180 second limit. Nothing was submitted or charged. Shorten the scenes, actions or voiceover.";
  error.notSubmitted = true;
  return error;
}

export class MycelliosCreditMediaProvider implements MediaGenerationProvider {
  readonly id = "mycellios-credits";
  readonly capabilities = { images: true, video: true, offline: false };
  readonly pricing: MediaPricing;
  /** Present only when the first-party demo-video recording is enabled for this connection. */
  readonly demoVideo?: DemoVideoProvider;
  private readonly baseUrl: string;
  private readonly pollIntervalMs: number;
  constructor(
    private readonly options: {
      apiKey: string;
      fetch?: typeof fetch;
      /** Tests only; production always uses the canonical service. */
      baseUrl?: string;
      pollIntervalMs?: number;
      /** Offer make_demo_video through the same Credit wallet (MYCELLIOS_DEMO_VIDEO_ENABLED). */
      demoVideo?: boolean;
    },
  ) {
    this.baseUrl = (options.baseUrl ?? productBrand.apiBaseUrl).replace(/\/$/, "");
    this.pollIntervalMs = options.pollIntervalMs ?? 3_000;
    this.pricing = {
      catalog: (kind, context) => this.catalog(kind, context),
      quote: async (request, context) => {
        const quote = await this.quoteWithToken(request, context);
        return { maximumMicrounits: quote.maximumMicrounits };
      },
      availableMicrounits: async (context) => {
        try {
          const account = await readMycelliosAccount(
            { baseUrl: this.baseUrl, apiKey: this.options.apiKey },
            { signal: context.signal, fetch: this.options.fetch },
          );
          if (!account) return null;
          return account.availableMicrounits ?? Math.max(0, account.balanceMicrounits);
        } catch {
          context.signal.throwIfAborted();
          return null;
        }
      },
    };
    if (options.demoVideo) {
      this.demoVideo = {
        quote: async (request, context) => {
          const quote = await this.quoteDemo(request, context);
          return { maximumMicrounits: quote.maximumMicrounits };
        },
        availableMicrounits: (context) => this.pricing.availableMicrounits(context),
        submit: (request, approval, context) => this.submitDemo(request, approval, context),
        poll: (id, context) => this.pollDemo(id, context),
        done: async (id, context) => {
          try {
            const response = await this.call("demo-video/done", context, {
              body: { idempotencyKey: id },
              timeoutMs: 15_000,
            });
            await response.body?.cancel().catch(() => undefined);
          } catch {
            // The recorder frees the copy on its own after its retention window.
          }
        },
      };
    }
  }

  private async call(
    path: string,
    context: AdapterContext,
    init: { body?: unknown; idempotencyKey?: string; timeoutMs: number },
  ): Promise<Response> {
    context.signal.throwIfAborted();
    return (this.options.fetch ?? fetch)(`${this.baseUrl}/managed/${path}`, {
      method: init.body === undefined ? "GET" : "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(init.timeoutMs)]),
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  }

  private async json(response: Response, context: AdapterContext, limit = 200_000) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new MediaGenerationError(
        response.status === 401 || response.status === 403 ? "authentication" : "provider_failure",
      );
    }
    const value = await readBoundedJsonResponse<unknown>(response, limit, context.signal);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new MediaGenerationError("provider_failure");
    return value as Reply & Record<string, unknown>;
  }

  async catalog(kind: "image" | "video", context: AdapterContext) {
    try {
      const reply = await this.json(await this.call("media/models", context, { timeoutMs: 15_000 }), context);
      const rows = Array.isArray(reply.data) ? reply.data : [];
      const models: MediaApprovalModel[] = [];
      for (const row of rows) {
        if (!row || typeof row !== "object" || (row as { modality?: unknown }).modality !== kind)
          continue;
        const entry = row as Record<string, unknown>;
        const parsed = MediaApprovalModel.safeParse({
          id: entry.id,
          name: entry.name,
          requiresFirstFrame: entry.requiresFirstFrame,
          durations: Array.isArray(entry.durations) ? entry.durations : [],
          maximumCreditsMicrounits: entry.maximumCreditsMicrounits,
        });
        // A video model without a selectable duration cannot be quoted, so it is not offered.
        if (parsed.success && (kind === "image" || parsed.data.durations.length))
          models.push(parsed.data);
        if (models.length === MEDIA_APPROVAL_MAX_MODELS) break;
      }
      return models;
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError) throw error;
      throw new MediaGenerationError("provider_failure");
    }
  }

  private requestBody(request: {
    kind: "image" | "video";
    prompt: string;
    model: string;
    duration?: number;
    firstFrame?: string;
  }) {
    return {
      model: request.model,
      kind: request.kind,
      prompt: request.prompt,
      ...(request.kind === "video" ? { duration: request.duration,
        ...(request.firstFrame ? { firstFrame: request.firstFrame } : {}) } : {}),
    };
  }

  private async quoteWithToken(
    request: { kind: "image" | "video"; prompt: string; model: string; duration?: number; firstFrame?: string },
    context: AdapterContext,
  ) {
    try {
      const reply = await this.json(
        await this.call("media/quote", context, { body: this.requestBody(request), timeoutMs: 30_000 }),
        context,
      );
      if (
        !Number.isSafeInteger(reply.maximumMicrounits) ||
        (reply.maximumMicrounits as number) < 0 ||
        typeof reply.token !== "string" ||
        !reply.token ||
        reply.token.length > 2048
      )
        throw new MediaGenerationError("price_unavailable");
      return { maximumMicrounits: reply.maximumMicrounits as number, token: reply.token };
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError && error.code === "authentication") throw error;
      throw new MediaGenerationError("price_unavailable");
    }
  }

  /** Quote again, refuse anything above the approval, then submit once under the purchase key. */
  private async submit(input: MediaGenerationInput, kind: "image" | "video", context: AdapterContext) {
    const approval = input.approval;
    if (!approval || (kind === "video") !== (approval.duration !== undefined))
      throw new MediaGenerationError("invalid_input");
    const request = { kind, prompt: input.prompt, model: approval.model, duration: approval.duration,
      ...(kind === "video" && input.firstFrame ? { firstFrame: input.firstFrame } : {}) };
    const quote = await this.quoteWithToken(request, context);
    if (quote.maximumMicrounits > approval.maximumMicrounits)
      throw new MediaGenerationError("price_changed");
    let reply: Reply;
    try {
      reply = await this.json(
        await this.call("media/execute", context, {
          body: { request: this.requestBody(request), quoteToken: quote.token },
          idempotencyKey: approval.idempotencyKey,
          timeoutMs: 150_000,
        }),
        context,
        MAX_RESULT_JSON_BYTES,
      );
    } catch {
      context.signal.throwIfAborted();
      // The service may have accepted it: only its status under the same key can say.
      return { status: "uncertain" as const };
    }
    if (reply.status === "not_submitted")
      throw new MediaGenerationError(
        reply.code === "insufficient_contribution_credits" ? "insufficient_credits" : "price_changed",
      );
    return reply;
  }

  private async status(
    key: string,
    context: AdapterContext,
    route: "media" | "demo-video" = "media",
  ): Promise<Reply> {
    const response = await this.call(`${route}/status`, context, {
      body: { idempotencyKey: key },
      timeoutMs: 30_000,
    });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "not_submitted" };
    }
    return this.json(response, context, MAX_RESULT_JSON_BYTES);
  }

  private image(reply: Reply): GeneratedMedia {
    const response = reply.response;
    if (!response || response.error) throw new MediaGenerationError("provider_failure");
    const images = Array.isArray(response.images) ? response.images : [];
    const first = images[0] as { media_type?: unknown; b64_json?: unknown } | undefined;
    const type = IMAGE_TYPES.find((value) => value === first?.media_type);
    if (!type || typeof first?.b64_json !== "string") throw new MediaGenerationError("provider_failure");
    if (first.b64_json.length > MAX_RESULT_JSON_BYTES) throw new MediaGenerationError("output_limit");
    const bytes = Buffer.from(first.b64_json, "base64");
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new MediaGenerationError("output_limit");
    if (!signatureMatches(bytes, type)) throw new MediaGenerationError("provider_failure");
    return { bytes, mimeType: type };
  }

  private async video(
    key: string,
    context: AdapterContext,
    route: "media" | "demo-video" = "media",
  ): Promise<GeneratedMedia> {
    const response = await this.call(`${route}/content`, context, {
      body: { idempotencyKey: key },
      timeoutMs: 120_000,
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("video/mp4")) {
      await response.body?.cancel().catch(() => undefined);
      throw new MediaGenerationError("provider_failure");
    }
    let bytes: Uint8Array;
    try {
      bytes = await readBoundedResponseBytes(response, {
        maxBytes: ATTACHMENT_MAX_BYTES,
        tooLargeMessage: "Generated video is too large",
        read: (operation) => operation(),
      });
    } catch {
      context.signal.throwIfAborted();
      throw new MediaGenerationError("output_limit");
    }
    if (!signatureMatches(bytes, "video/mp4")) throw new MediaGenerationError("provider_failure");
    return { bytes, mimeType: "video/mp4" };
  }

  private demoBody(request: DemoVideoRequest) {
    return {
      model: DEMO_VIDEO_MODEL_ID,
      url: request.url,
      screenplay: request.screenplay,
      formats: request.formats,
      voice: request.voice,
      maxBytes: request.maxBytes,
    };
  }

  private async quoteDemo(request: DemoVideoRequest, context: AdapterContext) {
    try {
      const response = await this.call("demo-video/quote", context, {
        body: this.demoBody(request),
        timeoutMs: 30_000,
      });
      if (response.status === 422) {
        const refusal = await readBoundedJsonResponse<{ error?: { code?: unknown } }>(
          response,
          20_000,
          context.signal,
        ).catch(() => undefined);
        if (refusal?.error?.code === "demo_video_too_long") throw tooLongRecording();
      }
      const reply = await this.json(response, context);
      if (
        !Number.isSafeInteger(reply.maximumMicrounits) ||
        (reply.maximumMicrounits as number) < 0 ||
        typeof reply.token !== "string" ||
        !reply.token ||
        reply.token.length > 2048
      )
        throw new MediaGenerationError("price_unavailable");
      return { maximumMicrounits: reply.maximumMicrounits as number, token: reply.token };
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError && (error.code === "authentication" || error.notSubmitted))
        throw error;
      throw new MediaGenerationError("price_unavailable");
    }
  }

  /**
   * Quote again, refuse anything above the approval, then submit once under the purchase key. The
   * coordinator sends that same key to the recorder, so a lost answer is read back, never repeated.
   */
  private async submitDemo(
    request: DemoVideoRequest,
    approval: { maximumMicrounits: number; idempotencyKey: string },
    context: AdapterContext,
  ): Promise<MediaVideoJob> {
    const key = approval.idempotencyKey;
    const quote = await this.quoteDemo(request, context);
    if (quote.maximumMicrounits > approval.maximumMicrounits)
      throw new MediaGenerationError("price_changed");
    let reply: Reply;
    try {
      reply = await this.json(
        await this.call("demo-video/execute", context, {
          body: { request: this.demoBody(request), quoteToken: quote.token },
          idempotencyKey: key,
          timeoutMs: 150_000,
        }),
        context,
        MAX_RESULT_JSON_BYTES,
      );
    } catch {
      context.signal.throwIfAborted();
      // The service may have accepted it: only its status under the same key can say.
      return { id: key, status: "queued" };
    }
    if (reply.status === "not_submitted") {
      const refused = (code: MediaGenerationError["code"], message?: string) => {
        const error = new MediaGenerationError(code);
        if (message) error.message = message;
        error.notSubmitted = true;
        return error;
      };
      if (reply.code === "demo_video_rejected") {
        const detail = typeof reply.message === "string" ? reply.message.slice(0, 300) : "";
        throw refused(
          "invalid_input",
          `The recorder refused this recording${detail ? `: ${detail}` : ""}. Nothing was submitted or charged. Fix the request or tell the person; do not retry automatically.`,
        );
      }
      if (reply.code === "demo_video_busy")
        throw refused(
          "rate_limit",
          "The recorder is busy right now. Nothing was submitted or charged. Tell the person to try again later; do not retry automatically.",
        );
      if (reply.code === "demo_video_unavailable")
        throw refused(
          "provider_failure",
          "The recorder is unavailable right now. Nothing was submitted or charged. Tell the person to try again later; do not retry automatically.",
        );
      if (reply.code === "demo_video_too_long")
        throw tooLongRecording();
      throw new MediaGenerationError(
        reply.code === "insufficient_contribution_credits" ? "insufficient_credits" : "price_changed",
      );
    }
    return this.demoJob(key, reply, context);
  }

  private async pollDemo(id: string, context: AdapterContext): Promise<MediaVideoJob> {
    if (id.length < 8 || id.length > 200) throw new MediaGenerationError("invalid_input");
    let reply: Reply;
    try {
      reply = await this.status(id, context, "demo-video");
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError && error.code === "authentication") throw error;
      return { id, status: "running" };
    }
    return reply.status === "not_submitted" ? { id, status: "failed" } : this.demoJob(id, reply, context);
  }

  private async demoJob(key: string, reply: Reply, context: AdapterContext): Promise<MediaVideoJob> {
    if (reply.status === "failed" || reply.status === "released") return { id: key, status: "failed" };
    if (reply.status !== "completed") return { id: key, status: reply.status === "running" ? "running" : "queued" };
    if (!reply.response || reply.response.error || !reply.response.video) return { id: key, status: "failed" };
    return { id: key, status: "completed", output: await this.video(key, context, "demo-video") };
  }

  async generateImage(input: MediaGenerationInput, context: AdapterContext): Promise<GeneratedMedia> {
    const key = input.approval?.idempotencyKey;
    let reply = await this.submit(input, "image", context);
    // Status reads never submit; they wait for the same purchase to settle.
    for (let attempt = 0; reply.status !== "completed" && attempt < 60; attempt++) {
      await delay(this.pollIntervalMs, undefined, { signal: context.signal });
      try {
        reply = await this.status(key!, context);
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof MediaGenerationError && error.code === "authentication") throw error;
        reply = { status: "uncertain" };
      }
      if (reply.status === "not_submitted" && attempt >= 2) throw new MediaGenerationError("provider_failure");
    }
    if (reply.status !== "completed") throw new MediaGenerationError("provider_failure");
    return this.image(reply);
  }

  async generateVideo(input: MediaGenerationInput, context: AdapterContext): Promise<MediaVideoJob> {
    const key = input.approval!.idempotencyKey;
    const reply = await this.submit(input, "video", context);
    if (reply.status === "completed") return this.finishVideo(key, reply, context);
    return { id: key, status: reply.status === "running" ? "running" : "queued" };
  }

  async pollVideo(id: string, context: AdapterContext): Promise<MediaVideoJob> {
    if (id.length < 8 || id.length > 200) throw new MediaGenerationError("invalid_input");
    let reply: Reply;
    try {
      reply = await this.status(id, context);
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError && error.code === "authentication") throw error;
      return { id, status: "running" };
    }
    if (reply.status === "not_submitted") return { id, status: "failed" };
    if (reply.status !== "completed") return { id, status: reply.status === "running" ? "running" : "queued" };
    return this.finishVideo(id, reply, context);
  }

  private async finishVideo(key: string, reply: Reply, context: AdapterContext): Promise<MediaVideoJob> {
    if (!reply.response || reply.response.error || !reply.response.video) return { id: key, status: "failed" };
    return { id: key, status: "completed", output: await this.video(key, context) };
  }
}

/** Mico demo videos are a second opt-in on top of Credit media: the recorder is a separate service. */
export function mycelliosDemoVideoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MYCELLIOS_DEMO_VIDEO_ENABLED === "true";
}

/** Credit-funded Mico media is opt-in with the same switch as the authenticated media proxy. */
export function mycelliosCreditMediaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED === "1") return false;
  return (
    env.MYCELLIOS_MEDIA_STUDIO_ENABLED === "true" || env.MYCELLIOS_MANAGED_APPS_ENABLED === "true"
  );
}

/** The run user's own saved Mycellios connection key; nothing else may fund their media. */
export async function ownedMycelliosApiKey(
  deps: { prisma: PrismaClient; secretStore: SecretStore },
  userId: string,
  matches: (apiKey: string) => boolean = () => true,
): Promise<string | null> {
  if (process.env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED === "1") return null;
  const credentials = await deps.prisma.userModelCredential.findMany({
    where: { userId, provider: OPENAI_COMPATIBLE_PROVIDER_ID },
    orderBy: newestModelCredentialOrder,
    select: { secretId: true },
  });
  for (const credential of credentials) {
    const secret = await deps.prisma.secret.findFirst({
      where: { id: credential.secretId, userId, spaceId: null },
      select: { ciphertext: true },
    });
    if (!secret) continue;
    const saved = parseModelSecret(await deps.secretStore.load(secret.ciphertext, credential.secretId));
    if (saved.kind === "openai_compatible" && isMycelliosBaseUrl(saved.baseUrl) && saved.apiKey?.trim() && matches(saved.apiKey.trim()))
      return saved.apiKey.trim();
  }
  return null;
}
