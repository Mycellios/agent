import { t } from "@lingui/core/macro";
import { canAutomaticallyUseCohere, type LocalDictationOptions } from "@mycellios/contracts";
import { microphoneAccessDenied, microphoneAccessMessage } from "./microphone-access.js";
import { desktopBridge } from "./desktop";
import { authClient } from "./auth";
import { speaker } from "./tts";
import { prepareNetworkTranscriptionAudio } from "./transcription-audio";
import {
  isTechnicalTranscriptionError,
  joinPieces,
  localTranscriptionSamples,
  TRANSCRIPTION_FAILED,
  transcriptionPieces,
} from "./local-transcription";
import { getGeneralPreferences, networkDictationByDefault } from "./general-preferences";
import { playRecordingLimitStop, playRecordingLimitWarning, RECORDING_WARNING_LEAD_MS, unlockReplySound } from "./reply-sound";
import { readBoundedResponseBytes, speechLocaleTag } from "@mycellios/core";
import { isAndroidHost, startAndroidDictation } from "./android-host";
import { appPath } from "./app-path";
import { getActiveUiLocale } from "./i18n.js";
import { readUiLocalePreference, UI_LOCALES } from "./ui-locale";
import { selectedSpaceId, withSpaceHeaders } from "./rpc.js";
import { errorText, voiceAccountErrorText } from "./user-error.js";
import { MICROPHONE_SILENT, microphoneDeliversSignal, transcriptionProblem } from "./dictation-readiness";
import {
  blockLiveTranscription,
  LIVE_TRANSCRIPTION_STOPPED,
  LiveTranscriptionStream,
  liveTranscriptionReady,
  liveTranscriptionSocketUrl,
} from "./live-transcription";

/** The AudioWorklet that turns the microphone into 16 kHz PCM16 for live transcription. */
const PCM16_WORKLET_PATH = "/audio/pcm16-capture-v1.js";

export type DictationMode = "hold" | "endpoint";

export type DictationSnapshot = {
  /** `preparing`: Desktop is downloading its local speech model before the first dictation. */
  status: "idle" | "preparing" | "listening" | "transcribing";
  transcript: string;
  error?: string;
  level?: number;
  transcriptAfterStop?: boolean;
  silentInput?: boolean;
  /** Share of the local speech model downloaded so far, 0..1, while preparing. */
  progress?: number;
};

/** How often the download progress of the local speech model is read. */
const LOCAL_MODEL_PROGRESS_MS = 500;

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: SpeechRecognitionResultList }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  onstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const IDLE: DictationSnapshot = { status: "idle", transcript: "" };
/**
 * Quiet gap that ends an utterance, measured on the page. Chrome's own end-of-speech
 * fires on any pause, which cuts a caller off mid-sentence; a natural breath is well
 * under this, a finished turn is well over it.
 */
const ENDPOINT_SILENCE_MS = 1200;
const ENDPOINT_TICK_MS = 80;
const SILENCE_RMS = 0.035;
export const TRANSCRIPTION_RESPONSE_TIMEOUT_MS = 70_000;
export const MAX_TRANSCRIPTION_RESPONSE_BYTES = 64 * 1024;
const ENDPOINT_UNSUPPORTED =
  "This browser can't detect when you stop talking. Use Chrome, the desktop app, or hold-to-talk in the composer.";
/** Web Speech codes that mean the cloud recognizer cannot be used. */
const WARM_MICROPHONE_MS = 60_000;
const WEB_SPEECH_SERVICE_ERRORS = new Set(["network", "service-not-allowed"]);

export function webSpeechAvailable(): boolean {
  return Boolean(speechRecognitionCtor()) && !electronSpeechHost();
}

/**
 * Electron exposes webkitSpeechRecognition without a speech-service key, so
 * recognition fails with `network`. Don't treat that API as available there.
 */
function electronSpeechHost(): boolean {
  if (desktopBridge()) return true;
  if (typeof navigator === "undefined") return false;
  const agent = navigator.userAgent;
  return typeof agent === "string" && agent.includes("Electron");
}

/**
 * Phones cannot hold a speech session open: `start()` replays the system tone on every
 * restart and the session ends at each pause, so Web Speech there means one beep per
 * phrase and a transcript that keeps getting cut. Server transcription records silently,
 * so prefer it on mobile browsers wherever a provider can transcribe.
 */
const NETWORK_ANSWER_REUSE_MS = 5 * 60_000;
const networkAnswers = new Map<string, number>();
/** Whether the network can transcribe for this account and Mico now (a free check, never paid); remembered briefly. */
async function networkDictationAnswers(accountId: string, botId: string, spaceId: string | null): Promise<boolean> {
  const key = JSON.stringify([accountId, botId, spaceId]);
  const at = networkAnswers.get(key);
  if (at !== undefined && Date.now() - at < NETWORK_ANSWER_REUSE_MS) return true;
  const problem = await transcriptionProblem({
    local: false, native: undefined, network: { accountId, botId }, spaceId,
  }).catch(() => "unknown");
  if (problem !== null) { networkAnswers.delete(key); return false; }
  networkAnswers.set(key, Date.now());
  return true;
}

export function prefersServerDictation(): boolean {
  if (typeof navigator === "undefined") return false;
  const agent = typeof navigator.userAgent === "string" ? navigator.userAgent : "";
  if (/android|iphone|ipod|ipad|mobile/i.test(agent)) return true;
  // iPadOS 13+ reports a desktop Safari user agent, so fall back to touch support.
  const touchPoints = typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0;
  return touchPoints > 1 && /macintosh/i.test(agent);
}

/** Connected server transcription should take over after Web Speech cannot run. */
export function webSpeechNeedsServerFallback(
  error: string | undefined,
  transcribe: boolean,
): boolean {
  return transcribe && typeof error === "string" && WEB_SPEECH_SERVICE_ERRORS.has(error);
}

/**
 * Web Speech ends the session on its own, and every start() plays the recognizer's tone.
 * When the browser cannot hold the microphone the sessions end the moment they begin, so
 * an immediate restart turns into a stream of beeps. Back off, then hand the microphone
 * over instead of hammering it.
 */
const RESTART_SHORT_SESSION_MS = 400;
const RESTART_BACKOFF_AFTER = 2;
const RESTART_BACKOFF_MS = 900;
const RESTART_GIVE_UP_AFTER = 4;
const RESTART_GIVE_UP_ERROR =
  "The browser keeps dropping the microphone. Start dictation again to retry.";

/**
 * The language the recognizer listens in: the app's own language when the UI is
 * in another one, and the browser's otherwise.
 *
 * English is also the app's fallback for a browser language it ships no catalog
 * for, so an Italian browser would lose its Italian recognition by following the
 * app. The browser's language stays in that case.
 */
