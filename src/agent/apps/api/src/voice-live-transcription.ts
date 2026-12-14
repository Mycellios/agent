import { ORPCError } from "@orpc/server";
import { upgradeWebSocket } from "@hono/node-server";
import type { LiveTranscriptionHandlers, LiveTranscriptionSession } from "@mycellios/adapter-kit";
import { createLiveTranscriptionProvider, isLiveTranscriptionProviderId } from "@mycellios/adapters";
import type { Actor, LiveErrorCode, LiveServerMessage, LiveTranscriptionStatus, VoiceCredential } from "@mycellios/contracts";
import {
  LIVE_CLOSE,
  LIVE_LIMITS,
  LIVE_TRANSCRIPTION_PATH,
  LIVE_TRANSCRIPTION_PROTOCOL_VERSION,
  LIVE_TRANSCRIPTION_STATUS_PATH,
} from "@mycellios/contracts";
import { isVocabularyEcho } from "@mycellios/core";
import { HEADER_PREFIX, legacyHeaderName } from "@mycellios/core/legacy-env";
import {
  deleteUnreferencedCredentialSecret,
  findNewestUserVoiceCredential,
  newestVoiceCredentialOrder,
  Prisma,
  runAsTenant,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { Hono } from "hono";
import { withSerializableRetry } from "./serializable-retry.js";
import { loadVoiceCredential, transcriptionHints, voiceContext, type VoiceDeps } from "./voice.js";

export { LIVE_LIMITS, LIVE_TRANSCRIPTION_PATH };

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** An admitted request that never completes its upgrade gives its slot back after this. */
const UPGRADE_SLOT_TIMEOUT_MS = 15_000;

type Limits = typeof LIVE_LIMITS;

export async function liveTranscriptionStatus(
  deps: VoiceDeps,
  actor: Actor,
): Promise<LiveTranscriptionStatus> {
  if (!deps.env?.liveTranscription) return { enabled: false, provider: null, connected: false };
  // Presence only: the key is never decrypted to answer a status read.
  const row = await findNewestUserVoiceCredential(deps.prisma, actor.userId, "gemini");
  return { enabled: true, provider: "gemini", connected: Boolean(row) };
}

/**
 * Checks that need no database: the upgrade itself, the protocol version, the identifiers
 * and the Origin (the defence against another site opening this socket with the person's
 * cookies). A refusal is a plain HTTP status, before any socket or upstream exists.
 */
export function liveUpgradeRefusal(
  req: { headers: Headers; url: string },
  trustedOrigin: (origin: string) => boolean,
): { status: number; error: string } | null {
  const connectionTokens = (req.headers.get("connection") ?? "")
    .toLowerCase()
    .split(",")
    .map((token) => token.trim());
  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket" || !connectionTokens.includes("upgrade")) {
    return { status: 426, error: "Upgrade Required" };
  }
  let params: URLSearchParams;
  try {
    params = new URL(req.url, "http://localhost").searchParams;
  } catch {
    return { status: 400, error: "Invalid request." };
  }
  const bot = params.get("bot");
  const space = params.get("space");
  if (
    params.get("v") !== String(LIVE_TRANSCRIPTION_PROTOCOL_VERSION) ||
    !bot ||
    !ID_PATTERN.test(bot) ||
    (space !== null && !ID_PATTERN.test(space))
  ) {
    return { status: 400, error: "Invalid request." };
  }
  const origin = req.headers.get("origin");
  if (!origin || origin === "null" || !trustedOrigin(origin)) {
    return { status: 403, error: "Forbidden" };
  }
  return null;
}

/**
 * Stores the person's Gemini key in the voice credential table without making it a
 * voice: no default preference, no Space setting, never used to speak or to record a note.
 */
