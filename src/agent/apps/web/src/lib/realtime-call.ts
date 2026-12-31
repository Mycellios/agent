import { appPath } from "./app-path";
import { microphoneAccessDenied } from "./microphone-access.js";
import { type RealtimeCallRpc, RealtimeCallTools, type RealtimeWorkState } from "./realtime-call-tools";
import { withSpaceHeaders } from "./rpc.js";

/**
 * The realtime transport of a Mico call (specs/realtime-mico-calls/spec.md): the browser's
 * microphone and speaker talk to the provider over WebRTC, the offer goes through our server
 * (which keeps the person's key), and provider events arrive on the `oai-events` data channel.
 * Tool calls run here through RealtimeCallTools, with the person's own session.
 */

export type RealtimePhase = "listening" | "thinking" | "speaking";

export interface RealtimeCallHooks {
  phase(phase: RealtimePhase): void;
  user(text: string, late?: boolean): void;
  bot(text: string): void;
  /** The model hung up (end_call) or the connection ended on its own. */
  ended(reason: "hang_up" | "lost" | "duration" | "credits" | "microphone"): void;
  interrupted?(): void;
  /** The Mico can still be working while the person and the voice take other turns. */
  work?(state: RealtimeWorkState | null): void;
  /** Loudness of whoever is talking now, 0..1, a few times a second. */
  level?(value: number): void;
  reconnecting?(active: boolean): void;
  spendingWarning?(): void;
  outputLevel?(value: number): void;
}

export interface RealtimeCallController {
  /** Actual negotiated limit for this call, including an older coordinator's limit. */
  readonly maxMinutes?: number;
  setMuted(muted: boolean): void;
  selectOutput?(): Promise<void>;
  silenceOutput?(quiet: boolean): void;
  /** Tells the call about other work; spoken at the next pause. */
  notify(text: string): void;
  /** Cuts the Mico's current spoken answer short. */
  interrupt(): void;
  close(): void;
}

export class RealtimeUnavailableError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const CHANNEL_OPEN_TIMEOUT_MS = 15_000;

export interface RealtimeEnvironment {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createPeer(): RTCPeerConnection;
  createAudio(): HTMLAudioElement;
  fetch: typeof fetch;
}

const browserEnvironment = (): RealtimeEnvironment => ({
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  createPeer: () => new RTCPeerConnection(),
  createAudio: () => {
    const audio = document.createElement("audio");
    audio.autoplay = true;
    return audio;
  },
  fetch: (input, init) => fetch(input, init),
});

// Some browsers leave a pending WebRTC operation unresolved when the peer
// closes. A cancelled setup must release its resources without waiting for it.
function duringSetup<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    request.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function waitForChannel(channel: RTCDataChannel, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      channel.removeEventListener("open", open);
      channel.removeEventListener("close", fail);
      channel.removeEventListener("error", fail);
      signal.removeEventListener("abort", fail);
    };
    const open = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("Voice channel unavailable")); };
    if (channel.readyState !== "connecting") return fail();
    channel.addEventListener("open", open);
    channel.addEventListener("close", fail);
    channel.addEventListener("error", fail);
    signal.addEventListener("abort", fail, { once: true });
  });
}

type ProviderEvent = { type?: string; [key: string]: unknown };

