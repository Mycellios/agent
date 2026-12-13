import { createHash, createHmac } from "node:crypto";
import {
  DIRECT_SIGNALS_PER_SESSION,
  DIRECT_TICKET_TTL_MS,
  type DirectCapabilities,
  type DirectSignal,
  type DirectTicketClaims,
} from "../../../../contracts/direct-device-channel.js";
import {
  type DirectKeyPair,
  importDirectPrivateKey,
} from "../../../packages/contracts/src/direct-channel/crypto.js";

/** A PC that has not polled for this long is not reachable. */
export const DIRECT_PC_LEASE_MS = 90_000;
/** Open signaling sessions per account and per API instance. */
export const DIRECT_SESSIONS_PER_ACCOUNT = 4;
export const DIRECT_SESSIONS_MAX = 2_000;
export const DIRECT_PCS_PER_ACCOUNT = 8;
/** A signaling session lasts until its ticket expires, plus this grace for the last ICE candidates. */
const SESSION_GRACE_MS = 60_000;
const TURN_CREDENTIAL_TTL_S = 600;

export interface DirectIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface DirectChannelEnv {
  enabled: boolean;
  /** The API's ticket key; without it the feature stays unavailable. */
  signingKey(): Promise<(DirectKeyPair & { kid: string }) | null>;
  iceServers(userId: string, now: number): DirectIceServer[];
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => /^(?:stun|stuns|turn|turns):[^\s]{1,255}$/.test(entry));
}

/**
 * TURN credentials in the time-limited REST form (coturn `use-auth-secret`): the username
 * carries its expiry and an opaque account hash, the password is HMAC-SHA1 of it. The shared
 * secret never leaves the API.
 */
