import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { createOpenAiCompatibleFetch } from "@mycellios/adapters";
import { productBrand } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { networkSpeechIdentityIds } from "./network-speech-placement.js";
import {
  KOKORO_MODEL,
  MANAGED_KOKORO_MODEL,
  KOKORO_MAX_CREDIT_MICROUNITS,
  MAX_SPEECH_RESPONSE_BYTES,
  ZONOS_MODEL,
  resolveSpeechOptions,
  verifiedSpeechEnvelope,
} from "../../../../contracts/speech.js";

export async function renderNetworkSpeech(
  token: string,
  input: { text: string; language: "en" | "es"; signal?: AbortSignal; workerIdentityIds?: readonly string[]; managedKokoro?: boolean; preferZonos?: boolean },
  transport: typeof fetch = createOpenAiCompatibleFetch(),
) {
  const text = input.text.trim();
  if (!text || text.length > 400) {
    throw new ORPCError("BAD_REQUEST", { message: "Network speech needs between 1 and 400 characters." });
  }
  let identities: string[];
  try { identities = networkSpeechIdentityIds(input.workerIdentityIds?.join(",")); }
  catch { identities = []; }
  if (!input.managedKokoro && !identities.length) {
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Mycellios network voice is not ready. Choose local voice or try again later.", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });
  }
  let model: typeof KOKORO_MODEL | typeof ZONOS_MODEL = KOKORO_MODEL;
  if (input.preferZonos && input.language === "es" && identities.length) {
    const signal = AbortSignal.any([AbortSignal.timeout(2_000), ...(input.signal ? [input.signal] : [])]);
    try {
      const selection = await transport(new URL("/public/v1/spanish-speech-model", productBrand.apiBaseUrl), {
        redirect: "error", cache: "no-store", signal,
      });
      if (selection.ok) {
        const candidate = await readBoundedJsonResponse<{ model?: unknown }>(selection, 512, signal);
        if (candidate.model === ZONOS_MODEL) model = ZONOS_MODEL;
      } else await selection.body?.cancel();
    } catch { /* No synthesis has been submitted. Use the configured Kokoro route. */ }
  }
  const options = resolveSpeechOptions({ model, language: input.language });
  const signal = AbortSignal.any([
    AbortSignal.timeout(60_000),
    ...(input.signal ? [input.signal] : []),
  ]);
  const requestSpeech = (managed: boolean) =>
    transport(`${productBrand.apiBaseUrl}/chat/completions`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-mycellios-funding": "contribution-credits",
        ...(managed ? {
          "idempotency-key": randomUUID(),
          "x-mycellios-max-credit-microunits": String(KOKORO_MAX_CREDIT_MICROUNITS),
        } : {}),
      },
      body: JSON.stringify({
        model: managed ? MANAGED_KOKORO_MODEL : model,
        ...(managed || model === ZONOS_MODEL ? { max_tokens: 1 } : {}),
        messages: [{ role: "user", content: text }],
        stream: false,
        // No placement pin: the coordinator keeps contribution-funded speech on
        // replicas whose qualification lets settlement verify it, and never on a
        // legacy CPU worker (specs/node-owner-privacy, D7). The configured
        // identities only switch network voice on.
        ...options,
      }),
      signal,
    });
  let response: Response;
  try {
    const managed = model === KOKORO_MODEL && input.managedKokoro === true;
    response = await requestSpeech(managed);
    if (managed && identities.length && response.status === 400) {
      const refusal = await readBoundedJsonResponse<{ error?: { code?: string } }>(response, 4096, signal).catch(() => null);
      // This code is returned while quoting a missing offer, before any paid
      // request is submitted. Ambiguous errors and unsettled requests stay closed.
      if (refusal?.error?.code === "managed_model_unavailable") response = await requestSpeech(false);
    }
  } catch {
    if (signal.aborted && !input.signal?.aborted) {
      throw new ORPCError("GATEWAY_TIMEOUT", { message: "Mycellios network voice took too long. Try again later or choose local voice.", data: { voiceCode: "NETWORK_VOICE_TIMEOUT" } });
    }
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Mycellios network voice is unavailable.", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 202) {
      throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Mycellios is still checking the voice request. No automatic retry was sent.", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });
    }
    if (response.status === 401) {
      throw new ORPCError("FORBIDDEN", { message: "Your Mycellios key was rejected. Reconnect it in Models.", data: { voiceCode: "NETWORK_VOICE_KEY_REJECTED" } });
    }
    if (response.status === 403) {
      throw new ORPCError("FORBIDDEN", { message: "Your Mycellios connection cannot use this voice model. Check its access in Models.", data: { voiceCode: "NETWORK_VOICE_ACCESS_DENIED" } });
    }
    if (response.status === 402) {
      throw new ORPCError("PAYMENT_REQUIRED", { message: "You do not have enough Mycellios credits for this reply.", data: { voiceCode: "NETWORK_VOICE_CREDITS" } });
    }
    if (response.status === 429) {
      throw new ORPCError("TOO_MANY_REQUESTS", { message: "Mycellios network voice is busy. Try again later or choose local voice.", data: { voiceCode: "NETWORK_VOICE_BUSY" } });
    }
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Mycellios network voice is unavailable.", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });
  }
  try {
    const body = await readBoundedJsonResponse<{
      choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
    }>(
      response, MAX_SPEECH_RESPONSE_BYTES, signal,
    );
    const choice = body.choices?.[0];
    const content = choice?.message?.content;
    if (choice?.finish_reason !== "stop" || typeof content !== "string") throw new Error("Incomplete speech envelope");
    const verified = verifiedSpeechEnvelope(content, text, options);
    return { bytes: Buffer.from(verified.audio.data, "base64"), mimeType: "audio/wav" };
  } catch {
    throw new ORPCError("BAD_GATEWAY", { message: "Mycellios returned invalid speech audio.", data: { voiceCode: "NETWORK_VOICE_INVALID_AUDIO" } });
  }
}
