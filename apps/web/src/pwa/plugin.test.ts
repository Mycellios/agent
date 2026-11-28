import { webDarkTokens } from "@mycellios/ui-tokens";
import { Script } from "node:vm";
import type { Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { ATTACHMENT_ALLOWED_MIME_TYPES } from "@mycellios/contracts";
import { buildClassicServiceWorker, injectShell, SHARE_TARGET_ACCEPT, shellFiles, webManifest } from "./plugin.js";

function chunk(fileName: string, imports: string[], css: string[] = [], isEntry = false) {
  return {
    type: "chunk",
    fileName,
    imports,
    isEntry,
    viteMetadata: { importedCss: new Set(css), importedAssets: new Set() },
  };
}

describe("PWA build", () => {
  it("bundles shared notification helpers into a standalone classic worker", async () => {
    const worker = await buildClassicServiceWorker();
    expect(worker.inputs.some(input => input.endsWith("notification-target.ts"))).toBe(true);
    const listeners: string[] = [];
    const code = injectShell(worker.code, ["/agent/", "/agent/assets/app.js"], "20261112110000");
    new Script(code).runInNewContext({
      self: {
        location: { origin: "https://app.example" },
        registration: { scope: "https://app.example/agent/" },
        addEventListener: (name: string) => listeners.push(name),
      },
      URL,
      console,
    });
    for (const name of ["install", "activate", "fetch", "message", "push", "notificationclick"])
      expect(listeners).toContain(name);
    expect(code).not.toContain("__RAKAZO_SW_");
  });
  it("precaches the shell's static graph, styles and fonts, not lazy chunks", () => {
    const bundle = {
      "assets/index.js": chunk("assets/index.js", ["assets/react.js"], ["assets/index.css"], true),
      "assets/react.js": chunk("assets/react.js", []),
      "assets/lazy.js": chunk("assets/lazy.js", ["assets/react.js"]),
      "sw.js": chunk("sw.js", [], [], true),
      "assets/index.css": { type: "asset", fileName: "assets/index.css" },
      "assets/geist.woff2": { type: "asset", fileName: "assets/geist.woff2" },
      "index.html": { type: "asset", fileName: "index.html" },
    } as unknown as Rolldown.OutputBundle;

    expect(shellFiles(bundle)).toEqual([
      "/",
      "/assets/geist.woff2",
      "/assets/index.css",
      "/assets/index.js",
      "/assets/react.js",
    ]);
  });

  it("names the cache after the build id the client-update handshake uses", () => {
    const code = "install(self,__RAKAZO_SW_PRECACHE__,__RAKAZO_SW_CACHE__)";
    expect(injectShell(code, ["/", "/assets/a.js"], "20261023113220")).toBe(
      'install(self,["/","/assets/a.js"],"rakazo-shell-20261023113220")',
    );
    expect(() => injectShell(code, [], "")).toThrow();
    expect(() => injectShell("install(self)", [], "20261023113220")).toThrow();
  });

  it("takes the manifest colors from the shared tokens", () => {
    const manifest = webManifest();
    expect(manifest).toMatchObject({
      id: "/",
      scope: "/",
      start_url: "/app",
      display: "standalone",
      background_color: webDarkTokens.background,
      theme_color: webDarkTokens.background,
    });
    expect(manifest.icons.filter((icon) => icon.purpose === "maskable")).toHaveLength(1);
    expect(manifest.name).toBe("Mycellios Agent");
    expect(manifest.icons[0]?.src).toBe("/mycellios/app-icon-v2-192.png?brand=3");
    expect(
      manifest.icons.filter((icon) => icon.purpose === "any").map((icon) => icon.sizes),
    ).toEqual(["192x192", "512x512"]);
    expect(manifest.icons.find((icon) => icon.purpose === "maskable")?.src).toBe(
      "/mycellios/app-icon-v2-maskable.png?brand=3",
    );
  });
});

it("limits an embedded product manifest to its deployment namespace", () => {
  const manifest = webManifest("/agent/");
  expect(manifest.scope).toBe("/agent/");
  expect(manifest.id).toBe("/agent/");
  expect(manifest.start_url).toBe("/agent/app");
  expect(manifest.shortcuts[0]?.url).toBe("/agent/app?dictate=1");
  expect(manifest.share_target.action).toBe("/agent/share-target");
  expect(manifest.icons[0]?.src).toBe("/agent/mycellios/app-icon-v2-192.png?brand=3");
});

it("declares a POST multipart share target the service worker answers inside the base", () => {
  const manifest = webManifest();
  expect(manifest.share_target).toEqual({
    action: "/share-target",
    method: "POST",
    enctype: "multipart/form-data",
    params: {
      title: "title",
      text: "text",
      url: "url",
      files: [{ name: "files", accept: [...SHARE_TARGET_ACCEPT] }],
    },
  });
  expect(manifest.id).toBe("/");
  expect(manifest.scope).toBe("/");
  expect(SHARE_TARGET_ACCEPT.filter((type) => type.includes("/"))).toEqual([...ATTACHMENT_ALLOWED_MIME_TYPES]);
});
