// The guest page receives only a virtual microphone and a local audio mixer.
// No Node, IPC, app credentials or Desktop bridge enter the page world.
const { contextBridge } = require("electron");
function installMeetingAudio() {
  const audio = new AudioContext({ sampleRate: 16000 });
  const mic = audio.createMediaStreamDestination();
  const devices = navigator.mediaDevices;
  Object.defineProperty(devices, "getUserMedia", {
    value: async (constraints) => {
      if (!constraints?.audio) throw new DOMException("Audio only", "NotAllowedError");
      await audio.resume();
      return mic.stream.clone();
    },
  });
  Object.defineProperty(devices, "enumerateDevices", {
    value: async () => [{ kind: "audioinput", deviceId: "default", groupId: "mico", label: "Mico" }],
  });
  const peers = new Set();
  const mixer = audio.createGain();
  const NativePeer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends NativePeer {
    constructor(...args) {
      super(...args);
      peers.add(this);
      this.addEventListener("connectionstatechange", () => {
        if (this.connectionState === "closed") peers.delete(this);
      });
      this.addEventListener("track", ({ track }) => {
        if (track.kind !== "audio") return;
        const source = audio.createMediaStreamSource(new MediaStream([track]));
        source.connect(mixer);
        track.addEventListener("ended", () => source.disconnect(), { once: true });
      });
    }
  };
  // Keep the incoming mix separate from the outgoing destination. Bound the
  // queue and discard the speaker tail to avoid transcribing our own replies.
  const processor = audio.createScriptProcessor(2048, 1, 1);
  mixer.connect(processor);
  processor.connect(audio.destination);
  let chunks = [],
    queue = [],
    quiet = 0,
    speaking,
    listen = false,
    after = 0;
  function reset() {
    chunks = [];
    quiet = 0;
  }
  processor.onaudioprocess = (event) => {
    if (!listen || speaking || audio.currentTime < after) return;
    const samples = event.inputBuffer.getChannelData(0);
    const loud = samples.reduce((sum, x) => sum + x * x, 0) > samples.length * 0.000025;
    if (!loud && !chunks.length) return;
    chunks.push(samples.slice());
    quiet = loud ? 0 : quiet + 1;
    if (quiet < 5 && chunks.length < 94) return;
    if (chunks.length - quiet >= 2) {
      const pcm = new Float32Array(chunks.length * samples.length);
      chunks.forEach((part, i) => pcm.set(part, i * samples.length));
      queue.push(pcm);
      if (queue.length > 4) queue.shift();
    }
    reset();
  };
  function hush() {
    if (speaking) {
      speaking.stop();
      speaking = null;
      after = audio.currentTime + 0.45;
    }
  }
  function connected() {
    return [...peers].some(
      (peer) =>
        peer.connectionState === "connected" &&
        peer
          .getSenders()
          .some(({ track }) => track?.kind === "audio" && track.enabled && track.readyState === "live"),
    );
  }
  Object.defineProperty(window, "__micoAudio", {
    value: Object.freeze({
      connected,
      listen(enabled) {
        listen = enabled;
        reset();
        queue = [];
        hush();
      },
      hush,
      take() {
        return queue.shift();
      },
      async play(base64, rate) {
        if (!connected()) throw new Error("Enable microphone after admission");
        hush();
        reset();
        const pcm = new Float32Array(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer);
        const buffer = audio.createBuffer(1, pcm.length, rate);
        buffer.copyToChannel(pcm, 0);
        const source = (speaking = audio.createBufferSource());
        source.buffer = buffer;
        source.connect(mic);
        return new Promise((resolve) => {
          source.onended = () => {
            const done = speaking === source;
            if (done) {
              speaking = null;
              after = audio.currentTime + 0.45;
            }
            source.disconnect();
            resolve(done && connected());
          };
          source.start();
        });
      },
    }),
  });
}
if (process.isMainFrame && location.origin === "https://meet.google.com")
  contextBridge.executeInMainWorld({ func: installMeetingAudio });
