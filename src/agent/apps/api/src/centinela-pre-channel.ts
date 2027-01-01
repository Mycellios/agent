// The launcher authenticates both peers and passes connected Unix stream sockets.
// One outstanding request per channel. UTF-8 JSON followed by LF in both directions.
// No greetings, unsolicited frames, retries, or reuse across reservations.
import { fstatSync } from "node:fs";
import { Socket } from "node:net";

export function preChannel(fd: number, lost: () => void) {
  if (!fstatSync(fd).isSocket()) throw Error("PRE channel unavailable");
  const socket = new Socket({ fd, readable: true, writable: true });
  if (socket.remoteAddress || socket.localAddress) {
    socket.destroy();
    throw Error("PRE channel unavailable");
  }
  let pending: { resolve(value: unknown): void; reject(error: Error): void } | undefined;
  let chunks: Buffer[] = [];
  let size = 0;
  function close() {
    socket.destroy();
    pending?.reject(Error("PRE channel closed"));
    pending = undefined;
    lost();
  }
  socket.on("error", close);
  socket.once("end", close);
  socket.once("close", close);
  socket.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (!pending || size > 512 * 1024) return close();
    const end = chunk.indexOf(10);
    chunks.push(chunk);
    if (end === -1) return;
    if (end !== chunk.length - 1) return close();
    try {
      const value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      );
      pending.resolve(value);
      pending = undefined;
      chunks = [];
      size = 0;
    } catch {
      close();
    }
  });

  return {
    close,
    async request(message: object, signal: AbortSignal) {
      signal.throwIfAborted();
      if (socket.destroyed || pending) {
        close();
        throw Error("PRE channel unavailable");
      }
      signal.addEventListener("abort", close, { once: true });
      try {
        return await new Promise<unknown>((resolve, reject) => {
          pending = { resolve, reject };
          socket.write(`${JSON.stringify(message)}\n`);
        });
      } finally {
        signal.removeEventListener("abort", close);
      }
    },
  };
}
