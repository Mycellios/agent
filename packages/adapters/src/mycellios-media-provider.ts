import { setTimeout as delay } from "node:timers/promises";
import type {
  AdapterContext,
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
export class MycelliosCreditMediaProvider implements MediaGenerationProvider {
  readonly id = "mycellios-credits";
  readonly capabilities = { images: true, video: true, offline: false };
  readonly pricing: MediaPricing;
  private readonly baseUrl: string;
  private readonly pollIntervalMs: number;
  constructor(
    private readonly options: {
      apiKey: string;
      fetch?: typeof fetch;
      /** Tests only; production always uses the canonical service. */
      baseUrl?: string;
      pollIntervalMs?: number;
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
  }

  private async call(
    path: string,
    context: AdapterContext,
    init: { body?: unknown; idempotencyKey?: string; timeoutMs: number },
  ): Promise<Response> {
    context.signal.throwIfAborted();
    return (this.options.fetch ?? fetch)(`${this.baseUrl}/managed/media/${path}`, {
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
      const reply = await this.json(await this.call("models", context, { timeoutMs: 15_000 }), context);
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
        await this.call("quote", context, { body: this.requestBody(request), timeoutMs: 30_000 }),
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
        await this.call("execute", context, {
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

  private async status(key: string, context: AdapterContext): Promise<Reply> {
    const response = await this.call("status", context, {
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

  private async video(key: string, context: AdapterContext): Promise<GeneratedMedia> {
    const response = await this.call("content", context, {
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

/** Credit-funded Mico media is opt-in with the same switch as the authenticated media proxy. */
export function mycelliosCreditMediaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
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
