import type {
  AdapterContext,
  MessagingInboundEvent,
  MessagingInstallation,
  MessagingSendRequest,
  MessagingSurface,
} from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { credentialDigest } from "../credential-digest.js";
import { scopeMessage } from "../installed-messaging-surface.js";
import type { MessagingInstallations } from "../messaging-installations.js";
import { DiscordApi, DiscordApiError } from "./api.js";
import { DiscordGateway, type DiscordGatewayConnect } from "./discord-gateway.js";
import { discordGatewayMessage } from "./gateway-messages.js";
import { DISCORD_PROVIDER, parseDiscordCredential } from "./surface.js";

const RECONCILE_MS = 60_000;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
/** Replayed events after a RESUME are dropped by message id. */
const RECENT_MESSAGE_IDS = 512;
/** Channel names for the approval prompt: bounded, refreshed, failures retried soon. */
const CHANNEL_NAME_ENTRIES = 256;
const CHANNEL_NAME_TTL_MS = 30 * 60_000;
const CHANNEL_NAME_RETRY_MS = 60_000;

type Store = Pick<MessagingInstallations, "sealedTargets" | "getById" | "isActive" | "onChange">;

type Entry = {
  installation: Pick<
    MessagingInstallation,
    "id" | "provider" | "workspaceId" | "spaceId" | "botId"
  >;
  sealedDigest: string;
  tokenDigest: string;
  bot: { userId: string; userName: string; applicationId: string };
  api: DiscordApi;
  gateway: DiscordGateway;
  recent: Set<string>;
  channelNames: Map<string, { name: string | null; expires: number }>;
  stopped: boolean;
};

/**
 * Gateway connections for people's own Discord bots (phase 2 of
 * specs/agent-discord-channel/spec.md): plain DMs and @-mentions in server channels, beside
 * the signed Interactions endpoint. Only the process that holds the inbound sink (the API)
 * creates this; it wraps the messaging surface and passes everything else through.
 *
 * One gateway per installation: started when a bot is connected and by a reconcile every
 * minute (which also sees changes made by another API process), restarted when the sealed
 * token changes, stopped on removal or when a message arrives for an installation that is no
 * longer active. A failed start retries with backoff (2 s to 5 min); a token Discord refuses
 * (401, or close 4004) waits for a new token. Logs carry the installation id and Discord
 * status only.
 */
