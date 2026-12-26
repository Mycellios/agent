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
  let retries = 0;
  let micMuted = false;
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
    if (!closed && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  const stopAudio = () => {
    receivingAudio = audioComplete = false;
    for (const source of playing) source.stop();
    playing.clear();
    next = 0;
    hooks.level?.(0);
  };
  const close = (reason?: "lost" | "hang_up", code?: number) => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    clearTimeout(retry);
    unsent.length = 0;
    document.removeEventListener("visibilitychange", resumeAudio);
    navigator.mediaDevices?.removeEventListener?.("devicechange", resumeAudio);
    stopAudio();
    tools.close();
    capture?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    socket?.close();
    void ctx.close().catch(() => {});
    if (!ready) {
      const message = code === 4002 ? "Not enough Credits"
        : code === 4015 ? "Managed voice funding"
        : code === 4014 ? "Managed voice unavailable"
        : code === 1013 ? "Managed voice busy" : "Live voice unavailable";
      rejectStart?.(new Error(message));
    }
    else if (reason) hooks.ended(reason);
  };
  const abort = () => close();
  const notify = (text: string) => {
    if (socket?.readyState === WebSocket.OPEN) tools.delivered(text);
    send({ type: "notice", text });
  };
  let receivingAudio = false;
  let audioComplete = false;
  const finishPlayback = () => {
    if (receivingAudio && audioComplete && !playing.size) {
      tools.playbackEnded();
      receivingAudio = audioComplete = false;
    }
  };
  const tools = new RealtimeCallTools({ ...options, notify, hangUp: () => close("hang_up") });
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    await ctx.resume();
    await ctx.audioWorklet.addModule(appPath("/audio/pcm16-capture-v1.js?rate=24000"));
    signal?.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (closed) {
      stream.getTracks().forEach(track => track.stop());
      throw new Error("Call ended");
    }
    capture = new AudioWorkletNode(ctx, "pcm16-capture", {
      numberOfOutputs: 0, processorOptions: { chunkSamples: 960, rate: 24000 },
    });
    ctx.createMediaStreamSource(stream).connect(capture);
    capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (closed || !ready) return;
      if (reconnecting || socket?.readyState !== WebSocket.OPEN) {
        if (micMuted) return;
        if (unsent.length >= 25) unsent.shift();
        unsent.push(data);
        return;
      }
      if (socket.bufferedAmount > 96_000) return close("lost");
      socket.send(data);
      if (!playing.size && hooks.level) {
        let peak = 0;
        for (const sample of new Int16Array(data)) peak = Math.max(peak, Math.abs(sample));
        hooks.level(Math.min(1, peak / 12000));
      }
    };
    const url = qwenCallUrl(options.botId, options.spaceId);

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
        ws.onclose = event => {
          if (closed || ws !== socket) return;
          // A failed upgrade cannot have sent any audio or started a turn.
          if (!ready && !opened && !startingRetry && event.code === 1006) {
            startingRetry = true;
            retry = setTimeout(open, 250);
            return;
          }
          const retryable = event.code === 1006 || (reconnecting && event.code === 1013);
          if (!retryable || !ready || !link || retries >= 5) return close("lost", event.code);
          if (!reconnecting) {
            tools.interrupt();
            reconnecting = true;
            hangingUp = false;
            stopAudio();
            hooks.reconnecting?.(true);
            timer = setTimeout(() => close("lost"), 9000);
          }
          url.searchParams.set("resume", link);
          retry = setTimeout(open, Math.min(2000, 200 * 2 ** retries++));
        };
        ws.onmessage = ({ data }) => {
          if (closed || ws !== socket) return;
          if (data instanceof ArrayBuffer) {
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
              tools.playbackStarted();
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
          const event = JSON.parse(data);
          switch (event.type) {
            case "resumed":
              if (!reconnecting) break;
              reconnecting = false;
              retries = 0;
              clearTimeout(timer);
              for (const frame of unsent) ws.send(frame);
              unsent.length = 0;
              resumeAudio();
              hooks.reconnecting?.(false);
              hooks.phase("listening");
              break;
            case "ready":
              link = event.link;
              if (options.greeting !== false) send({ type: "greet", language: options.language });
              ready = true;
              clearTimeout(timer);
              resolve();
              break;
            case "hang_up":
              hangingUp = true;
              if (!playing.size) close("hang_up");
              break;
            case "listening": tools.speechStarted(); hangingUp = false; stopAudio(); hooks.phase("listening"); break;
            case "committed": answerStarted = false; tools.transcriptPending(event.id); hooks.phase("thinking"); break;
            case "user":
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
              tools.playbackTranscript(event.text);
              answerStarted = true;
              hooks.bot(event.text);
              break;
            case "tool":
              void tools.run(event.id, event.name, event.args).then(output => {
                if (output !== null && ws === socket && ws.readyState === WebSocket.OPEN) {
                  send({ type: "result", id: event.id, output });
                  tools.delivered(output);
                }
              }).catch(() => close("lost"));
              break;
          }
        };
      }
      open();
    });
    const devices = navigator.mediaDevices as MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };
    const audio = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    return {
      silenceOutput(quiet) { volume.gain.value = quiet ? 0 : 1; },
      selectOutput: devices.selectAudioOutput && audio.setSinkId ? async () => {
        const device = await devices.selectAudioOutput!();
        if (!closed) await audio.setSinkId!(device.deviceId);
      } : undefined,
      setMuted(muted) {
        micMuted = muted;
        unsent.length = 0;
        stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
      },
      interrupt() { tools.interrupt(); unsent.length = 0; hangingUp = false; stopAudio(); send({ type: "interrupt" }); hooks.phase("listening"); },
      notify,
      close: abort,
    };
  } catch (error) {
    close();
    throw error;
  }
}
