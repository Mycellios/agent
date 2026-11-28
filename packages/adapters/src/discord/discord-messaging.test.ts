import type {
  AdapterContext,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingInstallation,
  MessagingInstallationStore,
} from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { MessagingSendError } from "../chat-sdk-surface.js";
import { InstalledMessagingSurface } from "../installed-messaging-surface.js";
import { askInteraction, discordTestKey, TEST_APPLICATION_ID } from "./discord.test-support.js";
import {
  DiscordCredentialError,
  DiscordInstallProvider,
  discordInteractionsUrl,
  discordInviteUrl,
} from "./install-provider.js";
import { serializeDiscordCredential } from "./surface.js";

const INSTALLATION_ID = "a".repeat(32);
const BOT_TOKEN = `${"M".repeat(24)}.${"G".repeat(6)}.${"x".repeat(27)}`;
const context = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
} as AdapterContext;

function setup(fetcher: typeof fetch = vi.fn<typeof fetch>()) {
  const key = discordTestKey();
  const installation: MessagingInstallation = {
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
      botToken: BOT_TOKEN,
    }),
  };
  const store: MessagingInstallationStore = {
    get: vi.fn(async (provider, workspaceId) =>
      provider === "discord" && workspaceId === TEST_APPLICATION_ID ? installation : null,
    ),
    getById: vi.fn(async (id) => (id === INSTALLATION_ID ? installation : null)),
    removeWorkspace: vi.fn(async () => undefined),
  };
  const fallback = {
    describe: () => ({
      id: "x",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { providers: [] },
    }),
    platforms: () => [],
    handleWebhook: vi.fn(() => null),
    onInbound: vi.fn(),
    sendToThread: vi.fn(async () => ({ handle: "fallback" })),
    openDirectThread: vi.fn(async () => "fallback"),
    acknowledge: vi.fn(async () => undefined),
  };
  const surface = new InstalledMessagingSurface(
    store,
    new DiscordInstallProvider(fetcher),
    fallback,
  );
  const inbound: MessagingInboundEvent[] = [];
  surface.onInbound(async (event) => {
    inbound.push(event);
  });
  return { key, surface, inbound, fallback, store };
}

const webhook = (surface: InstalledMessagingSurface, request: Request, id = INSTALLATION_ID) =>
  surface.handleWebhook(`discord~${id}`, request)!;

describe("Discord interactions through installed messaging", () => {
  it("answers Discord's PING", async () => {
    const { key, surface } = setup();
    const response = await webhook(
      surface,
      key.signedRequest(JSON.stringify({ type: 1, application_id: TEST_APPLICATION_ID })),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 1 });
  });

  it("delivers /ask as a direct message scoped to its installation and Mico", async () => {
    const { key, surface, inbound } = setup();
    const response = await webhook(surface, key.signedRequest(askInteraction()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      type: 4,
      data: { content: "> What is on my calendar?", allowed_mentions: { parse: [] } },
    });
    expect(inbound).toHaveLength(1);
    const event = inbound[0] as MessagingInboundMessage;
    expect(event).toMatchObject({
      provider: "discord",
      isDirect: true,
      content: "What is on my calendar?",
      threadId: `discord~${INSTALLATION_ID}:555555555555555555`,
      from: `${TEST_APPLICATION_ID}:444444444444444444`,
      handle: `${TEST_APPLICATION_ID}:987654321098765432`,
      fromLabel: "Ana",
      installationId: INSTALLATION_ID,
      installationSpaceId: "space-1",
      installationBotId: "bot-1",
      installationBotOnly: true,
    });
  });

  it("refuses every unverifiable request with the same response", async () => {
    const { key, surface, inbound } = setup();
    const other = discordTestKey();
    const responses = await Promise.all([
      webhook(surface, key.signedRequest(askInteraction(), { tamper: true })),
      webhook(surface, other.signedRequest(askInteraction())),
      webhook(surface, key.signedRequest(askInteraction()), "b".repeat(32)),
      webhook(surface, key.signedRequest(askInteraction()), "../etc"),
      // Signed by this key but naming another application.
      webhook(surface, key.signedRequest(askInteraction({ application_id: "999999999999999999" }))),
      surface.handleWebhook("discord", key.signedRequest(askInteraction()))!,
    ]);
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("invalid request signature");
    }
    expect(inbound).toEqual([]);
  });

  it("keeps server channels out of the Mico's conversation", async () => {
    const { key, surface, inbound } = setup();
    const response = await webhook(
      surface,
      key.signedRequest(askInteraction({ guild_id: "1", context: 0 })),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: 4, data: { flags: 64 } });
    expect(inbound).toEqual([]);
  });

  it("leaves other providers to the fallback surface", () => {
    const { surface, fallback } = setup();
    surface.handleWebhook("telegram", new Request("https://x.test", { method: "POST" }));
    expect(fallback.handleWebhook).toHaveBeenCalledWith("telegram", expect.any(Request));
  });
});

