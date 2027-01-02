/**
 * Runs the real dictation (window, microphone capture, local model, shortcut and paste) in
 * Electron on an isolated X display, with a recorded phrase as the microphone:
 *   node apps/desktop/scripts/verify-system-dictation.mjs <voice-models directory> [screenshot directory]
 * The directory holds the pinned Parakeet files under `asr/`. Linux with Xvfb only: Windows and
 * macOS key access still needs a real PC.
 */
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { workspaceAliases } from "./workspace-aliases.mjs";

const desktop = path.resolve(import.meta.dirname, "..");
const agent = path.resolve(desktop, "../..");
const [models, shots] = process.argv.slice(2).map((value) => path.resolve(value));
if (!models || process.platform !== "linux")
  throw new Error(
    "Usage on Linux: verify-system-dictation.mjs <voice-models directory> [screenshot directory]",
  );
const work = await mkdtemp(path.join(tmpdir(), "system-dictation-"));
let xvfb;
const run = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
try {
  const dist = path.join(work, "dist");
  await mkdir(dist);
  if (shots) await mkdir(shots, { recursive: true });
  await symlink(path.join(agent, "node_modules"), path.join(work, "node_modules"));
  await build({
    entryPoints: [path.join(desktop, "scripts/system-dictation-probe.ts")],
    outfile: path.join(dist, "main.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: await workspaceAliases(agent),
    nodePaths: [path.join(agent, "node_modules")],
    external: ["electron", "koffi"],
    banner: {
      js: 'import { createRequire as __r } from "node:module"; const require = __r(import.meta.url);',
    },
  });
  for (const file of [
    "system-dictation.html",
    "system-dictation.css",
    "system-dictation-page.js",
    "system-dictation-preload.cjs",
    "voice-overlay.css",
  ])
    await copyFile(path.join(desktop, "src", file), path.join(dist, file));
  await copyFile(
    path.join(agent, "packages/ui-tokens/src/tokens.css"),
    path.join(dist, "tokens.css"),
  );
  await copyFile(
    path.join(agent, "node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"),
    path.join(dist, "geist-latin-wght-normal.woff2"),
  );
  await writeFile(
    path.join(work, "package.json"),
    JSON.stringify({ name: "system-dictation-probe", type: "module", main: "dist/main.js" }),
  );
  const electron = createRequire(import.meta.url)("electron");
  const sample = path.join(desktop, "assets/cohere-qualification.wav");
  const env = {
    ...process.env,
    XDG_SESSION_TYPE: "x11",
    DICTATION_MODELS: models,
    DICTATION_NODE: process.execPath,
    DICTATION_SHOTS: shots ?? "",
  };
  delete env.WAYLAND_DISPLAY;
  xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1280x800x24", "-nolisten", "tcp"], {
    stdio: ["ignore", "ignore", "ignore", "pipe"],
  });
  env.DISPLAY = `:${await new Promise((resolve, reject) => {
    xvfb.once("error", reject);
    xvfb.once("exit", () => reject(new Error("Xvfb did not start")));
    xvfb.stdio[3].once("data", (bytes) => resolve(String(bytes).trim()));
  })}`;
  const code = await run(
    electron,
    [
      work,
      "--no-sandbox",
      "--lang=es",
      "--use-fake-ui-for-media-stream=0",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${sample}`,
      `--user-data-dir=${path.join(work, "profile")}`,
    ],
    { env },
  );
  if (code !== 0) throw new Error(`System dictation failed (${code})`);
} finally {
  xvfb?.kill();
  await rm(work, { recursive: true, force: true });
}
