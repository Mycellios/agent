// Explicit private entry points. No process startup, environment or credential discovery.
import { createPrivateKey, hash, X509Certificate } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { checkPreOwner } from "./centinela-enrollment.js";
import { previewOwnerEnrollment, privatePreApprovalRouter } from "./centinela-pre-account.js";
import { preAccountConfig } from "./centinela-pre-config.js";
import { ownerTarget } from "./centinela-pre-issuer.js";
import { inheritedOwnerSocket, ownerPortChannel } from "./centinela-pre-owner-channel.js";
import { listenPreOwner, preOwnerRegistry } from "./centinela-pre-transport.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pins = z.strictObject({
  environment: z.literal("PRE"),
  grantDigest: digest,
  issuerKey: z.string(),
  reviewerKey: z.string(),
  clientFingerprint: digest,
  serverFingerprint: digest,
});
type Local = {
  stop: AbortSignal;
  tls: Pick<Parameters<typeof listenPreOwner>[2], "ca" | "cert" | "key">;
};
type Source = Local & Pick<Parameters<typeof listenPreOwner>[0], "prisma" | "signOwner" | "active">;
type Accounts = Local &
  Pick<Parameters<typeof privatePreApprovalRouter>[0], "auth" | "ledger" | "retain">;

function requireMount(value: unknown): asserts value {
  if (!value) throw Error("Invalid PRE owner mount");
}

function prepare(host: Local, config: unknown, proposal: unknown, server: boolean) {
  host.stop.throwIfAborted();
  const binding = pins.parse(config);
  const control = new AbortController();
  const close = () => control.abort();
  const stop = AbortSignal.any([host.stop, control.signal]);
  const { issuerKey, reviewerKey, grantDigest, clientFingerprint, serverFingerprint } = binding;
  const identity = { issuerKey, reviewerKey, grantDigest, stop };
  const grant = ownerTarget(identity, proposal);
  const tls = {
    cert: Buffer.from(host.tls.cert),
    key: Buffer.from(host.tls.key),
    ca: Buffer.from(host.tls.ca),
  };
  const leaf = new X509Certificate(tls.cert);
  const ca = new X509Certificate(tls.ca);
  const now = Date.now();
  const deadline = Math.min(
    Date.parse(grant.expiresAt),
    Date.parse(leaf.validTo),
    Date.parse(ca.validTo),
  );
  requireMount(
    clientFingerprint !== serverFingerprint &&
      hash("sha256", leaf.raw) === (server ? serverFingerprint : clientFingerprint) &&
      ca.ca &&
      !leaf.ca &&
      leaf.checkIssued(ca) &&
      leaf.verify(ca.publicKey) &&
      leaf.checkPrivateKey(createPrivateKey(tls.key)) &&
      (!server || leaf.checkIP("127.0.0.1") === "127.0.0.1") &&
      Date.parse(leaf.validFrom) <= now &&
      Date.parse(ca.validFrom) <= now &&
      now < deadline &&
      deadline - now <= 2147483647,
  );
  const timer = setTimeout(close, deadline - now);
  timer.unref();
  stop.addEventListener("abort", () => clearTimeout(timer), { once: true });
  function current() {
    stop.throwIfAborted();
    requireMount(Date.now() < deadline);
  }
  async function duringStartup<T>(work: Promise<T>) {
    current();
    let cancel = () => {};
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(Error("PRE owner mount stopped"));
      stop.addEventListener("abort", cancel, { once: true });
    });
    try {
      return await Promise.race([work, stopped]);
    } finally {
      stop.removeEventListener("abort", cancel);
    }
  }
  return {
    identity,
    grant,
    tls,
    clientFingerprint,
    serverFingerprint,
    close,
    current,
    duringStartup,
  };
}