/** Connects a realtime call, or throws RealtimeUnavailableError so the caller can fall back. */
export async function connectRealtimeCall(options: {
  botId: string;
  micoName: string;
  callId: string;
  language?: string;
  /** Whether the Mico opens with a short greeting, as when it answers the phone. */
  greeting?: boolean;
  /** Read again at capture time if mute changed during the permissions prompt. */
  muted?: () => boolean;
  spaceId?: string | null;
  rpc: RealtimeCallRpc;
  hooks: RealtimeCallHooks;
  environment?: RealtimeEnvironment;
  qwen?: boolean;
  signal?: AbortSignal;
}): Promise<RealtimeCallController> {
  if (options.qwen) {
    const { connectQwenCall } = await import("./qwen-call");
    return connectQwenCall(options);
  }
  const env = options.environment ?? browserEnvironment();
  const { signal } = options;
  signal?.throwIfAborted();
  let stream: MediaStream;
  try {
    const timeout = AbortSignal.timeout(30_000);
    const mic = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const request = env.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    try {
      stream = await duringSetup(request, mic);
    } catch (error) {
      void request.then(late => late.getTracks().forEach(track => { track.stop(); }), () => {});
      throw error;
    }
  } catch (error) {
    signal?.throwIfAborted();
    // Only a fresh user action may retry capture after a permission denial.
    if (microphoneAccessDenied(error)) throw error;
    throw new RealtimeUnavailableError("Could not use the microphone.", 0);
  }
  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  // A microphone prompt may resolve after hang-up. Never exchange an offer in that case.
  let startingPeer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel;
  let audio: HTMLAudioElement;
  let remote: MediaStream | null = null;
  const [track] = stream.getAudioTracks();
  const setup = AbortSignal.timeout(CHANNEL_OPEN_TIMEOUT_MS);
  const connecting = signal ? AbortSignal.any([signal, setup]) : setup;
  try {
    connecting.throwIfAborted();
    if (!track) throw new RealtimeUnavailableError("Could not use the microphone.", 0);
    if (options.muted?.()) track.enabled = false;
    const connection = env.createPeer();
    startingPeer = connection;
    audio = env.createAudio();
    connection.addTrack(track, stream);
    connection.ontrack = (event) => {
      remote = event.streams[0] ?? null;
      audio.srcObject = remote;
    };
    channel = connection.createDataChannel("oai-events");
    const offer = await duringSetup(connection.createOffer(), connecting);
    connecting.throwIfAborted();
    await duringSetup(connection.setLocalDescription(offer), connecting);
    connecting.throwIfAborted();
    const res = await duringSetup(env.fetch(appPath("/api/voice/realtime/call"), {
      method: "POST",
      credentials: "include",
      signal: connecting,
      headers: withSpaceHeaders({ "content-type": "application/json" }, options.spaceId ?? null),
      body: JSON.stringify({ botId: options.botId, sdp: offer.sdp, language: options.language, toolFirst: true }),
    }), connecting);
    const body = (await duringSetup(res.json().catch(() => ({})), connecting)) as { sdp?: unknown; error?: unknown };
    if (!res.ok || typeof body.sdp !== "string") {
      throw new RealtimeUnavailableError(
        typeof body.error === "string" ? body.error : "The realtime call could not be started.",
        res.status,
      );
    }
    connecting.throwIfAborted();
    if (options.muted?.()) track.enabled = false;
    await duringSetup(connection.setRemoteDescription({ type: "answer", sdp: body.sdp }), connecting);
    if (channel.readyState !== "open") await waitForChannel(channel, connecting);
    connecting.throwIfAborted();
    if (track.readyState === "ended") throw new RealtimeUnavailableError("Could not use the microphone.", 0);
  } catch (error) {
    stopTracks();
    if (startingPeer) {
      startingPeer.ontrack = null;
      startingPeer.close();
    }
    signal?.throwIfAborted();
    if (error instanceof RealtimeUnavailableError) throw error;
    throw new RealtimeUnavailableError("The realtime call did not connect.", 0);
  }
  const peer = startingPeer;

  let closed = false;
  let responseActive = false;
  let playing = false;
  let hangupTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  // An interruption invalidates pending speech, but must not retry an in-flight send.
  let turn = { pending: 0, ready: false };
  let responseTurn = turn;
  let awaitingResponse = false;
  const spokenReply = { output_modalities: ["audio"], tool_choice: "none" };
  let personSpeaking = false;
  const notices: { text: string; fromTool: boolean }[] = [];
  const send = (event: Record<string, unknown>) => {
    if (closed || channel.readyState !== "open") return;
    try { channel.send(JSON.stringify(event)); }
    catch { close("lost"); }
  };
  const flushSpeech = () => {
    if (closed || playing || responseActive || personSpeaking || awaitingResponse || turn.pending) return;
    if (!turn.ready) {
      const notice = notices.shift();
      if (!notice) return;
      const { text, fromTool } = notice;
      if (fromTool && channel.readyState === "open") tools.delivered(text);
      send({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
    }
    turn.ready = false;
    responseActive = true;
    send({ type: "response.create", response: spokenReply });
  };
  const meter = options.hooks.level ? loudnessMeter(stream, () => remote, options.hooks.level) : null;
  const abort = () => close();
  const microphoneEnded = () => close("microphone");
  const close = (reason?: "hang_up" | "lost" | "microphone") => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);
    track.removeEventListener?.("ended", microphoneEnded);
    clearTimeout(hangupTimer);
    clearTimeout(disconnectTimer);
    notices.length = 0;
    peer.ontrack = null;
    meter?.stop();
    tools.close();
    try {
      channel.close();
    } catch {
      // already closed
    }
    peer.close();
    stopTracks();
    audio.srcObject = null;
    if (reason) options.hooks.ended(reason);
  };
  const tools = new RealtimeCallTools({
    botId: options.botId,
    micoName: options.micoName,
    callId: options.callId,
    rpc: options.rpc,
    work: options.hooks.work,
    notify: (text) => {
      if (closed) return;
      notices.push({ text, fromTool: true });
      flushSpeech();
    },
    // Let the goodbye finish playing before the line drops.
    hangUp: () => { hangupTimer ??= setTimeout(() => close("hang_up"), 2_500); },
  });
  signal?.addEventListener("abort", abort, { once: true });
  track.addEventListener?.("ended", microphoneEnded, { once: true });
  const runTool = async (callId: string, name: string, args: string) => {
    const owner = responseTurn;
    owner.pending++;
    try {
      const output = await tools.run(callId, name, args);
      if (output === null || closed) return;
      send({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: callId,
          output: owner === turn ? output : "Interrupted. Do not report or repeat this request.",
        },
      });
      if (owner === turn && channel.readyState === "open") tools.delivered(output);
      if (name !== "end_call") owner.ready = true;
    } finally {
      owner.pending--;
      flushSpeech();
    }
  };

  channel.addEventListener("message", (message) => {
    if (closed) return;
    let event: ProviderEvent;
    try {
      event = JSON.parse(String(message.data)) as ProviderEvent;
      if (!event || typeof event !== "object") return;
    } catch {
      return;
    }
    const itemId = typeof event.item_id === "string" ? event.item_id : "";
    switch (event.type) {
      case "input_audio_buffer.speech_started":
        if (playing) options.hooks.interrupted?.();
        tools.speechStarted(itemId);
        turn = { pending: 0, ready: false };
        personSpeaking = true;
        options.hooks.phase("listening");
        break;
      case "input_audio_buffer.speech_stopped":
        personSpeaking = false;
        break;
      case "input_audio_buffer.committed":
        awaitingResponse = true;
        if (itemId) tools.transcriptPending(itemId);
        break;
      case "conversation.item.input_audio_transcription.completed": {
        const transcript = typeof event.transcript === "string" ? event.transcript.trim() : "";
        tools.transcriptDone(itemId, transcript);
        if (transcript) options.hooks.user(transcript);
        break;
      }
      case "conversation.item.input_audio_transcription.failed":
        tools.transcriptDone(itemId);
        break;
      case "response.created":
        responseTurn = turn;
        awaitingResponse = false;
        responseActive = true;
        options.hooks.phase("thinking");
        break;
      case "output_audio_buffer.started":
        playing = true;
        tools.playbackStarted();
        options.hooks.phase("speaking");
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        playing = false;
        if (event.type === "output_audio_buffer.stopped") tools.playbackEnded();
        else tools.interrupt();
        options.hooks.phase("listening");
        flushSpeech();
        break;
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done": {
        const transcript = typeof event.transcript === "string" ? event.transcript.trim() : "";
        tools.playbackTranscript(transcript);
        if (transcript) options.hooks.bot(transcript);
        break;
      }
      case "response.output_item.done": {
        const item = event.item as
          | { type?: string; call_id?: string; name?: string; arguments?: string }
          | undefined;
        if (responseTurn === turn && item?.type === "function_call" && item.call_id && item.name) {
          void runTool(item.call_id, item.name, item.arguments ?? "{}").catch(() => close("lost"));
        }
        break;
      }
      case "response.done": {
        responseActive = false;
        const status = (event.response as { status?: string } | undefined)?.status;
        if (responseTurn === turn && status && status !== "completed") {
          tools.interrupt();
          turn = { pending: 0, ready: false };
        }
        flushSpeech();
        break;
      }
      default:
        break;
    }
  });
  channel.addEventListener("close", () => close("lost"));
  channel.addEventListener("error", () => close("lost"));
  peer.addEventListener("connectionstatechange", () => {
    if (closed) return;
    if (peer.connectionState === "failed" || peer.connectionState === "closed") return close("lost");
    if (peer.connectionState === "disconnected" && !disconnectTimer) {
      tools.interrupt();
      options.hooks.reconnecting?.(true);
      disconnectTimer = setTimeout(() => close("lost"), 10_000);
    } else if (peer.connectionState === "connected" && disconnectTimer) {
      clearTimeout(disconnectTimer);
      disconnectTimer = undefined;
      options.hooks.reconnecting?.(false);
    }
  });

  // The Mico answers the phone.
  if (options.greeting !== false) {
    responseActive = true;
    send({
      type: "response.create",
      response: {
        ...spokenReply,
        instructions: `Answer the phone as ${options.micoName} with one short, friendly sentence.`,
      },
    });
  }

  return {
    setMuted(muted) {
      if (track) track.enabled = !muted;
    },
    notify(text) {
      if (closed || !text.trim()) return;
      notices.push({ text: `NOTICE: ${text}`, fromTool: false });
      flushSpeech();
    },
    interrupt() {
      if (closed) return;
      if (playing) options.hooks.interrupted?.();
      tools.interrupt();
      turn = { pending: 0, ready: false };
      if (responseActive) send({ type: "response.cancel" });
      send({ type: "output_audio_buffer.clear" });
    },
    close: () => close(),
  };
}

