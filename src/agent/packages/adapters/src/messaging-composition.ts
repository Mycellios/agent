import type { JobPublisher, MessagingSurface, SecretStore } from "@mycellios/adapter-kit";
import { productAppUrl } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { DiscordGatewayConnect } from "./discord/discord-gateway.js";
import { DiscordInstalledGateways } from "./discord/gateway-runtime.js";
import { DiscordInstallProvider } from "./discord/install-provider.js";
import { InstalledMessagingSurface } from "./installed-messaging-surface.js";
import { MessagingInstallations } from "./messaging-installations.js";
import { SlackInstallProvider } from "./slack-install-provider.js";
import { WhatsAppAgentInstallProvider } from "./whatsapp-agent/install-provider.js";
import {
  WhatsAppAgentPollers,
  type WhatsAppAgentPollTimings,
} from "./whatsapp-agent/poll-runtime.js";

export function installedMessaging(
  prisma: PrismaClient,
  secrets: SecretStore,
  config: {
    slackClientId?: string;
    slackClientSecret?: string;
    slackSigningSecret?: string;
    apiUrl?: string;
    /** Operator opt-in for people's own Discord bots (DISCORD_INSTALLS_ENABLED=true). */
    discordInstallsEnabled?: boolean;
    /** The deployment's own Discord bot, which owners may not connect again. */
    discordBotToken?: string;
    /** Operator opt-in for people's own WhatsApp agents (WHATSAPP_AGENT_INSTALLS_ENABLED=true). */
    whatsappAgentInstallsEnabled?: boolean;
  },
  fallback?: MessagingSurface,
  cleanupJobs?: Pick<JobPublisher, "enqueue">,
  options: {
    discordFetch?: typeof fetch;
    /**
     * Opens a gateway per connected Discord bot (DMs and @-mentions). Only the process that
     * registers the inbound sink (the API) may: a second connection would deliver twice.
     */
    discordGateway?: boolean;
    /** Test seam: the gateway through the emulator. */
    discordConnect?: DiscordGatewayConnect;
    whatsappAgentFetch?: typeof fetch;
    /**
     * Polls every connected WhatsApp agent. Only the process that registers the inbound sink
     * (the API) may: a second poller for one key would replace the first and deliver twice.
     */
    whatsappAgentPolling?: boolean;
    /** Test seam: shorter waits for the poll loop. */
    whatsappAgentTimings?: Partial<WhatsAppAgentPollTimings>;
  } = {},
): {
  messaging: MessagingSurface | undefined;
  installations: MessagingInstallations | undefined;
  discordInstallations: MessagingInstallations | undefined;
  whatsappAgentInstallations: MessagingInstallations | undefined;
  whatsappAgentPollers: WhatsAppAgentPollers | undefined;
} {
  if (
    (config.slackClientId || config.slackClientSecret) &&
    (!config.slackClientId ||
      !config.slackClientSecret ||
      !config.slackSigningSecret ||
      !config.apiUrl)
  )
    throw new Error(
      "Slack workspace installs require client ID, client secret, signing secret and API_URL",
    );
  let messaging = fallback;
  let installations: MessagingInstallations | undefined;
  if (
    config.slackClientId &&
    config.slackClientSecret &&
    config.slackSigningSecret &&
    config.apiUrl
  ) {
    const provider = new SlackInstallProvider({
      clientId: config.slackClientId,
      clientSecret: config.slackClientSecret,
      signingSecret: config.slackSigningSecret,
      redirectUri: productAppUrl(config.apiUrl, "/api/v1/messaging/install/slack/callback"),
    });
    installations = new MessagingInstallations(prisma, secrets, provider, cleanupJobs);
    messaging = new InstalledMessagingSurface(installations, provider, messaging);
  }
  let discordInstallations: MessagingInstallations | undefined;
  // Discord posts interactions to a public HTTPS endpoint the owner registers;
  // without one the option stays unavailable instead of half-working.
  if (config.discordInstallsEnabled && !config.apiUrl?.startsWith("https://"))
    getLogger().warn("Discord bot connections need an HTTPS API_URL; leaving them off");
  else if (config.discordInstallsEnabled) {
    const provider = new DiscordInstallProvider(options.discordFetch, {
      reservedTokens: [config.discordBotToken],
    });
    discordInstallations = new MessagingInstallations(prisma, secrets, provider, cleanupJobs);
    messaging = new InstalledMessagingSurface(discordInstallations, provider, messaging);
    if (options.discordGateway)
      messaging = new DiscordInstalledGateways(discordInstallations, messaging, {
        ...(options.discordFetch ? { fetch: options.discordFetch } : {}),
        ...(options.discordConnect ? { connect: options.discordConnect } : {}),
        reservedTokens: [config.discordBotToken],
      });
  }
  let whatsappAgentInstallations: MessagingInstallations | undefined;
  let whatsappAgentPollers: WhatsAppAgentPollers | undefined;
  // Agents are polled from WhatsApp, so unlike Discord no public URL is needed.
  if (config.whatsappAgentInstallsEnabled) {
    const provider = new WhatsAppAgentInstallProvider(options.whatsappAgentFetch);
    whatsappAgentInstallations = new MessagingInstallations(prisma, secrets, provider, cleanupJobs);
    messaging = new InstalledMessagingSurface(whatsappAgentInstallations, provider, messaging);
    if (options.whatsappAgentPolling) {
      whatsappAgentPollers = new WhatsAppAgentPollers(whatsappAgentInstallations, messaging, {
        ...(options.whatsappAgentFetch ? { fetch: options.whatsappAgentFetch } : {}),
        ...(options.whatsappAgentTimings ? { timings: options.whatsappAgentTimings } : {}),
      });
      messaging = whatsappAgentPollers;
    }
  }
  return {
    messaging,
    installations,
    discordInstallations,
    whatsappAgentInstallations,
    whatsappAgentPollers,
  };
}

/** One remover for every installation store, so deleting a Mico disconnects all its apps. */
export function messagingInstallationRemoval(
  ...stores: Array<Pick<MessagingInstallations, "removeForBot"> | undefined>
): Pick<MessagingInstallations, "removeForBot"> | undefined {
  const present = stores.filter((store) => store !== undefined);
  if (present.length === 0) return undefined;
  return {
    removeForBot: async (bot) => {
      for (const store of present) await store.removeForBot(bot);
    },
  };
}
