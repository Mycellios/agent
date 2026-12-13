import type {
  AdapterContext,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingInstallation,
  MessagingInstallationStore,
} from "@mycellios/adapter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatSdkMessagingSurface } from "../chat-sdk-surface.js";
import { credentialDigest } from "../credential-digest.js";
import { DiscordEmulator } from "../discord-emulator.js";
import { InstalledMessagingSurface } from "../installed-messaging-surface.js";
import { askInteraction, discordTestKey, TEST_APPLICATION_ID } from "./discord.test-support.js";
import { DiscordInstalledGateways } from "./gateway-runtime.js";
import { DiscordCredentialError, DiscordInstallProvider } from "./install-provider.js";
import { serializeDiscordCredential } from "./surface.js";

const INSTALLATION_ID = "b".repeat(32);
const TOKEN = `${"M".repeat(24)}.${"G".repeat(6)}.${"x".repeat(27)}`;
const ROTATED = `${"N".repeat(24)}.${"H".repeat(6)}.${"y".repeat(27)}`;
const BOT_USER = "910000000000000001";
const USER = "300000000000000001";
const DM = "400000000000000001";
const GUILD = "500000000000000001";
const CHANNEL = "600000000000000001";
const context = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
} as AdapterContext;

const stops: { shutdown(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((surface) => surface.shutdown()));
});