/**
 * Measures the louder of the microphone and the Mico's voice for a waveform. Without Web Audio
 * (tests, old browsers) it reports nothing; the call itself never depends on it.
 */
function loudnessMeter(local: MediaStream, remote: () => MediaStream | null, report: (value: number) => void) {
  const Context = typeof window === "undefined" ? undefined : window.AudioContext;
  if (!Context) return null;
  let context: AudioContext;
  try { context = new Context(); } catch { return null; }
  const analyser = (source: MediaStream) => {
    const node = context.createAnalyser();
    node.fftSize = 512;
    context.createMediaStreamSource(source).connect(node);
    return node;
  };
  let mine: AnalyserNode;
  try { mine = analyser(local); }
  catch { void context.close().catch(() => {}); return null; }
  let theirs: AnalyserNode | null = null;
  let theirsFor: MediaStream | null = null;
  const samples = new Float32Array(512);
  const loudness = (node: AnalyserNode) => {
    node.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    // -60 dB is silence, -10 dB is loud speech.
    return rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 50)) : 0;
  };
  const timer = setInterval(() => {
    const stream = remote();
    if (stream && stream !== theirsFor) {
      theirsFor = stream;
      try { theirs = analyser(stream); } catch { theirs = null; }
    }
    try { report(Math.max(loudness(mine), theirs ? loudness(theirs) : 0)); }
    catch { clearInterval(timer); }
  }, 80);
  return { stop() { clearInterval(timer); void context.close().catch(() => {}); } };
}
