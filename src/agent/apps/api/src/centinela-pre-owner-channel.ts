// The trusted launcher authenticates both processes before handing them the two
// ends of a fresh Unix stream. Never derive the socket from request parameters.
import { createHash } from "node:crypto";
import { Socket } from "node:net";

const used = new WeakSet<Socket>();
const frameSize = 34;

let claimed = false;
export function inheritedOwnerSocket() {
  if (claimed) throw Error("PRE channel already claimed");
  claimed = true;
  return new Socket({ fd: 3, readable: true, writable: true });
}

export function ownerPortChannel(
  socket: Socket,
  binding: { grantDigest: string; clientFingerprint: string; serverFingerprint: string },
  expiresAt: number,
  parent: AbortSignal,
  role: "source" | "accounts",
) {
  if (used.has(socket)) throw Error("PRE channel already claimed");
  used.add(socket);
  const lifetime = new AbortController();
  const stop = AbortSignal.any([parent, lifetime.signal]);
  const close = () => lifetime.abort();
  const unavailable = () => Error("PRE owner channel unavailable");
  socket.on("error", close);
  socket.once("close", close);
  socket.once("end", close);
  const remaining = expiresAt - Date.now();
  if (
    stop.aborted ||
    !(socket instanceof Socket) ||
    socket.remoteAddress ||
    socket.localAddress ||
    !socket.readable ||
    !socket.writable ||
    socket.destroyed ||
    socket.connecting ||
    !Number.isSafeInteger(expiresAt) ||
    remaining <= 0 ||
    remaining > 2147483647
  ) {
    socket.destroy();
    throw unavailable();
  }
  const timer = setTimeout(close, remaining);
  timer.unref();
  stop.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      socket.destroy();
    },
    { once: true },
  );
  const tag = createHash("sha256")
    .update(
      JSON.stringify([
        "pre-owner-port-v1",
        binding.grantDigest,
        binding.clientFingerprint,
        binding.serverFingerprint,
        expiresAt,
      ]),
    )
    .digest();
  const frame = Buffer.alloc(frameSize);
  let offset = 0;
  let sent = false;
  let accept: (port: number) => void;
  const ready = new Promise<number>((resolve) => {
    accept = resolve;
  });
  socket.on("data", (chunk: Buffer) => {
    if (
      role !== "accounts" ||
      !Buffer.isBuffer(chunk) ||
      offset + chunk.length > frameSize ||
      stop.aborted
    )
      return close();
    offset += chunk.copy(frame, offset);
    if (offset !== frameSize) return;
    const port = frame.readUInt16BE(tag.length);
    if (!tag.equals(frame.subarray(0, tag.length)) || port < 1024 || Date.now() >= expiresAt)
      return close();
    accept(port);
  });
  function current() {
    if (stop.aborted || socket.destroyed || Date.now() >= expiresAt) {
      close();
      throw unavailable();
    }
  }
  async function bounded<T>(operation: Promise<T>) {
    current();
    let cancel = () => {};
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(unavailable());
      stop.addEventListener("abort", cancel, { once: true });
    });
    try {
      const result = await Promise.race([operation, aborted]);
      current();
      return result;
    } finally {
      stop.removeEventListener("abort", cancel);
    }
  }
  return {
    stop,
    close,
    current,
    async publish(port: number) {
      current();
      if (role !== "source" || sent || !Number.isInteger(port) || port < 1024 || port > 65535) {
        close();
        throw unavailable();
      }
      sent = true;
      tag.copy(frame);
      frame.writeUInt16BE(port, tag.length);
      await bounded(
        new Promise<void>((resolve) =>
          socket.write(frame, (error) => {
            if (error) close();
            else resolve();
          }),
        ),
      );
    },
    receive() {
      if (role !== "accounts" || sent) {
        close();
        throw unavailable();
      }
      sent = true;
      return bounded(ready);
    },
  };
}
