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
import {
  parseWhatsAppAgentCursor,
  WHATSAPP_AGENT_HEAD_CURSOR,
  WHATSAPP_AGENT_POLL_SECONDS,
  WhatsAppAgentApi,
  WhatsAppAgentApiError,
} from "./api.js";
import { WHATSAPP_AGENT_FILE_MAX_BYTES } from "./media.js";
import { whatsappAgentMessages } from "./messages.js";
import { parseWhatsAppAgentCredential, WHATSAPP_AGENT_PROVIDER } from "./surface.js";

const RECONCILE_MS = 60_000;
/** Polls per key are rate limited, so two polls are never closer than this. */
const MIN_POLL_GAP_MS = 4_000;
const CONFLICT_WAIT_MS = 60_000;
const RATE_LIMIT_WAIT_MS = 60_000;
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
/** After this many failed deliveries of one page, it is skipped rather than blocking the agent. */
const SINK_FAILURES_BEFORE_SKIP = 5;
const START_RETRY_MS = 5_000;
const RECENT_MESSAGE_IDS = 512;

export interface WhatsAppAgentPollTimings {
  reconcileMs: number;
  minPollGapMs: number;
  pollSeconds: number;
  conflictWaitMs: number;
  rateLimitWaitMs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
}

type Store = Pick<
  MessagingInstallations,
  "sealedTargets" | "getById" | "isActive" | "onChange" | "pollCursor" | "savePollCursor"
>;

/** How the server's polling of one agent stands. */
export type WhatsAppAgentPollState = "connecting" | "connected" | "limited" | "refused";

type Entry = {
  installation: Pick<
    MessagingInstallation,
    "id" | "provider" | "workspaceId" | "spaceId" | "botId"
  >;
  sealedDigest: string;
  keyDigest: string;
  api: WhatsAppAgentApi;
  abort: AbortController;
  loop: Promise<void>;
  state: WhatsAppAgentPollState;
  recent: Set<string>;
  stopped: boolean;
};

/**
 * Polling for people's own WhatsApp agents (specs/whatsapp-agent-platform/spec.md). Only the
 * process that holds the inbound sink (the API) creates this; it wraps the messaging surface
 * and passes everything else through, like DiscordInstalledGateways.
 *
 * One long-poll loop per installation: started when an agent is connected and by a reconcile
 * every minute (which also sees changes made by another API process), restarted when the sealed
 * key changes, stopped on removal. The saved offset moves forward only after the sink took the
 * page, with a compare-and-swap against the stored value. A key WhatsApp refuses stops the loop
 * until a new key is sealed. Logs carry the installation id and status only, never the key.
 */
