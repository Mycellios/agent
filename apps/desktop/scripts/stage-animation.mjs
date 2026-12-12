import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageAssets, stageEngine } from "../../../../../scripts/animation-video/runtime.mjs";

// Ship just the renderer and its licensed static assets. No samples, build tools,
// profile data, Playwright, browser binaries or third-party executables.
export async function stageAnimation(dist) {
  const source = fileURLToPath(new URL("../../../../../scripts/animation-video/", import.meta.url));
  const target = path.join(dist, "animation");
  const stage = path.join(target, "stage");
  await rm(target, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  for (const file of ["render", "plan", "art", "looks", "voice", "runtime"]) {
    await copyFile(path.join(source, file + ".mjs"), path.join(target, file + ".mjs"));
  }
  await stageAssets(stage);
  if (!await stageEngine(stage)) throw new Error("Three.js is missing from the Desktop video renderer.");
}
