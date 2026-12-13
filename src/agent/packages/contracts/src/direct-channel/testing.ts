import { DIRECT_CHANNEL_LABELS } from "../../../../../contracts/direct-device-channel.js";
import { DirectListeners, type DirectPort, type DirectPorts } from "./ports.js";

/** Test double: two connected in-memory ports; delivery is asynchronous, as on a real channel. */
export function fakePortPair(
  options: { buffered?: () => number } = {},
): [
  DirectPort & { sent: (string | Uint8Array)[] },
  DirectPort & { sent: (string | Uint8Array)[] },
] {
  const make = () => ({
    messages: new DirectListeners<[string | Uint8Array]>(),
    closes: new DirectListeners<[]>(),
    sent: [] as (string | Uint8Array)[],
    closed: false,
  });
  const a = make();
  const b = make();
  const port = (self: ReturnType<typeof make>, other: ReturnType<typeof make>) => ({
    sent: self.sent,
    send(data: string | Uint8Array) {
      if (self.closed) throw new Error("Channel closed");
      self.sent.push(data);
      const copy = typeof data === "string" ? data : new Uint8Array(data);
      queueMicrotask(() => {
        if (!other.closed) other.messages.emit(copy);
      });
    },
    get bufferedAmount() {
      return options.buffered?.() ?? 0;
    },
    onMessage: (listener: (data: string | Uint8Array) => void) => self.messages.add(listener),
    onClose: (listener: () => void) => self.closes.add(listener),
    close() {
      if (self.closed) return;
      self.closed = true;
      // Like a data channel, messages sent before close are still delivered.
      queueMicrotask(() => {
        other.closed = true;
        self.closes.emit();
        other.closes.emit();
      });
    },
  });
  return [port(a, b), port(b, a)];
}

/** One fake port pair per channel label: [client side, PC side]. */
export function fakePorts(options: { buffered?: () => number } = {}): [DirectPorts, DirectPorts] {
  const client = {} as DirectPorts;
  const pc = {} as DirectPorts;
  for (const label of DIRECT_CHANNEL_LABELS) {
    const [left, right] = fakePortPair(label === "events" ? options : {});
    client[label] = left;
    pc[label] = right;
  }
  return [client, pc];
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