// The source supervisor owns the read-only registry and the isolated signer.
// Its Stop must include custody withdrawal even when there are no requests.
export async function mountPreOwnerSource(host: Source, config: unknown, proposal: unknown) {
  const m = prepare(host, config, proposal, true);
  const { identity, grant, close, current } = m;
  try {
    const { prisma } = host;
    const active = host.active.bind(host);
    const signOwner = host.signOwner.bind(host);
    await m.duringStartup(checkPreOwner(prisma, grant));
    current();
    requireMount((await m.duringStartup(active(identity.grantDigest, identity.stop))) === true);
    current();
    const listener = await listenPreOwner(
      {
        ...identity,
        prisma,
        signOwner,
        active: async (digest, signal) => {
          try {
            current();
            requireMount((await active(digest, signal)) === true);
            current();
            return true;
          } catch {
            close();
            return false;
          }
        },
      },
      grant,
      { ...m.tls, clientFingerprint: m.clientFingerprint },
    );
    current();
    return { port: listener.port, close, stop: identity.stop };
  } catch (error) {
    close();
    throw error;
  }
}

// The account supervisor provides the authenticated port separately from its inventory.
// Do not pass through extra host properties (in particular a local Prisma client).
export async function mountPreOwnerAccounts(
  host: Accounts,
  config: unknown,
  proposal: unknown,
  inventory: unknown,
) {
  requireMount(!("prisma" in host) && isAbsolute(host.ledger) && typeof host.retain === "function");
  const { port, ...binding } = pins.extend({ port: z.int().min(1024).max(65535) }).parse(config);
  const m = prepare(host, binding, proposal, false);
  const { identity, grant, close, current } = m;
  try {
    const { stop, issuerKey, reviewerKey, grantDigest } = identity;
    const registry = preOwnerRegistry({
      ...m.tls,
      port,
      grantDigest,
      serverFingerprint: m.serverFingerprint,
    });
    const reader = { stop, issuerKey, reviewerKey, registry };
    const { ownerId, origin } = await m.duringStartup(preAccountConfig(reader, inventory, grant));
    current();
    const accounts = {
      ...reader,
      ownerId,
      origin,
      auth: host.auth,
      ledger: host.ledger,
      retain: host.retain.bind(host),
    };
    const router = await m.duringStartup(privatePreApprovalRouter(accounts, grant));
    current();
    return {
      close,
      stop,
      router,
      preview(request: Request) {
        current();
        return previewOwnerEnrollment(
          { ...reader, ownerId, origin, auth: accounts.auth.api },
          grant,
          request,
        );
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

// Launcher entry points: both accept the exact same port-free configuration.
function inheritedBinding(
  host: Local,
  config: unknown,
  proposal: unknown,
  role: "source" | "accounts",
) {
  const socket = inheritedOwnerSocket();
  try {
    const binding = pins.parse(config);
    const grant = ownerTarget({ ...binding, stop: host.stop }, proposal);
    const channel = ownerPortChannel(socket, binding, Date.parse(grant.expiresAt), host.stop, role);
    return { binding, grant, channel };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

export async function startPreOwnerSource(host: Source, config: unknown, proposal: unknown) {
  const { binding, grant, channel } = inheritedBinding(host, config, proposal, "source");
  try {
    const mounted = await mountPreOwnerSource(
      {
        stop: channel.stop,
        tls: host.tls,
        prisma: host.prisma,
        active: host.active.bind(host),
        signOwner: host.signOwner.bind(host),
      },
      binding,
      grant,
    );
    mounted.stop.addEventListener("abort", channel.close, { once: true });
    mounted.stop.throwIfAborted();
    await channel.publish(mounted.port);
    return { close: channel.close, stop: channel.stop };
  } catch (error) {
    channel.close();
    throw error;
  }
}

export async function startPreOwnerAccounts(
  host: Accounts,
  config: unknown,
  proposal: unknown,
  inventory: unknown,
) {
  const { binding, grant, channel } = inheritedBinding(host, config, proposal, "accounts");
  try {
    requireMount(!("prisma" in host));
    const port = await channel.receive();
    const mounted = await mountPreOwnerAccounts(
      {
        stop: channel.stop,
        tls: host.tls,
        auth: host.auth,
        ledger: host.ledger,
        retain: host.retain.bind(host),
      },
      { ...binding, port },
      grant,
      inventory,
    );
    mounted.stop.addEventListener("abort", channel.close, { once: true });
    mounted.stop.throwIfAborted();
    channel.current();
    return mounted;
  } catch (error) {
    channel.close();
    throw error;
  }
}
