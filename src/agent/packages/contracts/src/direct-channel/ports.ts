import type { DirectChannelLabel } from "../../../../../contracts/direct-device-channel.js";

/**
 * One ordered, reliable data channel as both sides see it: an RTCDataChannel in the browser,
 * or Desktop main's end of the hidden peer window. Sessions never touch WebRTC directly, so
 * the same protocol runs over fakes in tests.
 */
export interface DirectPort {
  send(data: string | Uint8Array): void;
  /** Bytes accepted by send and not yet handed to the network. */
  readonly bufferedAmount: number;
  onMessage(listener: (data: string | Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
  close(): void;
}

export type DirectPorts = Record<DirectChannelLabel, DirectPort>;

/** A small listener set; a throwing listener never stops the others. */
export class DirectListeners<T extends unknown[]> {
  private readonly listeners = new Set<(...args: T) => void>();
  add(listener: (...args: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(...args: T): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(...args);
      } catch {
        // A consumer's failure is its own; the channel keeps going.
      }
    }
  }
  clear(): void {
    this.listeners.clear();
  }
}

/** Adapts an RTCDataChannel-like object (the browser's, or a test double). */
export function dataChannelPort(channel: {
  readonly bufferedAmount: number;
  readonly readyState: string;
  binaryType: string;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
}): DirectPort {
  channel.binaryType = "arraybuffer";
  const messages = new DirectListeners<[string | Uint8Array]>();
  const closes = new DirectListeners<[]>();
  // The PC speaks first, possibly before a session subscribes: hold early messages (bounded).
  let early: (string | Uint8Array)[] | null = [];
  const deliver = (data: string | Uint8Array) => {
    if (early) {
      if (early.length < 64) early.push(data);
    } else messages.emit(data);
  };
  channel.addEventListener("message", (event) => {
    const data = event.data;
    if (typeof data === "string") deliver(data);
    else if (data instanceof ArrayBuffer) deliver(new Uint8Array(data));
    else if (ArrayBuffer.isView(data))
      deliver(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  });
  channel.addEventListener("close", () => closes.emit());
  return {
    send: (data) => {
      if (channel.readyState !== "open") throw new Error("Channel closed");
      channel.send(typeof data === "string" ? data : new Uint8Array(data));
    },
    get bufferedAmount() {
      return channel.bufferedAmount;
    },
    onMessage: (listener) => {
      const stop = messages.add(listener);
      const held = early;
      early = null;
      // In order, before anything that arrives later.
      for (const data of held ?? []) messages.emit(data);
      return stop;
    },
    onClose: (listener) => closes.add(listener),
    close: () => channel.close(),
  };
}
