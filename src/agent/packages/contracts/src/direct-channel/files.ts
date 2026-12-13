import {
  DIRECT_FILE_CHUNK_BYTES,
  DIRECT_FILE_CONCURRENCY,
  DIRECT_FILE_MAX_BYTES,
  DIRECT_FILE_WINDOW,
  type DirectFileFrame,
  decodeDirectChunk,
  encodeDirectChunk,
  parseDirectFileFrame,
} from "../../../../../contracts/direct-device-channel.js";
import { sha256Hex } from "./crypto.js";
import type { DirectPort } from "./ports.js";

export type DirectFileOffer = Extract<DirectFileFrame, { t: "offer" }>;

/** What a receiving side lets in and what it does with a verified file. */
export interface DirectFileReceiver {
  /** null admits the offer; a code rejects it. */
  admit(offer: DirectFileOffer): string | null;
  /** The complete, size- and SHA-256-checked bytes; an id goes back to the sender. */
  complete(offer: DirectFileOffer, bytes: Uint8Array): Promise<{ fileId?: string } | undefined>;
}

export class DirectFileError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "DirectFileError";
  }
}

interface Outgoing {
  bytes: Uint8Array;
  chunks: number;
  next: number;
  acked: number;
  accepted: boolean;
  ended: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve(value: { fileId?: string }): void;
  reject(error: Error): void;
}

interface Incoming {
  offer: DirectFileOffer;
  parts: Uint8Array[];
  received: number;
  expected: number;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Chunked transfers in both directions on the `files` channel: an offer with size and
 * SHA-256, 16 KiB binary chunks with at most DIRECT_FILE_WINDOW unacknowledged, cumulative
 * acks, then `end` and the receiver's verdict. Clients number transfers odd and the PC even,
 * so the two directions never collide. Sizes above the limit are refused before any byte moves.
 */
export class DirectFileTransfers {
  private next: number;
  private readonly outgoing = new Map<number, Outgoing>();
  private readonly incoming = new Map<number, Incoming>();
  private readonly stop: (() => void)[] = [];
  private closed = false;
  constructor(
    private readonly port: DirectPort,
    private readonly side: "client" | "pc",
    private readonly receiver: DirectFileReceiver,
    private readonly options: { maxBytes?: number; idleMs?: number } = {},
  ) {
    this.next = side === "client" ? 1 : 2;
    this.stop.push(port.onMessage((data) => void this.receive(data)));
    this.stop.push(port.onClose(() => this.close()));
  }

  private get maxBytes(): number {
    return Math.min(this.options.maxBytes ?? DIRECT_FILE_MAX_BYTES, DIRECT_FILE_MAX_BYTES);
  }

  private write(frame: DirectFileFrame | Uint8Array): void {
    try {
      this.port.send(frame instanceof Uint8Array ? frame : JSON.stringify(frame));
    } catch {
      this.close();
    }
  }

  /** Sends one file; resolves with the receiver's id once it verified every byte. */
  async send(
    bytes: Uint8Array,
    meta: { name: string; mime?: string; ref?: string },
  ): Promise<{ fileId?: string }> {
    if (this.closed) throw new DirectFileError("closed");
    if (bytes.byteLength > this.maxBytes) throw new DirectFileError("too_large");
    if (this.outgoing.size >= DIRECT_FILE_CONCURRENCY) throw new DirectFileError("busy");
    const x = this.next;
    this.next += 2;
    const sha256 = await sha256Hex(bytes);
    return new Promise((resolve, reject) => {
      const transfer: Outgoing = {
        bytes,
        chunks: Math.ceil(bytes.byteLength / DIRECT_FILE_CHUNK_BYTES),
        next: 0,
        acked: -1,
        accepted: false,
        ended: false,
        resolve,
        reject,
      };
      this.outgoing.set(x, transfer);
      this.arm(x);
      const offer: DirectFileOffer = {
        t: "offer",
        x,
        name: meta.name,
        size: bytes.byteLength,
        sha256,
      };
      if (meta.mime) offer.mime = meta.mime;
      if (meta.ref) offer.ref = meta.ref;
      this.write(offer);
    });
  }

  private arm(x: number): void {
    const out = this.outgoing.get(x);
    const inc = this.incoming.get(x);
    const transfer = out ?? inc;
    if (!transfer) return;
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => {
      this.write({ t: "abort", x, code: "timeout" });
      this.finish(x, new DirectFileError("timeout"));
    }, this.options.idleMs ?? 30_000);
    (transfer.timer as { unref?: () => void }).unref?.();
  }

