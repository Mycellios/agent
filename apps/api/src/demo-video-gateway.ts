import { readBoundedJsonResponse, readBoundedResponseBytes } from "@mycellios/core";
import { demoVideoRequestFromInput, demoVideoToolInputSchema } from "@mycellios/adapters/demo-video-tool";
import { DEMO_VIDEO_MODEL_ID, productBrand } from "@mycellios/contracts";
import { ORPCError } from "@orpc/server";
import { z } from "zod";

/**
 * The one server-side door to the Mycellios demo-video recorder (`/managed/demo-video/*`),
 * called with the viewer's own Mycellios key. The `video` capability of hosted apps
 * (hosted-webs/video.ts) is its only caller. Nothing the page sends is trusted: every request
 * is validated with the Mico tool's own schema before a credential is read or a byte is sent,
 * and the browser never picks the upstream URL, price or file size.
 */
export type DemoVideoAction = "info" | "quote" | "execute" | "status" | "content" | "done";

/** Opt-in twice: Credit media (managed apps or the media studio, as for Estudio IA) and the recorder. */
export function demoVideoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (
    (env.MYCELLIOS_MANAGED_APPS_ENABLED === "true" || env.MYCELLIOS_MEDIA_STUDIO_ENABLED === "true") &&
    env.MYCELLIOS_DEMO_VIDEO_ENABLED === "true"
  );
}

/** The recorder encodes to at most 10 MiB; one MiB of headroom for container overhead. */
export const DEMO_VIDEO_FILE_MAX_BYTES = 11 * 1024 * 1024;
const SERVICE_KEY = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);
const FORMATS = z.enum(["16x9", "9x16", "1x1"]);

const invalid = (cause?: unknown) =>
  new ORPCError("BAD_REQUEST", { cause, message: "This demo is not valid. Nothing was sent or charged." });

/** A screenplay as the recorder expects it; throws BAD_REQUEST for anything the Mico tool refuses. */
export function demoVideoRecording(value: unknown) {
  const parsed = demoVideoToolInputSchema.safeParse(value);
  if (!parsed.success) throw invalid(parsed.error);
  return { model: DEMO_VIDEO_MODEL_ID, ...demoVideoRequestFromInput(parsed.data) };
}
/** The screenplay text a page sent, as a validated recording input (the tool's own shape). */
export function parseScreenplay(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw invalid(cause);
  }
  demoVideoRecording(value);
  return value as Record<string, unknown>;
}

export type DemoVideoGatewayDeps = {
  /** The viewer's own Mycellios token (owned key or SSO), or null when they have none. */
  token: (userId: string, headers: Headers | undefined) => Promise<string | null>;
  fetch?: typeof fetch;
};
export type DemoVideoCall = {
  action: DemoVideoAction;
  userId: string;
  headers?: Headers;
  signal?: AbortSignal;
  /** `quote`: the screenplay. `execute`: `{ input, quoteToken }`. `status`/`content`/`done`: `{ idempotencyKey, format? }`. */
  payload?: unknown;
  /** The purchase key, `execute` only: the render service's Idempotency-Key. */
  key?: string;
};

export function demoVideoGateway(deps: DemoVideoGatewayDeps) {
  return async function call(request: DemoVideoCall): Promise<Record<string, unknown> | { data: string; mediaType: "video/mp4" }> {
    const { action } = request;
    let body: unknown;
    if (action === "quote") body = demoVideoRecording(request.payload);
    else if (action === "execute") {
      const parsed = z
        .object({ input: z.unknown(), quoteToken: z.string().min(1).max(2048) })
        .strict()
        .safeParse(request.payload ?? {});
      if (!parsed.success || !SERVICE_KEY.safeParse(request.key).success) throw invalid(parsed.success ? undefined : parsed.error);
      body = { request: demoVideoRecording(parsed.data.input), quoteToken: parsed.data.quoteToken };
    } else if (action !== "info") {
      const parsed = z
        .object({ idempotencyKey: SERVICE_KEY, ...(action === "content" ? { format: FORMATS.optional() } : {}) })
        .strict()
        .safeParse(request.payload ?? {});
      if (!parsed.success) throw invalid(parsed.error);
      body = parsed.data;
    }
    const token = await deps.token(request.userId, request.headers);
    if (!token) throw new ORPCError("UNAUTHORIZED");
    const signal = AbortSignal.any([AbortSignal.timeout(150000), ...(request.signal ? [request.signal] : [])]);
    const response = await (deps.fetch ?? fetch)(productBrand.apiBaseUrl + "/managed/demo-video/" + action, {
      method: action === "info" ? "GET" : "POST",
      redirect: "error",
      signal,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(action === "execute" ? { "idempotency-key": request.key! } : {}),
      },
      ...(action === "info" ? {} : { body: JSON.stringify(body) }),
    });
    // The service never created a purchase under an unknown key, so nothing was submitted or charged.
    if (action === "status" && response.status === 404) {
      await response.body?.cancel();
      return { status: "not_submitted" };
    }
    // A recording the service refuses to price (for example over its length limit) is an answer, not an outage.
    if (action === "quote" && response.status === 422) {
      const refusal = await readBoundedJsonResponse<{ error?: { code?: unknown } }>(response, 20_000, signal).catch(() => undefined);
      const code = refusal?.error?.code;
      return { status: "refused", code: typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? code : "demo_video_rejected" };
    }
    if ((action === "content" || action === "done") && response.status === 404) {
      await response.body?.cancel();
      throw new ORPCError("NOT_FOUND", { message: "The video is no longer available." });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ORPCError("SERVICE_UNAVAILABLE", {
        message: "The operation could not be completed. Check its status before sending it again.",
      });
    }
    if (action === "content") {
      if (!response.headers.get("content-type")?.startsWith("video/mp4")) {
        await response.body?.cancel();
        throw new ORPCError("SERVICE_UNAVAILABLE");
      }
      // Fail fast on a declared size, and never wait on a body past the deadline or the caller's abort.
      if (Number(response.headers.get("content-length")) > DEMO_VIDEO_FILE_MAX_BYTES) {
        await response.body?.cancel();
        throw new Error("The video is larger than the allowed download.");
      }
      const aborted = new Promise<never>((_, reject) => {
        const fail = () => reject(signal.reason ?? new Error("aborted"));
        if (signal.aborted) fail();
        else signal.addEventListener("abort", fail, { once: true });
      });
      aborted.catch(() => undefined);
      const bytes = await readBoundedResponseBytes(response, {
        maxBytes: DEMO_VIDEO_FILE_MAX_BYTES,
        tooLargeMessage: "The video is larger than the allowed download.",
        read: (operation) => Promise.race([operation(), aborted]),
      });
      return { data: Buffer.from(bytes).toString("base64"), mediaType: "video/mp4" };
    }
    return await readBoundedJsonResponse<Record<string, unknown>>(response, 2_000_000, signal);
  };
}
