import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { build, loadConfigFromFile } from "vite";
import type { SimulatedPcChat } from "./simulated-pc-chat.js";
import { createExercise, InvalidDemoAction } from "./simulated-pc-session.js";

// Build only the isolated entry. The usual Vite dev server, relay and API proxies stay off.
export async function buildExample(root: string, output: string) {
  const web = resolve(root, "apps/web");
  const previous = process.cwd();
  try {
    process.chdir(web);
    const loaded = await loadConfigFromFile(
      { command: "build", mode: "test" },
      join(web, "vite.config.ts"),
      web,
    );
    assert.ok(loaded);
    // The exercise has no PWA install, manifest or service worker.
    const plugins = loaded.config.plugins
      ?.flatMap((plugin) => (Array.isArray(plugin) ? plugin : [plugin]))
      .filter((plugin) => !(plugin && "name" in plugin && plugin.name.startsWith("rakazo-pwa-")));
    await build({
      ...loaded.config,
      plugins,
      configFile: false,
      root: web,
      publicDir: false,
      envFile: false,
      mode: "test",
      logLevel: "error",
      build: {
        outDir: output,
        sourcemap: false,
        minify: false,
        copyPublicDir: false,
        rolldownOptions: { input: join(web, "e2e/simulated-pc/index.html") },
      },
    });
  } finally {
    process.chdir(previous);
  }
}

const media: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
};
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// Bind a single disposable exercise, not the application's HTTP server. No
// forwarded paths, authentication cookies, relay, device selection or settings.
export async function serveExample(
  session: SimulatedPcChat,
  port: number,
  output: string,
  use: (origin: string, exercise: ReturnType<typeof createExercise>) => Promise<void>,
) {
  const origin = `http://127.0.0.1:${port}`;
  const page = await readFile(join(output, "e2e/simulated-pc/index.html"));
  const browserCookie = `pc_demo_${port}=${randomUUID()}`;
  const exercise = createExercise(session);
  const common = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": policy,
    "referrer-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), display-capture=()",
  };
  const serveRequest = async (request: Request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    const deny = (status = 403) => new Response(null, { status, headers: common });
    const site = request.headers.get("sec-fetch-site");
    if (
      url.origin !== origin ||
      request.headers.get("host") !== url.host ||
      (site && site !== "none" && site !== "same-origin")
    )
      return deny();
    if (request.method === "GET" && (path === "/" || path === "/pc")) {
      return new Response(page, {
        headers: {
          ...common,
          "content-type": "text/html; charset=utf-8",
          "set-cookie": `${browserCookie}; SameSite=Strict; HttpOnly; Path=/`,
        },
      });
    }
    if (!request.headers.get("cookie")?.split(/;\s*/).includes(browserCookie)) return deny();
    if (request.method === "GET" && /^\/assets\/[\w.-]+$/.test(path)) {
      const type = media[path.split(".").at(-1) ?? ""];
      if (!type) return deny(404);
      const bytes = await readFile(join(output, path)).catch(() => undefined);
      return bytes
        ? new Response(bytes, { headers: { ...common, "content-type": type } })
        : deny(404);
    }
    const referrer = request.headers.get("referer");
    const device = referrer === `${origin}/pc`;
    if (!device && referrer !== `${origin}/`) return deny();
    if (request.method === "GET" && path === "/__pc/state") {
      if (url.search !== (device ? "?device=1" : "")) return deny();
      return Response.json(await exercise.state(device), { headers: common });
    }
    if (
      request.method !== "POST" ||
      url.search ||
      request.headers.get("origin") !== origin ||
      !request.headers.get("content-type")?.startsWith("application/json")
    )
      return deny();
    const size = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 1 || size > 8192) return deny(413);
    const raw = await request.json().catch(() => null);
    const control = path === "/__pc/control";
    const input = control ? raw : raw?.json;
    if (!input || typeof input !== "object" || Array.isArray(input)) return deny(400);
    const value = await exercise.update(path, input, device);
    return Response.json(control ? value : { json: value }, { headers: common });
  };

  let failed: unknown;
  const server = serve({
    hostname: "127.0.0.1",
    port,
    fetch: async (request) => {
      try {
        return await serveRequest(request);
      } catch (error) {
        const conflict = error instanceof InvalidDemoAction;
        if (!conflict) failed ??= error;
        return Response.json(
          { message: conflict ? "Revisa el turno activo." : "La prueba se ha interrumpido." },
          { status: conflict ? 409 : 500, headers: common },
        );
      }
    },
  });
  try {
    await once(server, "listening");
    await use(origin, exercise);
    if (failed) throw failed;
  } finally {
    const closing = new Promise<void>((resolve) => server.close(() => resolve()));
    if ("closeAllConnections" in server) server.closeAllConnections();
    await closing;
    await exercise.close();
  }
}