/** An installation store over one row, with the change notifications the runtime listens to. */
function fakeStore(key = discordTestKey()) {
  const listeners = new Set<(id: string) => void>();
  let active = true;
  let token = TOKEN;
  const installation = (): MessagingInstallation => ({
    id: INSTALLATION_ID,
    provider: "discord",
    workspaceId: TEST_APPLICATION_ID,
    workspaceName: "Helper bot",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    credential: serializeDiscordCredential({
      applicationId: TEST_APPLICATION_ID,
      publicKey: key.publicKeyHex,
      botToken: token,
    }),
  });
  const store = {
    sealedTargets: vi.fn(async () =>
      active
        ? [{ id: INSTALLATION_ID, sealedDigest: credentialDigest(installation().credential) }]
        : [],
    ),
    getById: vi.fn(async (id: string) =>
      active && id === INSTALLATION_ID ? installation() : null,
    ),
    get: vi.fn(async (provider: string, workspaceId: string) =>
      active && provider === "discord" && workspaceId === TEST_APPLICATION_ID
        ? installation()
        : null,
    ),
    removeWorkspace: vi.fn(async () => undefined),
    isActive: vi.fn(async () => active),
    onChange: (listener: (id: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    key,
    store,
    rotate(next: string) {
      token = next;
      for (const listener of listeners) listener(INSTALLATION_ID);
    },
    remove() {
      active = false;
      for (const listener of listeners) listener(INSTALLATION_ID);
    },
  };
}

function emulator(token = TOKEN) {
  return new DiscordEmulator({
    botToken: token,
    botId: BOT_USER,
    botName: "helper",
    applicationId: TEST_APPLICATION_ID,
  });
}

function inner(): ChatSdkMessagingSurface {
  // Stands in for the installed surfaces; the runtime only passes calls through.
  return {
    describe: () => ({
      id: "inner",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { providers: [] },
    }),
    platforms: () => [],
    handleWebhook: () => null,
    onInbound: () => undefined,
    sendToThread: vi.fn(async () => ({ handle: "1" })),
    openDirectThread: vi.fn(async () => "discord:1"),
    acknowledge: vi.fn(async () => undefined),
    initialize: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
  } as unknown as ChatSdkMessagingSurface;
}

async function live(
  fake: ReturnType<typeof fakeStore>,
  discord: DiscordEmulator,
  options: { reservedTokens?: string[] } = {},
) {
  const gateways = new DiscordInstalledGateways(fake.store, inner(), {
    fetch: discord.fetch,
    connect: discord.connect,
    ...options,
  });
  stops.push(gateways);
  const events: MessagingInboundMessage[] = [];
  gateways.onInbound(async (event) => {
    if (event.type === "message") events.push(event);
  });
  await gateways.initialize();
  return { gateways, events };
}

async function identified(discord: DiscordEmulator, count = 1) {
  await vi.waitFor(() =>
    expect(discord.frames.filter((frame) => frame.op === 2).length).toBe(count),
  );
}

describe("installed Discord bots: gateway DMs and mentions", () => {
  it("delivers plain DMs scoped to the installation and its own Mico", async () => {
    const fake = fakeStore();
    const discord = emulator();
    const { events } = await live(fake, discord);
    await identified(discord);
    const identify = discord.frames.find((frame) => frame.op === 2)!.d as { intents: number };
    // GUILDS, GUILD_MESSAGES, DIRECT_MESSAGES; no privileged MESSAGE_CONTENT.
    expect(identify.intents).toBe(4609);

    const handle = discord.dispatchMessage({ channelId: DM, authorId: USER, content: "hello" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({
      provider: "discord",
      isDirect: true,
      content: "hello",
      threadId: `discord~${INSTALLATION_ID}:${DM}`,
      from: `${TEST_APPLICATION_ID}:${USER}`,
      handle: `${TEST_APPLICATION_ID}:${handle}`,
      installationId: INSTALLATION_ID,
      installationSpaceId: "space-1",
      installationBotId: "bot-1",
      installationBotOnly: true,
    });
  });

  it("takes server messages only when they mention the bot, with the channel name", async () => {
    const fake = fakeStore();
    const discord = emulator();
    discord.channels.set(CHANNEL, "general");
    const { events } = await live(fake, discord);
    await identified(discord);
    discord.dispatchMessage({ guildId: GUILD, channelId: CHANNEL, authorId: USER, content: "hi" });
    discord.dispatchMessage({
      guildId: GUILD,
      channelId: CHANNEL,
      authorId: USER,
      mentionBot: true,
      content: `<@${BOT_USER}> summarize`,
    });
    discord.dispatchMessage({ channelId: DM, authorId: USER, bot: true, content: "loop" });
    discord.dispatchMessage({ channelId: DM, authorId: USER, webhook: true, content: "hook" });
    discord.dispatchMessage({ channelId: DM, authorId: BOT_USER, content: "own" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({
      isDirect: false,
      content: "@helper summarize",
      channelName: "#general",
      threadId: `discord~${INSTALLATION_ID}:${CHANNEL}`,
      mentionsBot: true,
    });
    // A replayed event after a resume is dropped by id.
    const id = discord.dispatchMessage({ channelId: DM, authorId: USER, content: "once" });
    discord.dispatchMessage({ id, channelId: DM, authorId: USER, content: "once" });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(2);
  });

  it("restarts on token rotation and stops when the bot is removed", async () => {
    const fake = fakeStore();
    const discord = emulator();
    const { gateways } = await live(fake, discord);
    await identified(discord);
    discord.rotateToken(ROTATED);
    fake.rotate(ROTATED);
    await identified(discord, 2);
    expect(
      (discord.frames.filter((frame) => frame.op === 2).at(-1)!.d as { token: string }).token,
    ).toBe(ROTATED);
    expect(discord.connections).toHaveLength(2);
    fake.remove();
    await vi.waitFor(() => expect(gateways.isLive(INSTALLATION_ID)).toBe(false));
    expect(discord.connected).toBe(false);
  });

  it("waits for a new token after Discord refuses it, and never doubles the deployment bot", async () => {
    const fake = fakeStore();
    const discord = emulator();
    const { gateways } = await live(fake, discord);
    await identified(discord);
    discord.closeGateway(4004);
    await vi.waitFor(() => expect(gateways.isLive(INSTALLATION_ID)).toBe(false));
    await gateways.reconcile();
    expect(discord.connections).toHaveLength(1);

    const revoked = emulator(ROTATED);
    const refused = await live(fakeStore(), revoked);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await refused.gateways.reconcile();
    expect(revoked.connections).toEqual([]);

    const operator = emulator();
    const reserved = await live(fakeStore(), operator, { reservedTokens: [TOKEN] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await reserved.gateways.reconcile();
    expect(operator.connections).toEqual([]);
  });
});

describe("installed Discord bots: /link, /new and /stop", () => {
  function webhookSurface() {
    const fake = fakeStore();
    const surface = new InstalledMessagingSurface(
      fake.store as unknown as MessagingInstallationStore,
      new DiscordInstallProvider(vi.fn<typeof fetch>()),
    );
    const inbound: MessagingInboundEvent[] = [];
    return { fake, surface, inbound };
  }

  it("hands the command to the inbound path and answers privately with its reply", async () => {
    const { fake, surface, inbound } = webhookSurface();
    surface.onInbound(async (event) => {
      inbound.push(event);
      if (event.type === "message") event.reply?.('Stopped "Chief".');
    });
    const response = await surface.handleWebhook(
      `discord~${INSTALLATION_ID}`,
      fake.key.signedRequest(askInteraction({ data: { name: "stop" } })),
    )!;
    expect(await response.json()).toEqual({
      type: 4,
      data: { content: 'Stopped "Chief".', flags: 64, allowed_mentions: { parse: [] } },
    });
    expect(inbound[0]).toMatchObject({
      command: "stop",
      content: "",
      isDirect: true,
      from: `${TEST_APPLICATION_ID}:444444444444444444`,
      threadId: `discord~${INSTALLATION_ID}:555555555555555555`,
      installationBotOnly: true,
    });
  });

  it("passes the /link code and answers in time even without a reply", async () => {
    const { fake, surface, inbound } = webhookSurface();
    surface.onInbound(async (event) => {
      inbound.push(event);
    });
    const response = await surface.handleWebhook(
      `discord~${INSTALLATION_ID}`,
      fake.key.signedRequest(
        askInteraction({
          data: { name: "link", options: [{ name: "code", type: 3, value: "ABCD-2345" }] },
        }),
      ),
    )!;
    const body = (await response.json()) as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(64);
    expect(body.data.content).toContain("confirmation");
    expect(inbound[0]).toMatchObject({ command: "link", content: "ABCD-2345" });
  });
});

describe("deployment bot and owners' bots share the provider id without colliding", () => {
  it("routes unscoped threads and plain addresses to the deployment bot", async () => {
    const fake = fakeStore();
    const operator = new DiscordEmulator();
    const owners = emulator();
    const fallback = new ChatSdkMessagingSurface([operator.platform({ gateway: false })]);
    const surface = new InstalledMessagingSurface(
      fake.store as unknown as MessagingInstallationStore,
      new DiscordInstallProvider(owners.fetch),
      fallback,
    );
    stops.push(surface);
    await surface.sendToThread({ threadId: `discord:@me:${DM}`, body: "from the line" }, context);
    await surface.sendToThread(
      { threadId: `discord~${INSTALLATION_ID}:${DM}`, body: "from the owner's bot" },
      context,
    );
    expect(operator.sent.map((sent) => sent.content)).toEqual(["from the line"]);
    expect(owners.sent.map((sent) => sent.content)).toEqual(["from the owner's bot"]);
    expect(await surface.openDirectThread("discord", USER, context)).toMatch(/^discord:@me:\d+$/);
    expect(
      await surface.openDirectThread("discord", `${TEST_APPLICATION_ID}:${USER}`, context),
    ).toMatch(new RegExp(`^discord~${INSTALLATION_ID}:\\d+$`));
    // The deployment bot keeps its own line (typing receipt, files) in the status.
    expect(surface.platforms()).toEqual([
      expect.objectContaining({
        provider: "discord",
        capabilities: expect.objectContaining({ receipt: "typing" }),
      }),
    ]);
  });

  it("refuses to connect the deployment's own token as an owner's bot", async () => {
    const provider = new DiscordInstallProvider(vi.fn<typeof fetch>(), { reservedTokens: [TOKEN] });
    await expect(
      provider.verifyCredential({ workspaceId: TEST_APPLICATION_ID, token: TOKEN }),
    ).rejects.toEqual(new DiscordCredentialError("This is the deployment's own Discord bot"));
  });
});