export function recognitionLanguage(): string {
  const explicit = getGeneralPreferences().dictationLanguage;
  const browser = navigator.language || "en-US";
  const selected = UI_LOCALES.find(locale => locale === explicit);
  if (selected) {
    // Keep the speaker's region (es-MX, en-GB) when it matches the chosen language.
    return browser.toLowerCase().startsWith(selected.toLowerCase() + "-") ? browser : speechLocaleTag(selected);
  }
  if (readUiLocalePreference() === "system") return browser;
  const tag = speechLocaleTag(getActiveUiLocale());
  return tag && tag !== "en-US" ? tag : browser;
}

/**
 * Language hint for server transcription: the primary subtag of the app's own locale
 * (`es`, `pt`, `zh`). Undefined leaves detection to the provider.
 */
export function transcriptionLanguage(): string | undefined {
  const explicit = getGeneralPreferences().dictationLanguage;
  if (explicit !== "auto") return explicit.split("-")[0]?.toLowerCase();
  const tag = speechLocaleTag(getActiveUiLocale());
  return tag ? tag.split("-")[0]?.toLowerCase() : undefined;
}

function normalizedTranscript(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function startsWithWholePrefix(text: string, prefix: string): boolean {
  const head = prefix.toLowerCase();
  const tail = text.toLowerCase();
  if (!tail.startsWith(head)) return false;
  // Index by code point. A supplementary-plane letter is two UTF-16 units, and
  // the first half alone is not a letter.
  const point = tail.codePointAt(head.length);
  if (point === undefined) return true;
  // Punctuation ends the retained word. Letters, numbers, and "_" continue it.
  return !/[\p{L}\p{N}_]/u.test(String.fromCodePoint(point));
}

/** Join carried Web Speech with a restarted session at their longest whole-word overlap. */
export function combineTranscript(prefix: string, speechText: string): string {
  const head = normalizedTranscript(prefix);
  const tail = speechText.trim();
  if (!head) return tail;
  if (!tail) return head;
  if (startsWithWholePrefix(tail, head)) return tail;
  const normalizedTail = normalizedTranscript(tail);
  for (let start = 0; start < head.length; start += 1) {
    if (start > 0 && !/\s/u.test(head[start - 1] ?? "")) continue;
    const overlap = head.slice(start);
    if (startsWithWholePrefix(normalizedTail, overlap)) {
      return head.slice(0, start) + normalizedTail;
    }
  }
  return `${head} ${normalizedTail}`;
}

function speechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const host = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition;
}

function audioContextCtor(): (new () => AudioContext) | undefined {
  if (typeof AudioContext === "function") return AudioContext;
  if (typeof window === "undefined") return undefined;
  const host = window as Window & { webkitAudioContext?: typeof AudioContext };
  return host.webkitAudioContext;
}

export class Dictation {
  private snapshot: DictationSnapshot = IDLE;
  private watchers = new Set<(s: DictationSnapshot) => void>();
  private nativeCapture: ReturnType<typeof startAndroidDictation> | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private media: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private token = 0;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private transcribeAbort: AbortController | null = null;
  private audioContext: AudioContext | null = null;
  private meterStream: MediaStream | null = null;
  private vadTimer: ReturnType<typeof setInterval> | undefined;
  private onFinal: ((text: string) => void) | null = null;
  private requireFinalResult = false;
  private onSpeechStart: (() => void) | undefined;
  private onReady: (() => void) | undefined;
  /**
   * The microphone of the last endpoint recording, kept open between turns of a voice
   * conversation: reopening it takes long enough to cut off the start of the next sentence.
   */
  private warmStream: MediaStream | null = null;
  private warmRelease: ReturnType<typeof setTimeout> | undefined;
  /** The last stop handed the microphone to the next recording instead of closing it. */
  private stopKeepsMicrophone = false;
  /** The transcription path that last proved ready, and when. */
  private readyKey = "";
  private readyAt = 0;
  private onRecording: ((audio: Blob) => void) | undefined;
  private skipRecordingTranscription = false;
  private useLocalTranscription = false;
  /** Whether the server's transcription may take over when the PC's own model fails. */
  private serverTranscription = false;
  private localOptions?: LocalDictationOptions;
  private networkTarget: { accountId: string; botId: string; byDefault?: boolean } | null = null;
  /** Set while this listen() streams to live transcription; the recording stays the fallback. */
  private liveTarget: { spaceId: string | null; botId: string } | null = null;
  /** Whether the recorded clip may go to the provider's transcription when live fails. */
  private liveFallback = false;
  private liveStream: LiveTranscriptionStream | null = null;
  private liveNode: AudioWorkletNode | null = null;
  private liveSource: MediaStreamAudioSourceNode | null = null;
  private waitForSpeechEnd = false;
  private finishingSpeech = false;
  private reportBufferedTranscript = false;
  private recordingLimit?: ReturnType<typeof setTimeout>;
  private recordingWarning?: ReturnType<typeof setTimeout>;
  /**
   * Whether the level meter of the current endpoint recording has heard speech; null when no
   * meter runs. A recording that never heard any is discarded, never sent to transcription:
   * speech models invent text from room noise.
   */
  private recordingHeardSpeech: boolean | null = null;
  private discardRecording = false;

  subscribe(fn: (s: DictationSnapshot) => void): () => void {
    this.watchers.add(fn);
    fn(this.snapshot);
    return () => {
      this.watchers.delete(fn);
    };
  }

  get state(): DictationSnapshot {
    return this.snapshot;
  }

  owns(onFinal: (text: string) => void): boolean {
    return this.onFinal === onFinal;
  }

  private set(next: DictationSnapshot) {
    this.snapshot = next;
    for (const watcher of [...this.watchers]) watcher(next);
  }

