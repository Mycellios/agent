import type {
  AdapterContext,
  AdapterDescriptor,
  LiveTranscriptionFailure,
  LiveTranscriptionHandlers,
  LiveTranscriptionProvider,
  LiveTranscriptionSession,
  VoiceVerifyResult,
} from "@mycellios/adapter-kit";
import WebSocket from "ws";
import { LiveTranscriptAssembler } from "./live-transcript-assembler.js";

/**
 * Gemini Live API in transcription-only mode (`gemini-transcribe-live-1`). The key travels
 * in the connection URL, as Google documents, so the URL is never logged or forwarded, and
 * no upstream text (close reasons, error bodies) is passed on: only the codes below.
 */

const LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const MAX_UPSTREAM_MESSAGE_BYTES = 256 * 1024;
const MAX_BUFFERED_BYTES = 512 * 1024;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const SETUP_TIMEOUT_MS = 10_000;
const VERIFY_TIMEOUT_MS = 10_000;
const MAX_VOCABULARY = 1_000;

type SocketLike = Pick<WebSocket, "on" | "send" | "close" | "terminate"> & {
  readyState: number;
  bufferedAmount: number;
};

export type GeminiLiveTranscriptionOptions = {
  connect?: (url: string, options: WebSocket.ClientOptions) => SocketLike;
  fetch?: typeof fetch;
  now?: () => number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

const OPEN = 1;

export class GeminiLiveTranscriptionProvider implements LiveTranscriptionProvider {
  constructor(private readonly options: GeminiLiveTranscriptionOptions = {}) {}

  describe(): AdapterDescriptor<{ sampleRateHz: 16000 }> {
    return {
      id: "gemini-live-transcription",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { sampleRateHz: 16000 },
    };
  }

  async verify(apiKey: string, context: AdapterContext): Promise<VoiceVerifyResult> {
    const fetchImpl = this.options.fetch ?? fetch;
    try {
      const res = await fetchImpl(MODELS_URL, {
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(VERIFY_TIMEOUT_MS)]),
      });
      // Only the status matters; the body is never read.
      void res.body?.cancel().catch(() => undefined);
      if (res.ok) return { ok: true };
      if (res.status === 400 || res.status === 401 || res.status === 403)
        return { ok: false, message: "Google rejected that API key." };
      if (res.status === 429) return { ok: false, message: "That Google key is out of quota." };
      return { ok: false, message: "Google could not check that key right now. Try again." };
    } catch {
      return { ok: false, message: "Couldn't reach Google to check that key. Check your connection." };
    }
  }

  open(
    input: { apiKey: string; model: string; vocabulary: string[]; languageCodes: string[] },
    handlers: LiveTranscriptionHandlers,
    _context: AdapterContext,
  ): LiveTranscriptionSession {
    const setTimer = this.options.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    const clearTimer = this.options.clearTimeout ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
    const now = this.options.now ?? Date.now;
    const assembler = new LiveTranscriptAssembler(now);
    let socket: SocketLike | undefined;
    let ready = false;
    let finished = false;
    let closing = false;
    let setupTimer: unknown;
    let finalTimer: unknown;
    let lastPartial = "";

    const clearTimers = () => {
      if (setupTimer !== undefined) clearTimer(setupTimer);
      if (finalTimer !== undefined) clearTimer(finalTimer);
      setupTimer = undefined;
      finalTimer = undefined;
    };
    const kill = () => {
      try {
        socket?.terminate();
      } catch {
        // already closed
      }
    };
    const finish = (failure?: LiveTranscriptionFailure) => {
      if (finished) return;
      finished = true;
      clearTimers();
      handlers.onClose(failure);
    };
    const fail = (failure: LiveTranscriptionFailure) => {
      if (finished) return;
      closing = true;
      kill();
      finish(failure);
    };
    const emitPartial = () => {
      const text = assembler.partial();
      if (text === lastPartial) return;
      lastPartial = text;
      if (text) handlers.onPartial(text);
    };
    const emitResult = (result: { text: string; languageCode?: string } | undefined) => {
      if (!result) return;
      if (finalTimer !== undefined) clearTimer(finalTimer);
      finalTimer = undefined;
      lastPartial = "";
      handlers.onFinal(result.text, result.languageCode);
    };
    const armFinalTimer = () => {
      if (finalTimer !== undefined) clearTimer(finalTimer);
      finalTimer = undefined;
      const due = assembler.deadline();
      if (due === undefined || finished) return;
      finalTimer = setTimer(() => {
        finalTimer = undefined;
        emitResult(assembler.tick());
        armFinalTimer();
      }, Math.max(0, due - now()));
    };

    const url = `${LIVE_URL}?key=${encodeURIComponent(input.apiKey)}`;
    try {
      const options: WebSocket.ClientOptions = {
        maxPayload: MAX_UPSTREAM_MESSAGE_BYTES,
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        perMessageDeflate: false,
      };
      socket = this.options.connect ? this.options.connect(url, options) : new WebSocket(url, options);
    } catch {
      // A constructor error can echo the URL, key included: report only the code.
      queueMicrotask(() => finish("upstream_unavailable"));
      return { sendAudio() {}, end() {}, close() {} };
    }
    const upstream = socket;

    const send = (message: object): boolean => {
      if (upstream.readyState !== OPEN) return false;
      try {
        upstream.send(JSON.stringify(message));
      } catch {
        fail("upstream_closed");
        return false;
      }
      return true;
    };

    upstream.on("open", () => {
      const vocabulary = input.vocabulary.slice(0, MAX_VOCABULARY);
      send({
        setup: {
          model: `models/${input.model}`,
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription: {
            languageCodes: input.languageCodes,
            customVocabulary: vocabulary,
            mode: "VERBATIM",
          },
        },
      });
      setupTimer = setTimer(() => {
        setupTimer = undefined;
        if (!ready) fail("upstream_unavailable");
      }, SETUP_TIMEOUT_MS);
    });

    upstream.on("unexpected-response", (request: { destroy?: () => void }, response: { statusCode?: number; destroy?: () => void }) => {
      const status = response.statusCode ?? 0;
      try {
        response.destroy?.();
        request.destroy?.();
      } catch {
        // already torn down
      }
      fail(status === 429 ? "quota" : status === 400 || status === 401 || status === 403 ? "key_rejected" : "upstream_unavailable");
    });

    upstream.on("message", (data: WebSocket.RawData) => {
      if (finished) return;
      let message: unknown;
      try {
        message = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.concat(data as Buffer[]).toString("utf8"));
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      const frame = message as Record<string, unknown>;
      if ("setupComplete" in frame) {
        if (!ready) {
          ready = true;
          if (setupTimer !== undefined) clearTimer(setupTimer);
          setupTimer = undefined;
          handlers.onReady();
        }
        return;
      }
      if ("goAway" in frame) {
        fail("session_limit");
        return;
      }
      const content = frame.serverContent;
      if (!content || typeof content !== "object") return;
      const body = content as Record<string, unknown>;
      const interim = readText(body.interimInputTranscription);
      if (interim !== undefined) assembler.interim(interim);
      if (body.inputTranscription !== undefined && body.inputTranscription !== null) {
        const settled = body.inputTranscription as Record<string, unknown>;
        const text = typeof settled.text === "string" ? settled.text : "";
        const language = typeof settled.languageCode === "string" ? settled.languageCode : undefined;
        assembler.final(text, language);
        emitPartial();
      } else if (interim !== undefined) {
        emitPartial();
      }
      if (body.turnComplete === true || body.generationComplete === true) emitResult(assembler.turnComplete());
      armFinalTimer();
    });

    upstream.on("error", () => {
      fail(ready ? "upstream_closed" : "upstream_unavailable");
    });

    upstream.on("close", (code: number, reason: Buffer) => {
      if (closing || finished) {
        finish();
        return;
      }
      const text = reason?.toString("utf8") ?? "";
      finish(classifyClose(code, text, ready));
    });

    return {
      sendAudio(pcm16k) {
        if (!ready || finished) return;
        send({
          realtimeInput: {
            audio: { data: Buffer.from(pcm16k).toString("base64"), mimeType: "audio/pcm;rate=16000" },
          },
        });
        if (upstream.bufferedAmount > MAX_BUFFERED_BYTES) fail("upstream_slow");
      },
      end() {
        if (!ready || finished) return;
        assembler.end();
        send({ realtimeInput: { audioStreamEnd: true } });
        armFinalTimer();
      },
      close() {
        if (finished) return;
        closing = true;
        try {
          upstream.close(1000);
        } catch {
          kill();
        }
        finish();
      },
    };
  }
}

function readText(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const text = (value as { text?: unknown }).text;
  return typeof text === "string" ? text : "";
}

function classifyClose(code: number, reason: string, ready: boolean): LiveTranscriptionFailure {
  if (/quota|RESOURCE_EXHAUSTED/i.test(reason)) return "quota";
  if (code === 1008 || /api key/i.test(reason)) return "key_rejected";
  if (code === 1007 || /INVALID_ARGUMENT/.test(reason)) return "config_rejected";
  return ready ? "upstream_closed" : "upstream_unavailable";
}