export class DiscordInstalledGateways implements MessagingSurface {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly retries = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; delay: number }
  >();
  /** Installations whose token Discord refused, by sealed digest; retried after it changes. */
  private readonly refused = new Map<string, string>();
  private readonly reserved: Set<string>;
  private sink: ((event: MessagingInboundEvent) => Promise<void>) | undefined;
  private reconcileTimer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly store: Store,
    private readonly inner: MessagingSurface,
    private readonly options: {
      fetch?: typeof fetch;
      connect?: DiscordGatewayConnect;
      reconcileMs?: number;
      /** The deployment's own bot (DISCORD_BOT_TOKEN) already has a gateway; never open a second. */
      reservedTokens?: (string | undefined)[];
    } = {},
  ) {
    this.reserved = new Set(
      (options.reservedTokens ?? []).flatMap((token) =>
        token?.trim() ? [credentialDigest(token.trim())] : [],
      ),
    );
    this.unsubscribe = store.onChange((id) => {
      if (this.reconcileTimer) void this.refresh(id);
    });
  }

  describe() {
    return this.inner.describe();
  }
  platforms() {
    return this.inner.platforms();
  }
  handleWebhook(provider: string, request: Request) {
    return this.inner.handleWebhook(provider, request);
  }
  sendToThread(request: MessagingSendRequest, context: AdapterContext) {
    return this.inner.sendToThread(request, context);
  }
  openDirectThread(provider: string, address: string, context: AdapterContext) {
    return this.inner.openDirectThread(provider, address, context);
  }
  acknowledge(threadId: string, handle: string, context: AdapterContext) {
    return this.inner.acknowledge(threadId, handle, context);
  }
  fetchThreadHistory(
    threadId: string,
    options: { before: string; limit: number },
    context: AdapterContext,
  ) {
    return this.inner.fetchThreadHistory?.(threadId, options, context) ?? Promise.resolve([]);
  }

  onInbound(sink: (event: MessagingInboundEvent) => Promise<void>) {
    this.sink = sink;
    this.inner.onInbound(sink);
  }

  async initialize() {
    if (!this.reconcileTimer && !this.stopped) {
      this.reconcileTimer = setInterval(
        () => void this.reconcile(),
        this.options.reconcileMs ?? RECONCILE_MS,
      );
      this.reconcileTimer.unref?.();
      void this.reconcile();
    }
    await this.inner.initialize?.();
  }

  async shutdown() {
    this.stopped = true;
    this.unsubscribe();
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = undefined;
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    await Promise.allSettled([...this.pending.values()]);
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => stop(entry)));
    await this.inner.shutdown?.();
  }

  /** True while this installation's gateway runs here. */
  isLive(id: string): boolean {
    return this.entries.has(id);
  }

  /** Starts what is connected and not running, restarts rotated tokens, stops what was removed. */
  async reconcile() {
    if (this.stopped) return;
    let targets: Array<{ id: string; sealedDigest: string }>;
    try {
      targets = await this.store.sealedTargets();
    } catch {
      getLogger().warn("discord bots could not be listed; retrying later");
      return;
    }
    const wanted = new Set(targets.map((target) => target.id));
    await Promise.all([
      ...targets.map(async ({ id, sealedDigest }) => {
        if (this.entries.get(id)?.sealedDigest === sealedDigest) return;
        if (this.refused.get(id) === sealedDigest || this.retries.has(id)) return;
        await this.refresh(id);
      }),
      ...[...this.entries.keys()].filter((id) => !wanted.has(id)).map((id) => this.refresh(id)),
    ]);
  }

  /** Brings one installation in line with the store; calls for one id run in order. */
  refresh(id: string): Promise<void> {
    const next = (this.pending.get(id) ?? Promise.resolve())
      .then(() => this.apply(id))
      .catch(() => undefined)
      .finally(() => {
        if (this.pending.get(id) === next) this.pending.delete(id);
      });
    this.pending.set(id, next);
    return next;
  }

  private async apply(id: string) {
    if (this.stopped) return;
    const retry = this.retries.get(id);
    if (retry) clearTimeout(retry.timer);
    let installation: MessagingInstallation | null;
    try {
      installation = await this.store.getById(id);
    } catch {
      this.scheduleRetry(id);
      return;
    }
    if (!installation || installation.provider !== DISCORD_PROVIDER) {
      this.retries.delete(id);
      this.refused.delete(id);
      await this.evict(id);
      return;
    }
    const credential = parseDiscordCredential(installation.credential);
    const sealedDigest = credentialDigest(installation.credential);
    const tokenDigest = credentialDigest(credential.botToken);
    const current = this.entries.get(id);
    if (current && current.tokenDigest === tokenDigest) {
      current.sealedDigest = sealedDigest;
      this.retries.delete(id);
      return;
    }
    await this.evict(id);
    if (this.reserved.has(tokenDigest)) {
      this.retries.delete(id);
      this.refused.set(id, sealedDigest);
      getLogger().warn("discord bot is the deployment's own bot; not opening a second gateway", {
        "discord.installation": id,
      });
      return;
    }
    const api = new DiscordApi(credential.botToken, this.options.fetch);
    let user: { id: string; name: string };
    let url: string;
    try {
      user = await api.currentUser();
      url = await api.gatewayUrl();
    } catch (error) {
      const status = error instanceof DiscordApiError ? error.status : null;
      if (status === 401) {
        this.retries.delete(id);
        this.refused.set(id, sealedDigest);
        getLogger().warn("discord refused an owner's bot token", { "discord.installation": id });
        return;
      }
      getLogger().warn("discord bot gateway could not start; retrying", {
        "discord.installation": id,
        ...(status === null ? {} : { "discord.status": status }),
      });
      this.scheduleRetry(id);
      return;
    }
    if (this.stopped) return;
    const gateway = new DiscordGateway({
      token: credential.botToken,
      url,
      ...(this.options.connect ? { connect: this.options.connect } : {}),
      onDispatch: (type, data) => {
        if (type === "MESSAGE_CREATE") void this.message(entry, data);
      },
      onFatal: () => void this.refuse(entry),
    });
    const entry: Entry = {
      installation: {
        id: installation.id,
        provider: installation.provider,
        workspaceId: installation.workspaceId,
        spaceId: installation.spaceId,
        botId: installation.botId,
      },
      sealedDigest,
      tokenDigest,
      bot: { userId: user.id, userName: user.name, applicationId: credential.applicationId },
      api,
      recent: new Set(),
      channelNames: new Map(),
      stopped: false,
      gateway,
    };
    this.entries.set(id, entry);
    this.retries.delete(id);
    this.refused.delete(id);
    entry.gateway.start();
  }

  private async message(entry: Entry, data: unknown) {
    if (entry.stopped) return;
    const messageId = (data as { id?: unknown } | null)?.id;
    if (typeof messageId !== "string") return;
    if (entry.recent.has(messageId)) return;
    entry.recent.add(messageId);
    if (entry.recent.size > RECENT_MESSAGE_IDS)
      entry.recent.delete(entry.recent.values().next().value!);
    try {
      const raw = data as { guild_id?: unknown; channel_id?: unknown };
      const channelName =
        typeof raw.guild_id === "string" && typeof raw.channel_id === "string"
          ? await this.channelName(entry, raw.channel_id)
          : null;
      const event = discordGatewayMessage(data, entry.bot, channelName);
      if (!event || entry.stopped) return;
      // Removal elsewhere (a deleted Mico, a left Space) stops the gateway on its next message.
      if (!(await this.store.isActive(entry.installation.id))) {
        void this.refresh(entry.installation.id);
        return;
      }
      await this.sink?.(scopeMessage(entry.installation, event, true));
    } catch {
      // Content and ids stay out of this log.
      getLogger().warn("discord gateway message was not processed", {
        "discord.installation": entry.installation.id,
      });
    }
  }

  private async channelName(entry: Entry, channelId: string): Promise<string | null> {
    const cached = entry.channelNames.get(channelId);
    if (cached && cached.expires > Date.now()) return cached.name;
    let name: string | null = null;
    try {
      const found = await entry.api.channelName(channelId);
      name = found ? `#${found}` : null;
    } catch {
      // Without access to the channel the prompt says "a group chat".
    }
    entry.channelNames.delete(channelId);
    entry.channelNames.set(channelId, {
      name,
      expires: Date.now() + (name ? CHANNEL_NAME_TTL_MS : CHANNEL_NAME_RETRY_MS),
    });
    if (entry.channelNames.size > CHANNEL_NAME_ENTRIES)
      entry.channelNames.delete(entry.channelNames.keys().next().value!);
    return name;
  }

  /** A token reset in the portal closes the gateway for good; wait for a new token. */
  private async refuse(entry: Entry) {
    const { id } = entry.installation;
    if (this.entries.get(id) !== entry) return;
    this.refused.set(id, entry.sealedDigest);
    getLogger().warn("discord refused an owner's bot token", { "discord.installation": id });
    await this.evict(id);
  }

  private scheduleRetry(id: string) {
    if (this.stopped) return;
    const delay = Math.min(RETRY_MAX_MS, (this.retries.get(id)?.delay ?? RETRY_MIN_MS / 2) * 2);
    const timer = setTimeout(() => {
      if (this.retries.get(id)?.timer === timer) void this.refresh(id);
    }, delay);
    timer.unref?.();
    this.retries.set(id, { timer, delay });
  }

  private async evict(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    await stop(entry);
  }
}

async function stop(entry: Entry) {
  entry.stopped = true;
  await entry.gateway.stop();
}