  stop(reason: "submit" | "cancel" | "replace" = "cancel") {
    this.stopKeepsMicrophone = reason === "replace";
    if (reason !== "replace") this.releaseWarmStream();
    this.onReady = undefined;
    this.nativeCapture?.cancel();
    this.nativeCapture = null;
    clearTimeout(this.recordingLimit);
    clearTimeout(this.recordingWarning);
    this.recordingHeardSpeech = null;
    this.discardRecording = false;
    this.token += 1;
    this.transcribeAbort?.abort();
    this.transcribeAbort = null;
    this.stopVad();
    clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (reason === "submit") rec.stop();
        else rec.abort();
      } catch {
        // already stopped
      }
    }
    const media = this.media;
    this.media = null;
    if (media && media.state !== "inactive") {
      try {
        media.stop();
      } catch {
        // already stopped
      }
    }
    this.chunks = [];
    this.onFinal = null;
    this.requireFinalResult = false;
    this.onRecording = undefined;
    this.skipRecordingTranscription = false;
    this.useLocalTranscription = false;
    this.serverTranscription = false;
    this.networkTarget = null;
    this.closeLive();
    this.liveTarget = null;
    this.liveFallback = false;
    this.localOptions = undefined;
    this.waitForSpeechEnd = false;
    this.finishingSpeech = false;
    this.reportBufferedTranscript = false;
    if (this.snapshot.status !== "idle" || this.snapshot.error) this.set(IDLE);
  }

  async listen(opts: {
    mode: DictationMode;
    spaceId?: string | null;
    botId?: string;
    transcribe?: boolean;
    preferServer?: boolean;
    endpointMs?: number;
    /** A spoken approval cannot use a browser guess, even after a long silence. */
    requireFinalResult?: boolean;
    onFinal: (text: string) => void;
    onSpeechStart?: () => void;
    /** The microphone is recording: words said from now on are heard. */
    onReady?: () => void;
    onRecording?: (audio: Blob) => void;
    waitForSpeechEnd?: boolean;
    liveTranscript?: boolean;
    /**
     * Stream the microphone to live transcription when the person connected a key for it.
     * Words appear as they speak; the recording keeps running as the fallback.
     */
    liveTranscription?: boolean;
  }): Promise<void> {
    this.stop("replace");
    if (opts.mode === "hold") speaker.stop();
    const mine = this.token;
    const spaceId = opts.spaceId !== undefined ? opts.spaceId : selectedSpaceId();
    this.onFinal = opts.onFinal;
    this.requireFinalResult = opts.mode === "endpoint" && opts.requireFinalResult === true;
    this.onSpeechStart = opts.onSpeechStart;
    this.onReady = opts.onReady;
    this.onRecording = opts.onRecording;
    this.skipRecordingTranscription = Boolean(opts.onRecording && opts.transcribe === false);
    this.waitForSpeechEnd = opts.waitForSpeechEnd === true;
    this.reportBufferedTranscript = Boolean(opts.liveTranscript || opts.onRecording);
    this.set({ status: "listening", transcript: "" });
    const transcribe = Boolean(opts.transcribe);
    if (opts.onRecording) {
      await this.listenRecorder(mine, "hold", ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    const networkAccount = getGeneralPreferences().networkTranscriptionAccount;
    if (networkAccount) {
      const session = await authClient.getSession({ query: { disableCookieCache: true } });
      if (this.token !== mine) return;
      if (session.data?.user.id !== networkAccount || !opts.botId) {
        this.failListening(mine, "Select Mycellios dictation for this account in Voice settings, then open a Mico.");
        return;
      }
      this.networkTarget = { accountId: networkAccount, botId: opts.botId };
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    // A phone with nothing chosen and no provider that transcribes: the network, when it answers.
    // Anything the check refuses (no connection, no Credits, offline) keeps the device path.
    if (!transcribe && opts.botId && !isAndroidHost() && networkDictationByDefault(getGeneralPreferences(), prefersServerDictation())) {
      const session = await authClient.getSession({ query: { disableCookieCache: true } });
      if (this.token !== mine) return;
      const accountId = session.data?.user.id;
      if (accountId && await networkDictationAnswers(accountId, opts.botId, spaceId)) {
        if (this.token !== mine) return;
        this.networkTarget = { accountId, botId: opts.botId, byDefault: true };
        await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
        return;
      }
      if (this.token !== mine) return;
    }
    const { dictationEngine: engine, dictationLanguage } = getGeneralPreferences();
    if (
      opts.liveTranscription &&
      opts.mode === "endpoint" &&
      opts.botId &&
      !isAndroidHost() &&
      (engine === "auto" || engine === "provider") &&
      liveTranscriptionReady(spaceId)
    ) {
      this.liveTarget = { spaceId, botId: opts.botId };
      this.liveFallback = transcribe;
      await this.listenRecorder(mine, "endpoint", opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    if (engine === "provider") {
      if (!transcribe) { this.failListening(mine, "Configure a transcription provider in Voice settings."); return; }
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    if (engine === "device" && !isAndroidHost()) {
      if (!webSpeechAvailable()) { this.failListening(mine, "Device dictation is unavailable. Choose another model in Voice settings."); return; }
      this.listenWebSpeech(opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, mine, false, spaceId, opts.liveTranscript === true);
      return;
    }
    if (isAndroidHost() && engine !== "local" && engine !== "cohere") {
      const language = recognitionLanguage();
      let shortSessions = 0;
      const capture = () => {
        if (this.token !== mine) return;
        const started = Date.now();
        this.nativeCapture = startAndroidDictation({
          language,
          ready: () => this.ready(mine),
          speech: () => { if (this.token === mine) this.onSpeechStart?.(); },
          transcript: text => {
            if (this.token !== mine) return;
            this.ready(mine);
            this.set({ status: "listening", transcript: text });
          },
          // Only an explicit native silence event can rearm a call. A lifecycle
          // stop, a cancelled draft or a permission failure must never do so.
          silence: opts.mode === "endpoint" ? () => {
            if (this.token !== mine) return;
            this.nativeCapture = null;
            this.set({ status: "listening", transcript: "" });
            shortSessions = Date.now() - started < RESTART_SHORT_SESSION_MS ? shortSessions + 1 : 0;
            if (shortSessions >= RESTART_GIVE_UP_AFTER) {
              this.failListening(mine, RESTART_GIVE_UP_ERROR);
              return;
            }
            this.restartTimer = setTimeout(capture, shortSessions >= RESTART_BACKOFF_AFTER ? RESTART_BACKOFF_MS : 250);
          } : undefined,
          final: text => this.finish(text, mine, !text.trim() && opts.mode === "endpoint" ? RESTART_GIVE_UP_ERROR : undefined),
          error: message => { if (this.token === mine) { this.stop(); this.set({ ...IDLE, error: message }); } },
        });
      };
      capture();
      return;
    }
    const native = desktopBridge()?.localVoice;
    const nativeStatus = native ? await native.status().catch(() => null) : null;
    if (this.token !== mine) return;
    const autoCohere = engine === "auto" && canAutomaticallyUseCohere(nativeStatus);
    if (engine === "cohere" || autoCohere) {
      if (nativeStatus && !nativeStatus.models?.cohere) {
        this.failListening(mine, "Cohere local dictation is unavailable on this device. Choose another model in Voice settings.");
        return;
      }
      if (!nativeStatus?.models?.cohere?.ready) {
        this.failListening(mine, "Download Cohere Transcribe 2 Nano in Voice settings before using local dictation.");
        return;
      }
      this.localOptions = { model: "cohere", language: dictationLanguage, ...(autoCohere && { gpuOnly: true }) };
      this.useLocalTranscription = true;
      this.serverTranscription = autoCohere && transcribe;
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    if (nativeStatus?.models?.asr.ready ?? nativeStatus?.ready) {
      this.useLocalTranscription = true;
      this.serverTranscription = transcribe && engine !== "local";
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    if (engine === "local") { this.failListening(mine, "Download Parakeet in Voice settings before using local dictation."); return; }
    // An unknown capability is not a refusal: a device whose browser cannot hold the
    // microphone open goes to the server even before the voice status has loaded.
    const liveTranscript = opts.liveTranscript === true && webSpeechAvailable();
    if (!liveTranscript && (opts.preferServer || prefersServerDictation()) && opts.transcribe !== false) {
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    if (webSpeechAvailable()) {
      this.listenWebSpeech(
        opts.mode,
        opts.endpointMs ?? ENDPOINT_SILENCE_MS,
        mine,
        transcribe,
        spaceId,
        liveTranscript,
      );
      return;
    }
    if (transcribe) {
      await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      return;
    }
    // Desktop has no browser recognizer: fetch its pinned, verified local model on the
    // first dictation (as the reference app does) instead of sending people to settings.
    if (native?.prepareModel) {
      if (await this.prepareLocalModel(native, mine)) {
        this.useLocalTranscription = true;
        this.set({ status: "listening", transcript: "" });
        await this.listenRecorder(mine, opts.mode, opts.endpointMs ?? ENDPOINT_SILENCE_MS, spaceId);
      }
      return;
    }
    this.set({
      ...IDLE,
      error:
        "This browser has no on-device dictation. Connect a voice provider with transcription, or use Chrome / the desktop app.",
    });
  }

  private listenWebSpeech(
    mode: DictationMode,
    endpointMs: number,
    mine: number,
    transcribe: boolean,
    spaceId: string | null,
    liveTranscript = false,
  ) {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    let live = true;
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = recognitionLanguage();
    rec.onstart = () => { if (live) this.ready(mine); };
    let incomplete = false;
    rec.onspeechstart = () => {
      if (!live || this.token !== mine) return;
      if (this.requireFinalResult) {
        clearTimeout(this.silenceTimer);
        incomplete = true;
      }
      this.onSpeechStart?.();
    };
    // A restart numbers results from zero. An interim prefix must never
    // become part of a later final, including after a recorder fallback.
    const discardIncomplete = () => {
      if (!incomplete) return;
      incomplete = false;
      this.set({ status: "listening", transcript: "" });
    };
    // Chrome numbers results per session, so a restart starts over: keep the earlier text.
    let carried = "";
    let sessionStartedAt = Date.now();
    let shortSessions = 0;
    let sessionHeardSpeech = false;
    rec.onresult = (event) => {
      if (!live || this.token !== mine) return;
      this.ready(mine);
      // Each result index is a separate phrase. Matching text within this session
      // may be a real repetition; only deduplicate against a previous session.
      const results = Array.from(event.results);
      const session = normalizedTranscript(
        results.map((result) => result?.[0]?.transcript ?? "").join(" "),
      );
      if (session.trim()) {
        sessionHeardSpeech = true;
        shortSessions = 0;
      }
      const transcript = combineTranscript(carried, session);
      this.set({ status: "listening", transcript });
      if (mode !== "endpoint") return;
      // Every result means the caller was just heard, so the quiet gap is measured from
      // here. That includes Chrome finalising a phrase it already reported: its phrase
      // boundary is a breath, and the words repeat, so a window tied to new text alone
      // expires before Chrome opens its first interim for the rest of the sentence.
      // An empty correction withdraws the interim words. Its old timer
      // must not finish an empty turn and strand the call without a recorder.
      clearTimeout(this.silenceTimer);
      incomplete =
        this.requireFinalResult &&
        (!results.length || results.some((result) => result?.isFinal !== true));
      if (!transcript || incomplete) return;
      this.silenceTimer = setTimeout(() => {
        if (!live || this.token !== mine) return;
        this.finish(this.snapshot.transcript, mine);
      }, endpointMs);
    };
    rec.onerror = (event) => {
      if (!live || this.token !== mine) return;
      // Our own cancel detaches these callbacks first. An abort delivered here is
      // external, even while Stop is waiting for the recognizer's last result.
      if (event.error === "aborted") {
        live = false;
        this.stop("cancel");
        this.set({ ...IDLE, error: t`Dictation stopped. Try again when you’re ready.` });
        return;
      }
      if (event.error === "no-speech" || this.finishingSpeech) return;
      if (event.error === "not-allowed") {
        live = false;
        this.denyCapture(mine);
        return;
      }
      if (webSpeechNeedsServerFallback(event.error, transcribe)) {
        live = false;
        discardIncomplete();
        this.fallbackToServer(rec, mine, mode, endpointMs, spaceId);
        return;
      }
      live = false;
      this.stopVad();
      this.releaseRecognition(rec);
      this.set({
        ...IDLE,
        error: event.error ? `Dictation failed: ${event.error}` : "Dictation failed.",
      });
    };
    rec.onend = () => {
      if (!live || this.token !== mine) return;
      if (this.snapshot.status !== "listening") return;
      if (mode === "hold" && (!liveTranscript || this.finishingSpeech)) {
        this.finish(this.snapshot.transcript, mine);
        return;
      }
      // Chrome ends the session on its own — after a pause, or its ~60s cap — and that
      // says nothing about whether the caller finished. Only the silence window above
      // ends an utterance; here we just pick the microphone back up — unless it keeps
      // ending straight away, which means the browser cannot hold the microphone at all.
      discardIncomplete();
      carried = this.snapshot.transcript;
      shortSessions =
        !sessionHeardSpeech && Date.now() - sessionStartedAt < RESTART_SHORT_SESSION_MS
          ? shortSessions + 1
          : 0;
      if (shortSessions >= RESTART_GIVE_UP_AFTER) {
        live = false;
        if (transcribe) {
          this.fallbackToServer(rec, mine, mode, endpointMs, spaceId);
          return;
        }
        this.releaseRecognition(rec);
        this.failListening(mine, RESTART_GIVE_UP_ERROR, true);
        return;
      }
      const restart = () => {
        if (!live || this.token !== mine) return;
        try {
          sessionStartedAt = Date.now();
          sessionHeardSpeech = false;
          rec.start();
        } catch {
          live = false;
          this.releaseRecognition(rec);
          this.failListening(mine, "Dictation ended unexpectedly.", true);
        }
      };
      if (shortSessions >= RESTART_BACKOFF_AFTER) {
        this.restartTimer = setTimeout(restart, RESTART_BACKOFF_MS);
        return;
      }
      restart();
    };
    this.recognition = rec;
    if (this.onSpeechStart) void this.startRecognitionMeter(mine);
    try {
      sessionStartedAt = Date.now();
      rec.start();
    } catch (error) {
      if (!live || this.token !== mine) return;
      if (microphoneAccessDenied(error)) {
        live = false;
        this.denyCapture(mine);
        return;
      }
      if (transcribe) {
        live = false;
        this.fallbackToServer(rec, mine, mode, endpointMs, spaceId);
        return;
      }
      live = false;
      this.releaseRecognition(rec);
      this.stopVad();
      this.set({ ...IDLE, error: "Dictation failed." });
    }
  }

  private fallbackToServer(
    rec: SpeechRecognitionLike,
    mine: number,
    mode: DictationMode,
    endpointMs: number,
    spaceId: string | null,
  ) {
    const recognized = normalizedTranscript(this.snapshot.transcript);
    this.releaseRecognition(rec);
    this.stopVad();
    clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
    if (this.token !== mine) return;
    this.set({ status: "listening", transcript: recognized });
    void this.listenRecorder(mine, mode, endpointMs, spaceId);
  }

  private releaseRecognition(rec: SpeechRecognitionLike) {
    rec.onstart = null;
    rec.onspeechstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    if (this.recognition === rec) this.recognition = null;
    try {
      rec.abort();
    } catch {
      // already stopped
    }
  }

  private async listenRecorder(
    mine: number,
    mode: DictationMode,
    endpointMs: number,
    spaceId: string | null,
  ) {
    // Live transcription can become unavailable between utterances (a rejected key, a closed
    // socket). Never record the next one for a stream that will not open.
    if (this.liveTarget && !liveTranscriptionReady(this.liveTarget.spaceId)) {
      if (this.liveFallback) {
        this.liveTarget = null;
      } else {
        this.failListening(mine, LIVE_TRANSCRIPTION_STOPPED);
        return;
      }
    }
    if (mode === "hold" && this.reportBufferedTranscript && !this.skipRecordingTranscription) {
      this.set({ ...this.snapshot, transcriptAfterStop: true });
    }
    let stream: MediaStream;
    try {
      stream = this.takeWarmStream(mode) ?? await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      if (microphoneAccessDenied(error)) this.denyCapture(mine);
      else this.failListening(mine, errorText(error, "Microphone failed"));
      return;
    }
    if (this.token !== mine) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const keptSpeech = this.snapshot.transcript.trim().length > 0;
    this.recordingHeardSpeech = null;
    if (mode === "endpoint" && !this.armSilence(stream, mine, endpointMs, keptSpeech)) {
      for (const track of stream.getTracks()) track.stop();
      this.failListening(mine, ENDPOINT_UNSUPPORTED);
      return;
    }
    let media: MediaRecorder | undefined;
    try {
      const mimeType = this.onRecording
        ? ["audio/mp4", "audio/ogg"].find(type => MediaRecorder.isTypeSupported?.(type))
        : undefined;
      media = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      this.media = media;
      this.chunks = [];
      media.ondataavailable = (event) => {
        if (this.token !== mine) return;
        if (event.data.size) this.chunks.push(event.data);
      };
      media.onstop = () => {
        if (mode === "endpoint" && (this.token === mine || this.stopKeepsMicrophone)) this.parkWarmStream(stream);
        else for (const track of stream.getTracks()) track.stop();
        if (this.token !== mine) return;
        clearTimeout(this.recordingLimit);
        clearTimeout(this.recordingWarning);
        this.stopVad();
        if (this.discardRecording) {
          // Nothing but room noise reached the limit: drop it and keep listening.
          this.discardRecording = false;
          this.chunks = [];
          this.closeLive();
          void this.listenRecorder(mine, mode, endpointMs, spaceId);
          return;
        }
        const relisten =
          mode === "endpoint" ? () => void this.listenRecorder(mine, mode, endpointMs, spaceId) : undefined;
        if (this.liveTarget) {
          void this.finishLive(mine, spaceId, relisten);
          return;
        }
        void this.transcribeChunks(mine, spaceId, relisten);
      };
      media.onerror = () => {
        for (const track of stream.getTracks()) track.stop();
        if (this.token !== mine) return;
        if (this.liveTarget) {
          // A live transcript is only a partial caption: never deliver it as the person's words.
          this.stop("cancel");
          this.set({ ...IDLE, error: "Could not record audio." });
          return;
        }
        const prefix = this.snapshot.transcript;
        this.finish(prefix, mine, "Could not record audio.");
      };
      media.start(mode === "endpoint" ? 250 : undefined);
      this.ready(mine);
      if (this.liveTarget && mode === "endpoint") this.startLive(stream, mine);
      if (mode === "hold" && (this.onRecording || this.onSpeechStart)) this.armSilence(stream, mine, null);
      if (!this.skipRecordingTranscription) this.checkReadiness(stream, mine, spaceId, mode);
      const limitMs = this.networkTarget ? 29_000 : 60_000;
      // A manual recording warns with two pips before its limit and chimes when the limit stops
      // it. Endpoint listening ends on silence by itself and keeps listening past the limit.
      if (mode !== "endpoint") {
        unlockReplySound();
        this.recordingWarning = setTimeout(() => {
          if (this.token === mine && media && media.state !== "inactive") playRecordingLimitWarning();
        }, limitMs - RECORDING_WARNING_LEAD_MS);
      }
      this.recordingLimit = setTimeout(() => {
        if (this.token !== mine || !media || media.state === "inactive") return;
        if (mode === "endpoint" && this.recordingHeardSpeech === false && !this.snapshot.transcript.trim()) {
          this.discardRecording = true;
        }
        if (mode !== "endpoint") playRecordingLimitStop();
        media.stop();
      }, limitMs);
    } catch (error) {
      if (media) {
        media.ondataavailable = null;
        media.onstop = null;
      }
      for (const track of stream.getTracks()) track.stop();
      if (this.media === media) this.media = null;
      if (this.token !== mine) return;
      this.stopVad();
      this.failListening(mine, errorText(error, "Dictation failed."));
    }
  }

  /**
   * Proves, while the person starts talking, that this recording can become text: the
   * microphone delivers signal and the transcription path answers. A failure cancels the
   * recording at once with its reason, instead of after the person has said everything.
   */
  private checkReadiness(stream: MediaStream, mine: number, spaceId: string | null, mode: DictationMode) {
    const cancel = (message: string) => {
      if (this.token !== mine) return;
      this.stop();
      this.set({ ...IDLE, error: message });
    };
    // A noise-suppressing phone can send exact zeros while the Mico is
    // speaking. Give the caller time to answer before diagnosing a dead input.
    const recorder = this.media;
    void microphoneDeliversSignal(stream, mode === "endpoint" ? 15_000 : undefined).then(delivers => {
      if (delivers !== false || this.token !== mine || this.media !== recorder || recorder?.state !== "recording") return;
      if (mode === "endpoint" && stream.getAudioTracks().some(track => track.readyState === "live" && track.enabled && !track.muted)) {
        this.set({ ...this.snapshot, silentInput: true });
      } else cancel(MICROPHONE_SILENT);
    });
    // Live words come from the person's own transcription key, not the default voice provider
    // this check would ask: a Gemini-only account would be cancelled for nothing.
    if (this.liveTarget) return;
    // A path that just answered is still ready: probing again before every sentence of a voice
    // conversation only keeps the local engine busy when the real recording needs it.
    const key = JSON.stringify([this.useLocalTranscription, this.localOptions, this.networkTarget, spaceId]);
    if (key === this.readyKey && Date.now() - this.readyAt < TRANSCRIPTION_READY_REUSE_MS) return;
    const mayUseParakeet = this.localOptions?.gpuOnly === true;
    const probe = transcriptionProblem({
      local: this.useLocalTranscription,
      localOptions: this.localOptions,
      native: desktopBridge()?.localVoice,
      network: this.networkTarget,
      spaceId,
    });
    void probe.then(
      problem => {
        if (this.token !== mine) return;
        if (problem) {
          this.readyKey = "";
          if (!mayUseParakeet) cancel(problem);
          return;
        }
        this.readyKey = key; this.readyAt = Date.now();
      },
      // A slow or unreachable check is not a refusal; the recording keeps going.
      () => undefined,
    );
  }

  /**
   * Streams this utterance's microphone to live transcription. The recording started first and
   * keeps going, so any failure here only costs the interim words: the clip is transcribed the
   * ordinary way when the utterance ends.
   */
  private startLive(stream: MediaStream, mine: number) {
    const target = this.liveTarget;
    const ctx = this.audioContext;
    if (!target || !ctx || !liveTranscriptionReady(target.spaceId)) return;
    if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") {
      blockLiveTranscription("unsupported");
      return;
    }
    // The constructor can report a failure before it returns, so the handlers read this binding.
    let live: LiveTranscriptionStream | null = null;
    const created = new LiveTranscriptionStream({
      url: liveTranscriptionSocketUrl({ spaceId: target.spaceId, botId: target.botId }),
      onPartial: (text) => {
        // Captions only. Late partials after the utterance ended never revert its status.
        if (this.token !== mine || this.liveStream !== live || this.snapshot.status !== "listening") return;
        this.set({ ...this.snapshot, status: "listening", transcript: text });
      },
      onFailure: (code) => {
        blockLiveTranscription(code);
        if (this.token !== mine || this.liveStream !== live) return;
        this.detachLiveAudio();
        // A stale partial must not be prepended to the recorded clip's text.
        if (this.snapshot.status === "listening" && this.snapshot.transcript) {
          this.set({ ...this.snapshot, transcript: "" });
        }
      },
    });
    live = created;
    this.liveStream = created;
    ctx.audioWorklet.addModule(appPath(PCM16_WORKLET_PATH)).then(
      () => {
        if (this.token !== mine || this.liveStream !== created || this.audioContext !== ctx || created.failed) return;
        const node = new AudioWorkletNode(ctx, "pcm16-capture", {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
          channelCountMode: "explicit",
          processorOptions: { chunkSamples: 1600 },
        });
        node.port.onmessage = (event: MessageEvent) => {
          if (event.data instanceof ArrayBuffer) created.push(event.data);
        };
        const source = ctx.createMediaStreamSource(stream);
        source.connect(node);
        this.liveSource = source;
        this.liveNode = node;
      },
      () => {
        // A context closed by the end of the utterance also rejects: only a current one is a refusal.
        if (this.token !== mine || this.liveStream !== created || this.audioContext !== ctx) return;
        blockLiveTranscription("unsupported");
        this.closeLive();
      },
    );
  }

  private detachLiveAudio() {
    const node = this.liveNode;
    const source = this.liveSource;
    this.liveNode = null;
    this.liveSource = null;
    try {
      source?.disconnect();
    } catch {
      // Already disconnected.
    }
    if (!node) return;
    node.port.onmessage = null;
    try {
      node.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      node.port.close();
    } catch {
      // Already closed.
    }
  }

  private closeLive() {
    this.detachLiveAudio();
    const live = this.liveStream;
    this.liveStream = null;
    live?.close();
  }

  /**
   * The utterance ended in live mode. The final text is the only authority: a partial is never
   * sent. Anything but a usable final falls back to the recording, with no partial carried over.
   */
  private async finishLive(mine: number, spaceId: string | null, relisten?: () => void) {
    const live = this.liveStream;
    this.detachLiveAudio();
    let outcome: { text: string } | { failure: string } = { failure: "unavailable" };
    const sawPartial = live?.sawPartial ?? false;
    if (live && !live.failed) {
      this.set({ status: "transcribing", transcript: this.snapshot.transcript });
      outcome = await live.finish();
    }
    if (this.token !== mine) {
      live?.close();
      return;
    }
    this.liveStream = null;
    live?.close();
    if ("text" in outcome) {
      const text = outcome.text.trim();
      if (text) {
        this.finish(text, mine);
        return;
      }
      // Silence, or words the server dropped as an echo of its own hints.
      if (!sawPartial) {
        this.set({ status: "listening", transcript: "" });
        if (relisten) relisten();
        else this.set(IDLE);
        return;
      }
    }
    // The interim text is not the person's words: drop it before the clip is transcribed.
    this.set({ status: "listening", transcript: "" });
    if (this.liveFallback) {
      await this.transcribeChunks(mine, spaceId, relisten);
      return;
    }
    this.chunks = [];
    this.failListening(mine, LIVE_TRANSCRIPTION_STOPPED);
  }

  private armSilence(
    stream: MediaStream,
    mine: number,
    endpointMs: number | null,
    alreadyHeard = false,
  ): boolean {
    const Ctor = audioContextCtor();
    if (!Ctor) return false;
    try {
      const ctx = new Ctor();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      this.audioContext = ctx;
      if (ctx.state === "suspended") void ctx.resume();
      const data = new Uint8Array(analyser.fftSize);
      let heardSpeech = alreadyHeard;
      if (endpointMs !== null) this.recordingHeardSpeech = alreadyHeard;
      let silentFor = 0;
      let speechTicks = 0;
      this.vadTimer = setInterval(() => {
        const media = this.media;
        if (this.token !== mine || !media || media.state === "inactive") return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const sample of data) {
          const n = (sample - 128) / 128;
          sum += n * n;
        }
        const rms = Math.sqrt(sum / data.length);
        this.set({ ...this.snapshot, level: Math.min(1, rms * 8), silentInput: this.snapshot.silentInput && rms === 0 });
        if (endpointMs === null) return;
        if (rms > SILENCE_RMS) {
          if (++speechTicks === 4) this.onSpeechStart?.();
          heardSpeech = true;
          if (endpointMs !== null) this.recordingHeardSpeech = true;
          silentFor = 0;
          return;
        }
        speechTicks = 0;
        if (!heardSpeech) return;
        silentFor += ENDPOINT_TICK_MS;
        if (silentFor < endpointMs) return;
        this.stopVad();
        try {
          media.stop();
        } catch {
          // already stopped
        }
      }, ENDPOINT_TICK_MS);
      return true;
    } catch {
      this.stopVad();
      return false;
    }
  }

  private async startRecognitionMeter(mine: number) {
    const Ctor = audioContextCtor();
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) return;
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (mine !== this.token || !this.recognition) { stream.getTracks().forEach(track => track.stop()); return; }
      const ctx = new Ctor(), analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      this.meterStream = stream; this.audioContext = ctx;
      void ctx.resume().catch(() => undefined);
      const samples = new Uint8Array(analyser.fftSize);
      this.vadTimer = setInterval(() => {
        if (mine !== this.token || !this.recognition) return;
        analyser.getByteTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / samples.length);
        this.set({ ...this.snapshot, level: Math.min(1, rms * 8) });
      }, ENDPOINT_TICK_MS);
    } catch { stream?.getTracks().forEach(track => track.stop()); }
  }

  private ready(mine: number) {
    const ready = this.onReady;
    this.onReady = undefined;
    if (ready && this.token === mine) ready();
  }

  private takeWarmStream(mode: DictationMode): MediaStream | null {
    const stream = this.warmStream;
    this.warmStream = null;
    clearTimeout(this.warmRelease);
    if (!stream) return null;
    if (mode === "endpoint" && stream.getTracks().some(track => track.readyState !== "ended")) return stream;
    for (const track of stream.getTracks()) track.stop();
    return null;
  }

  private parkWarmStream(stream: MediaStream) {
    if (this.warmStream === stream) return;
    this.releaseWarmStream();
    this.warmStream = stream;
    // Long enough for a spoken reply between turns; an idle microphone does not stay open.
    this.warmRelease = setTimeout(() => this.releaseWarmStream(), WARM_MICROPHONE_MS);
  }

  private releaseWarmStream() {
    clearTimeout(this.warmRelease);
    this.warmRelease = undefined;
    const stream = this.warmStream;
    this.warmStream = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
  }

  private stopVad() {
    this.meterStream?.getTracks().forEach(track => track.stop());
    this.meterStream = null;
    clearInterval(this.vadTimer);
    this.vadTimer = undefined;
    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }

  /**
   * `relisten` (endpoint recordings): a transcript that came back empty — silence, or words the
   * server dropped as an echo of its own hints — keeps the microphone listening instead of
   * ending the session with nothing to deliver.
   */
  private async transcribeChunks(mine: number, spaceId: string | null, relisten?: () => void) {
    if (this.token !== mine) return;
    const blob = new Blob(this.chunks, { type: this.chunks[0]?.type || "audio/webm" });
    this.chunks = [];
    if (!blob.size) {
      const prefix = normalizedTranscript(this.snapshot.transcript);
      if (!prefix) {
        this.set(IDLE);
        return;
      }
      this.finish(prefix, mine);
      return;
    }
    this.onRecording?.(blob);
    if (this.skipRecordingTranscription) {
      this.finish(this.snapshot.transcript, mine);
      return;
    }
    this.set({ status: "transcribing", transcript: this.snapshot.transcript });
    const abort = new AbortController();
    this.transcribeAbort = abort;
    const timer = setTimeout(
      () => abort.abort(new Error("Transcription request timed out.")),
      TRANSCRIPTION_RESPONSE_TIMEOUT_MS,
    );
    // The recorder captures fresh audio, so matching words are intentional repetitions.
    const deliver = (text: string) => {
      const prefix = normalizedTranscript(this.snapshot.transcript);
      if (relisten && !prefix && !text.trim()) {
        this.set({ status: "listening", transcript: "" });
        relisten();
        return;
      }
      this.finish(prefix ? [prefix, normalizedTranscript(text)].filter(Boolean).join(" ") : text, mine);
    };
    const native = desktopBridge()?.localVoice;
    try {
      // Dictation always ends in text one way or another: the PC's own model first when it is
      // ready, the server's transcription when that fails, and the PC's model again when the
      // server fails. Only when every way failed does the person see one plain sentence.
      if (this.useLocalTranscription) {
        try {
          if (!native) throw new Error(TRANSCRIPTION_FAILED);
          const text = await this.transcribeLocally(native, blob, mine);
          if (this.token === mine) deliver(text);
          return;
        } catch (error) {
          if (this.token !== mine) return;
          let failure = error;
          if (this.localOptions?.gpuOnly && native) {
            this.localOptions = undefined;
            if (await localModelReady(native) && this.token === mine) {
              try {
                const text = await this.transcribeLocally(native, blob, mine);
                if (this.token === mine) deliver(text);
                return;
              } catch (fallbackError) { failure = fallbackError; }
            }
            if (this.token !== mine) return;
          }
          // Only the reason, never audio or text: it explains a failure the person sees as one sentence.
          console.warn("Local transcription failed:", errorText(failure, TRANSCRIPTION_FAILED));
          if (!this.serverTranscription) throw failure;
        }
      }
      const server = await this.transcribeOnServer(blob, spaceId, mine, abort);
      if (!server || this.token !== mine) return;
      if ("text" in server) {
        deliver(server.text);
        return;
      }
      if (!this.useLocalTranscription && native && await localModelReady(native)) {
        try {
          const text = await this.transcribeLocally(native, blob, mine);
          if (this.token === mine) deliver(text);
          return;
        } catch {
          // The server's own reason explains the failure better than the fallback's.
        }
      }
      this.failListening(mine, server.failure);
    } catch (error) {
      // User cancel bumps token in stop() before aborting, so a matching token
      // means the deadline timer fired. Browsers may reject fetch as AbortError
      // instead of signal.reason; surface the timeout either way.
      if (this.token !== mine) return;
      const timedOut =
        (abort.signal.reason instanceof Error &&
          abort.signal.reason.message === "Transcription request timed out.") ||
        (error instanceof Error && error.message === "Transcription request timed out.");
      if (timedOut || (error instanceof Error && error.name === "AbortError")) {
        this.failListening(mine, "Transcription request timed out.");
        return;
      }
      // A failed fetch must never replay the upload. Let continuous voice
      // invite a fresh utterance, keeping explicit provider refusals intact.
      if (relisten && error instanceof TypeError && /failed to fetch|load failed|networkerror/i.test(error.message)) {
        this.failListening(mine, TRANSCRIPTION_FAILED);
        return;
      }
      const message = errorText(error, TRANSCRIPTION_FAILED);
      this.failListening(mine, isTechnicalTranscriptionError(message) ? TRANSCRIPTION_FAILED : message);
    } finally {
      clearTimeout(timer);
      if (this.transcribeAbort === abort) this.transcribeAbort = null;
    }
  }

  /** Transcribes on this PC, in pieces the model accepts, retrying a piece once. */
  private async transcribeLocally(native: LocalVoiceBridge, blob: Blob, mine: number): Promise<string> {
    const pieces = transcriptionPieces(await localTranscriptionSamples(blob));
    const texts: string[] = [];
    for (const piece of pieces) {
      if (this.token !== mine) return "";
      const audio = piece.slice();
      // The PC runs one voice job at a time and a voice conversation stops it to cut a spoken
      // reply short, so "busy" is normal for a few seconds: wait for it rather than fail. Any
      // other failure gets one more try, since a restarted voice process usually answers.
      const deadline = Date.now() + LOCAL_BUSY_WAIT_MS;
      let retried = false;
      let result: { text?: string } | undefined;
      while (!result) {
        try {
          result = this.localOptions ? await native.transcribe(audio, this.localOptions) : await native.transcribe(audio);
        } catch (error) {
          const busy = /not ready or is busy/i.test(errorText(error, ""));
          if ((busy && Date.now() >= deadline) || (!busy && (retried || this.localOptions?.gpuOnly))) throw error;
          if (!busy) retried = true;
          await new Promise((resolve) => setTimeout(resolve, busy ? LOCAL_BUSY_POLL_MS : LOCAL_RETRY_MS));
          if (this.token !== mine) return "";
        }
      }
      texts.push(result.text ?? "");
    }
    return joinPieces(texts);
  }

  /**
   * Sends the recording to the server's transcription. Answers its text, the reason it
   * refused, or null once this dictation is no longer current.
   */
  private async transcribeOnServer(
    blob: Blob,
    spaceId: string | null,
    mine: number,
    abort: AbortController,
  ): Promise<{ text: string } | { failure: string } | null> {
    {
      const network = this.networkTarget;
      const upload = network ? await prepareNetworkTranscriptionAudio(blob) : blob;
      if (network) {
        const session = await authClient.getSession({ query: { disableCookieCache: true } });
        if (this.token !== mine) return null;
        if (session.data?.user.id !== network.accountId) throw new Error("The account changed. Record again after signing in.");
        // Network dictation may have been turned off while recording: never upload under the old consent.
        const preferences = getGeneralPreferences();
        const stillChosen = network.byDefault
          ? networkDictationByDefault(preferences, prefersServerDictation())
          : preferences.networkTranscriptionAccount === network.accountId;
        if (!stillChosen) {
          throw new Error("Select Mycellios dictation for this account in Voice settings, then open a Mico.");
        }
      }
      const audioBase64 = await blobToBase64(upload);
      if (this.token !== mine) return null;
      const res = await withAbort(
        fetch(appPath("/api/voice/transcribe"), {
          method: "POST",
          headers: withSpaceHeaders({ "content-type": "application/json" }, spaceId),
          credentials: "include",
          body: JSON.stringify({
            audioBase64,
            mimeType: upload.type,
            ...(network ? { networkAccountId: network.accountId, botId: network.botId } : {}),
            language: transcriptionLanguage(),
          }),
          signal: abort.signal,
        }),
        abort.signal,
      );
      if (this.token !== mine) {
        cancelResponse(res);
        return null;
      }
      const body = await readTranscriptionBody(res, abort.signal);
      if (this.token !== mine) return null;
      if (!res.ok) return { failure: voiceAccountErrorText(body) ?? body.error ?? "Could not transcribe that recording." };
      return { text: body.text ?? "" };
    }
  }

  submitHold() {
    if (this.requireFinalResult) return;
    if (this.nativeCapture) { this.nativeCapture.finish(); return; }
    if (this.media && this.media.state !== "inactive") {
      this.media.stop();
      return;
    }
    if (this.recognition && this.waitForSpeechEnd) {
      this.waitForSpeechEnd = false;
      this.finishingSpeech = true;
      clearTimeout(this.restartTimer);
      const mine = this.token;
      this.recordingLimit = setTimeout(() => this.finish(this.snapshot.transcript, mine), 1500);
      try { this.recognition.stop(); return; } catch { /* Keep the last result if stop fails. */ }
    }
    this.finish(this.snapshot.transcript, this.token);
  }

  /**
   * Downloads Desktop's local speech model and reports its progress. The download is
   * Desktop's own (pinned files, verified hashes) and keeps going if this dictation is
   * cancelled, so the next one starts straight away. True when this dictation may record.
   */
  private async prepareLocalModel(
    native: NonNullable<NonNullable<ReturnType<typeof desktopBridge>>["localVoice"]>,
    mine: number,
  ): Promise<boolean> {
    this.set({ status: "preparing", transcript: "", progress: 0 });
    const timer = setInterval(() => {
      void native.status().then((status) => {
        const asr = status?.models?.asr;
        if (this.token === mine && this.snapshot.status === "preparing" && asr?.total) {
          this.set({ status: "preparing", transcript: "", progress: Math.min(1, asr.downloaded / asr.total) });
        }
      }).catch(() => {});
    }, LOCAL_MODEL_PROGRESS_MS);
    try {
      await native.prepareModel!("asr");
    } catch {
      this.failListening(mine, "Could not download the dictation model. Check your connection and try again.");
      return false;
    } finally {
      clearInterval(timer);
    }
    return this.token === mine;
  }

  private denyCapture(mine: number) {
    if (this.token !== mine) return;
    // A prefix retained during a fallback is not a completed utterance after denial.
    this.stop("cancel");
    this.set({ ...IDLE, error: microphoneAccessMessage() });
  }

  private failListening(mine: number, message: string, showError = false) {
    if (this.token !== mine) return;
    const prefix = normalizedTranscript(this.snapshot.transcript);
    if (prefix) {
      this.finish(prefix, mine, showError ? message : undefined);
      return;
    }
    this.stopVad();
    this.set({ ...IDLE, error: message });
  }

  private finish(text: string, mine: number, error?: string) {
    if (this.token !== mine) return;
    const trimmed = text.trim();
    const onFinal = this.onFinal;
    this.stop("submit");
    if (error) this.set({ ...IDLE, error });
    if (trimmed) onFinal?.(trimmed);
  }
}

type LocalVoiceBridge = NonNullable<NonNullable<ReturnType<typeof desktopBridge>>["localVoice"]>;

/** Pause before a local piece is tried again. */
const LOCAL_RETRY_MS = 700;
const LOCAL_BUSY_POLL_MS = 100;
const TRANSCRIPTION_READY_REUSE_MS = 120_000;
const LOCAL_BUSY_WAIT_MS = 20_000;

/** Whether this PC's speech model can transcribe now; an unreadable status counts as not ready. */
async function localModelReady(native: LocalVoiceBridge): Promise<boolean> {
  const status = await native.status().catch(() => null);
  return Boolean(status?.models?.asr.ready ?? status?.ready);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function readTranscriptionBody(
  response: Response,
  signal: AbortSignal,
): Promise<{ text?: string; error?: string; code?: string }> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_TRANSCRIPTION_RESPONSE_BYTES) {
    cancelResponse(response);
    throw new Error("Transcription response is too large.");
  }
  const bytes = await readBoundedResponseBytes(response, {
    maxBytes: MAX_TRANSCRIPTION_RESPONSE_BYTES,
    tooLargeMessage: "Transcription response is too large.",
    read: (operation) => withAbort(operation(), signal),
  });
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as { text?: string; error?: string; code?: string })
      : {};
  } catch {
    return {};
  }
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Request aborted."));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Request aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        // Prefer abort reason over a bare AbortError from fetch/read.
        reject(signal.aborted ? (signal.reason ?? error) : error);
      },
    );
  });
}

function cancelResponse(response: Response): void {
  try {
    void Promise.resolve(response.body?.cancel()).catch(() => undefined);
  } catch {
    // Response cleanup is best-effort.
  }
}

export const dictation = new Dictation();
