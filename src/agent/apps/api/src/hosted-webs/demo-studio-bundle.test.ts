import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { admitStaticBundle, STATIC_WEB_CSP, staticFileType } from "./bundle.js";

/**
 * Demo Studio is a hosted bundle kept outside this repository (hifa-apps/demo-studio, published
 * through the owner's publication API). When that folder is next to the checkout (or named by
 * HIFA_DEMO_STUDIO_DIR) it must still pass the same admission every owner upload does.
 */
const here = dirname(fileURLToPath(import.meta.url));
const folder = process.env.HIFA_DEMO_STUDIO_DIR ?? resolve(here, "../../../../../../../hifa-apps/demo-studio");
const PUBLISHED = new Set(["index.html", "app.js", "style.css"]);

describe.skipIf(!existsSync(join(folder, "index.html")))("Demo Studio bundle (external folder)", () => {
  const files = () =>
    readdirSync(folder)
      .filter((name) => PUBLISHED.has(name))
      .map((path) => ({ path, base64: readFileSync(join(folder, path)).toString("base64") }));

  it("passes hosted-web admission with exactly the capabilities it needs", () => {
    const admitted = admitStaticBundle({ capabilities: ["video", "downloads", "storage"], files: files() });
    expect(admitted.bundle.capabilities).toEqual(["downloads", "storage", "video"]);
    expect(admitted.bundle.files.map((file) => file.path)).toEqual(["app.js", "index.html", "style.css"]);
    expect(admitted.bytes).toBeLessThan(4 * 1024 * 1024);
    for (const file of admitted.bundle.files) expect(staticFileType(file.path)).toBeTruthy();
  });

  it("loads only its own files and the host runtime, and makes no network request of its own", () => {
    const html = readFileSync(join(folder, "index.html"), "utf8");
    const sources = [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    expect(sources.sort()).toEqual(["_mycellios/runtime.js", "app.js", "style.css"]);
    expect(html).not.toMatch(/\s(?:src|href)="(?:https?:)?\/\//);
    const script = readFileSync(join(folder, "app.js"), "utf8");
    expect(script).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|sendBeacon)\b/);
    expect(script).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b|new Function/);
    expect(script).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB)\b/);
    // Everything the CSP does not allow: inline handlers are fine under the sandbox CSP but unused here.
    expect(STATIC_WEB_CSP).toContain("media-src 'self' blob: data:");
  });

  it("asks only for the video, storage and downloads capabilities", () => {
    const script = readFileSync(join(folder, "app.js"), "utf8");
    const used = [...script.matchAll(/mycellios\.use\("([a-z]+)"\)/g)].map((match) => match[1]).sort();
    expect(used).toEqual(["downloads", "storage", "video"]);
  });
});
