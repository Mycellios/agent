// Run with Electron. All guest HTTPS requests are served by the local fixture.
const { app, BrowserWindow, session, ipcMain } = require("electron");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
setTimeout(() => app.exit(2), 30000);
app.commandLine.appendSwitch("disable-background-networking");
app
  .whenReady()
  .then(async () => {
    const src = join(__dirname, "../apps/desktop/src");
    const { code } = require("esbuild").transformSync(readFileSync(join(src, "meeting.ts"), "utf8"), {
      loader: "ts",
      format: "cjs",
      define: { "import.meta.dirname": JSON.stringify(src) },
    });
    const mod = { exports: {} };
    new Function("module", "require", code)(mod, require);
    const owner = new BrowserWindow({ show: false });
    const sender = owner.webContents;
    await owner.loadURL("data:text/html,owner");
    const event = { sender, senderFrame: sender.mainFrame };
    let handler, guest;
    const handle = ipcMain.handle;
    ipcMain.handle = (key, fn) => {
      assert.equal(key, "desktop.meeting");
      handler = fn;
    };
    const scope = { userId: "owner", spaceId: "space", botId: "bot", threadId: "meeting" };
    const url = "https://meet.google.com/abc-defg-hij";
    const request = (command, extra = {}) => handler(event, { ...scope, command, ...extra });
    app.on("session-created", (partition) => {
      partition.protocol.handle("https", ({ url: requestUrl }) =>
        requestUrl.endsWith("/frame")
          ? new Response(null, { status: 302, headers: { Location: url + "/child" } })
          : new Response('<input placeholder="Your name">', { headers: { "Content-Type": "text/html" } }),
      );
      partition.webRequest.onBeforeRequest((details, cb) =>
        cb({ cancel: ![url, url + "/frame", url + "/child"].includes(details.url) }),
      );
    });
    app.on("browser-window-created", (_, win) => {
      guest = win;
    });
    let transcribed = false,
      busy = 1,
      firstSegment,
      started,
      release,
      delaySpeech;
    let identity = "fixture";
    mod.exports.registerMeeting(
      {
        stop: async () => {},
        run: async () => {
          if (delaySpeech) started();
          await delaySpeech;
          return {
            samples: Float32Array.from({ length: 8000 }, (_, i) => 0.4 * Math.sin(i * 0.2)),
            sampleRate: 16000,
          };
        },
        transcribe: async (_, pcm) => {
          assert(pcm instanceof Float32Array && pcm.some((x) => x > 0.01));
          if (busy-- > 0) {
            firstSegment = pcm;
            throw new Error("Local voice is not ready or is busy");
          }
          if (!transcribed) {
            assert.deepEqual(pcm, firstSegment);
            started();
            await new Promise((r) => {
              release = r;
            });
          }
          transcribed = true;
          return { text: "Mico" };
        },
      },
      async (_, input) => ({ session: identity, scope: { ...scope, userId: input.userId } }),
    );
    ipcMain.handle = handle;
    const options = { url, guest: "Mico", language: "es", consent: true };
    await assert.rejects(request("open", { ...options, url: url + "?next=other" }));
    await assert.rejects(request("open", { ...options, consent: false }));
    await request("open", options);
    assert(guest.webContents.isAudioMuted(), "guest must be muted");
    assert(!guest.webContents.session.isPersistent());
    assert.notEqual(guest.webContents.session, session.defaultSession);
    await assert.rejects(request("start", { userId: "other" }));
    await assert.rejects(request("start"));
    const evaluate = (fn) => guest.webContents.executeJavaScript("(" + fn.toString() + ")()");
    assert(
      await evaluate(
        () =>
          !!window.__micoAudio &&
          !window.mycelliosDesktop &&
          !Object.getOwnPropertyNames(window).some((key) => key.endsWith("Desktop")) &&
          typeof require === "undefined",
      ),
    );
    await evaluate(
      () =>
        new Promise((resolve) => {
          const iframe = document.createElement("iframe");
          iframe.onload = () => resolve(iframe.contentWindow.location.pathname);
          iframe.src = "/abc-defg-hij/frame";
          document.body.append(iframe);
        }),
    ).then((path) => assert.equal(path, "/abc-defg-hij/child"));
    await evaluate(() => history.replaceState({}, "", "?authuser=0#same"));
    await evaluate(async () => {
      const local = new RTCPeerConnection(),
        peer = new RTCPeerConnection();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      local.addTrack(stream.getAudioTracks()[0], stream);
      const ctx = new AudioContext(),
        remote = ctx.createMediaStreamDestination();
      window.remote = remote;
      window.tone = ctx.createOscillator();
      tone.connect(remote);
      peer.addTrack(remote.stream.getAudioTracks()[0], remote.stream);
      for (const pc of [local, peer])
        pc.ontrack = (e) => {
          const a = document.createElement("audio");
          a.srcObject = new MediaStream([e.track]);
          a.autoplay = true;
          document.body.append(a);
        };
      local.onicecandidate = (e) => e.candidate && peer.addIceCandidate(e.candidate);
      peer.onicecandidate = (e) => e.candidate && local.addIceCandidate(e.candidate);
      await local.setLocalDescription(await local.createOffer());
      await peer.setRemoteDescription(local.localDescription);
      await peer.setLocalDescription(await peer.createAnswer());
      await local.setRemoteDescription(peer.localDescription);
    });
    await wait(1000);
    assert.match(await request("start"), /inteligencia artificial/);
    await wait(600);
    await evaluate(() => {
      tone.start();
      tone.stop(tone.context.currentTime + 0.8);
    });
    await wait(2200);
    await assert.rejects(request("poll"), /Meeting transcription retry/);
    const running = new Promise((r) => {
      started = r;
    });
    const poll = request("poll");
    await running;
    await request("hush");
    release();
    assert.equal(await poll, "Mico");
    delaySpeech = new Promise((r) => {
      release = r;
    });
    const synthesizing = new Promise((r) => {
      started = r;
    });
    const speech = request("speak", { text: "delayed" });
    await synthesizing;
    await request("hush");
    release();
    assert.equal(await speech, "");
    assert(transcribed);
    await request("pause");
    await assert.rejects(request("speak", { text: "paused" }));
    await request("resume");
    const sendTone = () =>
      evaluate(() => {
        const source = tone.context.createOscillator();
        source.connect(window.remote);
        window.source = source;
        source.start();
      });
    await sendTone();
    await wait(1800);
    await evaluate(() => window.source.stop());
    await wait(1300);
    busy = 3;
    await assert.rejects(request("poll"), /Meeting transcription retry/);
    await assert.rejects(request("poll"), /Meeting transcription retry/);
    await assert.rejects(request("poll"), /Meeting transcription skipped/);
    assert.equal(await request("poll"), "");
    await sendTone();
    await wait(1800);
    assert.equal(await request("finish"), "Mico");
    await request("leave");
    assert(guest.isDestroyed());
    await request("open", options);
    await evaluate(() => history.replaceState({}, "", "/xyz-abcd-xyz")).catch(() => {});
    await wait(100);
    assert(guest.isDestroyed());
    await request("open", options);
    sender.session.cookies.emit("changed", {}, { name: "better-auth.session_token" }, "overwrite", true);
    await wait(100);
    assert(!guest.isDestroyed());
    identity = "changed";
    sender.session.cookies.emit("changed", {}, { name: "better-auth.session_token" }, "explicit", false);
    await wait(100);
    assert(guest.isDestroyed());
    await request("open", options);
    identity = "other";
    await assert.rejects(request("poll"), /Invalid session/);
    assert(guest.isDestroyed());
    console.log("Electron guest isolation, admission, disclosure, PCM, pause and cleanup OK");
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