describe("Discord replies", () => {
  function reply(status: number, body: unknown) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  it("posts to the DM channel with the bot token and no mention parsing", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply(200, { id: "111" }));
    const { surface } = setup(fetcher);
    const sent = await surface.sendToThread(
      { threadId: `discord~${INSTALLATION_ID}:555555555555555555`, body: "Hi @everyone" },
      context,
    );
    expect(sent).toEqual({ handle: "111" });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://discord.com/api/v10/channels/555555555555555555/messages");
    expect(init?.method).toBe("POST");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bot ${BOT_TOKEN}`);
    expect(JSON.parse(String(init?.body))).toEqual({
      content: "Hi @everyone",
      allowed_mentions: { parse: [] },
    });
  });

  it("maps Discord failures to the outbox retry policy", async () => {
    const outcomes: Array<[Response, boolean, number | null]> = [
      [reply(403, { code: 50007, message: "Cannot send messages to this user" }), true, null],
      [reply(404, { code: 10003 }), true, null],
      [reply(401, { code: 0 }), true, null],
      [reply(429, { retry_after: 1.5, global: false }), false, 1500],
      [reply(502, {}), false, null],
    ];
    for (const [response, permanent, retryAfterMs] of outcomes) {
      const { surface } = setup(vi.fn<typeof fetch>(async () => response));
      const failure = await surface
        .sendToThread({ threadId: `discord~${INSTALLATION_ID}:5`, body: "x" }, context)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(MessagingSendError);
      expect((failure as MessagingSendError).permanent).toBe(permanent);
      expect((failure as MessagingSendError).retryAfterMs).toBe(retryAfterMs);
      // The token never appears in what callers log.
      expect(String((failure as Error).message)).not.toContain(BOT_TOKEN);
    }
  });

  it("never sends through an unscoped Discord thread", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const { surface } = setup(fetcher);
    await expect(
      surface.sendToThread({ threadId: "discord:555", body: "x" }, context),
    ).rejects.toThrow("Workspace-scoped messaging thread required");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("opens the DM of a scoped address", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply(200, { id: "777777777777777777" }));
    const { surface } = setup(fetcher);
    await expect(
      surface.openDirectThread("discord", `${TEST_APPLICATION_ID}:444444444444444444`, context),
    ).resolves.toBe(`discord~${INSTALLATION_ID}:777777777777777777`);
  });
});

describe("connecting a Discord bot", () => {
  it("checks the token, takes the public key from Discord and registers /ask", async () => {
    const verifyKey = "c".repeat(64);
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/applications/@me"))
        return Response.json({
          id: TEST_APPLICATION_ID,
          name: "Helper bot",
          verify_key: verifyKey,
        });
      expect(init?.method).toBe("PUT");
      expect(String(url)).toBe(
        `https://discord.com/api/v10/applications/${TEST_APPLICATION_ID}/commands`,
      );
      return Response.json([]);
    });
    const grant = await new DiscordInstallProvider(fetcher).verifyCredential({
      workspaceId: TEST_APPLICATION_ID,
      token: ` Bot ${BOT_TOKEN} `,
    });
    expect(grant.workspaceId).toBe(TEST_APPLICATION_ID);
    expect(grant.workspaceName).toBe("Helper bot");
    expect(JSON.parse(grant.credential)).toEqual({
      v: 1,
      applicationId: TEST_APPLICATION_ID,
      publicKey: verifyKey,
      botToken: BOT_TOKEN,
    });
  });

  it("explains a malformed or mismatched credential without calling Discord twice", async () => {
    const provider = (fetcher: typeof fetch) => new DiscordInstallProvider(fetcher);
    const unused = vi.fn<typeof fetch>();
    await expect(
      provider(unused).verifyCredential({ workspaceId: "12", token: BOT_TOKEN }),
    ).rejects.toBeInstanceOf(DiscordCredentialError);
    await expect(
      provider(unused).verifyCredential({ workspaceId: TEST_APPLICATION_ID, token: "short" }),
    ).rejects.toBeInstanceOf(DiscordCredentialError);
    expect(unused).not.toHaveBeenCalled();

    const otherApp = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "999999999999999999", name: "x", verify_key: "d".repeat(64) }),
    );
    await expect(
      provider(otherApp).verifyCredential({ workspaceId: TEST_APPLICATION_ID, token: BOT_TOKEN }),
    ).rejects.toThrow("This bot token belongs to another application");
    expect(otherApp).toHaveBeenCalledTimes(1);

    const rejected = vi.fn<typeof fetch>(async () => Response.json({ code: 0 }, { status: 401 }));
    await expect(
      provider(rejected).verifyCredential({ workspaceId: TEST_APPLICATION_ID, token: BOT_TOKEN }),
    ).rejects.toThrow("Discord did not accept this bot token");
  });

  it("builds the setup links under the deployment's API origin", () => {
    expect(discordInteractionsUrl("https://agent.example.com/base", INSTALLATION_ID)).toBe(
      `https://agent.example.com/base/api/v1/messaging/webhook/discord/${INSTALLATION_ID}`,
    );
    const invite = new URL(discordInviteUrl(TEST_APPLICATION_ID));
    expect(invite.origin).toBe("https://discord.com");
    expect(invite.searchParams.get("client_id")).toBe(TEST_APPLICATION_ID);
    expect(invite.searchParams.get("scope")).toBe("bot applications.commands");
  });
});
