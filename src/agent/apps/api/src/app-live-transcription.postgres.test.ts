import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createNoServerWebSocketServer, FakeSandboxProvider } from "@mycellios/adapters";
import { runAsSystem } from "@mycellios/db";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { sessionCookieHeader } from "../../../packages/testkit/src/index.js";
import { createApp } from "./app.js";

// Never reach Google: the provider is replaced for key verification and for the session.
vi.mock("@mycellios/adapters", async (importOriginal) => {
  const original = await importOriginal<typeof import("@mycellios/adapters")>();
  return {
    ...original,
    createLiveTranscriptionProvider: () => ({
      describe: () => ({}),
      verify: async () => ({ ok: true }),
      open: (_input: unknown, handlers: { onReady: () => void }) => {
        queueMicrotask(() => handlers.onReady());
        return { sendAudio() {}, end() {}, close() {} };
      },
    }),
  };
});

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const ORIGIN = "http://127.0.0.1:5173";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

async function boot(liveTranscription: { provider: "gemini"; model: string } | undefined) {
  const dataDir = await mkdtemp(join(tmpdir(), "mycellios-live-transcription-"));
  const handles = await createApp({
    databaseUrl: databaseUrl!,
    dataDir,
    sandboxProvider: "fake",
    sandbox: new FakeSandboxProvider(),
    agentRuntime: "scripted",
    wakeupDriver: "memory",
    signupsEnabled: "true",
    signupAllowlist: "",
    webOrigin: ORIGIN,
    authUrl: ORIGIN,
    ...(liveTranscription ? { liveTranscription } : {}),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await handles.stop();
  };
  cleanups.push(async () => {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  });
  const email = `live-${randomUUID()}@example.test`;
  const signup = await handles.app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: "test-password-123", name: "Live tester" }),
  });
  expect(signup.status).toBeLessThan(400);
  const cookie = sessionCookieHeader(signup);
  const rpc = (procedure: string, json: unknown) =>
    handles.app.request(`/rpc/${procedure}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ json }),
    });
  return { handles, cookie, rpc, stop };
}

it.skipIf(!databaseUrl)("connects a Gemini key through the real app when live transcription is on", async () => {
  const { rpc, handles, cookie } = await boot({ provider: "gemini", model: "gemini-transcribe-live-1" });
  const connected = await rpc("voice/connect", { provider: "gemini", apiKey: "AIza-wired-key-12345" });
  expect(connected.status).toBe(200);
  expect((await connected.json()).json).toMatchObject({ provider: "gemini", hasKey: true, isDefault: false });

  const status = await handles.app.request("/api/voice/live-transcription/status", {
    headers: { cookie, origin: ORIGIN },
  });
  expect(status.status).toBe(200);
  expect(status.headers.get("cache-control")).toBe("private, no-store");
  expect(await status.json()).toEqual({ enabled: true, provider: "gemini", connected: true });
});

it.skipIf(!databaseUrl)("keeps connect refused while the operator flag is off", async () => {
  const { rpc } = await boot(undefined);
  const refused = await rpc("voice/connect", { provider: "gemini", apiKey: "AIza-wired-key-12345" });
  expect(refused.status).toBe(400);
});

it.skipIf(!databaseUrl)("closes open live transcription sockets with 1012 when the app stops", async () => {
  const { handles, cookie, stop } = await boot({ provider: "gemini", model: "gemini-transcribe-live-1" });
  await handles.app.request("/rpc/voice/connect", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: ORIGIN },
    body: JSON.stringify({ json: { provider: "gemini", apiKey: "AIza-wired-key-12345" } }),
  });
  const me = await handles.app.request("/rpc/me", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: ORIGIN },
    body: JSON.stringify({ json: {} }),
  });
  const profile = (await me.json()).json as { userId: string; spaceId: string };
  const user = { id: profile.userId };
  const space = { spaceId: profile.spaceId };
  const botId = randomUUID();
  await runAsSystem("live transcription wiring fixture", () =>
    handles.prisma.bot.create({
      data: {
        id: botId,
        spaceId: space.spaceId,
        userId: user.id,
        name: "Live",
        color: "green",
        thread: { create: { spaceId: space.spaceId, userId: user.id } },
      },
    }),
  );
  const server = serve({
    fetch: handles.app.fetch,
    port: 0,
    hostname: "127.0.0.1",
    websocket: { server: createNoServerWebSocketServer() },
  });
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}/api/voice/live-transcription?v=1&bot=${botId}`,
    { headers: { cookie, origin: ORIGIN } },
  );
  const ready = new Promise<void>((resolve) =>
    ws.on("message", (data) => {
      if (JSON.parse(String(data)).type === "ready") resolve();
    }),
  );
  await once(ws, "open");
  await ready;
  const closed = once(ws, "close") as Promise<[number]>;
  await stop();
  const [code] = await closed;
  expect(code).toBe(1012);
});
