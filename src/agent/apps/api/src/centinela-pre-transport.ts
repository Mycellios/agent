// Private controller library. No registration in the Agent API or runtime.
import { hash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createServer, request } from "node:https";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import { z } from "zod";
import { claim, reservation } from "./centinela-pre-identity.js";
import {
  attestPreOwner,
  type OwnerRequest,
  type SplitHost,
  splitPreIssuer,
} from "./centinela-pre-issuer.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const issue = z.strictObject({ requestId: z.uuidv4(), nonce: digest });
const lookup = issue.extend({ session: z.uuidv4().nullable(), claim });

async function body(req: IncomingMessage, fields: number) {
  const length = Number(req.headers["content-length"]);
  if (
    !Number.isInteger(length) ||
    length <= 0 ||
    length > 4096 ||
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")
  )
    throw Error();
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  // Count object separators outside JSON strings before parsing collapses duplicate names.
  if (raw.match(/"(?:\\.|[^"\\])*"|:/g)?.filter((t) => t === ":").length !== fields) throw Error();
  return JSON.parse(raw);
}

interface Channel {
  requestId: string;
  ca: Buffer;
  cert: Buffer;
  key: Buffer;
  clientFingerprint: string;
}

export async function listenPreIdentity(
  host: SplitHost,
  trusted: z.input<typeof reservation>,
  channel: Channel,
) {
  const { stop } = host;
  stop.throwIfAborted();
  const r = reservation.parse(trusted);
  const service = splitPreIssuer(host, r);
  const requestId = z.uuidv4().parse(channel.requestId);
  const seen = new Set<string>();
  let attempted = false;
  return listenPrivate(stop, channel, async (req) => {
    const issuing = req.url === "/qa/pre/identity/issue";
    if (!issuing && req.url !== "/qa/pre/identity/lookup") throw Error();
    const data = issuing ? issue.parse(await body(req, 2)) : lookup.parse(await body(req, 12));
    const { nonce } = data;
    stop.throwIfAborted();
    if (data.requestId !== requestId || seen.has(nonce) || seen.size >= 1024) throw Error();
    seen.add(nonce);
    let reply: unknown;
    if ("claim" in data) {
      const { session, claim: c } = lookup.parse(data);
      reply = { requestId, nonce, session, status: await service.lookup(c, stop) };
    } else {
      if (attempted) throw Error();
      attempted = true;
      reply = { requestId, nonce, evidence: await service.issue() };
    }
    return reply;
  });
}

type Listener = Omit<Channel, "requestId">;

async function listenPrivate(
  stop: AbortSignal,
  channel: Listener,
  handle: (req: IncomingMessage) => Promise<unknown>,
) {
  stop.throwIfAborted();
  const pin = digest.parse(channel.clientFingerprint);
  const server = createServer(
    {
      ca: channel.ca,
      cert: channel.cert,
      key: channel.key,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.3",
      maxHeaderSize: 4096,
      requestTimeout: 5000,
      headersTimeout: 5000,
    },
    async (req, res) => {
      res.setHeader("Connection", "close");
      res.setHeader("Cache-Control", "no-store");
      try {
        const socket = req.socket as TLSSocket;
        if (
          !socket.authorized ||
          hash("sha256", socket.getPeerCertificate().raw) !== pin ||
          req.method !== "POST"
        )
          throw Error();
        const reply = await handle(req);
        stop.throwIfAborted();
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(reply));
      } catch {
        res.writeHead(403).end();
      }
    },
  );
  server.maxRequestsPerSocket = 1;
  server.setTimeout(15000);
  server.on("checkContinue", (_, res) => res.writeHead(403).end());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  function close() {
    stop.removeEventListener("abort", close);
    server.close();
    server.closeAllConnections();
  }
  stop.addEventListener("abort", close, { once: true });
  if (stop.aborted || !address || typeof address === "string") {
    close();
    throw Error("PRE channel unavailable");
  }
  return { port: address.port, close };
}

const ownerPath = "/qa/pre/owner";
const challenge = z.strictObject({ grantDigest: digest, nonce: digest });

// Registry process only. One fixed proposal per independently authenticated listener.
export function listenPreOwner(
  host: Parameters<typeof attestPreOwner>[0],
  proposal: unknown,
  channel: Listener,
) {
  const trusted = structuredClone(proposal);
  const seen = new Set<string>();
  return listenPrivate(host.stop, channel, async (req) => {
    if (req.url !== ownerPath || req.headers.cookie || req.headers.authorization) throw Error();
    const q = challenge.parse(await body(req, 2));
    if (q.grantDigest !== host.grantDigest || seen.has(q.nonce) || seen.size >= 1024) throw Error();
    seen.add(q.nonce);
    return attestPreOwner(host, trusted, q);
  });
}

// Accounts side. Only verifyPreOwnerNow may interpret the response.
export function preOwnerRegistry(
  channel: Pick<Channel, "ca" | "cert" | "key"> & {
    port: number;
    serverFingerprint: string;
    grantDigest: string;
  },
) {
  const { ca, cert, key } = channel;
  const pin = digest.parse(channel.serverFingerprint);
  const grantDigest = digest.parse(channel.grantDigest);
  const port = z.int().min(1024).max(65535).parse(channel.port);
  return {
    grantDigest,
    async query(input: OwnerRequest, stop: AbortSignal): Promise<unknown> {
      stop.throwIfAborted();
      const q = challenge.parse(input);
      if (q.grantDigest !== grantDigest) throw Error();
      const raw = Buffer.from(JSON.stringify(q));
      const signal = AbortSignal.any([stop, AbortSignal.timeout(5000)]);
      return new Promise((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port,
            path: ownerPath,
            method: "POST",
            agent: false,
            ca,
            cert,
            key,
            minVersion: "TLSv1.3",
            rejectUnauthorized: true,
            signal,
            checkServerIdentity(name, peer) {
              return (
                checkServerIdentity(name, peer) ??
                (hash("sha256", peer.raw) === pin ? undefined : Error("Unexpected PRE registry"))
              );
            },
            headers: {
              "Content-Type": "application/json",
              "Content-Length": raw.length,
              Connection: "close",
            },
          },
          (res) => {
            if (
              res.statusCode !== 200 ||
              res.headers["cache-control"] !== "no-store" ||
              res.headers["transfer-encoding"] ||
              res.headers["content-encoding"]
            ) {
              res.destroy();
              reject(Error("PRE registry unavailable"));
              return;
            }
            body(res, 6).then(resolve, (err) => {
              res.destroy();
              reject(err);
            });
          },
        );
        req.once("error", reject);
        req.end(raw);
      });
    },
  };
}
