import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { startHostComputerServer } from "@mycellios/adapters/host-computer-server";
import type { LocalVoice } from "./local-voice.js";
import { animationEncoderSupported, prepareAnimationEncoder } from "./animation-encoder.js";

type Renderer = NonNullable<Parameters<typeof startHostComputerServer>[0]["renderAnimation"]>;
type StageAsset = (directory: string, url: string) => Promise<{ body: Uint8Array; contentType: string } | null>;

async function openStage(directory: string, asset: StageAsset, config: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  const origin = "https://animation.invalid";
  const isolated = session.fromPartition("animation-" + randomUUID(), { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  isolated.setPermissionCheckHandler(() => false);
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, disableDialogs: true, backgroundThrottling: false, spellcheck: false,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  const destroy = () => { if (!window.isDestroyed()) window.destroy(); };
  const close = async () => {
    signal.removeEventListener("abort", destroy);
    destroy();
    isolated.protocol.unhandle("https");
    await isolated.clearStorageData();
  };
  signal.addEventListener("abort", destroy, { once: true });
  try {
    // No network, user paths or preload bridge. Deliver even the scene data as JSON
    // on this private origin, never as source text in executeJavaScript.
    isolated.protocol.handle("https", async (request) => {
      if (request.method !== "GET") return new Response(null, { status: 403 });
      if (request.url === origin + "/scenes.json") return Response.json(config);
      const file = await asset(directory, request.url).catch(() => null);
      if (!file) return new Response(null, { status: 404 });
      return new Response(Uint8Array.from(file.body), { headers: {
        "Content-Type": file.contentType,
        "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Cache-Control": "no-store",
      } });
    });
    await window.loadURL(origin + "/stage.html");
    await contents.executeJavaScript("window.ready.then(() => fetch('/scenes.json')).then(r => r.json()).then(cfg => window.setup(cfg))");
    return {
      frame: async (seconds: number): Promise<string> => {
        signal.throwIfAborted();
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > 91) throw new Error("Invalid frame time.");
        return contents.executeJavaScript("window.frame(" + seconds + ")");
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** One machine, one encoder at a time. The chat receives the finished bytes only. */
export function desktopAnimationRenderer(dist: string, userData: string, voice: LocalVoice): Renderer | undefined {
  if (!animationEncoderSupported || process.env.MYCELLIOS_APP_LAUNCH_CARDS === "false") return undefined;
  const root = join(dist, "animation");
  const load = (name: string) => import(pathToFileURL(join(root, name + ".mjs")).href);
  let busy = false;
  return async ({ plan, maxBytes }, cancelled) => {
    if (busy) return { failure: "busy" };
    busy = true;
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(29 * 60_000)]);
    let work: string | undefined;
    try {
      signal.throwIfAborted();
      const [validation, engine, runtime] = await Promise.all([load("plan"), load("render"), load("runtime")]);
      if (!validation.validatePlan(plan).ok) return { failure: "invalid_plan" };
      const encoderPath = await prepareAnimationEncoder(userData, signal);
      work = await mkdtemp(join(tmpdir(), "mycellios-animation-"));
      const outFile = join(work, "animation.mp4");
      const { bytes, seconds, sha256 } = await engine.renderAnimation(plan, {
        outFile, workDir: work, maxBytes, signal, encoderPath, localVoice: voice,
        openStage: (config: unknown) => openStage(join(root, "stage"), runtime.stageAsset, config, signal),
      });
      signal.throwIfAborted();
      if (bytes > maxBytes) return { failure: "too_large" };
      return { bytes, seconds, sha256, content: await readFile(outFile, { encoding: "base64", signal }) };
    } catch (error) {
      if (signal.aborted) throw new Error("Local video creation was cancelled.");
      // Never relay native paths, stack traces or the contents of a drawing to the model.
      if (error instanceof Error && "code" in error &&
          (error.code === "too_long" || error.code === "invalid_plan" || error.code === "too_large"))
        return { failure: error.code };
      return { failure: "unavailable" };
    } finally {
      if (work) await rm(work, { force: true, recursive: true, maxRetries: 3 }).catch(() => {});
      busy = false;
    }
  };
}
