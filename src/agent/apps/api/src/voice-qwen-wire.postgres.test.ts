import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createNoServerWebSocketServer } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import {
  createDb,
  createRepos,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { realtimeCallsFromEnv } from "./env.js";
import { mountQwenCalls } from "./voice-qwen.js";

const openProvider = vi.hoisted(() => vi.fn());
vi.mock("@mycellios/adapters", async (original) => ({
  ...(await original<typeof import("@mycellios/adapters")>()),
  openDive: openProvider,
}));

// Exercise the production upgrade adapter, audience checks, reservation,
// reconnect and committed history together. No provider or wallet traffic.
it.skipIf(process.env.VERIFY_DATABASE !== "1" || !process.env.DATABASE_URL)(
  "resumes a live socket on the same hold and saves a single private conversation",
  async () => {
    const db = createDb(process.env.DATABASE_URL!);
    const { prisma } = db;
    const upstream = Object.assign(new EventEmitter(), {
      bufferedAmount: 0,
      send: vi.fn(),
      terminate: vi.fn(),
    });
    const emit = (type: string, data: object = {}) =>
      upstream.emit("message", JSON.stringify({ type, ...data }));
    openProvider.mockReturnValue(upstream);
    const bills: { id: string; usd?: string }[] = [];
    const clients: WebSocket[] = [];
    const hub = createNoServerWebSocketServer();
    const app = new Hono();
    let api: ReturnType<typeof mountQwenCalls> | undefined;
    let server: ReturnType<typeof serve> | undefined;
    try {
      const identity = await runAsSystem("voice wire fixture", () =>
        provisionMessagingIdentity(
          prisma,
          { provider: "sendblue", address: "call-fixture-" + crypto.randomUUID() },
          { signupsEnabled: undefined, signupAllowlist: undefined },
        ),
      );
      const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
      const bot = await runAsTenant(actor, () =>
        createRepos(prisma).createBot(actor, {
          title: "",
          description: "",
          instructions: "",
          notifyOnFinish: true,
          name: "Olivia",
        }),
      );
      const notify = vi.fn(async () => {});
      const origin = "https://app.example";
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        expect(String(url)).toMatch(/\/managed\/omni$/);
        const bill = JSON.parse(String(init.body));
        bills.push(bill);
        return Response.json({ micros: bill.usd === undefined ? 100000 : 1, maxMinutes: 30 });
      });
      api = mountQwenCalls(
        app,
        {
          env: {
            realtimeCalls: realtimeCallsFromEnv({
              MYCELLIOS_OMNI_VOICE_API_KEY: "offline",
              MYCELLIOS_VOICE_WALLET_SECRET: "x".repeat(32),
            }),
          },
          prisma,
          events: { notify } as never,
          jobs: { enqueue: vi.fn(async () => {}) } as never,
          secrets: {} as never,
          trustedOrigin: (value) => value === origin,
          accountToken: async () => "fixture",
        },
        async () => actor,
      );
      server = serve({
        fetch: app.fetch,
        port: 0,
        hostname: "127.0.0.1",
        websocket: { server: hub },
      });
      await once(server, "listening");
      const url = new URL(
        "ws://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/voice/realtime/qwen",
      );
      url.search = new URLSearchParams({
        bot: bot.id,
        space: actor.spaceId,
        v: "1",
        delivery: "serial",
      }).toString();
      const connect = (resume?: string) => {
        const address = new URL(url);
        if (resume) address.searchParams.set("resume", resume);
        const ws = new WebSocket(address, { origin });
        clients.push(ws);
        return ws;
      };
      const first = connect();
      const hello = once(first, "message");
      await vi.waitFor(() => expect(openProvider).toHaveBeenCalledOnce());
      emit("session.created", { session: { id: "omni" } });
      emit("session.updated");
      const ready = JSON.parse(String((await hello)[0]));
      expect(ready).toMatchObject({
        type: "ready",
        maxMinutes: 30,
        serial: true,
        link: expect.any(String),
      });
      first.send(Buffer.alloc(1920));
      await vi.waitFor(() =>
        expect(upstream.send).toHaveBeenCalledWith(
          expect.stringContaining("input_audio_buffer.append"),
        ),
      );
      expect((await once(connect(ready.link), "close"))[0]).toBe(1013);
      const gone = once(first, "close");
      first.terminate();
      await gone;
      await vi.waitFor(() => expect(hub.clients.size).toBe(0));
      expect(upstream.terminate).not.toHaveBeenCalled();
      const second = connect(ready.link);
      expect(JSON.parse(String((await once(second, "message"))[0]))).toEqual({ type: "resumed" });
      second.send('{"type":"resume_delivery"}');
      emit("input_audio_buffer.speech_started");
      emit("input_audio_buffer.committed", { item_id: "heard" });
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "heard",
        transcript: "Dime la hora.",
      });
      emit("response.created", { response: { id: "one" } });
      emit("response.audio_transcript.done", {
        response_id: "one",
        item_id: "reply",
        transcript: "Son las ocho.",
      });
      const response = {
        id: "one",
        status: "completed",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          total_tokens: 2,
          input_tokens_details: { text_tokens: 1 },
          output_tokens_details: { text_tokens: 1 },
        },
      };
      emit("response.done", { response });
      emit("response.done", { response });
      const closed = once(second, "close");
      second.close(1000);
      await closed;
      await vi.waitFor(() => expect(bills).toHaveLength(2));
      expect(bills[0]?.usd).toBeUndefined();
      expect(Number(bills[1]?.usd)).toBe(93 / 100_000_000);
      expect(bills[0]?.id).toBe(bills[1]?.id);
      expect(openProvider).toHaveBeenCalledOnce();
      expect(upstream.terminate).toHaveBeenCalledOnce();
      await api.drainHistory();
      expect(notify).toHaveBeenCalledOnce();
      await runAsTenant(actor, async () => {
        const calls = await prisma.thread.findMany({ where: { taskBotId: bot.id } });
        expect(calls).toHaveLength(1);
        const saved = await prisma.message.findMany({
          where: { threadId: calls[0]!.id },
          orderBy: { seq: "asc" },
        });
        expect(saved.map((row) => row.blocks)).toEqual([
          [{ kind: "text", text: "Dime la hora." }],
          [{ kind: "text", text: "Son las ocho." }],
        ]);
      });
    } finally {
      for (const client of clients) client.terminate();
      api?.closeAll();
      await api?.drainHistory();
      for (const socket of hub.clients) socket.terminate();
      server?.close();
      vi.unstubAllGlobals();
      await prisma.$disconnect();
      await db.pool.end();
    }
  },
  30_000,
);
