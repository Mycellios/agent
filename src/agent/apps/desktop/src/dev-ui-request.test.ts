import { describe, expect, it } from "vitest";
import { devUiPath } from "./dev-ui-request";

const origin = "https://www.mycellios.com";
const get = (path: string, init?: RequestInit) => devUiPath(new Request(origin + path, init));
const page = (path: string) => get(path, { headers: { accept: "text/html,*/*" } });

describe("Desktop Dev UI requests", () => {
  it.each([
    "/agent/src/main.tsx",
    "/agent/src/startup.css",
    "/agent/src/styles.css?direct",
    "/agent/src/components/memory/MemoryMap.tsx?t=1760000000000",
    "/agent/src/locales/es.po?import",
    "/agent/src/pages/cadencia/analysis.worker.ts?worker_file&type=module",
    "/agent/@vite/client",
    "/agent/@vite/env",
    "/agent/@react-refresh",
    "/agent/@id/__x00__vite/preload-helper.js",
    "/agent/@fs/home/dev/repo/src/agent/packages/ui-web/src/styles.css",
    "/agent/@fs/C:/repo/src/agent/scripts/mycellios-cli.mjs?raw",
    "/agent/node_modules/.vite/deps/react.js?v=1a2b3c4d",
    "/agent/public/mycellios/mark.png?import",
    "/agent/mycellios/loader.svg",
    "/agent/theme.js",
    "/agent/site.webmanifest",
    "/agent/app-launch/video-studio/style-2d.webp",
    "/agent/favicon.ico",
  ])("forwards the asset %s unchanged", (path) => {
    expect(get(path)).toBe(path);
    expect(get(path, { method: "HEAD" })).toBe(path);
  });

  it.each([
    "/agent",
    "/agent/",
    "/agent/app",
    "/agent/app/mico-1?task=secret",
    "/agent/app/g/group-1",
    "/agent/app/artifacts/a1",
    "/agent/app/run/site-1",
    "/agent/onboarding/name",
    "/agent/sign-in?next=/app",
    "/agent/reset-password?token=secret",
    "/agent/join?invite=secret",
    "/agent/integrations/setup",
    "/agent/demo/abcd1234/present",
  ])("serves the SPA entry without the query for %s", (path) => {
    expect(page(path)).toBe("/agent/");
  });

  it.each([
    "/agent/api/auth/get-session",
    "/agent/rpc/bots.list",
    "/agent/auth/callback?code=secret",
    "/agent/oauth/consent",
    "/agent/mcp/oauth/callback?code=secret",
    "/agent/sso/callback?code=secret",
    "/agent/integrations/callback?code=secret",
    "/agent/novnc/session/control/a",
    "/agent/mobile/v1/guest/config",
    "/agent/.well-known/assetlinks.json",
    "/agent/unknown/page",
    "/api/auth/get-session",
    "/dashboard",
    "/agentx/app",
    "/src/main.tsx",
    "/agent/src/../api/auth/get-session",
    "/agent/src/%2e%2e%2fapi/auth",
    "/agent/@fs/repo%5c..%5csecret",
    "/agent//api/x",
  ])("never forwards %s", (path) => {
    expect(get(path)).toBeNull();
    expect(page(path)).toBeNull();
  });

  it.each(["code=secret", "v=1&token=x", "raw=secret", "v=1&v=2", "type=other", "constructor", "import&"])(
    "rejects the asset query %s",
    (query) => {
      expect(get(`/agent/src/main.tsx?${query}`)).toBeNull();
    },
  );

  it("requires an HTML navigation for SPA routes", () => {
    expect(get("/agent/app/mico-1")).toBeNull();
    expect(get("/agent/app/mico-1", { headers: { accept: "application/json" } })).toBeNull();
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])("ignores %s", (method) => {
    expect(get("/agent/src/main.tsx", { method })).toBeNull();
    expect(get("/agent/app", { method, headers: { accept: "text/html" } })).toBeNull();
  });

  it.each([
    "http://www.mycellios.com/agent/src/main.tsx",
    "https://mycellios.com/agent/src/main.tsx",
    "https://www.mycellios.com.evil.test/agent/src/main.tsx",
    "https://www.mycellios.com:8443/agent/src/main.tsx",
    "ws://www.mycellios.com/agent/",
    "mycellios://www.mycellios.com/agent/",
  ])("ignores the foreign origin %s", (url) => {
    expect(devUiPath(new Request(url, { headers: { accept: "text/html" } }))).toBeNull();
  });
});
