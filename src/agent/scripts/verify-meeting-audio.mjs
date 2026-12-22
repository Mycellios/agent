import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
const source = await readFile(new URL("../apps/desktop/src/meet-preload.cjs", import.meta.url), "utf8");
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Local RTC fixture</title>" }),
  );
  await page.goto("https://meet.google.com/abc-defg-hij");
  await page.addScriptTag({
    content:
      "window.RemotePeer=RTCPeerConnection; const process={isMainFrame:true}, require=()=>({contextBridge:{executeInMainWorld:({func})=>func()}});" +
      source,
  });
  const result = await page.evaluate(async () => {
    const local = new RTCPeerConnection(),
      peer = new window.RemotePeer();
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    local.addTrack(mic.getAudioTracks()[0], mic);
    const ctx = new AudioContext();
    const remote = ctx.createMediaStreamDestination(),
      tone = ctx.createOscillator();
    tone.connect(remote);
    peer.addTrack(remote.stream.getAudioTracks()[0], remote.stream);
    const analyser = ctx.createAnalyser();
    peer.ontrack = (e) =>
      ctx
        .createMediaStreamSource(new MediaStream([e.track]))
        .connect(analyser)
        .connect(ctx.destination);
    for (const pc of [local, peer])
      pc.addEventListener("track", (e) => {
        const a = document.createElement("audio");
        a.srcObject = new MediaStream([e.track]);
        a.autoplay = true;
        document.body.append(a);
      });
    local.onicecandidate = (e) => e.candidate && peer.addIceCandidate(e.candidate);
    peer.onicecandidate = (e) => e.candidate && local.addIceCandidate(e.candidate);
    await local.setLocalDescription(await local.createOffer());
    await peer.setRemoteDescription(local.localDescription);
    await peer.setLocalDescription(await peer.createAnswer());
    await local.setRemoteDescription(peer.localDescription);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const api = window.__micoAudio;
    for (let i = 0; i < 100 && !api.connected(); i++) await wait(50);
    api.listen(true);
    const data = Float32Array.from({ length: 16000 }, (_, i) => 0.4 * Math.sin(i * 0.2));
    const play = () => api.play(btoa(String.fromCharCode(...new Uint8Array(data.buffer))), 16000);
    const sent = play();
    await wait(600);
    const waveform = new Float32Array(2048);
    analyser.getFloatTimeDomainData(waveform);
    const played = await sent;
    await wait(700);
    const echo = !!api.take();
    const simultaneous = play();
    tone.start();
    await wait(800);
    tone.stop();
    await wait(1200);
    const received = api.take();
    if (!(await simultaneous)) throw new Error("Speech interrupted by incoming audio");
    const interrupted = play();
    api.hush();
    return {
      played,
      echo,
      peak: Math.max(...waveform),
      received: received?.length,
      interrupted: await interrupted,
      video: mic.getVideoTracks().length,
    };
  });
  console.log(result);
  assert(
    result.played &&
      result.peak > 0.05 &&
      result.received > 5000 &&
      !result.echo &&
      !result.interrupted &&
      !result.video,
  );
} finally {
  await browser.close();
}
