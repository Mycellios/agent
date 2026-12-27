// Only the trusted PRE controller runs this client. Never expose the socket to a Mico.
import { createPublicKey, hash, verify } from "node:crypto";
import net, { type Socket } from "node:net";
import { z } from "zod";

const reviewer = "cmy4zjjjfpbqaqn1vlt4ehyxu";
// Pin the exact repository bytes used by the trusted PRE controller.
const coordinator = "nucleus:mycellios:coordinator";
const mycelliosPin = "89826af6ed90a3890f24bf4d6aad238af03fcbc07c21c13e56aaf1faeca708d5";
const repositoryPins = {
  "nucleus:ataula:api": "8f423f0bb4668faa61063d1b7dbcf0b29aa7ccf05ed85d6bcd47e78e00c63952",
  "nucleus:mycellios:agent": mycelliosPin,
  [coordinator]: mycelliosPin,
};
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const request = z.strictObject({ requestId: z.uuid() });
const binding = z
  .strictObject({
    requestId: z.uuid(),
    reviewer: z.literal(reviewer),
    repository: z.string().min(1).max(140),
    target: z.enum(["nucleus:ataula:api", "nucleus:mycellios:agent", coordinator]),
    environment: z.literal("PRE"),
    baseSha: z.string().regex(/^[a-f0-9]{40}$/),
    expiresAt: z.number().int().positive(),
    author: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
    operatorKey: z.string(),
    reviewerKey: z.string(),
  })
  .refine(({ repository, target }) => hash("sha256", repository) === repositoryPins[target]);
const history = z.strictObject({
  session: z.uuid(),
  operatorKey: z.string(),
  opening: signature,
  changes: z.tuple([]),
});
type Binding = Readonly<z.infer<typeof binding>>;

export interface OpeningHost {
  authorityKey: string;
  stop: AbortSignal;
  // Authenticate the invoking Mico and consume its assigned pre-edit request atomically.
  claim(requestId: string, signal: AbortSignal): Promise<Binding>;
  active(scope: Binding, signal: AbortSignal): Promise<boolean>;
  // Durably bind the session before releasing any proof, even if the receipt is lost.
  bindSession(scope: Binding, session: string, signal: AbortSignal): Promise<boolean>;
  // Separate authenticated operator channel. The model never receives the challenge.
  prove(scope: Binding, challenge: string, signal: AbortSignal): Promise<string>;
  persist(scope: Binding, receipt: z.infer<typeof history>, signal: AbortSignal): Promise<boolean>;
}

function requireValid(valid: boolean): asserts valid {
  if (!valid) throw new Error("PRE opening denied");
}
function publicKey(value: string) {
  requireValid(value.startsWith("-----BEGIN PUBLIC KEY-----"));
  const key = createPublicKey(value);
  requireValid(
    key.asymmetricKeyType === "ed25519" && key.export({ format: "pem", type: "spki" }) === value,
  );
  return key;
}

async function bounded<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted();
  let cancel = () => {};
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Stopped"));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([aborted, run()]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function exchange(
  socket: Socket,
  command: "status" | "open",
  respond?: (data: unknown) => Promise<string>,
) {
  try {
    socket.write(`${command}\n`);
    let pending = Buffer.alloc(0);
    let challenged = false;
    for await (const chunk of socket) {
      requireValid(pending.length + chunk.length <= 4096);
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf(10);
      if (end < 0) continue;
      requireValid(end === pending.length - 1);
      const data: unknown = JSON.parse(pending.toString("utf8", 0, end));
      if (!respond || challenged) return data;
      challenged = true;
      pending = Buffer.alloc(0);
      const proof = await respond(data);
      requireValid(!socket.destroyed);
      socket.write(`${proof}\n`);
    }
    throw new Error("Missing PRE receipt");
  } finally {
    socket.destroy();
  }
}

export async function requestPreOpening(host: OpeningHost, input: unknown) {
  try {
    const { requestId } = request.parse(input);
    const limit = AbortSignal.any([host.stop, AbortSignal.timeout(9000)]);
    limit.throwIfAborted();
    const scope = Object.freeze(
      binding.parse(await bounded(limit, () => host.claim(requestId, limit))),
    );
    const remaining = scope.expiresAt - Date.now();
    requireValid(
      scope.requestId === requestId &&
        remaining > 0 &&
        remaining <= 480000 &&
        ![reviewer, "centinela"].includes(scope.author.toLowerCase()),
    );
    const signal = AbortSignal.any([limit, AbortSignal.timeout(remaining)]);
    const authorityKey = host.authorityKey;
    const authority = publicKey(authorityKey);
    const operator = publicKey(scope.operatorKey);
    publicKey(scope.reviewerKey);
    requireValid(new Set([authorityKey, scope.operatorKey, scope.reviewerKey]).size === 3);
    const check = async () => {
      signal.throwIfAborted();
      requireValid((await bounded(signal, () => host.active(scope, signal))) === true);
      signal.throwIfAborted();
    };
    const connect = () => net.createConnection({ path: "/run/qa-authority-pre.sock", signal });
    await check();
    z.strictObject({
      environment: z.literal("PRE"),
      registered: z.literal(true),
      authorityKey: z.literal(authorityKey),
    }).parse(await exchange(connect(), "status"));
    await check();
    // Select the wire contract from the trusted claim, never from the peer.
    const v2 = scope.target === coordinator;
    const fields = [
      scope.repository,
      ...(v2 ? [scope.target] : []),
      scope.baseSha,
      scope.author,
      scope.operatorKey,
    ];
    let session: string | undefined;
    const result = await exchange(connect(), "open", async (data) => {
      const challenge = z.array(z.string()).parse(data);
      const id = z.uuid().parse(challenge[1]);
      const domain = v2 ? "qa-pre-possession-v2" : "qa-pre-possession-v1";
      const bytes = JSON.stringify([domain, id, ...fields]);
      requireValid(JSON.stringify(challenge) === bytes);
      session = id;
      await check();
      requireValid((await bounded(signal, () => host.bindSession(scope, id, signal))) === true);
      await check();
      const proof = signature.parse(await bounded(signal, () => host.prove(scope, bytes, signal)));
      requireValid(verify(null, Buffer.from(bytes), operator, Buffer.from(proof, "base64")));
      await check();
      return proof;
    });
    const receipt = history.parse(result);
    requireValid(receipt.session === session && receipt.operatorKey === scope.operatorKey);
    const bytes = JSON.stringify([v2 ? "qa-pre-open-v2" : "qa-pre-open-v1", session, ...fields]);
    requireValid(
      verify(null, Buffer.from(bytes), authority, Buffer.from(receipt.opening, "base64")),
    );
    await check();
    requireValid((await bounded(signal, () => host.persist(scope, receipt, signal))) === true);
    signal.throwIfAborted();
    return { requestId, status: "opened" } as const;
  } catch {
    // An uncertain write must be reconciled by the controller, never retried here.
    throw new Error("PRE opening unavailable");
  }
}
