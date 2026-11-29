import type {
  AdapterContext,
  MessagingInboundEvent,
  MessagingInboundMessage,
} from "@mycellios/adapter-kit";
import { messagingProviderName } from "@mycellios/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatSdkMessagingSurface, type MessagingSendError } from "./chat-sdk-surface.js";
import { DiscordApiError } from "./discord/discord-adapter.js";
import { DiscordGateway } from "./discord/discord-gateway.js";
import { decodeDiscordThreadId, encodeDiscordThreadId } from "./discord/thread-id.js";
import { DiscordEmulator } from "./discord-emulator.js";
import {
  messagingEnvFromProcess,
  messagingPlatformsFromEnv,
  splitOutboundBody,
} from "./messaging-platforms.js";

const context: AdapterContext = {
  operationId: "op-test",
  traceId: "trace-test",
  spaceId: "space-test",
  userId: "user-test",
  signal: new AbortController().signal,
};

const surfaces: ChatSdkMessagingSurface[] = [];
afterEach(async () => {
  await Promise.all(surfaces.splice(0).map((surface) => surface.shutdown()));
  vi.useRealTimers();
});

async function connected(options: { gateway?: boolean } = {}) {
  const emulator = new DiscordEmulator();
  const surface = new ChatSdkMessagingSurface([emulator.platform(options)]);
  surfaces.push(surface);
  const events: MessagingInboundEvent[] = [];
  surface.onInbound(async (event) => {
    events.push(event);
  });
  await surface.initialize();
  if (options.gateway !== false)
    await vi.waitFor(() => expect(emulator.frames.some((frame) => frame.op === 2)).toBe(true));
  return { emulator, surface, events };
}

const USER = "300000000000000001";
const DM = "400000000000000001";
const GUILD = "500000000000000001";
const CHANNEL = "600000000000000001";

