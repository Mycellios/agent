import { getGeneralPreferences } from "./general-preferences";
import { appPath } from "./app-path";
import type { connectRealtimeCall, RealtimeCallController } from "./realtime-call";
import { RealtimeCallTools } from "./realtime-call-tools";

type Options = Parameters<typeof connectRealtimeCall>[0];

export function qwenCallUrl(botId: string, spaceId?: string | null) {
  const url = new URL(appPath("/api/voice/realtime/qwen"), location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("v", "1");
  url.searchParams.set("bot", botId);
  const voice = getGeneralPreferences().qwenVoice;
  if (voice !== "default") url.searchParams.set("voice", voice);
  if (spaceId) url.searchParams.set("space", spaceId);
  return url;
}

/** 24 kHz PCM to our authenticated relay. The browser never handles the operator key. */
export async function connectQwenCall(options: Options): Promise<RealtimeCallController> {
  const { hooks, signal } = options;
  const ctx = new AudioContext();
  const volume = ctx.createGain();
  volume.connect(ctx.destination);
  const playing = new Set<AudioBufferSourceNode>();
  let closed = false;
  let hangingUp = false;
  let ready = false;
  let next = 0;
  let link: string | undefined;
  let reconnecting = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pulse: ReturnType<typeof setInterval> | undefined;
  let monitored = false;
  let stalled: (() => void) | undefined;
  let retries = 0;
  let micMuted = options.muted?.() ?? false;
  let tools: RealtimeCallTools;
  let quiet = false;
  let maxMinutes = 15;
  let serial = false;
  let boundary: number | undefined;
  let sequence = 0;
  let epoch = 0;
  const pending = new Map<number, object>();
  const candidates = new Map<number, string>();
  const runningTools = new Set<string>();
  const earlyNotices = new Map<string, string>();
  const micLifetime = new AbortController();
  let input: MediaStreamAudioSourceNode | undefined;
  let recovering = false;
  let recoveries = 0;
  let startingRetry = false;
  let answerStarted = false;
  // Only frames that never reached a socket. Never replay a sent utterance.
  const unsent: ArrayBuffer[] = [];
  const resumeAudio = () => {
    if (!closed && ctx.state !== "running") void ctx.resume().catch(() => {});
  };
  document.addEventListener("visibilitychange", resumeAudio);
  navigator.mediaDevices?.addEventListener?.("devicechange", resumeAudio);
  let socket: WebSocket | undefined;
  let stream: MediaStream | undefined;
  let capture: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectStart: ((reason: Error) => void) | undefined;
  const send = (event: object) => {
    if (closed || socket?.readyState !== WebSocket.OPEN) return;
    try { socket.send(JSON.stringify(event)); } catch { close("lost"); }
  };
  const stopAudio = () => {
    receivingAudio = audioComplete = false;
    for (const source of playing) source.stop();
    playing.clear();
    next = 0;
    hooks.level?.(0);
  };
  const close = (reason?: Parameters<typeof hooks.ended>[0], code?: number) => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    clearTimeout(retry);
    clearInterval(pulse);
    stalled = undefined;
    micLifetime.abort();
    input?.disconnect?.();
    runningTools.clear();
    earlyNotices.clear();
    pending.clear();
    candidates.clear();
    unsent.length = 0;
    document.removeEventListener("visibilitychange", resumeAudio);
    navigator.mediaDevices?.removeEventListener?.("devicechange", resumeAudio);
    stopAudio();
    tools?.close();
    capture?.disconnect();
    stream?.getTracks().forEach(track => { track.stop(); });
    socket?.close();
    void ctx.close().catch(() => {});
    if (!ready) {
      const message = reason === "microphone" ? "Could not use the microphone." : code === 4002 ? "Not enough Credits"
        : code === 4015 ? "Managed voice funding"
        : code === 4014 ? "Managed voice unavailable"
        : code === 1013 ? "Managed voice busy" : "Live voice unavailable";
      rejectStart?.(new Error(message));
    }
    else if (reason) hooks.ended(reason);
  };
  const abort = () => close();
  function deliver(event: { type: "notice" | "result"; id?: string; text?: string; output?: string }, eligible: boolean) {
    if (closed) return;
    const text = event.text ?? event.output ?? "";
    if (!serial) {
      if (reconnecting || socket?.readyState !== WebSocket.OPEN) return;
      if (eligible && !quiet) tools.delivered(text);
      send(event);
      return;
    }
    if (pending.size >= 64) return close("lost");
    const seq = ++sequence;
    const packet = { ...event, seq, ...(event.id && tools.hasContinuation(event.id) ? { more: true } : {}) };
    pending.set(seq, packet);
    if (eligible && !quiet) {
      if (candidates.size >= 64) candidates.delete(candidates.keys().next().value!);
      candidates.set(seq, text);
    }
    if (!reconnecting) send(packet);
  }
  const notify = (text: string, id?: string) => {
    if (id && runningTools.has(id)) earlyNotices.set(id, text);
    else deliver({ type: "notice", text, ...(id ? { id } : {}) }, !!id);
  };
  const invalidate = () => {
    ++epoch;
    candidates.clear();
    boundary = undefined;
    hooks.interrupted?.();
  };
  let receivingAudio = false;
  let audioComplete = false;
  const finishPlayback = () => {
    if (receivingAudio && audioComplete && !playing.size) {
      if (!quiet) tools.playbackEnded();
      else tools.discardPlayback();
      receivingAudio = audioComplete = false;
    }
    if (!playing.size && boundary !== undefined) {
      send({ type: "played", token: boundary });
      boundary = undefined;
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    await prepareCallAudio(ctx, micLifetime.signal);
    signal?.throwIfAborted();
    capture = new AudioWorkletNode(ctx, "pcm16-capture", {
      numberOfOutputs: 0, processorOptions: { chunkSamples: 960, rate: 24000 },
    });
    async function attachMic() {
      const next = await acquireMicrophone(micLifetime.signal);
      if (closed) { next.getTracks().forEach(track => { track.stop(); }); throw new Error("Call ended"); }
      stream = next;
      const track = next.getAudioTracks()[0];
      if (!track || track.readyState === "ended") throw new Error("Could not use the microphone.");
      if (!ready) micMuted = options.muted?.() ?? micMuted;
      track.enabled = !micMuted;
      input = ctx.createMediaStreamSource(next);
      input.connect(capture!);
      track.addEventListener?.("ended", () => {
        if (closed || next !== stream || recovering) return;
        if (++recoveries > 2) return close("microphone");
        recovering = true;
        input?.disconnect?.();
        stream = undefined;
        next.getTracks().forEach(t => { t.stop(); });
        unsent.length = 0;
        tools?.interrupt();
        invalidate();
        void attachMic().catch(() => close("microphone")).finally(() => { recovering = false; });
      }, { once: true });
    }
    await attachMic();
    signal?.throwIfAborted();
    const silentFrame = new ArrayBuffer(1920);
    capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (closed || !ready || recovering || !(data instanceof ArrayBuffer) || data.byteLength !== 1920) return;
      if (!reconnecting && socket?.readyState === WebSocket.OPEN && socket.bufferedAmount > 96_000) {
        if (!monitored || !stalled) return close("lost");
        stalled();
      }
      if (micMuted) {
        if (!reconnecting && socket?.readyState === WebSocket.OPEN) {
          try { socket.send(silentFrame); } catch { close("lost"); }
        }
        return;
      }
      if (reconnecting || socket?.readyState !== WebSocket.OPEN) {
        if (unsent.length >= 25) unsent.shift();
        unsent.push(data);
        return;
      }
      try { socket.send(data); } catch { return close("lost"); }
      if (!playing.size && hooks.level) {
        let peak = 0;
        for (const sample of new Int16Array(data)) peak = Math.max(peak, Math.abs(sample));
        hooks.level(Math.min(1, peak / 12000));
      }
    };
    const url = qwenCallUrl(options.botId, options.spaceId);

    url.searchParams.set("delivery", "serial");
    await new Promise<void>((resolve, reject) => {
      rejectStart = reject;
      timer = setTimeout(() => close("lost"), 16_000);
      function open() {
        if (closed) return;
        let ws: WebSocket;
        try { ws = socket = new WebSocket(url); } catch { close("lost"); return; }
        ws.binaryType = "arraybuffer";
        let opened = false;
        ws.onopen = () => { opened = true; };
        const disconnected = (code: number) => {
          if (closed || ws !== socket) return;
          clearInterval(pulse);
          stalled = undefined;
          socket = undefined;
          // A failed upgrade cannot have sent any audio or started a turn.
          if (!ready && !opened && !startingRetry && code === 1006) {
            startingRetry = true;
            retry = setTimeout(open, 250);
            return;
          }
          const retryable = code === 1006 || (monitored && code === 4100) || (reconnecting && code === 1013);
          // A one-sided network loss leaves the old peer attached until the
          // relay's 10 s idle deadline. Allow retries on both sides of it.
          if (!retryable || !ready || !link || retries >= (monitored ? 10 : 6)) return close(code === 4009 ? "duration" : code === 4008 ? "credits" : "lost", code);
          if (!reconnecting) {
            invalidate();
            tools.interrupt();
            reconnecting = true;
            hangingUp = false;
            stopAudio();
            hooks.reconnecting?.(true);
            timer = setTimeout(() => close("lost"), monitored ? 17_000 : 9000);
          }
          url.searchParams.set("resume", link);
          retry = setTimeout(open, Math.min(2000, 200 * 2 ** retries++));
        };
        ws.onclose = event => disconnected(event.code);
        let missed = 0;
        const monitor = () => {
          if (!monitored || ws !== socket || closed) return;
          stalled = () => {
            disconnected(4100);
            try { ws.close(4100); } catch { /* the network already went away */ }
          };
          // Count unanswered probes rather than wall time. A sleeping tab
          // must get a chance to hear back before retiring a healthy link.
          const ping = () => {
            if (closed || ws !== socket) return;
            if (missed >= 4) return stalled?.();
            missed++;
            send({ type: "ping" });
          };
          pulse = setInterval(ping, 3000);
          ping();
        };
        ws.onmessage = ({ data }) => {
          if (closed || ws !== socket) return;
          try {
          if (data instanceof ArrayBuffer) {
            if (!ready || data.byteLength % 2 || data.byteLength > 48000) return close("lost");
            const samples = new Int16Array(data);
            if (!samples.length) return;
            let peak = 0;
            for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
            hooks.outputLevel?.(Math.min(1, peak / 16000));
            const buffer = ctx.createBuffer(1, samples.length, 24000);
            const pcm = buffer.getChannelData(0);
            for (let i = 0; i < samples.length; i++) pcm[i] = samples[i]! / 32768;
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(volume);
            answerStarted = true;
            if (!playing.size) hooks.phase("speaking");
            if (!receivingAudio) {
              if (!quiet && ctx.state !== "suspended") tools.playbackStarted();
              else tools.discardPlayback();
              audioComplete = false;
            }
            receivingAudio = true;
            playing.add(source);
            source.onended = () => {
              if (playing.delete(source) && !playing.size && !closed) {
                finishPlayback();
                if (hangingUp) close("hang_up");
                else hooks.phase("listening");
              }
            };
            next = Math.max(next, ctx.currentTime);
            source.start(next);
            next += buffer.duration;
            return;
          }
          if (typeof data !== "string" || data.length > 64000) return close("lost");
          const event = JSON.parse(data);
          if (!event || typeof event.type !== "string") return close("lost");
          if (!ready && event.type !== "ready") return close("lost");
          switch (event.type) {
            case "resumed":
              if (!reconnecting) break;
              reconnecting = false;
              retries = 0;
              clearTimeout(timer);
              for (const frame of unsent) ws.send(frame);
              for (const packet of pending.values()) send(packet);
              if (serial) send({ type: "resume_delivery", running: [...runningTools] });
              unsent.length = 0;
              monitor();
              resumeAudio();
              hooks.reconnecting?.(false);
              hooks.phase("listening");
              break;
            case "ready":
              if (ready) break;
              link = typeof event.link === "string" ? event.link : undefined;
              serial = event.serial === true;
              monitored = !!link && serial && event.heartbeat === true;
              if (Number.isInteger(event.maxMinutes) && event.maxMinutes > 0 && event.maxMinutes <= 30)
                maxMinutes = event.maxMinutes;
              // A slow permission grant or handshake must not eat the last
              // seconds of the call's tool window. Resuming never resets it.
              tools = new RealtimeCallTools({ ...options, notify, work: hooks.work, hangUp: () => close("hang_up") });
              micMuted = options.muted?.() ?? micMuted;
              stream?.getAudioTracks().forEach(track => { track.enabled = !micMuted; });
              if (options.greeting !== false) send({ type: "greet", language: options.language });
              ready = true;
              clearTimeout(timer);
              monitor();
              resolve();
              break;
            case "pong":
              missed = 0;
              break;
            case "ack":
              pending.delete(event.seq);
              break;
            case "spending_warning":
              hooks.spendingWarning?.();
              break;
            case "report": {
              tools.discardPlayback();
              const output = candidates.get(event.seq);
              candidates.delete(event.seq);
              if (output && !quiet) tools.delivered(output);
              break;
            }
            case "playback_boundary":
              if (serial && Number.isSafeInteger(event.token)) {
                boundary = event.token;
                finishPlayback();
              }
              break;
            case "hang_up":
              hangingUp = true;
              if (!playing.size) close("hang_up");
              break;
            case "listening": invalidate(); tools.speechStarted(); hangingUp = false; stopAudio(); hooks.phase("listening"); break;
            case "committed": if (typeof event.id !== "string") return close("lost"); answerStarted = false; tools.transcriptPending(event.id); hooks.phase("thinking"); break;
            case "user":
              if (typeof event.id !== "string" || typeof event.text !== "string") return close("lost");
              tools.transcriptDone(event.id, event.text);
              if (event.text) hooks.user(event.text, answerStarted);
              break;
            case "audio_discarded":
              receivingAudio = audioComplete = false;
              tools.discardPlayback();
              break;
            case "audio_complete":
              audioComplete = true;
              finishPlayback();
              break;
            case "bot":
              if (typeof event.text !== "string") return close("lost");
              tools.playbackTranscript(event.text);
              answerStarted = true;
              hooks.bot(event.text);
              break;
            case "tool": {
              if (typeof event.id !== "string" || typeof event.name !== "string" || typeof event.args !== "string")
                return close("lost");
              if (runningTools.has(event.id)) break;
              if (runningTools.size >= 64) return close("lost");
              runningTools.add(event.id);
              const started = epoch;
              void tools.run(event.id, event.name, event.args).then(output => {
                runningTools.delete(event.id);
                if (output !== null && (serial || (ws === socket && ws.readyState === WebSocket.OPEN)))
                  deliver({ type: "result", id: event.id, output }, started === epoch);
                const early = earlyNotices.get(event.id);
                earlyNotices.delete(event.id);
                if (early !== undefined && output !== null) notify(early, event.id);
              }).catch(() => close("lost"));
              break;
            }
          }
          } catch { close("lost"); }
        };
      }
      open();
    });
    const devices = navigator.mediaDevices as MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };
    const audio = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    return {
      maxMinutes,
      silenceOutput(value) {
        quiet = value;
        volume.gain.value = quiet ? 0 : 1;
        if (quiet) { candidates.clear(); tools.interrupt(); }
      },
      selectOutput: devices.selectAudioOutput && audio.setSinkId ? async () => {
        const device = await devices.selectAudioOutput!();
        if (!closed) await audio.setSinkId!(device.deviceId);
      } : undefined,
      setMuted(muted) {
        micMuted = muted;
        unsent.length = 0;
        stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
      },
      interrupt() { invalidate(); tools.interrupt(); unsent.length = 0; hangingUp = false; stopAudio(); send({ type: "interrupt" }); hooks.phase("listening"); },
      notify: text => notify(text),
      close: abort,
    };
  } catch (error) {
    close();
    throw error;
  }
}

