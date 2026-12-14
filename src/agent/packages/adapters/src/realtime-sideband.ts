import WebSocket from "ws";

/**
 * Credits-funded realtime calls (specs/realtime-mico-calls/spec.md, "Paid with Credits").
 * Audio flows between the browser and OpenAI; the server keeps its own control socket on
 * the same call (`?call_id=`) to read every usage report and to hang up at the call's limit.
 */

/** USD per million tokens. The operator can override each figure; there is no margin. */
export type RealtimePrices = {
  textInput: number;
  cachedTextInput: number;
  textOutput: number;
  audioInput: number;
  cachedAudioInput: number;
  audioOutput: number;
  imageInput: number;
  transcriptionAudioInput: number;
  transcriptionTextInput: number;
  transcriptionTextOutput: number;
};

/**
 * Published OpenAI list prices for gpt-realtime-2.1-mini (the same as the retiring
 * gpt-realtime-mini) and gpt-4o-mini-transcribe.
 */
export const DEFAULT_REALTIME_MINI_PRICES: RealtimePrices = {
  textInput: 0.6,
  cachedTextInput: 0.06,
  textOutput: 2.4,
  audioInput: 10,
  cachedAudioInput: 0.3,
  audioOutput: 20,
  imageInput: 0.8,
  transcriptionAudioInput: 3,
  transcriptionTextInput: 1.25,
  transcriptionTextOutput: 5,
};

export type RealtimeUsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
  /** Usage reports read so far; the receipt says how much evidence it rests on. */
  reports: number;
};

export const EMPTY_REALTIME_USAGE: RealtimeUsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  costUsd: 0,
  reports: 0,
};

type Counted = Record<string, unknown> | undefined;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Adds one provider report: a `response.done` usage or an input transcription's usage.
 * Anything else returns the totals unchanged.
 */
export function addRealtimeUsage(
  totals: RealtimeUsageTotals,
  event: unknown,
  prices: RealtimePrices,
): RealtimeUsageTotals {
  if (!event || typeof event !== "object") return totals;
  const message = event as { type?: unknown; response?: { usage?: Counted }; usage?: Counted };
  const perToken = (price: number) => price / 1_000_000;
  if (message.type === "response.done") {
    const usage = message.response?.usage;
    if (!usage) return totals;
    const input = (usage.input_token_details ?? {}) as Record<string, unknown>;
    const cached = (input.cached_tokens_details ?? {}) as Record<string, unknown>;
    const output = (usage.output_token_details ?? {}) as Record<string, unknown>;
    const cachedText = count(cached.text_tokens);
    const cachedAudio = count(cached.audio_tokens);
    const cachedImage = count(cached.image_tokens);
    const text = Math.max(0, count(input.text_tokens) - cachedText);
    const audio = Math.max(0, count(input.audio_tokens) - cachedAudio);
    const image = Math.max(0, count(input.image_tokens) - cachedImage);
    // Tokens a report counts but does not break down (reasoning, new modalities) are
    // priced as text, so nothing reported is ever metered as free.
    const otherInput = Math.max(0, count(usage.input_tokens) - count(input.text_tokens) - count(input.audio_tokens) - count(input.image_tokens));
    const otherOutput = Math.max(0, count(usage.output_tokens) - count(output.text_tokens) - count(output.audio_tokens));
    const cost =
      (text + otherInput) * perToken(prices.textInput) +
      audio * perToken(prices.audioInput) +
      (image + cachedImage) * perToken(prices.imageInput) +
      cachedText * perToken(prices.cachedTextInput) +
      cachedAudio * perToken(prices.cachedAudioInput) +
      (count(output.text_tokens) + otherOutput) * perToken(prices.textOutput) +
      count(output.audio_tokens) * perToken(prices.audioOutput);
    return {
      inputTokens: totals.inputTokens + count(usage.input_tokens),
      outputTokens: totals.outputTokens + count(usage.output_tokens),
      cachedTokens: totals.cachedTokens + count(input.cached_tokens),
      costUsd: totals.costUsd + cost,
      reports: totals.reports + 1,
    };
  }
  if (message.type === "conversation.item.input_audio_transcription.completed") {
    const usage = message.usage;
    if (!usage) return totals;
    const input = (usage.input_token_details ?? {}) as Record<string, unknown>;
    // A duration-billed report has no tokens; price it as audio tokens at 10 per second.
    const seconds = usage.type === "duration" ? count(usage.seconds) : 0;
    const audio = seconds ? seconds * 10 : count(input.audio_tokens);
    const text = count(input.text_tokens);
    const output = count(usage.output_tokens);
    const cost =
      audio * perToken(prices.transcriptionAudioInput) +
      text * perToken(prices.transcriptionTextInput) +
      output * perToken(prices.transcriptionTextOutput);
    return {
      inputTokens: totals.inputTokens + (seconds ? audio : count(usage.input_tokens)),
      outputTokens: totals.outputTokens + output,
      cachedTokens: totals.cachedTokens,
      costUsd: totals.costUsd + cost,
      reports: totals.reports + 1,
    };
  }
  return totals;
}

