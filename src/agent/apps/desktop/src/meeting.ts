import { BrowserWindow, ipcMain, session } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { DesktopConversationScope, MycelliosDesktop } from "@mycellios/contracts";
import type { LocalVoice } from "./local-voice.js";

type Request = Parameters<NonNullable<MycelliosDesktop["meeting"]>>[0];
type MeetingResult = ReturnType<NonNullable<MycelliosDesktop["meeting"]>>;
type Binding = { scope: DesktopConversationScope; session: string };
type Bind = (event: Electron.IpcMainInvokeEvent, input: unknown) => Promise<Binding | null>;

export function registerMeeting(voice: LocalVoice, bind: Bind) {
  let active: ReturnType<typeof open> | undefined;
  function open(event: Electron.IpcMainInvokeEvent, input: Request, binding: Binding) {
    const { url, guest, language } = input;
    if (
      typeof url !== "string" ||
      !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url) ||
      typeof guest !== "string" ||
      !guest.trim() ||
      guest.length > 60 ||
      input.consent !== true ||
      (language !== "es" && language !== "en")
    )
      throw new Error("Invalid meeting");
    const partition = session.fromPartition("meet-" + randomUUID(), { cache: false });
    partition.setPermissionCheckHandler(() => false);
    partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    partition.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    partition.on("will-download", (e) => e.preventDefault());
    const win = new BrowserWindow({
      width: 1050,
      height: 760,
      webPreferences: {
        session: partition,
        preload: path.join(import.meta.dirname, "meet-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    const owner = event.sender,
      wc = win.webContents,
      voiceId = win.id;
    wc.setAudioMuted(true);
    const sameRoom = (next: string) => {
      const room = URL.parse(next);
      return room && room.origin + room.pathname === url;
    };
    const cookies = owner.session.cookies;
    const state = { binding, owner, close, command };
    let retry: { pcm: Float32Array; attempts: number } | undefined;
    let polling: Promise<string> | undefined;
    let capture = 0,
      epoch = 0,
      started = false,
      listening = false,
      draining = false,
      closed = false,
      last = Date.now();
    function close() {
      if (closed) return;
      closed = true;
      retry = undefined;
      epoch++;
      if (active === state) active = undefined;
      clearInterval(timer);
      owner.off("destroyed", close);
      owner.off("did-start-navigation", onNavigate);
      cookies.off("changed", cookieChanged);
      void voice.stop(voiceId);
      if (!win.isDestroyed()) win.destroy();
      void partition.clearStorageData().catch(() => {});
    }
    function cookieChanged(_e: Electron.Event, cookie: Electron.Cookie) {
      if (!/^(?:__Secure-)?better-auth\.session_token$/.test(cookie.name)) return;
      // An overwrite emits removal and insertion. Check the effective binding.
      void bind(event, input).then((current) => {
        if (current?.session !== binding.session) close();
      }, close);
    }
    function onNavigate(details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) {
      if (details.isMainFrame && !details.isSameDocument) close();
    }
    const timer = setInterval(() => {
      if (!draining && Date.now() - last > 45000) close();
    }, 5000);
    cookies.on("changed", cookieChanged);
    owner.once("destroyed", close);
    owner.on("did-start-navigation", onNavigate);
    win.once("closed", close);
    wc.once("render-process-gone", close);
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => {
      e.preventDefault();
      close();
    });
    wc.on("will-redirect", (e) => {
      if (!e.isMainFrame) return;
      e.preventDefault();
      close();
    });
    wc.on("did-navigate-in-page", (_e, next, main) => {
      if (main && !sameRoom(next)) close();
    });
    function audio(method: string) {
      if (closed || !sameRoom(wc.getURL())) throw new Error("Meeting closed");
      return wc.executeJavaScript("window.__micoAudio." + method);
    }
    const ready = win
      .loadURL(url)
      .then(async () => {
        if (closed || !sameRoom(wc.getURL()) || !(await wc.executeJavaScript("Boolean(window.__micoAudio)")))
          throw new Error("Unexpected meeting");
        // Suggest the display name only. Admission always requires the owner's click.
        await wc.executeJavaScript(`(() => {
        const fill = () => {
          const field = [...document.querySelectorAll('input')].find(el =>
            /your name|tu nombre/i.test(el.placeholder || el.getAttribute('aria-label') || ''));
          if (!field) return false;
          if (!field.value) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(guest)});
            field.dispatchEvent(new Event('input',{bubbles:true}));
          }
          return true;
        };
        const timer = setInterval(()=>{ if(fill()) clearInterval(timer); },400);
        setTimeout(()=>clearInterval(timer),30000);
      })()`);
        return true;
      })
      .catch(() => {
        close();
        return false;
      });

    async function poll(turn: number): Promise<string> {
      const segment = retry ?? { pcm: await audio("take()"), attempts: 0 };
      if (!segment.pcm || closed || capture !== turn) return "";
      retry = undefined;
      try {
        const result = await voice.transcribe(voiceId, segment.pcm);
        return closed || capture !== turn ? "" : (result.text?.trim().slice(0, 2000) ?? "");
      } catch {
        if (closed || capture !== turn) return "";
        if (++segment.attempts < 3) {
          retry = segment;
          throw new Error("Meeting transcription retry");
        }
        throw new Error("Meeting transcription skipped");
      }
    }

    async function command(request: Request): MeetingResult {
      last = Date.now();
      if (request.command === "leave") {
        close();
        return "";
      }
      if (!(await ready) || closed) throw new Error("Meeting closed");
      const turn = epoch;
      switch (request.command) {
        case "open":
          return "";
        case "pause":
        case "hush":
          epoch++;
          if (request.command === "pause") {
            capture++;
            retry = undefined;
            listening = false;
          }
          await Promise.all([
            audio(listening ? "hush()" : "listen(false)"),
            voice.stop(voiceId, listening ? ["tts"] : undefined),
          ]);
          return "";
        case "resume":
          if (!started) throw new Error("Disclosure required");
          await audio("listen(true)");
          listening = true;
          return "";
        case "poll": {
          if (!listening || polling) return "";
          polling = poll(capture).finally(() => {
            polling = undefined;
          });
          return polling;
        }
        case "finish": {
          if (!started || win.isDestroyed()) throw new Error("Invalid phase");
          listening = false;
          epoch++;
          const tail: Float32Array[] = await audio("finish()");
          if (closed) throw new Error("Meeting closed");
          // Leave the room before waiting for local recognition.
          win.off("closed", close);
          win.destroy();
          void voice.stop(voiceId, ["tts"]);
          // The renderer stops polling in notes. Native recognition still has its own timeout.
          draining = true;
          try {
            await polling?.catch(() => {});
            const segments = tail.slice(0, 5).map((pcm) => ({ pcm, attempts: 0 }));
            if (retry) segments.unshift(retry);
            retry = undefined;
            const lines: string[] = [];
            let skipped = false;
            for (const segment of segments) {
              while (segment.attempts < 3) {
                if (segment.attempts) await new Promise((resolve) => setTimeout(resolve, 250));
                if (closed) throw new Error("Meeting closed");
                try {
                  const result = await voice.transcribe(voiceId, segment.pcm);
                  if (result.text?.trim()) lines.push(result.text.trim().slice(0, 2000));
                  break;
                } catch {
                  if (closed) throw new Error("Meeting closed");
                  if (++segment.attempts === 3) skipped = true;
                }
              }
            }
            if (closed) throw new Error("Meeting closed");
            const text = lines.join("\n");
            return skipped ? { text, skipped: true } : text;
          } finally {
            last = Date.now();
            draining = false;
          }
        }
        case "start":
        case "speak": {
          const first = request.command === "start";
          if (first ? started : !listening) throw new Error("Invalid phase");
          if (!(await audio("connected()"))) throw new Error("Enable microphone after admission");
          const text = first
            ? language === "es"
              ? "Hola, soy un asistente de inteligencia artificial. Voy a transcribir esta reunión y enviar texto al modelo para responder y resumir."
              : "Hello, I am an AI assistant. I will transcribe this meeting and send text to the model for answers and a summary."
            : request.text;
          if (typeof text !== "string" || text.length > 700 || turn !== epoch || closed)
            throw new Error("Invalid speech");
          const result = await voice.run(voiceId, { text, language, speed: 1 });
          if (!("samples" in result)) throw new Error("Missing speech");
          const { samples, sampleRate } = result;
          if (!samples || !sampleRate || closed || turn !== epoch) return "";
          const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64");
          if (!(await audio(`play("${data}",${sampleRate})`)) || closed || turn !== epoch) return "";
          if (first) {
            await audio("listen(true)");
            started = listening = true;
          }
          return text;
        }
        default:
          throw new Error("Invalid command");
      }
    }
    return state;
  }
  ipcMain.handle("desktop.meeting", async (event, input: Request) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Main frame required");
    // An unmount may already have changed the selected Space or cleared the sign-in.
    // Stop the old capture immediately without granting access to its data.
    if (
      input.command === "leave" &&
      active?.owner === event.sender &&
      active.binding.scope.threadId === input.threadId
    ) {
      active.close();
      return "";
    }
    const bound = await bind(event, input);
    if (!bound) {
      if (active?.owner === event.sender && active.binding.scope.threadId === input.threadId) active.close();
      throw new Error("Invalid session");
    }
    if (active?.owner === event.sender && active.binding.session !== bound.session) {
      active.close();
      throw new Error("Invalid session");
    }
    if (input.command === "open" && !active) active = open(event, input, bound);
    if (
      !active ||
      active.owner !== event.sender ||
      active.binding.session !== bound.session ||
      JSON.stringify(active.binding.scope) !== JSON.stringify(bound.scope)
    )
      throw new Error("Invalid meeting scope");
    return active.command(input);
  });
}
