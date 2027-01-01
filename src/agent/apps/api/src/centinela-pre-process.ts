// Standalone private entry for qa_pre_identity.py. Never import from API startup.
import { hash } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { currentEnrollment } from "./centinela-enrollment.js";
import { ownerProof } from "./centinela-owner-proof.js";
import { binding, mountPreIdentity } from "./centinela-pre-mount.js";
import { officialOwner } from "./centinela-pre-owner-proof.js";

const path = z.string().startsWith("/");
const launch = z.strictObject({
  binding,
  decision: z.strictObject({ data: z.string().max(4096), digest: z.string(), proof: ownerProof }),
  host: z.strictObject({
    ledger: path,
    ca: path,
    cert: path,
    key: path,
    officialUrl: z.string(),
    originKey: z.string(),
  }),
});

function deny(): never {
  process.exit(1);
}

function channel(index: number) {
  const socket = new Socket({ fd: Number(process.argv[index]), readable: true, writable: true });
  socket.on("error", deny).once("close", deny).once("end", deny);
  return socket;
}

// Each inherited endpoint accepts exactly one fixed-width operation. The PRE
// possession key identifies the enrolled Centinela, not a production runtime.
async function signature(socket: Socket, issuedAt: string, signal: AbortSignal, issuer?: string) {
  signal.throwIfAborted();
  signal.addEventListener("abort", deny, { once: true });
  try {
    const reply = new Promise<string>((resolve) => {
      let bytes = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        bytes = Buffer.concat([bytes, chunk]);
        if (bytes.length > 64) deny();
        if (bytes.length === 64) resolve(bytes.toString("base64"));
      });
    });
    socket.write(Buffer.concat([Buffer.from(issuedAt), Buffer.from(issuer ?? "", "base64")]));
    return await reply;
  } finally {
    signal.removeEventListener("abort", deny);
  }
}

async function main() {
  const control = channel(2);
  const issuer = channel(3);
  const mico = channel(4);
  const timeout = setTimeout(deny, 5000);
  await Promise.all(
    [issuer, mico].map(async (peer) => {
      const [ready] = await once(peer, "data");
      if (!Buffer.from("R").equals(ready)) deny();
    }),
  );
  clearTimeout(timeout);
  const lines = createInterface({ input: control })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value ?? deny());
  const { binding: b, decision, host } = launch.parse(await read());
  const grant = currentEnrollment(JSON.parse(decision.data));
  if (
    JSON.stringify(grant) !== decision.data ||
    hash("sha256", decision.data) !== b.grantDigest ||
    decision.digest !== b.grantDigest ||
    grant.reviewerKey !== b.reviewerKey
  )
    deny();
  const official = officialOwner(host, decision.proof);
  const grantPath = join(host.ledger, b.requestId);
  await writeFile(grantPath, decision.data, { flag: "wx", mode: 0o600 });
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  const key = await readFile(host.key);
  try {
    const listener = await mountPreIdentity(
      {
        stop: stop.signal,
        ledger: host.ledger,
        grantPath,
        official,
        tls: { ca: await readFile(host.ca), cert: await readFile(host.cert), key },
        issuer: { ...b.issuer, certify: (c, signal) => signature(issuer, c.issuedAt, signal) },
        mico: { ...b.mico, prove: (c, cert, signal) => signature(mico, c.issuedAt, signal, cert) },
        async current(_requestId, nonce, signal) {
          signal.throwIfAborted();
          control.write(`${JSON.stringify(nonce)}\n`);
          return read();
        },
      },
      b,
    );
    listener.closed.addEventListener("abort", deny, { once: true });
    listener.closed.throwIfAborted();
    control.write(`${listener.port}\n`);
  } finally {
    key.fill(0);
  }
}
main().catch(deny);