export async function persistLiveTranscriptionCredential(
  deps: VoiceDeps,
  actor: Actor,
  input: { provider: "gemini"; plaintext: string; signal?: AbortSignal },
): Promise<VoiceCredential> {
  if (!deps.env?.liveTranscription) {
    throw new ORPCError("BAD_REQUEST", { message: "Live transcription is not enabled." });
  }
  if (!isLiveTranscriptionProviderId(input.provider)) {
    throw new ORPCError("BAD_REQUEST", { message: "Unknown voice provider." });
  }
  const plaintext = input.plaintext.trim();
  if (plaintext.length < 8) throw new ORPCError("BAD_REQUEST", { message: "Enter an API key." });
  const verified = await createLiveTranscriptionProvider(input.provider).verify(
    plaintext,
    voiceContext(actor, input.signal),
  );
  if (!verified.ok) {
    throw new ORPCError("BAD_REQUEST", { message: verified.message ?? "That key was rejected." });
  }
  const stored = await deps.secrets.put(plaintext, voiceContext(actor, input.signal));
  const credential = await withSerializableRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        const existing = await tx.userVoiceCredential.findFirst({
          where: { userId: actor.userId, provider: input.provider },
          orderBy: newestVoiceCredentialOrder,
        });
        const secret = await tx.secret.create({
          data: { id: stored.id, userId: actor.userId, spaceId: null, kind: "voice", ciphertext: stored.ciphertext },
        });
        const saved = existing
          ? await tx.userVoiceCredential.update({ where: { id: existing.id }, data: { secretId: secret.id } })
          : await tx.userVoiceCredential.create({
              data: { userId: actor.userId, provider: input.provider, secretId: secret.id },
            });
        if (existing) {
          await deleteUnreferencedCredentialSecret(tx, {
            credentialKind: "voice",
            credentialId: existing.id,
            secretId: existing.secretId,
          });
        }
        return saved;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
  return {
    id: credential.id,
    provider: "gemini",
    hasKey: true,
    isDefault: false,
    voiceId: "",
    speechModel: "",
    transcribe: true,
    endpoint: "",
    ttsModel: "",
    sttModel: "",
  };
}

type RelayInput = {
  /** Opens the provider session; the relay calls it once, when the browser socket opens. */
  open: (handlers: LiveTranscriptionHandlers) => LiveTranscriptionSession;
  send: (message: LiveServerMessage) => void;
  close: (code: number) => void;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** True for text the model made up from its own hints. */
  isEcho?: (text: string) => boolean;
  onClosed?: (outcome: { outcome: string; durationMs: number; turns: number }) => void;
  limits?: Limits;
};

const FAILURE_CLOSE: Record<string, number> = { session_limit: LIVE_CLOSE.sessionLimit };

/** One browser connection: validates every frame, paces the audio and relays the provider. */
export class LiveTranscriptionRelay {
  private readonly limits: Limits;
  private readonly startedAt: number;
  private session: LiveTranscriptionSession | undefined;
  private ready = false;
  private done = false;
  private ending = false;
  private turn = 1;
  private turnsDone = 0;
  private bucket: number;
  private bucketAt: number;
  private textFrames: number[] = [];
  private lastPartialAt = Number.NEGATIVE_INFINITY;
  private pendingPartial: string | undefined;
  private partialTimer: unknown;
  private idleTimer: unknown;
  private keepaliveTimer: unknown;
  private sessionTimer: unknown;

  constructor(private readonly input: RelayInput) {
    this.limits = input.limits ?? LIVE_LIMITS;
    this.startedAt = input.now();
    this.bucket = this.limits.rateCapacityBytes;
    this.bucketAt = this.startedAt;
    this.sessionTimer = input.setTimer(
      () => this.terminate(LIVE_CLOSE.sessionLimit, "session_limit", "session_limit"),
      this.limits.maxSessionMs,
    );
    try {
      this.session = input.open({
        onReady: () => this.onReady(),
        onPartial: (text) => this.onPartial(text),
        onFinal: (text, language) => this.onFinal(text, language),
        onClose: (failure) => this.onUpstreamClosed(failure),
      });
    } catch {
      this.terminate(LIVE_CLOSE.upstream, "upstream_unavailable", "upstream_unavailable");
    }
  }