describe("Discord messaging platform", () => {
  it("mounts from DISCORD_BOT_TOKEN and is named Discord", () => {
    expect(messagingEnvFromProcess({ DISCORD_BOT_TOKEN: "  token  " }).discordBotToken).toBe(
      "token",
    );
    expect(messagingPlatformsFromEnv({ discordBotToken: undefined })).toEqual([]);
    const [platform] = messagingPlatformsFromEnv({ discordBotToken: "token" });
    expect(platform).toMatchObject({
      provider: "discord",
      capabilities: { direct: true, groups: true, receipt: "typing", files: true },
    });
    expect(messagingProviderName("discord")).toBe("Discord");
  });

  it("opens the gateway only in the process that holds the inbound sink", async () => {
    const { emulator } = await connected({ gateway: false });
    expect(emulator.connections).toEqual([]);
    const live = await connected();
    expect(live.emulator.connections).toHaveLength(1);
    const identify = live.emulator.frames.find((frame) => frame.op === 2)!.d as {
      intents: number;
      token: string;
    };
    // GUILDS, GUILD_MESSAGES and DIRECT_MESSAGES; no privileged MESSAGE_CONTENT intent.
    expect(identify.intents).toBe(4609);
    expect(identify.intents & (1 << 15)).toBe(0);
  });

  it("delivers a direct message to the Mico with a stable DM thread", async () => {
    const { emulator, events } = await connected();
    const handle = emulator.dispatchMessage({
      channelId: DM,
      authorId: USER,
      authorName: "ana",
      content: "hello",
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({
      type: "message",
      provider: "discord",
      handle,
      threadId: `discord:@me:${DM}`,
      isDirect: true,
      from: USER,
      content: "hello",
      conversationKey: DM,
      replyThreadId: null,
    });
  });

  it("delivers server messages only when they mention the bot, as mentions", async () => {
    const { emulator, events } = await connected();
    emulator.dispatchMessage({
      guildId: GUILD,
      channelId: CHANNEL,
      authorId: USER,
      content: "no mention here",
    });
    emulator.dispatchMessage({
      guildId: GUILD,
      channelId: CHANNEL,
      authorId: USER,
      mentionBot: true,
      content: `<@${emulator.botId}> summarize this`,
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    const event = events[0] as MessagingInboundMessage;
    expect(event).toMatchObject({
      threadId: `discord:${GUILD}:${CHANNEL}`,
      isDirect: false,
      mentionsBot: true,
      kind: "mention",
      conversationKey: CHANNEL,
      content: "@mico-bot summarize this",
    });
    expect(event.workspaceId).toBeUndefined();
  });

  it("ignores its own posts, other bots, webhooks and system messages", async () => {
    const { emulator, events } = await connected();
    emulator.dispatchMessage({ channelId: DM, authorId: emulator.botId, content: "own" });
    emulator.dispatchMessage({ channelId: DM, authorId: USER, bot: true, content: "bot" });
    emulator.dispatchMessage({ channelId: DM, authorId: USER, webhook: true, content: "hook" });
    emulator.dispatchMessage({ channelId: DM, authorId: USER, type: 7, content: "joined" });
    emulator.dispatchMessage({ channelId: DM, authorId: USER, content: "person" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.map((event) => (event as MessagingInboundMessage).content)).toEqual(["person"]);
  });

  it("drops an event Discord replays after a resume", async () => {
    const { emulator, events } = await connected();
    const id = emulator.dispatchMessage({ channelId: DM, authorId: USER, content: "once" });
    emulator.dispatchMessage({ id, channelId: DM, authorId: USER, content: "once" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toHaveLength(1);
  });

  it("offers inbound files from Discord's CDN as attachments", async () => {
    const { emulator, events } = await connected();
    emulator.files.set("/attachments/1/2/notes.txt", new TextEncoder().encode("file body"));
    emulator.dispatchMessage({
      channelId: DM,
      authorId: USER,
      content: "see file",
      attachments: [
        {
          id: "7",
          filename: "notes.txt",
          size: 9,
          url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
          content_type: "text/plain",
        },
      ],
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    const [attachment] = (events[0] as MessagingInboundMessage).attachments ?? [];
    expect(attachment).toMatchObject({ name: "notes.txt", mimeType: "text/plain", size: 9 });
    expect(new TextDecoder().decode(await attachment!.fetch())).toBe("file body");
  });

  it("replies in the same channel without pinging anyone and splits long replies", async () => {
    const { emulator, surface } = await connected({ gateway: false });
    const threadId = `discord:${GUILD}:${CHANNEL}`;
    const parts = splitOutboundBody("discord", `@everyone ${"word ".repeat(700)}`);
    expect(parts.length).toBeGreaterThan(1);
    for (const body of parts) await surface.sendToThread({ threadId, body }, context);
    expect(emulator.sent).toHaveLength(parts.length);
    expect(
      emulator.sent.every((send) => send.channelId === CHANNEL && send.content.length <= 2000),
    ).toBe(true);
    expect(emulator.sent[0]!.allowedMentions).toEqual({ parse: [] });
    await surface.acknowledge(threadId, "1", context);
    expect(emulator.typing).toEqual([CHANNEL]);
  });

  it("uploads a file attachment in its own message", async () => {
    const { emulator, surface } = await connected({ gateway: false });
    await surface.sendToThread(
      {
        threadId: `discord:@me:${DM}`,
        body: "report",
        attachment: {
          name: "report.txt",
          mimeType: "text/plain",
          data: new TextEncoder().encode("data"),
        },
      },
      context,
    );
    expect(emulator.sent).toEqual([
      expect.objectContaining({ channelId: DM, content: "report", files: ["report.txt"] }),
    ]);
  });

  it("opens a DM with a linked person", async () => {
    const { surface } = await connected({ gateway: false });
    expect(await surface.openDirectThread("discord", USER, context)).toBe(
      "discord:@me:800000000000000001",
    );
  });

  it("classifies blocked DMs as permanent and rate limits as retryable", async () => {
    const { emulator, surface } = await connected({ gateway: false });
    const threadId = `discord:@me:${DM}`;
    emulator.failNext(
      { status: 403, code: 50007 },
      { status: 429, retryAfter: 2.5 },
      { status: 500 },
    );
    const failures: MessagingSendError[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      await surface
        .sendToThread({ threadId, body: "hi" }, context)
        .catch((error: MessagingSendError) => failures.push(error));
    }
    expect(failures.map((error) => [error.permanent, error.retryAfterMs])).toEqual([
      [true, null],
      [false, 2500],
      [false, null],
    ]);
    for (const error of failures) expect(error.message).not.toContain(emulator.botToken);
  });

  it("never puts the token in an API error", () => {
    const error = new DiscordApiError(401, 0, null);
    expect(error.message).toBe("Discord API error 401 (0)");
  });

  it("encodes DM and server threads so isDM needs no state", () => {
    expect(encodeDiscordThreadId({ guildId: null, channelId: DM })).toBe(`discord:@me:${DM}`);
    expect(decodeDiscordThreadId(`discord:${GUILD}:${CHANNEL}`)).toEqual({
      guildId: GUILD,
      channelId: CHANNEL,
    });
    expect(() => decodeDiscordThreadId("discord:@me:../users")).toThrow();
    expect(() => encodeDiscordThreadId({ guildId: null, channelId: "x/y" })).toThrow();
  });

  it("splits outbound parts with the same Discord formatter as owners' bots", async () => {
    // One provider id, one outbox split: every part fits this adapter's 2000-character send.
    const body = `intro\n\`\`\`ts\n${"const value = 1;\n".repeat(200)}\`\`\`\nend`;
    const parts = splitOutboundBody("discord", body);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(2000);
      expect((part.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    const { emulator, surface } = await connected({ gateway: false });
    for (const part of parts)
      await surface.sendToThread({ threadId: `discord:@me:${DM}`, body: part }, context);
    expect(emulator.sent).toHaveLength(parts.length);
  });

  it("names server channels for the approval prompt, cached", async () => {
    const { emulator, events } = await connected();
    emulator.channels.set(CHANNEL, "general");
    for (const content of ["one", "two"])
      emulator.dispatchMessage({
        guildId: GUILD,
        channelId: CHANNEL,
        authorId: USER,
        mentionBot: true,
        content: `<@${emulator.botId}> ${content}`,
      });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events.map((event) => (event as MessagingInboundMessage).channelName)).toEqual([
      "#general",
      "#general",
    ]);
    const lookups = emulator.channelLookups.length;
    emulator.dispatchMessage({
      guildId: GUILD,
      channelId: CHANNEL,
      authorId: USER,
      mentionBot: true,
      content: `<@${emulator.botId}> three`,
    });
    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(emulator.channelLookups.length).toBe(lookups);
    // DMs need no lookup.
    emulator.dispatchMessage({ channelId: DM, authorId: USER, content: "hi" });
    await vi.waitFor(() => expect(events).toHaveLength(4));
    expect(emulator.channelLookups.every((id) => id === CHANNEL)).toBe(true);
  });
});

describe("Discord gateway", () => {
  function gateway(emulator: DiscordEmulator) {
    const dispatched: string[] = [];
    const client = new DiscordGateway({
      token: emulator.botToken,
      url: "wss://gateway.emulator.test",
      connect: emulator.connect,
      onDispatch: (type) => dispatched.push(type),
      random: () => 0.5,
    });
    return { client, dispatched };
  }

  it("resumes its session after a dropped connection", async () => {
    vi.useFakeTimers();
    const emulator = new DiscordEmulator();
    const { client, dispatched } = gateway(emulator);
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toEqual(["READY"]);
    emulator.closeGateway(1006);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(emulator.connections.at(-1)).toBe(
      "wss://gateway.emulator.test/resume/?v=10&encoding=json",
    );
    expect(emulator.frames.at(-1)).toMatchObject({ op: 6, d: { session_id: "session-1", seq: 1 } });
    expect(dispatched).toEqual(["READY", "RESUMED"]);
    await client.stop();
  });

  it("reconnects when heartbeats go unanswered and stops on a refused token", async () => {
    vi.useFakeTimers();
    const emulator = new DiscordEmulator();
    emulator.heartbeatInterval = 1_000;
    emulator.ackHeartbeats = false;
    const { client } = gateway(emulator);
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 1_000);
    expect(emulator.connections.length).toBeGreaterThanOrEqual(2);
    emulator.ackHeartbeats = true;
    const before = emulator.connections.length;
    emulator.closeGateway(4004);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(emulator.connections).toHaveLength(before);
    await client.stop();
  });

  it("identifies again after Discord invalidates the session", async () => {
    vi.useFakeTimers();
    const emulator = new DiscordEmulator();
    const { client } = gateway(emulator);
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    emulator.replay({ t: "MESSAGE_CREATE", d: {} });
    emulator.closeGateway(4009);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(emulator.connections.at(-1)).toBe("wss://gateway.emulator.test/?v=10&encoding=json");
    expect(emulator.frames.filter((frame) => frame.op === 2)).toHaveLength(2);
    await client.stop();
  });
});
