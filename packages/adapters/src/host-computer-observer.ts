import type { ServerResponse } from "node:http";

export const NATIVE_OBSERVER_ID = "x-mycellios-native-observer";
export const NATIVE_OBSERVER_OFFSET = "x-mycellios-native-offset";
export const NATIVE_OBSERVER_ROUTE = "/computer/observed-result";
export const NATIVE_OBSERVER_GRACE_MS = 15_000;

const MAX_RETAINED_BYTES = 4 * 1024 * 1024;
const MAX_RETAINED_FRAMES = 512;

export function nativeObserverId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

export function canObserveNativeOperation(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const request = value as { method?: unknown; runId?: unknown; command?: { commandId?: unknown } };
  return typeof request.runId === "string" && request.runId.length > 0 &&
    (request.method === "agentRun" || request.method === "agentMessage" ||
      (request.method === "execute" && typeof request.command?.commandId === "string" &&
        request.command.commandId.length > 0));
}

type Frame = { start: number; end: number; data: string };
type Reader = { response: ServerResponse; offset: number; waiting: boolean };

/** One native dispatch with a bounded window of its complete output lines. */
export class HostComputerObserver {
  private readonly frames: Frame[] = [];
  private end = 0;
  private finished = false;
  private disposed = false;
  private reader?: Reader;
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(private readonly abort: () => void, private readonly retire: () => void) {}

  get retirable() { return this.finished && (!this.reader || this.reader.response.writableEnded); }

  attach(response: ServerResponse, offset: number): "attached" | "busy" | "unavailable" {
    if (this.disposed) return "unavailable";
    if (this.reader && !this.reader.response.destroyed && !this.reader.response.writableEnded) return "busy";
    if (offset !== this.end && !this.frames.some(frame => frame.start === offset)) return "unavailable";
    if (!this.finished) clearTimeout(this.expiry);
    const reader = { response, offset, waiting: false };
    this.reader = reader;
    response.once("close", () => {
      if (this.reader !== reader) return;
      this.reader = undefined;
      if (!this.finished) this.expire();
    });
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    response.flushHeaders();
    this.flush();
    return "attached";
  }

  write(data: string) {
    if (this.disposed) return;
    const start = this.end;
    this.end += Buffer.byteLength(data);
    this.frames.push({ start, end: this.end, data });
    this.flush();
    while (this.frames.length > MAX_RETAINED_FRAMES ||
      (this.frames.length > 1 && this.end - this.frames[0]!.start > MAX_RETAINED_BYTES)) {
      this.frames.shift();
    }
    if (this.reader && this.reader.offset < this.frames[0]!.start) this.reader.response.destroy();
  }

  drained(): Promise<void> | undefined {
    const response = this.reader?.response;
    if (!response?.writableNeedDrain || response.destroyed || response.writableEnded) return;
    return new Promise(resolve => {
      const done = () => {
        response.off("drain", done);
        response.off("close", done);
        resolve();
      };
      response.once("drain", done);
      response.once("close", done);
    });
  }

  finish(data: string) {
    if (this.disposed) return;
    this.write(data);
    this.finished = true;
    this.flush();
    this.expire();
  }

  close() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.expiry);
    const wasRunning = !this.finished;
    this.finished = true;
    this.reader?.response.destroy();
    this.reader = undefined;
    this.retire();
    if (wasRunning) this.abort();
  }

  private expire() {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.close(), NATIVE_OBSERVER_GRACE_MS);
    this.expiry.unref();
  }

  private flush() {
    const reader = this.reader;
    if (!reader || reader.waiting || reader.response.destroyed || reader.response.writableEnded) return;
    for (const frame of this.frames) {
      if (frame.start < reader.offset) continue;
      reader.offset = frame.end;
      if (reader.response.write(frame.data)) continue;
      reader.waiting = true;
      reader.response.once("drain", () => { reader.waiting = false; this.flush(); });
      return;
    }
    if (this.finished) reader.response.end();
  }
}