  clientMessage(data: string | ArrayBuffer): void {
    if (this.done) return;
    if (typeof data === "string") return this.textFrame(data);
    this.audioFrame(data);
  }

  clientClosed(): void {
    this.finishWith("client_closed");
  }

  /** True once the relay ended, including a provider that failed while it was built. */
  get finished(): boolean {
    return this.done;
  }

  shutdown(code: number): void {
    if (this.done) return;
    this.terminate(code, code === LIVE_CLOSE.serverRestart ? "server_restart" : undefined, "shutdown");
  }

  private textFrame(data: string) {
    const now = this.input.now();
    if (Buffer.byteLength(data, "utf8") > this.limits.maxTextFrameBytes) {
      return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    }
    this.textFrames = this.textFrames.filter((at) => now - at < 1_000);
    this.textFrames.push(now);
    if (this.textFrames.length > this.limits.maxTextFramesPerSecond) {
      return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    }
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    }
    const keys = message && typeof message === "object" ? Object.keys(message) : [];
    if (!message || (message as { type?: unknown }).type !== "end" || keys.length !== 1) {
      return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    }
    if (!this.ready) return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    if (this.ending) return;
    this.ending = true;
    // The provider now settles the turn: the quiet wait is not idleness.
    this.armIdle();
    this.session?.end();
  }

  private audioFrame(data: ArrayBuffer) {
    const bytes = data.byteLength;
    if (!this.ready) return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    if (bytes > this.limits.maxFrameBytes) {
      return this.terminate(LIVE_CLOSE.frameTooLarge, "frame_too_large", "frame_too_large");
    }
    if (bytes < this.limits.minFrameBytes || bytes % 2 !== 0) {
      return this.terminate(LIVE_CLOSE.protocol, "protocol", "protocol");
    }
    const now = this.input.now();
    this.bucket = Math.min(
      this.limits.rateCapacityBytes,
      this.bucket + ((now - this.bucketAt) / 1_000) * this.limits.rateRefillBytesPerSecond,
    );
    this.bucketAt = now;
    if (bytes > this.bucket) return this.terminate(LIVE_CLOSE.rate, "rate_exceeded", "rate_exceeded");
    this.bucket -= bytes;
    this.armIdle();
    // After "end" the provider is settling the turn; late audio is not part of it.
    if (this.ending) return;
    this.session?.sendAudio(new Uint8Array(data));
  }

  private onReady() {
    if (this.done || this.ready) return;
    this.ready = true;
    this.send({ type: "ready", v: 1, maxSessionMs: this.limits.maxSessionMs });
    this.armIdle();
    this.armKeepalive();
  }

  private onPartial(text: string) {
    if (this.done || !this.ready) return;
    this.pendingPartial = text;
    this.flushPartial();
  }

  private flushPartial() {
    if (this.pendingPartial === undefined || this.done) return;
    const wait = this.lastPartialAt + this.limits.partialIntervalMs - this.input.now();
    if (wait > 0) {
      if (this.partialTimer === undefined) {
        this.partialTimer = this.input.setTimer(() => {
          this.partialTimer = undefined;
          this.flushPartial();
        }, wait);
      }
      return;
    }
    const text = this.pendingPartial;
    this.pendingPartial = undefined;
    this.lastPartialAt = this.input.now();
    this.send({ type: "partial", turn: this.turn, text: this.clip(text) });
  }

  private onFinal(text: string, language?: string) {
    if (this.done || !this.ready) return;
    this.pendingPartial = undefined;
    if (this.partialTimer !== undefined) this.input.clearTimer(this.partialTimer);
    this.partialTimer = undefined;
    const spoken = this.input.isEcho?.(text) ? "" : this.clip(text);
    this.send({ type: "final", turn: this.turn, text: spoken, ...(language ? { language } : {}) });
    this.turn += 1;
    this.turnsDone += 1;
    this.ending = false;
  }

  private onUpstreamClosed(failure?: string) {
    if (this.done) return;
    const code = failure ?? "upstream_closed";
    this.terminate(FAILURE_CLOSE[code] ?? LIVE_CLOSE.upstream, code as LiveErrorCode, code);
  }

  private clip(text: string) {
    return text.length > this.limits.maxTextChars ? text.slice(0, this.limits.maxTextChars) : text;
  }

  private send(message: LiveServerMessage) {
    try {
      this.input.send(message);
    } catch {
      // The browser socket is gone; its close event ends the relay.
    }
  }

  private armIdle() {
    if (this.idleTimer !== undefined) this.input.clearTimer(this.idleTimer);
    this.idleTimer = this.input.setTimer(
      () => this.terminate(LIVE_CLOSE.idle, "idle", "idle"),
      this.limits.idleMs,
    );
  }

  private armKeepalive() {
    this.keepaliveTimer = this.input.setTimer(() => {
      if (this.done) return;
      this.send({ type: "keepalive" });
      this.armKeepalive();
    }, this.limits.keepaliveMs);
  }

  /** Ends the relay: an optional error message first, then the close frame. */
  private terminate(code: number, error: LiveErrorCode | undefined, outcome: string) {
    if (this.done) return;
    if (error) this.send({ type: "error", code: error });
    this.finishWith(outcome);
    try {
      this.input.close(code);
    } catch {
      // already closed
    }
  }

  private finishWith(outcome: string) {
    if (this.done) return;
    this.done = true;
    for (const handle of [this.partialTimer, this.idleTimer, this.keepaliveTimer, this.sessionTimer]) {
      if (handle !== undefined) this.input.clearTimer(handle);
    }
    try {
      this.session?.close();
    } catch {
      // already closed
    }
    this.input.onClosed?.({
      outcome,
      durationMs: Math.max(0, this.input.now() - this.startedAt),
      turns: this.turnsDone,
    });
  }
}

