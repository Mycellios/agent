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
  const playing = new Set<AudioBufferSourceNode>();
  let closed = false;
  let ready = false;
  let next = 0;
  let socket: WebSocket | undefined;
  let stream: MediaStream | undefined;
  let capture: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectStart: ((reason: Error) => void) | undefined;
  const send = (event: object) => {
    if (!closed && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  const stopAudio = () => {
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
    stopAudio();
    tools.close();
    capture?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    socket?.close();
    void ctx.close().catch(() => {});
    if (!ready) rejectStart?.(new Error(code === 4002 ? "Not enough Credits" : "Live voice unavailable"));
    else if (reason) hooks.ended(reason);
  };
  const abort = () => close();
  const notify = (text: string) => send({ type: "notice", text });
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
      if (closed || !ready || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 96_000) return close("lost");
      socket.send(data);
      if (!playing.size && hooks.level) {
        let peak = 0;
        for (const sample of new Int16Array(data)) peak = Math.max(peak, Math.abs(sample));
        hooks.level(Math.min(1, peak / 12000));
      }
    };
    const url = qwenCallUrl(options.botId, options.spaceId);
    const ws = socket = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      rejectStart = reject;
      timer = setTimeout(() => close("lost"), 16_000);
      ws.onclose = event => close("lost", event.code);
      ws.onerror = () => close("lost");
      ws.onmessage = ({ data }) => {
        if (closed) return;
        if (data instanceof ArrayBuffer) {
          const samples = new Int16Array(data);
          if (!samples.length) return;
          const buffer = ctx.createBuffer(1, samples.length, 24000);
          const pcm = buffer.getChannelData(0);
          for (let i = 0; i < samples.length; i++) pcm[i] = samples[i]! / 32768;
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          if (!playing.size) hooks.phase("speaking");
          playing.add(source);
          source.onended = () => {
            if (playing.delete(source) && !playing.size && !closed) hooks.phase("listening");
          };
          next = Math.max(next, ctx.currentTime);
          source.start(next);
          next += buffer.duration;
          return;
        }
        const event = JSON.parse(data);
        switch (event.type) {
          case "ready":
            ready = true;
            clearTimeout(timer);
            resolve();
            break;
          case "listening": stopAudio(); hooks.phase("listening"); break;
          case "committed": tools.transcriptPending(event.id); hooks.phase("thinking"); break;
          case "user":
            tools.transcriptDone(event.id, event.text);
            if (event.text) hooks.user(event.text);
            break;
          case "bot": hooks.bot(event.text); break;
          case "tool":
            void tools.run(event.id, event.name, event.args).then(output => {
              if (output !== null) send({ type: "result", id: event.id, output });
            }).catch(() => close("lost"));
            break;
        }
      };
    });
    return {
      setMuted(muted) { stream?.getAudioTracks().forEach(track => { track.enabled = !muted; }); },
      interrupt() { stopAudio(); send({ type: "interrupt" }); hooks.phase("listening"); },
      notify,
      close: abort,
    };
  } catch (error) {
    close();
    throw error;
  }
}
