import {
  DIRECT_EVENT_BUFFER,
  DIRECT_FRAME_MAX_CHARS,
  type DirectEventFrame,
  type DirectPermission,
  isDirectTopic,
  parseDirectEventFrame,
} from "../../../../../contracts/direct-device-channel.js";
import type { DirectPort } from "./ports.js";

/** Above this many queued bytes the PC stops sending live events until the client resyncs. */
export const DIRECT_EVENT_HIGH_WATER_BYTES = 1024 * 1024;
/** Bytes of kept events per session, besides the count bound. */
export const DIRECT_EVENT_KEPT_BYTES = 4 * 1024 * 1024;

/**
 * The PC's numbered event log for one session. Events the session may not read are dropped
 * before numbering, so a gap always means loss, never filtering. A slow channel makes the PC
 * stop sending (the log keeps the last DIRECT_EVENT_BUFFER events); the client sees the gap on
 * the next event or `head` and asks to resync. When the asked range is gone, the PC answers
 * `reset` and the client reloads its state through rpc.
 */
export class DirectEventLog {
  private seq = 0;
  private readonly kept: { seq: number; text: string; replay: string }[] = [];
  private keptBytes = 0;
  private lagging = false;
  private readonly stop: (() => void)[] = [];
  constructor(
    private readonly port: DirectPort,
    private readonly permissions: () => ReadonlySet<DirectPermission>,
    private readonly options: { buffer?: number; highWater?: number } = {},
  ) {
    this.stop.push(port.onMessage((data) => this.receive(data)));
    this.stop.push(port.onClose(() => this.close()));
  }

  get head(): number {
    return this.seq;
  }

  /** Numbers and sends one event; undefined when the session may not read it or it is too large. */
  publish(topic: string, permission: DirectPermission, data?: unknown): number | undefined {
    if (!isDirectTopic(topic) || !this.permissions().has(permission)) return undefined;
    const seq = this.seq + 1;
    const frame: DirectEventFrame =
      data === undefined ? { t: "ev", seq, topic } : { t: "ev", seq, topic, data };
    const text = JSON.stringify(frame);
    if (text.length > DIRECT_FRAME_MAX_CHARS - 32) return undefined;
    this.seq = seq;
    const replay = JSON.stringify({ ...frame, replay: true });
    this.kept.push({ seq, text, replay });
    this.keptBytes += replay.length;
    while (
      this.kept.length > (this.options.buffer ?? DIRECT_EVENT_BUFFER) ||
      this.keptBytes > DIRECT_EVENT_KEPT_BYTES
    )
      this.keptBytes -= this.kept.shift()?.replay.length ?? 0;
    if (!this.lagging) {
      if (this.port.bufferedAmount > (this.options.highWater ?? DIRECT_EVENT_HIGH_WATER_BYTES))
        this.lagging = true;
      else this.write(text);
    }
    return seq;
  }

  /** Tells the client the latest number, so it notices events lost at the end. */
  announceHead(): void {
    this.write(JSON.stringify({ t: "head", seq: this.seq } satisfies DirectEventFrame));
  }

  private write(text: string): void {
    try {
      this.port.send(text);
    } catch {
      this.lagging = true;
    }
  }

  private receive(data: string | Uint8Array): void {
    let frame: DirectEventFrame;
    try {
      frame = parseDirectEventFrame(data);
    } catch {
      return;
    }
    if (frame.t !== "resync") return;
    this.lagging = false;
    const after = Math.min(frame.after, this.seq);
    const first = this.kept[0];
    if (after < this.seq && (!first || first.seq > after + 1)) {
      this.write(JSON.stringify({ t: "reset", seq: this.seq } satisfies DirectEventFrame));
      return;
    }
    for (const entry of this.kept) if (entry.seq > after) this.write(entry.replay);
    this.write(JSON.stringify({ t: "synced", seq: this.seq } satisfies DirectEventFrame));
  }

  close(): void {
    this.kept.length = 0;
    this.keptBytes = 0;
    for (const stop of this.stop.splice(0)) stop();
  }
}

/**
 * The client's end: delivers events in order exactly once. On a gap it asks to resync after
 * the last delivered number and accepts only replayed events until the PC answers `synced`;
 * a `reset` tells the consumer to reload, then numbering continues from the PC's head.
 */
export class DirectEventCursor {
  private last = 0;
  private resyncing = false;
  private readonly stop: (() => void)[] = [];
  constructor(
    private readonly port: DirectPort,
    private readonly handlers: {
      event(topic: string, data: unknown, seq: number): void;
      reset(seq: number): void;
    },
  ) {
    this.stop.push(port.onMessage((data) => this.receive(data)));
    this.stop.push(port.onClose(() => this.close()));
  }

  get position(): number {
    return this.last;
  }

  get syncing(): boolean {
    return this.resyncing;
  }

  private resync(): void {
    if (this.resyncing) return;
    this.resyncing = true;
    try {
      this.port.send(JSON.stringify({ t: "resync", after: this.last } satisfies DirectEventFrame));
    } catch {
      // The channel closed; the session reports it.
    }
  }

  private receive(data: string | Uint8Array): void {
    let frame: DirectEventFrame;
    try {
      frame = parseDirectEventFrame(data);
    } catch {
      return;
    }
    switch (frame.t) {
      case "ev":
        if (frame.seq <= this.last) return;
        if (this.resyncing && !frame.replay) return;
        if (frame.seq !== this.last + 1) {
          this.resync();
          return;
        }
        this.last = frame.seq;
        this.handlers.event(frame.topic, frame.data, frame.seq);
        return;
      case "head":
        if (!this.resyncing && frame.seq > this.last) this.resync();
        return;
      case "synced":
        if (!this.resyncing) return;
        this.resyncing = false;
        if (frame.seq > this.last) this.resync();
        return;
      case "reset":
        this.resyncing = false;
        this.last = frame.seq;
        this.handlers.reset(frame.seq);
        return;
      default:
        return;
    }
  }

  close(): void {
    for (const stop of this.stop.splice(0)) stop();
  }
}