export class WhatsAppAgentPollers implements MessagingSurface {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  /** Installations whose key WhatsApp refused, by sealed digest; retried after it changes. */
  private readonly refused = new Map<string, string>();
  private readonly timings: WhatsAppAgentPollTimings;
  private sink: ((event: MessagingInboundEvent) => Promise<void>) | undefined;
  private reconcileTimer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly store: Store,
    private readonly inner: MessagingSurface,
    private readonly options: {
      fetch?: typeof fetch;
      timings?: Partial<WhatsAppAgentPollTimings>;
      now?: () => number;
    } = {},
  ) {
    this.timings = {
      reconcileMs: RECONCILE_MS,
      minPollGapMs: MIN_POLL_GAP_MS,
      pollSeconds: WHATSAPP_AGENT_POLL_SECONDS,
      conflictWaitMs: CONFLICT_WAIT_MS,
      rateLimitWaitMs: RATE_LIMIT_WAIT_MS,
      backoffBaseMs: BACKOFF_BASE_MS,
      backoffMaxMs: BACKOFF_MAX_MS,
      ...options.timings,
    };
    this.unsubscribe = store.onChange((id) => {
      if (!this.reconcileTimer) return;
      // A connect, rotation or removal is the owner acting: a refused key gets another try.
      this.refused.delete(id);
      void this.refresh(id);
    });
  }

  describe() {
    return this.inner.describe();
  }
  platforms() {
    return this.inner.platforms();
  }
  handleWebhook(provider: string, request: Request) {
    // Nothing is delivered by webhook to a WhatsApp agent; its installations answer 404.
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
      this.reconcileTimer = setInterval(() => void this.reconcile(), this.timings.reconcileMs);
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
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    await Promise.allSettled([...this.pending.values()]);
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => stop(entry)));
    await this.inner.shutdown?.();
  }

  /** True while this installation's polling runs here. */
  isLive(id: string): boolean {
    return this.entries.has(id);
  }

  /** What the owner sees for one agent: polling state, "refused" once WhatsApp rejects the key. */
  state(id: string): WhatsAppAgentPollState {
    const entry = this.entries.get(id);
    if (entry) return entry.state;
    return this.refused.has(id) ? "refused" : "connecting";
  }

  /** Starts what is connected and not running, restarts rotated keys, stops what was removed. */
  async reconcile() {
    if (this.stopped) return;
    let targets: Array<{ id: string; sealedDigest: string }>;
    try {
      targets = await this.store.sealedTargets();
    } catch {
      getLogger().warn("whatsapp agents could not be listed; retrying later");
      return;
    }
    const wanted = new Set(targets.map((target) => target.id));
    for (const id of this.refused.keys()) if (!wanted.has(id)) this.refused.delete(id);
    await Promise.all([
      ...targets.map(async ({ id, sealedDigest }) => {
        if (this.entries.get(id)?.sealedDigest === sealedDigest) return;
        if (this.refused.get(id) === sealedDigest || this.retries.has(id)) return;
        await this.refresh(id, sealedDigest);
      }),
      ...[...this.entries.keys()].filter((id) => !wanted.has(id)).map((id) => this.refresh(id)),
    ]);
  }

  /** Brings one installation in line with the store; calls for one id run in order. */
  refresh(id: string, sealedDigest?: string): Promise<void> {
    const next = (this.pending.get(id) ?? Promise.resolve())
      .then(() => this.apply(id, sealedDigest))
      .catch(() => undefined)
      .finally(() => {
        if (this.pending.get(id) === next) this.pending.delete(id);
      });
    this.pending.set(id, next);
    return next;
  }

  private async apply(id: string, sealedHint?: string) {
    if (this.stopped) return;
    const retry = this.retries.get(id);
    if (retry) clearTimeout(retry);
    this.retries.delete(id);
    let installation: MessagingInstallation | null;
    try {
      installation = await this.store.getById(id);
    } catch {
      this.scheduleRetry(id);
      return;
    }
    if (!installation || installation.provider !== WHATSAPP_AGENT_PROVIDER) {
      this.refused.delete(id);
      await this.evict(id);
      return;
    }
    let apiKey: string;
    try {
      apiKey = parseWhatsAppAgentCredential(installation.credential).apiKey;
    } catch {
      this.refused.set(
        id,
        installation.sealedDigest ?? sealedHint ?? credentialDigest(installation.credential),
      );
      getLogger().warn("whatsapp agent credential is unreadable", {
        "whatsapp-agent.installation": id,
      });
      await this.evict(id);
      return;
    }
    const sealedDigest =
      installation.sealedDigest ?? sealedHint ?? credentialDigest(installation.credential);
    const keyDigest = credentialDigest(apiKey);
    const current = this.entries.get(id);
    // A refused entry has no running loop: the same key pasted again starts a fresh one.
    if (current && current.keyDigest === keyDigest && current.state !== "refused") {
      current.sealedDigest = sealedDigest;
      return;
    }
    await this.evict(id);
    if (this.stopped || this.refused.get(id) === sealedDigest) return;
    this.refused.delete(id);
    const abort = new AbortController();
    const entry: Entry = {
      installation: {
        id: installation.id,
        provider: installation.provider,
        workspaceId: installation.workspaceId,
        spaceId: installation.spaceId,
        botId: installation.botId,
      },
      sealedDigest,
      keyDigest,
      api: new WhatsAppAgentApi(apiKey, this.options.fetch),
      abort,
      loop: Promise.resolve(),
      state: "connecting",
      recent: new Set(),
      stopped: false,
    };
    this.entries.set(id, entry);
    entry.loop = this.run(entry).catch(() => {
      getLogger().error("whatsapp agent polling stopped unexpectedly", {
        "whatsapp-agent.installation": id,
      });
    });
  }

  private async run(entry: Entry) {
    const { id } = entry.installation;
    // The raw saved value: compare-and-swap names exactly what was read, even when unusable.
    let stored: string | null = null;
    let loaded = false;
    let first = true;
    let failures = 0;
    let sinkFailures = { cursor: "", count: 0 };
    while (!entry.stopped) {
      const startedAt = this.now();
      let waitMs = 0;
      try {
        if (!loaded) {
          stored = await this.store.pollCursor(id);
          loaded = true;
        }
        const position = parseWhatsAppAgentCursor(stored);
        if (position.kind === "none") {
          // No usable place yet: learn where "now" is and answer nothing before it. A queue that
          // is empty now still gets a place (the head marker), so the first message is read.
          const probe = await entry.api.updates({ timeoutSeconds: 0, signal: entry.abort.signal });
          const next =
            probe.nextOffset === null ? WHATSAPP_AGENT_HEAD_CURSOR : String(probe.nextOffset);
          if (await this.store.savePollCursor(id, stored, next)) stored = next;
          else loaded = false;
          entry.state = "connected";
          failures = 0;
        } else {
          const offset = position.kind === "offset" ? position.offset : undefined;
          const page = await entry.api.updates({
            ...(offset === undefined ? {} : { offset }),
            // From the head marker every poll waits, so a message is never missed between polls.
            timeoutSeconds: offset !== undefined && first ? 0 : this.timings.pollSeconds,
            signal: entry.abort.signal,
          });
          first = false;
          entry.state = "connected";
          failures = 0;
          if (entry.stopped) return;
          let advance = page.body === null;
          if (page.body !== null) {
            if (page.nextOffset === null) throw new Error("WhatsApp agent page has no offset");
            if (!(await this.store.isActive(id))) {
              void this.refresh(id);
              return;
            }
            const delivery = await this.deliver(entry, page.body);
            if (delivery === "stopped") return;
            if (delivery === "held") {
              // No consumer yet: this is not a failed page, so it is never counted or skipped.
              waitMs = this.backoff(0);
            } else if (delivery === "failed") {
              sinkFailures =
                sinkFailures.cursor === stored
                  ? { cursor: stored ?? "", count: sinkFailures.count + 1 }
                  : { cursor: stored ?? "", count: 1 };
              if (sinkFailures.count < SINK_FAILURES_BEFORE_SKIP) {
                waitMs = this.backoff(sinkFailures.count - 1);
              } else {
                getLogger().error("whatsapp agent page skipped after repeated delivery failures", {
                  "whatsapp-agent.installation": id,
                });
                advance = true;
              }
            } else {
              advance = true;
            }
          }
          if (
            advance &&
            page.nextOffset !== null &&
            (offset === undefined || page.nextOffset > offset)
          ) {
            const next = String(page.nextOffset);
            if (await this.store.savePollCursor(id, stored, next)) {
              stored = next;
              sinkFailures = { cursor: "", count: 0 };
            } else {
              loaded = false;
            }
          }
        }
      } catch (error) {
        if (entry.stopped) return;
        const failed = error instanceof WhatsAppAgentApiError ? error : null;
        if (failed?.refused) {
          this.refused.set(id, entry.sealedDigest);
          entry.state = "refused";
          getLogger().warn("whatsapp refused an owner's agent key", {
            "whatsapp-agent.installation": id,
          });
          // Keep the entry so the owner sees "refused" until a new key replaces it.
          return;
        }
        if (failed?.replaced) {
          entry.state = "limited";
          waitMs = this.timings.conflictWaitMs;
        } else if (failed?.rateLimited) {
          entry.state = "limited";
          waitMs = Math.max(this.timings.rateLimitWaitMs, failed.retryAfterMs ?? 0);
        } else {
          entry.state = "connecting";
          waitMs = this.backoff(failures);
          failures++;
        }
        getLogger().warn("whatsapp agent poll failed; waiting", {
          "whatsapp-agent.installation": id,
          ...(failed ? { "whatsapp-agent.status": failed.status } : {}),
        });
      }
      // Another process may have moved the saved place while this one waited.
      if (waitMs > 0) loaded = false;
      const gap = Math.max(waitMs, this.timings.minPollGapMs - (this.now() - startedAt));
      if (gap > 0) await sleep(gap, entry.abort.signal);
    }
  }

  /**
   * Delivers one page in order. "failed" leaves the offset where it was so the page is retried;
   * "held" means nobody is consuming yet; "stopped" means the agent was removed mid-page.
   */
  private async deliver(
    entry: Entry,
    body: unknown,
  ): Promise<"delivered" | "failed" | "held" | "stopped"> {
    const { installation } = entry;
    const events = whatsappAgentMessages(body, {
      workspaceId: installation.workspaceId,
      fetchMedia: (mediaId) => entry.api.media(mediaId, WHATSAPP_AGENT_FILE_MAX_BYTES),
      ...(this.options.now ? { now: this.options.now() } : {}),
    });
    for (const event of events) {
      // Without a consumer nothing may be marked as delivered.
      if (!this.sink) return "held";
      if (entry.stopped) return "stopped";
      if (entry.recent.has(event.handle)) continue;
      try {
        await this.sink({
          ...scopeMessage(installation, event, true),
          installationOwnerOnly: true,
        });
      } catch {
        // Content and ids stay out of this log.
        getLogger().warn("whatsapp agent message was not processed", {
          "whatsapp-agent.installation": installation.id,
        });
        return "failed";
      }
      entry.recent.add(event.handle);
      if (entry.recent.size > RECENT_MESSAGE_IDS)
        entry.recent.delete(entry.recent.values().next().value!);
    }
    return entry.stopped ? "stopped" : "delivered";
  }

  private backoff(failures: number): number {
    return Math.min(
      this.timings.backoffMaxMs,
      this.timings.backoffBaseMs * 2 ** Math.min(failures, 5),
    );
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private scheduleRetry(id: string) {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      if (this.retries.get(id) === timer) void this.refresh(id);
    }, START_RETRY_MS);
    timer.unref?.();
    this.retries.set(id, timer);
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
  entry.abort.abort();
  await entry.loop;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