export function turnCredentials(
  secret: string,
  userId: string,
  now: number,
  ttlSeconds = TURN_CREDENTIAL_TTL_S,
) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiry}:${createHash("sha256").update(`mycellios-direct-turn\0${userId}`).digest("hex").slice(0, 16)}`;
  return { username, credential: createHmac("sha1", secret).update(username).digest("base64") };
}

/** Reads a PKCS#8 Ed25519 key: PEM, or the DER in base64/base64url. */
export function decodeDirectSigningKey(value: string): Uint8Array {
  const body = value.replace(/-----(?:BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}

/**
 * Operator configuration, all from the environment (secrets come from the vault, never code):
 * MYCELLIOS_DIRECT_CHANNEL=true turns it on; MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY is the
 * ticket key; MYCELLIOS_DIRECT_CHANNEL_STUN_URLS, MYCELLIOS_DIRECT_CHANNEL_TURN_URLS and
 * MYCELLIOS_DIRECT_CHANNEL_TURN_SECRET describe the ICE servers (comma-separated URLs).
 */
export function directChannelEnv(
  env: Record<string, string | undefined> = process.env,
): DirectChannelEnv {
  const enabled = env.MYCELLIOS_DIRECT_CHANNEL === "true";
  const rawKey = env.MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY?.trim();
  let loading: Promise<(DirectKeyPair & { kid: string }) | null> | undefined;
  const stun = list(env.MYCELLIOS_DIRECT_CHANNEL_STUN_URLS);
  const turn = list(env.MYCELLIOS_DIRECT_CHANNEL_TURN_URLS);
  const turnSecret = env.MYCELLIOS_DIRECT_CHANNEL_TURN_SECRET?.trim();
  return {
    enabled: enabled && Boolean(rawKey),
    signingKey: () => {
      if (!enabled || !rawKey) return Promise.resolve(null);
      loading ??= importDirectPrivateKey(decodeDirectSigningKey(rawKey))
        .then((pair) => ({
          ...pair,
          kid: createHash("sha256").update(pair.publicId).digest("hex").slice(0, 16),
        }))
        .catch(() => null);
      return loading;
    },
    iceServers: (userId, now) => [
      ...(stun.length ? [{ urls: stun }] : []),
      ...(turn.length && turnSecret
        ? [{ urls: turn, ...turnCredentials(turnSecret, userId, now) }]
        : []),
    ],
  };
}

export interface DirectPcOwner {
  userId: string;
  spaceId: string;
  sessionId: string;
}

interface PcEntry extends DirectPcOwner {
  deviceId: string;
  publicKey: string;
  caps: DirectCapabilities;
  seenAt: number;
  queue: DirectSignal[];
  wake?: () => void;
}

interface SignalSession {
  id: string;
  userId: string;
  pc: string;
  expiresAt: number;
  toPc: number;
  toClient: number;
  queue: DirectSignal[];
  wake?: () => void;
  closed: boolean;
}

export class DirectSignalError extends Error {
  constructor(
    readonly code:
      | "pc_unreachable"
      | "pc_ambiguous"
      | "session_unknown"
      | "too_many"
      | "unavailable",
    readonly status: 404 | 409 | 429 | 503,
  ) {
    super(code);
    this.name = "DirectSignalError";
  }
}

const pcKey = (userId: string, deviceId: string) => `${userId}\0${deviceId}`;

/**
 * In-memory signaling between an authenticated client and its account's online PC. It relays
 * SDP and ICE as opaque bounded strings and keeps nothing after a session ends; the session's
 * data channels are end-to-end encrypted (DTLS) and authenticated by device keys, so nothing the
 * channel carries passes through here. Like the Desktop relay, it lives in one API instance.
 */
export class DirectSignalingHub {
  private readonly pcs = new Map<string, PcEntry>();
  private readonly sessions = new Map<string, SignalSession>();
  constructor(private readonly now: () => number = Date.now) {}

  private sweep(): void {
    const now = this.now();
    for (const [key, pc] of this.pcs)
      if (now - pc.seenAt > DIRECT_PC_LEASE_MS) {
        pc.wake?.();
        this.pcs.delete(key);
      }
    for (const [id, session] of this.sessions)
      if (session.closed || session.expiresAt <= now) this.endSession(id);
  }

  private endSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.closed = true;
    session.queue.length = 0;
    session.wake?.();
    this.sessions.delete(id);
  }

  registerPc(
    owner: DirectPcOwner,
    input: { deviceId: string; publicKey: string; caps: DirectCapabilities },
  ): void {
    this.sweep();
    const key = pcKey(owner.userId, input.deviceId);
    const existing = this.pcs.get(key);
    if (
      !existing &&
      [...this.pcs.values()].filter((pc) => pc.userId === owner.userId).length >=
        DIRECT_PCS_PER_ACCOUNT
    )
      throw new DirectSignalError("too_many", 429);
    // A new sign-in or a new key replaces the entry: signals queued for the old one are dropped.
    if (
      existing &&
      (existing.sessionId !== owner.sessionId || existing.publicKey !== input.publicKey)
    ) {
      existing.wake?.();
      this.pcs.delete(key);
    }
    const entry = this.pcs.get(key);
    if (entry) {
      entry.seenAt = this.now();
      entry.caps = input.caps;
      entry.spaceId = owner.spaceId;
      return;
    }
    this.pcs.set(key, { ...owner, ...input, seenAt: this.now(), queue: [] });
  }

  leavePc(owner: DirectPcOwner, deviceId: string): void {
    const key = pcKey(owner.userId, deviceId);
    const pc = this.pcs.get(key);
    if (!pc || pc.sessionId !== owner.sessionId) return;
    pc.wake?.();
    this.pcs.delete(key);
    for (const [id, session] of this.sessions)
      if (session.userId === owner.userId && session.pc === deviceId) this.endSession(id);
  }

  /** The account's reachable PCs, for the client's picker. */
  onlinePcs(userId: string): { pcId: string; publicKey: string; caps: DirectCapabilities }[] {
    this.sweep();
    return [...this.pcs.values()]
      .filter((pc) => pc.userId === userId)
      .map((pc) => ({ pcId: pc.deviceId, publicKey: pc.publicKey, caps: { ...pc.caps } }));
  }

  /** The PC a ticket names: the one asked for, or the account's only online PC. */
  choosePc(userId: string, pcId?: string): { pcId: string; publicKey: string } {
    const online = this.onlinePcs(userId);
    const chosen = pcId
      ? online.find((pc) => pc.pcId === pcId)
      : online.length === 1
        ? online[0]
        : undefined;
    if (!chosen)
      throw new DirectSignalError(
        pcId || !online.length ? "pc_unreachable" : "pc_ambiguous",
        pcId || !online.length ? 404 : 409,
      );
    return chosen;
  }

  openSession(claims: Pick<DirectTicketClaims, "jti" | "sub" | "pc" | "exp">): void {
    this.sweep();
    if (this.sessions.size >= DIRECT_SESSIONS_MAX) throw new DirectSignalError("too_many", 429);
    if (
      [...this.sessions.values()].filter((s) => s.userId === claims.sub).length >=
      DIRECT_SESSIONS_PER_ACCOUNT
    )
      throw new DirectSignalError("too_many", 429);
    this.sessions.set(claims.jti, {
      id: claims.jti,
      userId: claims.sub,
      pc: claims.pc,
      closed: false,
      queue: [],
      toPc: 0,
      toClient: 0,
      expiresAt: Math.min(claims.exp, this.now() + DIRECT_TICKET_TTL_MS) + SESSION_GRACE_MS,
    });
  }

  private session(userId: string, id: string): SignalSession {
    this.sweep();
    const session = this.sessions.get(id);
    if (!session || session.userId !== userId) throw new DirectSignalError("session_unknown", 404);
    return session;
  }

  /** From the client to its session's PC. */
  clientSignal(userId: string, id: string, signal: Omit<DirectSignal, "session">): void {
    const session = this.session(userId, id);
    const pc = this.pcs.get(pcKey(userId, session.pc));
    if (!pc) throw new DirectSignalError("pc_unreachable", 404);
    if (
      ++session.toPc > DIRECT_SIGNALS_PER_SESSION ||
      pc.queue.length >= DIRECT_SIGNALS_PER_SESSION * 4
    )
      throw new DirectSignalError("too_many", 429);
    pc.queue.push({ session: id, ...signal });
    pc.wake?.();
    if (signal.kind === "bye") this.endSession(id);
  }

  /** From a PC to a session addressed to that PC of the same account. */
  pcSignal(
    owner: DirectPcOwner,
    deviceId: string,
    id: string,
    signal: Omit<DirectSignal, "session">,
  ): void {
    const pc = this.pcs.get(pcKey(owner.userId, deviceId));
    if (!pc || pc.sessionId !== owner.sessionId) throw new DirectSignalError("pc_unreachable", 404);
    const session = this.session(owner.userId, id);
    if (session.pc !== deviceId) throw new DirectSignalError("session_unknown", 404);
    if (++session.toClient > DIRECT_SIGNALS_PER_SESSION)
      throw new DirectSignalError("too_many", 429);
    session.queue.push({ session: id, ...signal });
    session.wake?.();
    if (signal.kind === "bye") {
      // Deliver the bye, then forget the session once the client has read it (or it expires).
      session.expiresAt = Math.min(session.expiresAt, this.now() + 5_000);
    }
  }

  private async wait(
    read: () => DirectSignal[] | null,
    setWake: (wake: (() => void) | undefined) => void,
    signal: AbortSignal,
    waitMs: number,
  ) {
    const first = read();
    if (first === null || first.length || waitMs <= 0) return first ?? [];
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        setWake(undefined);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      signal.addEventListener("abort", done, { once: true });
      setWake(done);
    });
    return read() ?? [];
  }

  /** The PC's pending signals, waiting up to waitMs for the first one; renews its lease. */
  async pcPoll(
    owner: DirectPcOwner,
    deviceId: string,
    signal: AbortSignal,
    waitMs: number,
  ): Promise<DirectSignal[]> {
    const key = pcKey(owner.userId, deviceId);
    const pc = this.pcs.get(key);
    if (!pc || pc.sessionId !== owner.sessionId) throw new DirectSignalError("pc_unreachable", 404);
    pc.seenAt = this.now();
    pc.wake?.();
    return this.wait(
      () => (this.pcs.get(key) === pc ? pc.queue.splice(0) : null),
      (wake) => (pc.wake = wake),
      signal,
      waitMs,
    );
  }

  /** The client's pending signals for one session. */
  async clientPoll(
    userId: string,
    id: string,
    signal: AbortSignal,
    waitMs: number,
  ): Promise<DirectSignal[]> {
    const session = this.session(userId, id);
    session.wake?.();
    return this.wait(
      () => (session.closed && !session.queue.length ? null : session.queue.splice(0)),
      (wake) => (session.wake = wake),
      signal,
      waitMs,
    );
  }

  /** Counts for tests and diagnostics; never contents. */
  stats(): { pcs: number; sessions: number; queued: number } {
    let queued = 0;
    for (const pc of this.pcs.values()) queued += pc.queue.length;
    for (const session of this.sessions.values()) queued += session.queue.length;
    return { pcs: this.pcs.size, sessions: this.sessions.size, queued };
  }

  close(): void {
    for (const pc of this.pcs.values()) pc.wake?.();
    for (const id of [...this.sessions.keys()]) this.endSession(id);
    this.pcs.clear();
  }
}
