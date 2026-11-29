import { getLogger } from "@mycellios/logging";

/** One live gateway connection; text frames only (JSON encoding, no compression). */
export interface DiscordGatewaySocket {
  send(data: string): void;
  close(code: number): void;
}

export type DiscordGatewayConnect = (
  url: string,
  handlers: { message(data: string): void; close(code: number): void },
) => DiscordGatewaySocket;

/** GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES. Without MESSAGE_CONTENT only DMs and mentions carry text. */
export const DISCORD_GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 12);
const MAX_FRAME_CHARS = 4 * 1024 * 1024;
/** Close codes after which reconnecting cannot help: bad token, bad shard, disallowed intents. */
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** Close codes after which the session cannot be resumed. */
const FRESH_SESSION_CLOSE_CODES = new Set([4007, 4009]);
/** Any code other than 1000/1001 keeps the session resumable on Discord's side. */
const RESUME_CLOSE = 4000;
const MAX_BACKOFF_MS = 60_000;

const defaultConnect: DiscordGatewayConnect = (url, handlers) => {
  const socket = new WebSocket(url);
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") handlers.message(event.data);
  });
  socket.addEventListener("close", (event) => handlers.close(event.code));
  // An error is always followed by close, which owns the reconnect.
  socket.addEventListener("error", () => undefined);
  return {
    send: (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    close: (code) => {
      try {
        socket.close(code);
      } catch {
        /* already closing */
      }
    },
  };
};

/**
 * Discord gateway client: identify, heartbeat with zombie detection, resume after a cut (Discord
 * replays missed events, which the adapter drops by message id), reconnect with backoff and stop
 * on a fatal close. Logs carry close codes only, never payloads or the token.
 */
export class DiscordGateway {
  private socket: DiscordGatewaySocket | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private firstBeat: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private acked = true;
  private sequence: number | null = null;
  private sessionId: string | undefined;
  private resumeUrl: string | undefined;
  private backoffMs = 1_000;
  private stopped = false;
  private generation = 0;

  constructor(
    private readonly options: {
      token: string;
      url: string;
      connect?: DiscordGatewayConnect;
      onDispatch: (type: string, data: unknown) => void;
      /** Discord refused the connection for good (bad token or intents); it will not reconnect. */
      onFatal?: (code: number) => void;
      /** Test seam for the first heartbeat's jitter. */
      random?: () => number;
    },
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  async stop() {
    this.stopped = true;
    this.clearTimers();
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.generation += 1;
    socket?.close(1000);
  }

  private open() {
    if (this.stopped) return;
    const generation = ++this.generation;
    const base = this.sessionId && this.resumeUrl ? this.resumeUrl : this.options.url;
    const url = `${base.replace(/\/+$/, "")}/?v=10&encoding=json`;
    const connect = this.options.connect ?? defaultConnect;
    try {
      this.socket = connect(url, {
        message: (data) => {
          if (generation === this.generation) this.receive(data);
        },
        close: (code) => {
          if (generation === this.generation) this.closed(code);
        },
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private receive(data: string) {
    if (data.length > MAX_FRAME_CHARS) {
      this.reconnect(true);
      return;
    }
    let frame: { op?: unknown; d?: unknown; s?: unknown; t?: unknown };
    try {
      frame = JSON.parse(data);
    } catch {
      this.reconnect(true);
      return;
    }
    if (typeof frame.s === "number") this.sequence = frame.s;
    switch (frame.op) {
      case 10: {
        const interval = Number(
          (frame.d as { heartbeat_interval?: unknown } | null)?.heartbeat_interval,
        );
        this.startHeartbeat(Number.isFinite(interval) && interval > 0 ? interval : 41_250);
        if (this.sessionId) {
          this.send({
            op: 6,
            d: { token: this.options.token, session_id: this.sessionId, seq: this.sequence },
          });
        } else {
          this.send({
            op: 2,
            d: {
              token: this.options.token,
              intents: DISCORD_GATEWAY_INTENTS,
              properties: { os: process.platform, browser: "mycellios", device: "mycellios" },
            },
          });
        }
        return;
      }
      case 11:
        this.acked = true;
        return;
      case 1:
        this.beat();
        return;
      case 7:
        this.reconnect(true);
        return;
      case 9:
        if (frame.d !== true) this.forgetSession();
        this.reconnect(frame.d === true);
        return;
      case 0: {
        const type = typeof frame.t === "string" ? frame.t : "";
        if (type === "READY") {
          const ready = (frame.d ?? {}) as { session_id?: unknown; resume_gateway_url?: unknown };
          if (typeof ready.session_id === "string") this.sessionId = ready.session_id;
          if (
            typeof ready.resume_gateway_url === "string" &&
            ready.resume_gateway_url.startsWith("wss://")
          )
            this.resumeUrl = ready.resume_gateway_url;
          this.backoffMs = 1_000;
        } else if (type === "RESUMED") {
          this.backoffMs = 1_000;
        }
        try {
          this.options.onDispatch(type, frame.d);
        } catch {
          /* One bad event must not stop the connection. */
        }
        return;
      }
      default:
        return;
    }
  }

  private startHeartbeat(interval: number) {
    this.clearTimers();
    this.acked = true;
    const jitter = (this.options.random ?? Math.random)();
    this.firstBeat = setTimeout(
      () => {
        this.beat();
        this.heartbeat = setInterval(() => {
          // No ACK since the last beat: the connection is a zombie. Resume on a fresh one.
          if (!this.acked) {
            this.reconnect(true);
            return;
          }
          this.beat();
        }, interval);
        this.heartbeat.unref?.();
      },
      Math.floor(interval * jitter),
    );
    this.firstBeat.unref?.();
  }

  private beat() {
    this.acked = false;
    this.send({ op: 1, d: this.sequence });
  }

  private send(frame: unknown) {
    this.socket?.send(JSON.stringify(frame));
  }

  private reconnect(resume: boolean) {
    if (!resume) this.forgetSession();
    const socket = this.socket;
    this.socket = undefined;
    this.clearTimers();
    this.generation += 1;
    socket?.close(RESUME_CLOSE);
    this.scheduleReconnect();
  }

  private closed(code: number) {
    this.socket = undefined;
    this.clearTimers();
    if (this.stopped) return;
    if (FATAL_CLOSE_CODES.has(code)) {
      this.stopped = true;
      getLogger().error("discord gateway refused the bot; check its token and intents", {
        "discord.close_code": code,
      });
      try {
        this.options.onFatal?.(code);
      } catch {
        /* The owner of the connection decides what happens next. */
      }
      return;
    }
    if (FRESH_SESSION_CLOSE_CODES.has(code)) this.forgetSession();
    getLogger().warn("discord gateway closed; reconnecting", { "discord.close_code": code });
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.stopped || this.retry) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.open();
    }, delay);
    this.retry.unref?.();
  }

  private forgetSession() {
    this.sessionId = undefined;
    this.resumeUrl = undefined;
    this.sequence = null;
  }

  private clearTimers() {
    if (this.firstBeat) clearTimeout(this.firstBeat);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.firstBeat = undefined;
    this.heartbeat = undefined;
  }
}
