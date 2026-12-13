import type { MessagingInstallGrant, MessagingInstallProvider } from "@mycellios/adapter-kit";
import { productAppUrl } from "@mycellios/contracts";
import { credentialDigest } from "../credential-digest.js";
import { DiscordApi, type DiscordApplication } from "./api.js";
import { discordCommandDefinitions } from "./interactions.js";
import {
  DISCORD_CAPABILITIES,
  DISCORD_PROVIDER,
  DiscordMessagingSurface,
  discordRejection,
  serializeDiscordCredential,
} from "./surface.js";

const APPLICATION_ID = /^\d{17,20}$/;
// Discord bot tokens are three base64url-ish segments joined by dots.
const BOT_TOKEN = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;

/** Thrown for a token or application ID the owner must correct. */
export class DiscordCredentialError extends Error {
  override readonly name = "DiscordCredentialError";
}

/**
 * A person's own Discord bot. Connecting checks the token with Discord, takes
 * the application's public key from Discord's answer (never from the client)
 * and registers the `/ask` command; the sealed credential holds the token and key.
 */
export class DiscordInstallProvider implements MessagingInstallProvider {
  readonly provider = DISCORD_PROVIDER;
  readonly capabilities = DISCORD_CAPABILITIES;
  readonly installationWebhooks = { reject: discordRejection };
  readonly dedicatedBot = true;

  private readonly reserved: Set<string>;

  constructor(
    private readonly fetcher: typeof fetch = fetch,
    options: {
      /** The deployment's own bot (DISCORD_BOT_TOKEN): its gateway is already open. */
      reservedTokens?: (string | undefined)[];
    } = {},
  ) {
    this.reserved = new Set(
      (options.reservedTokens ?? []).flatMap((token) =>
        token?.trim() ? [credentialDigest(token.trim())] : [],
      ),
    );
  }

  async verifyCredential(input: {
    workspaceId: string;
    token: string;
  }): Promise<MessagingInstallGrant> {
    const applicationId = input.workspaceId.trim();
    const botToken = input.token.trim().replace(/^Bot\s+/i, "");
    if (!APPLICATION_ID.test(applicationId))
      throw new DiscordCredentialError("Enter the application ID from the Discord portal");
    if (!BOT_TOKEN.test(botToken) || botToken.length > 200)
      throw new DiscordCredentialError("Enter the bot token from the Discord portal");
    if (this.reserved.has(credentialDigest(botToken)))
      throw new DiscordCredentialError("This is the deployment's own Discord bot");
    const api = new DiscordApi(botToken, this.fetcher);
    let application: DiscordApplication;
    try {
      application = await api.application();
    } catch {
      throw new DiscordCredentialError("Discord did not accept this bot token");
    }
    if (application.id !== applicationId)
      throw new DiscordCredentialError("This bot token belongs to another application");
    try {
      await api.registerCommands(applicationId, discordCommandDefinitions());
    } catch {
      throw new DiscordCredentialError("Discord refused the /ask command for this bot");
    }
    return {
      workspaceId: applicationId,
      workspaceName: application.name,
      credential: serializeDiscordCredential({
        applicationId,
        publicKey: application.verifyKey,
        botToken,
      }),
    };
  }

  surface(credential: string) {
    return new DiscordMessagingSurface(credential, { fetch: this.fetcher });
  }

  /** Never used: Discord webhooks are addressed to one installation (installationWebhooks). */
  async parseWebhook(): Promise<never> {
    throw new Error("Discord webhooks name their installation");
  }
}

/** Where the owner points the application's Interactions endpoint. */
export function discordInteractionsUrl(apiUrl: string, installationId: string): string {
  return productAppUrl(
    apiUrl,
    `/api/v1/messaging/webhook/discord/${encodeURIComponent(installationId)}`,
  );
}

/** Adds the bot (and its command) to a server the owner is in, so its DMs open. */
export function discordInviteUrl(applicationId: string): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.search = new URLSearchParams({
    client_id: applicationId,
    scope: "bot applications.commands",
    // View channels + send messages; the bot only ever posts into its own DMs.
    permissions: String((1 << 10) | (1 << 11)),
    integration_type: "0",
  }).toString();
  return url.toString();
}
