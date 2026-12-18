import { appPath } from "./app-path";

export type DiveState = "connecting" | "live" | "speaking" | "ended" | "limit" | "failed" | "permission" | "receipt" | "tool" | "provider" | "quota" | "funds";

export type DiveActionStatus = "active" | "checking" | "retry" | "revoking" | "off" | "pending" | "sent" | "denied" | "failed";
export function startDive(bot: string, space: string | undefined, state: (value: DiveState) => void,
  cost: (usd: number) => void, control?: (status: DiveActionStatus) => void,
  textStatus?: (value: "reading" | "ready" | "error") => void, speed = "normal", hybridStatus?: typeof textStatus, files = false, onNote?: (visible:boolean)=>void, credits=false) {
  const status = hybridStatus ?? textStatus;
  let keyboard = !!textStatus;
  let switching = false;
  let display: MediaStream | undefined;
  let mic: MediaStream | undefined;
  let context: AudioContext | undefined;
  let capture: AudioWorkletNode | undefined;
  let socket: WebSocket | undefined;
  let ready = false, closed = false, paused = false, muted = false, next = 0;
  let controlling = false;
  let revoking: ReturnType<typeof setTimeout> | undefined;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  const revoke = () => {
    if (!controlling) return;
    controlling = false;
    if (!socket) { control?.("off"); return; }
    if (!ready || socket.readyState !== WebSocket.OPEN) return stop();
    control?.("revoking");
    revoking = setTimeout(() => stop(), 1500);
    try { socket.send("control:off"); } catch { stop(); }
  };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") revoke(); };
  const playing = new Set<AudioBufferSourceNode>();
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement("canvas");
  const stopAudio = () => {
    for (const node of playing) node.stop();
    playing.clear();
    next = 0;
  };
  const stop = (result: DiveState = "ended") => {
    if (closed) return;
    closed = true;
    controlling = false;
    clearTimeout(handshake);
    video.onresize = null;
    clearTimeout(revoking);
    clearTimeout(errorTimer);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("keydown", escape);
    stopAudio();
    socket?.close();
    capture?.disconnect();
    void context?.close();
    video.srcObject = null;
    for (const stream of [display, mic]) stream?.getTracks().forEach(track => track.stop());
    state(result);
  };
  const leave = () => stop();
  window.addEventListener("pagehide", leave);
  const watch = (stream: MediaStream) => {
    for (const track of stream.getTracks()) {
      if (closed) track.stop();
      else track.onended = leave;
    }
    return !closed;
  };
  async function openMic(ctx: AudioContext) {
    const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
    if (!watch(stream)) return;
    try {
      await ctx.audioWorklet.addModule(appPath("/audio/pcm16-capture-v1.js"));
      if (closed) { stream.getTracks().forEach(t=>t.stop()); return; }
      const node = new AudioWorkletNode(ctx, "pcm16-capture", {numberOfOutputs:0,processorOptions:{chunkSamples:640}});
      ctx.createMediaStreamSource(stream).connect(node);
      mic = stream;
      capture = node;
      node.port.onmessage = ({data}: MessageEvent<ArrayBuffer>) => {
        if (node !== capture || keyboard || !ready || closed || socket?.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 512_000) return stop("failed");
        if (hybridStatus && (paused || muted)) return;
        socket.send(muted ? new ArrayBuffer(1280) : data);
      };
    } catch (e) { stream.getTracks().forEach(t=>t.stop()); throw e; }
  }

  async function open() {
    const ctx = context = new AudioContext();
    void ctx.resume().catch(leave);
    const options = { video: true, audio: false, ...(control && { surfaceSwitching: "exclude" as const }) };
    display = await navigator.mediaDevices.getDisplayMedia(options);
    if (!watch(display)) return;
    const track = display.getVideoTracks()[0];
    if (control && !track?.muted && track?.getSettings?.().displaySurface === "monitor") {
      controlling = true;
      track.onmute = revoke;
      window.addEventListener("keydown", escape);
    } else control?.("off");
    video.srcObject = display;
    await video.play();
    if (closed) return;
    const { videoWidth, videoHeight } = video;
    const sameDisplay = () => track?.getSettings?.().displaySurface === "monitor" &&
      !track.muted && video.videoWidth === videoWidth && video.videoHeight === videoHeight;
    video.onresize = () => { if (controlling && !sameDisplay()) revoke(); };
    if (!keyboard) await openMic(ctx);
    if (closed) return;
    const url = new URL(appPath("/api/dive/live"), location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("v", "1");
    url.searchParams.set("bot", bot);
    if (credits) url.searchParams.set("billing","credits-v1");
    if (controlling && !sameDisplay()) revoke();
    if (controlling) url.searchParams.set("control", "workspace");
    if (controlling && files) url.searchParams.set("files","selected");
    if (controlling && speed !== "normal") url.searchParams.set("speed",speed);
    if (hybridStatus) url.searchParams.set("input","hybrid");
    else if (textStatus) url.searchParams.set("input","direct");
    if (space) url.searchParams.set("space", space);
    const ws = socket = new WebSocket(url);
    handshake = setTimeout(() => stop("failed"), 20_000);
    ws.binaryType = "arraybuffer";
    const reasons: Record<number, DiveState> = { 4001: "limit", 4002:"funds", 4004: "receipt", 4005: "tool", 4006: "provider", 4007: "quota" };
    ws.onclose = event => stop(reasons[event.code] ?? "failed");
    ws.onerror = () => {
      if (closed) return;
      // The subsequent close frame can carry a more specific reason.
      errorTimer ??= setTimeout(() => stop("failed"), 500);
    };
    ws.onmessage = ({ data }) => {
      if (closed) return;
      try {
        if (data === "ready") {
          clearTimeout(handshake);
          ready = true;
          if (controlling && hybridStatus && keyboard) ws.send("mode:text");
          if (controlling) control?.("active");
          state("live");
        } else if (data instanceof ArrayBuffer) {
          const pcm = new Int16Array(data);
          const buffer = ctx.createBuffer(1, pcm.length, 24000);
          const channel = buffer.getChannelData(0);
          for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i]! / 32768;
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          if (!playing.size) state("speaking");
          playing.add(source);
          source.onended = () => { if (playing.delete(source) && !playing.size && !closed) state("live"); };
          next = Math.max(ctx.currentTime, next);
          source.start(next);
          next += buffer.duration;
        } else if (data === "note:on" || data === "note:off") {
          onNote?.(data==="note:on");
        } else if (data === "task:stopped") {
          stopAudio();
          state("live");
          if (controlling) control?.("active");
          status?.("ready");
        } else if (data === "task:reading") status?.("reading");
        else if (data === "task:ready") status?.("ready");
        else if (data === "task:error") status?.("error");
        else if (data === "control:off") {
          controlling = false;
          clearTimeout(revoking);
          control?.("off");
        } else if (data.startsWith("action:")) {
          if (controlling) control?.(data.slice(7));
        } else if (data.startsWith("cost:")) {
          cost(Number(data.slice(5)) / 1e8);
        } else if (data.startsWith("frame:")) {
          const followUp = Number(data.slice(6)) > 40;
          if (followUp && !controlling) return;
          if (controlling && !sameDisplay()) return revoke();
          if (!followUp) {
            stopAudio();
            if (controlling) control?.("active");
            state("live");
          }
          const track = display?.getVideoTracks()[0];
          if (paused || muted || !track?.enabled || track.muted || video.readyState < 2) return;
          const scale = Math.min(1, 1280 / video.videoWidth, 900 / video.videoHeight);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          const surface = canvas.getContext("2d");
          if (!surface) return stop("failed");
          surface.drawImage(video, 0, 0, canvas.width, canvas.height);
          let jpeg = canvas.toDataURL("image/jpeg", 0.8).split(",")[1]!;
          if (jpeg.length > 256_000) jpeg = canvas.toDataURL("image/jpeg", 0.45).split(",")[1]!;
          if (jpeg.length > 256_000) {
            canvas.width = Math.round(canvas.width * 0.6);
            canvas.height = Math.round(canvas.height * 0.6);
            surface.drawImage(video, 0, 0, canvas.width, canvas.height);
            jpeg = canvas.toDataURL("image/jpeg", 0.4).split(",")[1]!;
          }
          canvas.width = 0;
          if (jpeg.length > 256_000) return stop("failed");
          for (let offset = 0; offset < jpeg.length; offset += 60_000) {
            const end = offset + 60_000;
            ws.send(data.slice(6) + (end < jpeg.length ? ":+" : ":.") + jpeg.slice(offset, end));
          }
        }
      } catch { stop("failed"); }
    };
  }
  void open().catch(e => stop(e?.name === "NotAllowedError" || e?.name === "AbortError" ? "permission" : "failed"));
  return {
    stop: leave, revoke,
    clearNote() {
      if (ready && !closed && socket?.readyState===WebSocket.OPEN) socket.send("note:clear");
    },
    interrupt() {
      stopAudio();
      if (ready && !closed && socket?.readyState === WebSocket.OPEN) socket.send("task:stop");
    },
    async keyboard(value: boolean) {
      if (!hybridStatus || !ready || closed || switching || !context || socket?.readyState !== WebSocket.OPEN) return false;
      if (keyboard === value) return true;
      switching = true;
      try {
        socket.send("task:stop");
        stopAudio();
        if (value) {
          capture?.disconnect();
          capture = undefined;
          mic?.getTracks().forEach(t=>t.stop());
          mic = undefined;
        } else {
          await openMic(context);
          if (closed || !capture) return false;
        }
        muted = false;
        keyboard = value;
        if (controlling) socket.send(value ? "mode:text" : "mode:voice");
        return true;
      } catch { return false; }
      finally { switching = false; }
    },
    submit(value: string) {
      if (!keyboard || !status || !ready || closed || paused || socket?.readyState !== WebSocket.OPEN || !value.trim()) return false;
      socket.send("text:" + value.trim());
      return true;
    },
    mute(value: boolean) {
      if (value && hybridStatus && ready && !closed) socket?.send("task:stop");
      if (value) revoke();
      muted = value;
      mic?.getAudioTracks().forEach(track => { track.enabled = !value; });
    },
    pause(value: boolean) {
      if (value && status && ready && !closed) socket?.send("task:stop");
      if (value) revoke();
      paused = value;
      display?.getVideoTracks().forEach(track => { track.enabled = !value; });
    },
  };
}