// Browser autoplay policies can leave resume() pending indefinitely. A stuck
// audio worklet should also fail before requesting the mic or reserving Credits.
async function prepareCallAudio(ctx: AudioContext, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason ?? new Error("Live voice unavailable"));
    signal.addEventListener("abort", stop, { once: true });
    timer = setTimeout(stop, 8000);
  });
  try {
    await Promise.race([ctx.resume(), interrupted]);
    signal.throwIfAborted();
    await Promise.race([ctx.audioWorklet.addModule(appPath("/audio/pcm16-capture-v1.js?rate=24000")), interrupted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop!);
  }
}

// A permission prompt can outlive both the timeout and the call. Release any
// stream that arrives after either one, including during device replacement.
function acquireMicrophone(signal: AbortSignal): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
    };
    const fail = () => {
      finish();
      reject(new Error("Could not use the microphone."));
    };
    const timer = setTimeout(fail, 8000);
    if (signal.aborted) return fail();
    signal.addEventListener("abort", fail, { once: true });
    const request = () => navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    Promise.resolve().then(request).catch(error => {
      if (!settled && error instanceof DOMException && ["NotReadableError", "AbortError"].includes(error.name)) return request();
      throw error;
    }).then(stream => {
      if (settled) return stream.getTracks().forEach(track => { track.stop(); });
      finish();
      resolve(stream);
    }, fail);
  });
}
