import {
  DIRECT_FRAME_MAX_CHARS,
  DIRECT_RPC_CONCURRENCY,
  type DirectPermission,
  type DirectRpcFrame,
  isDirectMethod,
  parseDirectRpcFrame,
} from "../../../../../contracts/direct-device-channel.js";
import type { DirectPort } from "./ports.js";

/** An error a method returns to the caller: a short code and, at most, a plain sentence. */
export class DirectRpcError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "DirectRpcError";
  }
}

export interface DirectMethod<C> {
  /** The session must hold this permission (from the ticket's role) to call the method. */
  permission: DirectPermission;
  handle(params: unknown, context: C & { signal: AbortSignal }): Promise<unknown>;
}

export type DirectMethods<C> = Readonly<Record<string, DirectMethod<C>>>;

function send(port: DirectPort, frame: DirectRpcFrame): boolean {
  const text = JSON.stringify(frame);
  if (text.length > DIRECT_FRAME_MAX_CHARS) return false;
  try {
    port.send(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The PC's end: only listed methods, only with their permission, at most
 * DIRECT_RPC_CONCURRENCY at once. A cancel aborts the method's signal; a closed channel
 * aborts them all. Nothing is retried: a call that lost its channel stays uncertain.
 */
export class DirectRpcServer<C> {
  private readonly running = new Map<number, AbortController>();
  private readonly stop: (() => void)[] = [];
  constructor(
    private readonly port: DirectPort,
    private readonly methods: DirectMethods<C>,
    private readonly context: () => C,
    private readonly permissions: () => ReadonlySet<DirectPermission>,
  ) {
    this.stop.push(port.onMessage((data) => void this.receive(data)));
    this.stop.push(port.onClose(() => this.close()));
  }

  private async receive(data: string | Uint8Array): Promise<void> {
    let frame: DirectRpcFrame;
    try {
      frame = parseDirectRpcFrame(data);
    } catch {
      return;
    }
    if (frame.t === "cancel") {
      this.running.get(frame.id)?.abort();
      return;
    }
    if (frame.t !== "call") return;
    const { id } = frame;
    if (this.running.has(id)) return void send(this.port, { t: "err", id, code: "duplicate_call" });
    const method = Object.hasOwn(this.methods, frame.m) ? this.methods[frame.m] : undefined;
    if (!method) return void send(this.port, { t: "err", id, code: "unknown_method" });
    if (!this.permissions().has(method.permission))
      return void send(this.port, { t: "err", id, code: "forbidden" });
    if (this.running.size >= DIRECT_RPC_CONCURRENCY)
      return void send(this.port, { t: "err", id, code: "busy" });
    const controller = new AbortController();
    this.running.set(id, controller);
    try {
      const result = await method.handle(frame.p, { ...this.context(), signal: controller.signal });
      if (controller.signal.aborted)
        return void send(this.port, { t: "err", id, code: "cancelled" });
      if (!send(this.port, result === undefined ? { t: "ok", id } : { t: "ok", id, r: result }))
        send(this.port, { t: "err", id, code: "too_large" });
    } catch (error) {
      const code =
        error instanceof DirectRpcError
          ? error.code
          : controller.signal.aborted
            ? "cancelled"
            : "failed";
      const message =
        error instanceof DirectRpcError && error.message !== error.code
          ? error.message.slice(0, 300)
          : undefined;
      send(this.port, message ? { t: "err", id, code, message } : { t: "err", id, code });
    } finally {
      this.running.delete(id);
    }
  }

  close(): void {
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
    for (const stop of this.stop.splice(0)) stop();
  }
}

/** The client's end. Every call settles: with the PC's answer, a cancel, or a closed channel. */
export class DirectRpcClient {
  private next = 1;
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly stop: (() => void)[] = [];
  private closed = false;
  constructor(private readonly port: DirectPort) {
    this.stop.push(port.onMessage((data) => this.receive(data)));
    this.stop.push(port.onClose(() => this.close()));
  }

  private receive(data: string | Uint8Array): void {
    let frame: DirectRpcFrame;
    try {
      frame = parseDirectRpcFrame(data);
    } catch {
      return;
    }
    if (frame.t !== "ok" && frame.t !== "err") return;
    const waiter = this.pending.get(frame.id);
    if (!waiter) return;
    this.pending.delete(frame.id);
    if (frame.t === "ok") waiter.resolve(frame.r);
    else waiter.reject(new DirectRpcError(frame.code, frame.message));
  }

  call<T = unknown>(
    method: string,
    params?: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.closed) return Promise.reject(new DirectRpcError("closed"));
    if (!isDirectMethod(method)) return Promise.reject(new DirectRpcError("unknown_method"));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? 60_000;
      const timer = setTimeout(() => finish(new DirectRpcError("timeout")), timeoutMs);
      const onAbort = () => {
        send(this.port, { t: "cancel", id });
        finish(new DirectRpcError("cancelled"));
      };
      const finish = (error?: Error, value?: unknown) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        if (error) reject(error);
        else resolve(value as T);
      };
      this.pending.set(id, {
        resolve: (value) => finish(undefined, value),
        reject: (error) => finish(error),
      });
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) return onAbort();
      if (
        !send(
          this.port,
          params === undefined
            ? { t: "call", id, m: method }
            : { t: "call", id, m: method, p: params },
        )
      )
        finish(new DirectRpcError("too_large"));
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of [...this.pending.values()]) waiter.reject(new DirectRpcError("closed"));
    this.pending.clear();
    for (const stop of this.stop.splice(0)) stop();
  }
}