  private finish(x: number, error?: Error, result?: { fileId?: string }): void {
    const out = this.outgoing.get(x);
    if (out) {
      clearTimeout(out.timer);
      this.outgoing.delete(x);
      if (error) out.reject(error);
      else out.resolve(result ?? {});
    }
    const inc = this.incoming.get(x);
    if (inc) {
      clearTimeout(inc.timer);
      this.incoming.delete(x);
    }
  }

  private pump(x: number): void {
    const out = this.outgoing.get(x);
    if (!out?.accepted) return;
    while (out.next < out.chunks && out.next <= out.acked + DIRECT_FILE_WINDOW) {
      const start = out.next * DIRECT_FILE_CHUNK_BYTES;
      this.write(
        encodeDirectChunk(x, out.next, out.bytes.subarray(start, start + DIRECT_FILE_CHUNK_BYTES)),
      );
      out.next++;
    }
    if (!out.ended && out.acked === out.chunks - 1) {
      out.ended = true;
      this.write({ t: "end", x });
    }
  }

  private ownTransfer(x: number): boolean {
    return (x % 2 === 1) === (this.side === "client");
  }

  private async receive(data: string | Uint8Array): Promise<void> {
    if (this.closed) return;
    if (typeof data !== "string") return this.chunk(data);
    let frame: DirectFileFrame;
    try {
      frame = parseDirectFileFrame(data);
    } catch {
      return;
    }
    const { x } = frame;
    switch (frame.t) {
      case "offer": {
        if (this.ownTransfer(x) || this.incoming.has(x))
          return this.write({ t: "reject", x, code: "bad_offer" });
        if (frame.size > this.maxBytes) return this.write({ t: "reject", x, code: "too_large" });
        if (this.incoming.size >= DIRECT_FILE_CONCURRENCY)
          return this.write({ t: "reject", x, code: "busy" });
        const refusal = this.receiver.admit(frame);
        if (refusal) return this.write({ t: "reject", x, code: refusal });
        this.incoming.set(x, { offer: frame, parts: [], received: 0, expected: 0 });
        this.arm(x);
        return this.write({ t: "accept", x });
      }
      case "accept": {
        const out = this.outgoing.get(x);
        if (!out || out.accepted) return;
        out.accepted = true;
        this.arm(x);
        return this.pump(x);
      }
      case "ack": {
        const out = this.outgoing.get(x);
        if (!out || frame.i >= out.next) return;
        out.acked = Math.max(out.acked, frame.i);
        this.arm(x);
        return this.pump(x);
      }
      case "end": {
        const inc = this.incoming.get(x);
        if (!inc) return;
        clearTimeout(inc.timer);
        const bytes = new Uint8Array(inc.received);
        let offset = 0;
        for (const part of inc.parts) {
          bytes.set(part, offset);
          offset += part.byteLength;
        }
        inc.parts = [];
        if (inc.received !== inc.offer.size || (await sha256Hex(bytes)) !== inc.offer.sha256) {
          this.write({ t: "fail", x, code: "digest_mismatch" });
          return this.finish(x);
        }
        try {
          const result = await this.receiver.complete(inc.offer, bytes);
          this.write(result?.fileId ? { t: "done", x, fileId: result.fileId } : { t: "done", x });
        } catch (error) {
          this.write({
            t: "fail",
            x,
            code: error instanceof DirectFileError ? error.code : "store_failed",
          });
        }
        return this.finish(x);
      }
      case "done":
        return this.finish(x, undefined, frame.fileId ? { fileId: frame.fileId } : {});
      case "reject":
      case "fail":
      case "abort":
        return this.finish(x, new DirectFileError(frame.code));
    }
  }

  private chunk(data: Uint8Array): void {
    let chunk: ReturnType<typeof decodeDirectChunk>;
    try {
      chunk = decodeDirectChunk(data);
    } catch {
      return;
    }
    const inc = this.incoming.get(chunk.x);
    if (!inc) return;
    if (chunk.index !== inc.expected || inc.received + chunk.data.byteLength > inc.offer.size) {
      this.write({ t: "abort", x: chunk.x, code: "bad_chunk" });
      this.finish(chunk.x);
      return;
    }
    inc.parts.push(new Uint8Array(chunk.data));
    inc.received += chunk.data.byteLength;
    inc.expected++;
    this.arm(chunk.x);
    this.write({ t: "ack", x: chunk.x, i: chunk.index });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const x of [...this.outgoing.keys(), ...this.incoming.keys()])
      this.finish(x, new DirectFileError("closed"));
    for (const stop of this.stop.splice(0)) stop();
  }
}