export type LiveTranscriptionRouteDeps = VoiceDeps & {
  trustedOrigin: (origin: string) => boolean;
  createProvider?: typeof createLiveTranscriptionProvider;
};

/** The person's Space, taken from the query as the socket cannot carry the Space header. */
export function withQuerySpace(request: Request): Request {
  const space = new URL(request.url).searchParams.get("space");
  if (space === null || !ID_PATTERN.test(space)) return request;
  const headers = new Headers(request.headers);
  headers.delete(legacyHeaderName("space-id"));
  headers.set(`${HEADER_PREFIX}space-id`, space);
  return new Request(request.url, { headers });
}

export function mountLiveTranscriptionRoutes(
  app: Hono,
  deps: LiveTranscriptionRouteDeps,
  authenticate: (request: Request) => Promise<Actor | null>,
): { closeAll(code?: number): void } {
  const config = deps.env?.liveTranscription;
  const relays = new Set<LiveTranscriptionRelay>();
  const perUser = new Map<string, number>();
  let total = 0;
  const createProvider = deps.createProvider ?? createLiveTranscriptionProvider;

  app.get(LIVE_TRANSCRIPTION_STATUS_PATH, async (c) => {
    const actor = await authenticate(withQuerySpace(c.req.raw));
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const status = await runAsTenant(actor, () => liveTranscriptionStatus(deps, actor));
    return c.json(status, 200, { "cache-control": "private, no-store" });
  });

  if (config) {
    app.get(LIVE_TRANSCRIPTION_PATH, async (c) => {
      const refused = liveUpgradeRefusal({ headers: c.req.raw.headers, url: c.req.url }, deps.trustedOrigin);
      if (refused) return c.json({ error: refused.error }, refused.status as 400);
      const request = withQuerySpace(c.req.raw);
      const actor = await authenticate(request);
      if (!actor) return c.json({ error: "Unauthorized" }, 401);
      const botId = new URL(c.req.url).searchParams.get("bot") as string;
      const owned = await runAsTenant(actor, () =>
        deps.prisma.bot.findFirst({
          where: { id: botId, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
          select: { id: true },
        }),
      );
      if (!owned) return c.json({ error: "Not found" }, 404);
      let loaded: Awaited<ReturnType<typeof loadVoiceCredential>>;
      try {
        loaded = await runAsTenant(actor, () => loadVoiceCredential(deps, actor, config.provider));
      } catch {
        loaded = null;
      }
      if (!loaded) return c.json({ error: "Connect a Google Gemini key first." }, 409);
      const apiKey = loaded.apiKey;
      const context = voiceContext(actor);
      // Slow reads happen before a slot is held, so the upgrade window below is only the
      // time the browser needs to complete the handshake.
      const vocabulary = await runAsTenant(actor, () => transcriptionHints(deps, actor, botId));
      if ((perUser.get(actor.userId) ?? 0) >= LIVE_LIMITS.maxConcurrentPerUser) {
        return c.json({ error: "Too many live sessions." }, 429);
      }
      if (total >= LIVE_LIMITS.maxConcurrentPerProcess) {
        return c.json({ error: "Live transcription is busy." }, 503);
      }
      // The slot is held from admission; a request that never upgrades gives it back.
      let released = false;
      let slotTimer: ReturnType<typeof setTimeout> | undefined;
      const release = () => {
        if (released) return;
        released = true;
        if (slotTimer !== undefined) clearTimeout(slotTimer);
        slotTimer = undefined;
        total -= 1;
        const left = (perUser.get(actor.userId) ?? 1) - 1;
        if (left > 0) perUser.set(actor.userId, left);
        else perUser.delete(actor.userId);
      };
      total += 1;
      perUser.set(actor.userId, (perUser.get(actor.userId) ?? 0) + 1);
      slotTimer = setTimeout(release, UPGRADE_SLOT_TIMEOUT_MS);
      slotTimer.unref?.();
      let relay: LiveTranscriptionRelay | undefined;
      try {
        const response = await upgradeWebSocket(
          c,
          {
            onOpen: (_event, ws) => {
              if (released) {
                // The upgrade window passed and the slot was given back: no upstream.
                ws.close(LIVE_CLOSE.serverRestart);
                return;
              }
              if (slotTimer !== undefined) clearTimeout(slotTimer);
              slotTimer = undefined;
              const created = new LiveTranscriptionRelay({
                open: (handlers) =>
                  createProvider(config.provider).open(
                    { apiKey, model: config.model, vocabulary, languageCodes: [] },
                    handlers,
                    context,
                  ),
                send: (message) => ws.send(JSON.stringify(message)),
                close: (code) => ws.close(code),
                now: Date.now,
                setTimer: (callback, ms) => setTimeout(callback, ms),
                clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
                isEcho: (text) => isVocabularyEcho(text, vocabulary),
                onClosed: ({ outcome, durationMs, turns }) => {
                  if (relay) relays.delete(relay);
                  release();
                  getLogger().info("voice.live_transcription.closed", {
                    outcome,
                    duration_ms: durationMs,
                    turns,
                  });
                },
              });
              relay = created;
              // A provider that failed while the relay was built already ended it.
              if (created.finished) relays.delete(created);
              else relays.add(created);
            },
            onMessage: (event) => {
              const data = event.data;
              if (typeof data === "string" || data instanceof ArrayBuffer) relay?.clientMessage(data);
            },
            onClose: () => {
              if (relay) relay.clientClosed();
              else release();
            },
            onError: () => {
              if (relay) relay.clientClosed();
              else release();
            },
          },
          {
            onError: () => {
              if (relay) relay.clientClosed();
              else release();
            },
          },
        );
        if (response.status !== 200) release();
        return response;
      } catch (error) {
        release();
        throw error;
      }
    });
  }

  return {
    closeAll(code = LIVE_CLOSE.serverRestart) {
      for (const relay of [...relays]) relay.shutdown(code);
    },
  };
}