const REALTIME_URL = "wss://api.openai.com/v1/realtime";
const CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isRealtimeCallId(value: string | null | undefined): value is string {
  return Boolean(value && CALL_ID.test(value));
}

/** The call id from the `Location` header of a created call. */
export function realtimeCallIdFromLocation(location: string | null): string | undefined {
  const match = /^(?:https:\/\/api\.openai\.com)?\/v1\/realtime\/calls\/([A-Za-z0-9_-]{1,128})$/.exec(
    location?.trim() ?? "",
  );
  return match?.[1];
}

/** Ends the call on OpenAI's side. Repeating it for an ended call is harmless. */
export async function hangUpRealtimeCall(
  apiKey: string,
  callId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!isRealtimeCallId(callId)) return false;
  try {
    const res = await fetchImpl(`${CALLS_URL}/${callId}/hangup`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    void res.body?.cancel().catch(() => undefined);
    // 404: the call already ended.
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

export type RealtimeSideband = { close(): void };

/**
 * Reads the call's server events. `onEvent` gets each parsed event; `onClose` runs once,
 * when the call ends or the socket fails: `opened` says whether it ever connected and
 * `failed` whether it broke instead of closing.
 */
export function openRealtimeSideband(input: {
  apiKey: string;
  callId: string;
  onEvent: (event: unknown) => void;
  onClose: (outcome: { opened: boolean; failed: boolean }) => void;
  connect?: (url: string, headers: Record<string, string>) => WebSocket;
}): RealtimeSideband {
  const url = `${REALTIME_URL}?call_id=${encodeURIComponent(input.callId)}`;
  const headers = { authorization: `Bearer ${input.apiKey}` };
  const socket = input.connect
    ? input.connect(url, headers)
    : new WebSocket(url, { headers, maxPayload: 4 * 1024 * 1024 });
  let opened = false;
  let closed = false;
  let failed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    input.onClose({ opened, failed });
  };
  socket.on("open", () => {
    opened = true;
  });
  socket.on("message", (data: WebSocket.RawData) => {
    let event: unknown;
    try {
      event = JSON.parse(data.toString());
    } catch {
      return;
    }
    input.onEvent(event);
  });
  socket.on("close", finish);
  socket.on("error", () => {
    failed = true;
    try {
      socket.terminate();
    } catch {
      // already closed
    }
    finish();
  });
  return {
    close() {
      try {
        socket.close();
      } catch {
        // already closed
      }
    },
  };
}

export const QWEN_LIVE_MODEL = "qwen/qwen-audio-3.1-realtime-flash";

/** Fixed upstream. Credentials and the cost stream stay on the API server. */
export function openQwenVoice(apiKey: string) {
  return new WebSocket("wss://openrouter.ai/api/alpha/realtime?model=" + QWEN_LIVE_MODEL, {
    headers: { Authorization: "Bearer " + apiKey },
    handshakeTimeout: 10_000,
    maxPayload: 2_000_000,
    perMessageDeflate: false,
  });
}
