import { execFileSync, fork } from "node:child_process";
import {
  generateKeyPairSync,
  hash,
  randomBytes,
  randomUUID,
  sign,
  X509Certificate,
} from "node:crypto";
import { once } from "node:events";
import { access, lstat, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import * as accountConfig from "./centinela-pre-config.js";
import type { Claim } from "./centinela-pre-identity.js";
import {
  enrollmentOwner,
  type PreIssuerHost,
  type SplitHost,
  splitPreIssuer,
} from "./centinela-pre-issuer.js";
import { mountPreIdentity } from "./centinela-pre-mount.js";
import { mountPreOwnerAccounts, mountPreOwnerSource } from "./centinela-pre-owner-mount.js";
import * as transport from "./centinela-pre-transport.js";
import { listenPreIdentity, listenPreOwner, preOwnerRegistry } from "./centinela-pre-transport.js";

const nonce = () => randomBytes(32).toString("hex");
const fingerprint = (pem: Buffer) => hash("sha256", new X509Certificate(pem).raw);
async function certificates(dir: string) {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  openssl(
    "req",
    "-x509",
    ...key,
    "-days",
    "1",
    "-subj",
    "/CN=QA",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  );
  for (const role of ["server", "client"]) {
    openssl(
      "req",
      "-new",
      ...key,
      "-subj",
      `/CN=${role}`,
      "-keyout",
      `${role}.key`,
      "-out",
      `${role}.csr`,
    );
    await writeFile(
      join(dir, "ext"),
      `basicConstraints=CA:FALSE\nextendedKeyUsage=${role}Auth\nsubjectAltName=IP:127.0.0.1\n`,
    );
    openssl(
      "x509",
      "-req",
      "-in",
      `${role}.csr`,
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      "ext",
      "-out",
      `${role}.pem`,
    );
  }
  const load = (name: string) => readFile(join(dir, name));
  const ca = await load("ca.pem");
  const leaf = async (role: string) => ({
    ca,
    cert: await load(`${role}.pem`),
    key: await load(`${role}.key`),
  });
  return { client: await leaf("client"), server: await leaf("server") };
}

async function signer(role: "issuer" | "mico") {
  const path = fileURLToPath(
    new URL("../../../scripts/qa-pre-signer-fixture.mjs", import.meta.url),
  );
  const child = fork(path, [role], {
    env: {},
    execArgv: ["--permission", `--allow-fs-read=${path}`],
    silent: true,
  });
  onTestFinished(() => {
    child.kill();
  });
  const receive = async (signal: AbortSignal) =>
    (await once(child, "message", { signal }))[0] as string;
  const key = await receive(AbortSignal.timeout(3000));
  return {
    key,
    pid: child.pid,
    bind: (reservation: unknown, reviewerKey: string) => child.send({ reservation, reviewerKey }),
    sign: async (claim: Claim, signature: string | null, signal: AbortSignal) => {
      const reply = receive(signal);
      child.send({ claim, signature });
      return reply;
    },
  };
}

async function setup(dropProof = false, start = true) {
  const ledger = await mkdtemp(join(tmpdir(), "qa-pre-"));
  onTestFinished(() => rm(ledger, { recursive: true, force: true }));
  const { client, server } = await certificates(ledger);
  const [issuer, mico] = await Promise.all([signer("issuer"), signer("mico")]);
  expect(new Set([process.pid, issuer.pid, mico.pid]).size).toBe(3);
  const now = Date.now();
  const iso = (ms: number) => new Date(now + ms).toISOString();
  const subject = {
    environment: "PRE",
    userId: "owner",
    spaceId: "space",
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
  } as const;
  const publicKey = () =>
    generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }).toString();
  const reservation = {
    ...subject,
    challenge: nonce(),
    createdAt: iso(-1000),
    deadline: iso(110000),
    identityLimit: iso(300000),
    issuerKey: issuer.key,
    operatorKey: publicKey(),
    authorityKey: publicKey(),
    supervisorKey: publicKey(),
  };
  const reviewerKey = mico.key;
  issuer.bind(reservation, reviewerKey);
  mico.bind(reservation, reviewerKey);
  const bot = {
    id: subject.reviewer,
    userId: subject.userId,
    spaceId: subject.spaceId,
    createdAt: new Date(now - 90000),
  };
  const grant = JSON.stringify({
    ...subject,
    reviewerKey,
    expiresAt: iso(200000),
    botCreatedAt: bot.createdAt.toISOString(),
    notBefore: iso(-60000),
    issuerKey: issuer.key,
    generation: randomUUID(),
  });
  const grantPath = join(ledger, "grant");
  await writeFile(grantPath, grant, { mode: 0o600 });
  const findFirst = vi.fn(async (): Promise<typeof bot | null> => bot);
  const stop = new AbortController();
  const host: SplitHost = {
    ledger,
    grantPath,
    grantDigest: hash("sha256", grant),
    prisma: { bot: { findFirst } } as unknown as PreIssuerHost["prisma"],
    stop: stop.signal,
    certify: vi.fn((c: Claim, s: AbortSignal) => issuer.sign(c, null, s)),
    prove: vi.fn<SplitHost["prove"]>(async (c, signature, s) => {
      const proof = await mico.sign(c, signature, s);
      if (dropProof) throw Error("Lost signer response");
      return proof;
    }),
  };
  const requestId = randomUUID();
  const channel = { ...server, requestId, clientFingerprint: fingerprint(client.cert) };
  const port = start ? (await listenPreIdentity(host, reservation, channel)).port : 0;
  onTestFinished(() => stop.abort());
  const ready = {
    port,
    requestId,
    reservation,
    reviewerKey,
    serverFingerprint: fingerprint(server.cert),
  };
  function post(
    action: string,
    data: unknown,
    target = port,
    credentials: Partial<typeof client> = client,
  ) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    return new Promise<{ code: number | undefined; body: any }>((resolve, reject) => {
      const req = request(
        {
          ...credentials,
          host: "127.0.0.1",
          port: target,
          agent: false,
          path: `/qa/pre/identity/${action}`,
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.on("end", () =>
            resolve({ code: res.statusCode, body: text ? JSON.parse(text) : null }),
          );
        },
      );
      req.on("error", reject);
      req.end(raw);
    });
  }
  return {
    post,
    host,
    findFirst,
    client,
    channel,
    ready,
    stop,
    issuerPid: issuer.pid,
    micoPid: mico.pid,
  };
}

// These are supervisor contract tests with synthetic custody and tenant records.
// UID isolation is checked separately in a disposable container.
async function mountFixture() {
  const { host, channel, ready, post, issuerPid, micoPid, findFirst } = await setup(false, false);
  if (!issuerPid || !micoPid) throw Error("Missing fixture process");
  const binding = {
    requestId: ready.requestId,
    reservationSha256: nonce(),
    reservation: ready.reservation,
    grantDigest: host.grantDigest,
    reviewerKey: ready.reviewerKey,
    clientFingerprint: channel.clientFingerprint,
    serverFingerprint: ready.serverFingerprint,
    operatorUid: 24003,
    issuer: { pid: issuerPid, uid: 24001 },
    mico: { pid: micoPid, uid: 24002 },
  };
  const current = vi.fn(async (requestId: string, nonce: string) => ({
    ...binding,
    requestId,
    nonce,
    active: true,
  }));
  const supervisor = {
    ...host,
    tls: channel,
    issuer: { ...binding.issuer, certify: host.certify },
    mico: { ...binding.mico, prove: host.prove },
    current,
  };
  return { binding, supervisor, post, findFirst };
}

it("PRE mount rejects shared custody, incorrect pins and missing ownership before listening", async () => {
  const { binding: b, supervisor: s, findFirst } = await mountFixture();
  const mico = { ...b.mico, uid: b.issuer.uid };
  await expect(
    mountPreIdentity({ ...s, mico: { ...s.mico, ...mico } }, { ...b, mico }),
  ).rejects.toThrow();
  await expect(mountPreIdentity(s, { ...b, serverFingerprint: nonce() })).rejects.toThrow();
  expect(findFirst).not.toHaveBeenCalled();
  findFirst.mockResolvedValueOnce(null);
  await expect(mountPreIdentity(s, b)).rejects.toThrow();
  expect(s.current).not.toHaveBeenCalled();
  s.current.mockImplementationOnce(async (requestId, nonce) => ({
    ...b,
    requestId,
    nonce,
    active: true,
    reservationSha256: "0".repeat(64),
  }));
  await expect(mountPreIdentity(s, b)).rejects.toThrow();
  expect(s.issuer.certify).not.toHaveBeenCalled();
});

it("PRE mount rechecks custody on lookup and withdraws the channel on revocation", async () => {
  const { binding: b, supervisor: s, post } = await mountFixture();
  const { port, close } = await mountPreIdentity(s, b);
  onTestFinished(close);
  const { requestId } = b;
  const result = await post("issue", { requestId, nonce: nonce() }, port);
  expect(result.code).toBe(200);
  expect(s.issuer.certify).toHaveBeenCalledTimes(1);
  expect(s.mico.prove).toHaveBeenCalledTimes(1);
  const query = () =>
    post(
      "lookup",
      { requestId, nonce: nonce(), claim: result.body.evidence.claim, session: null },
      port,
    );
  expect((await query()).code).toBe(200);
  s.current.mockImplementationOnce(async (requestId, nonce) => ({
    ...b,
    requestId,
    nonce,
    active: false,
  }));
  await expect(query()).rejects.toMatchObject({ code: "ECONNRESET" });
  await expect(query()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  const nonces = s.current.mock.calls.map(([, n]) => n);
  expect(new Set(nonces).size).toBe(nonces.length);
});

it("withdraws the private identity listener if the signed registry revokes the owner", async () => {
  const { binding, supervisor, post } = await mountFixture();
  const { prisma, ...isolated } = supervisor;
  const { server, client } = await certificates(await mkdtemp(join(isolated.ledger, "owner-")));
  const grant = JSON.parse(await readFile(isolated.grantPath, "utf8"));
  const issuer = generateKeyPairSync("ed25519");
  grant.issuerKey = issuer.publicKey.export({ format: "pem", type: "spki" }).toString();
  binding.reservation.issuerKey = grant.issuerKey;
  binding.grantDigest = hash("sha256", JSON.stringify(grant));
  await writeFile(isolated.grantPath, JSON.stringify(grant));
  const active = vi.fn(async () => true);
  const source = await listenPreOwner(
    {
      issuerKey: grant.issuerKey,
      reviewerKey: binding.reviewerKey,
      grantDigest: binding.grantDigest,
      stop: isolated.stop,
      prisma,
      active,
      signOwner: async (bytes) => sign(null, bytes, issuer.privateKey).toString("base64"),
    },
    grant,
    { ...server, clientFingerprint: fingerprint(client.cert) },
  );
  onTestFinished(source.close);
  const registry = preOwnerRegistry({
    ...client,
    port: source.port,
    grantDigest: binding.grantDigest,
    serverFingerprint: fingerprint(server.cert),
  });
  const { port, close } = await mountPreIdentity({ ...isolated, registry }, binding);
  onTestFinished(close);
  expect(active).toHaveBeenCalledTimes(2);
  active.mockResolvedValue(false);
  const issue = () => post("issue", { requestId: binding.requestId, nonce: nonce() }, port);
  await expect(issue()).rejects.toMatchObject({ code: "ECONNRESET" });
  await expect(issue()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  expect(isolated.issuer.certify).not.toHaveBeenCalled();
  expect(isolated.mico.prove).not.toHaveBeenCalled();
});

it("binds mTLS, reservation and nonce, then checks live identity and revocation", async () => {
  const { post, host, findFirst, channel, ready, stop } = await setup();
  const { requestId, reservation } = ready;
  const wrong = await listenPreIdentity(host, reservation, {
    ...channel,
    clientFingerprint: nonce(),
  });
  const input = { requestId, nonce: nonce() };
  expect((await post("issue", input, wrong.port)).code).toBe(403);
  wrong.close();
  expect((await post("issue", { ...input, requestId: randomUUID() })).code).toBe(403);
  expect((await post("issue", `{"nonce":"invalid",${JSON.stringify(input).slice(1)}`)).code).toBe(
    403,
  );
  const result = await post("issue", input);
  expect(result.code).toBe(200);
  const claim = result.body.evidence.claim;
  const lookup = { ...input, claim, session: null };
  expect((await post("lookup", lookup)).code).toBe(403);
  for (const session of [null, randomUUID()]) {
    const query = { ...lookup, nonce: nonce(), session };
    expect(await post("lookup", query)).toMatchObject({
      code: 200,
      body: { session, requestId, nonce: query.nonce, status: { active: true } },
    });
  }
  findFirst.mockResolvedValueOnce(null);
  expect((await post("lookup", { ...lookup, nonce: nonce() })).code).toBe(403);
  await rm(host.grantPath);
  expect((await post("lookup", { ...lookup, nonce: nonce() })).code).toBe(403);
  stop.abort();
  await expect(post("issue", input)).rejects.toThrow();
});

it("rejects a client without a certificate before reaching the issuer", async () => {
  const { post, host, client, ready, findFirst } = await setup();
  const input = { requestId: ready.requestId, nonce: nonce() };
  await expect(post("issue", input, ready.port, { ca: client.ca })).rejects.toMatchObject({
    code: "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED",
  });
  expect(findFirst).not.toHaveBeenCalled();
  expect(host.certify).not.toHaveBeenCalled();
  expect(host.prove).not.toHaveBeenCalled();
  expect(await readdir(host.ledger)).not.toContain(`issuer-${ready.reservation.challenge}`);
});

it("withdraws the listener on Stop during issuance and burns the uncertain challenge", async () => {
  const { post, host, ready, stop } = await setup();
  const certify = vi.mocked(host.certify);
  const sign = certify.getMockImplementation();
  if (!sign) throw Error("Missing test signer");
  // Simulate a signature already produced when cancellation overtakes its delivery.
  certify.mockImplementationOnce(async (claim, signal) => {
    const late = await sign(claim, signal);
    stop.abort();
    return late;
  });
  const send = () => post("issue", { requestId: ready.requestId, nonce: nonce() });
  await expect(send()).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(stop.signal.aborted).toBe(true);
  await expect(send()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  const { reservation } = ready;
  const marker = join(host.ledger, `issuer-${reservation.challenge}`);
  expect(await readFile(marker, "utf8")).toMatch(/^[a-f0-9]{64}$/);
  const restarted = splitPreIssuer({ ...host, stop: new AbortController().signal }, reservation);
  await expect(restarted.issue()).rejects.toThrow("PRE issuer unavailable");
  expect(certify).toHaveBeenCalledTimes(1);
  expect(host.prove).not.toHaveBeenCalled();
});

it("never signs twice after a lost response, even across restart", async () => {
  const { post, host, ready } = await setup(true);
  const send = () => post("issue", { requestId: ready.requestId, nonce: nonce() });
  expect((await send()).code).toBe(403);
  expect((await send()).code).toBe(403);
  await expect(splitPreIssuer(host, ready.reservation).issue()).rejects.toThrow();
  expect(host.certify).toHaveBeenCalledTimes(1);
});

const dir = process.env.QA_PRE_INTEROP_DIR;
it.runIf(dir)(
  "Jarvis interop",
  async () => {
    if (!dir) throw Error();
    const info = await lstat(dir);
    expect(info.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0).toBe(
      true,
    );
    expect(await readdir(dir)).toEqual([]);
    const { ready, client, host, findFirst } = await setup();
    const publish = (name: string, data: Buffer | string) =>
      writeFile(join(dir, name), data, { flag: "wx", mode: 0o600 });
    await publish("ca.pem", client.ca);
    await publish("client.key", client.key);
    await publish("client.pem", client.cert);
    await publish("pending", JSON.stringify(ready));
    await rename(join(dir, "pending"), join(dir, "ready.json"));
    for (let i = 0; i < 900; i++) {
      if (
        await access(join(dir, "done")).then(
          () => true,
          () => false,
        )
      ) {
        expect(host.certify).toHaveBeenCalledTimes(1);
        expect(findFirst.mock.calls.length).toBeGreaterThanOrEqual(6);
        return;
      }
      await delay(100);
    }
    throw Error("Jarvis interop timeout");
  },
  100000,
);

it("binds ownership checks to the isolated registry over mutual TLS", async () => {
  const { host, channel, client, stop, findFirst } = await setup(false, false);
  const grant = JSON.parse(await readFile(host.grantPath, "utf8"));
  const issuer = generateKeyPairSync("ed25519");
  grant.issuerKey = issuer.publicKey.export({ format: "pem", type: "spki" }).toString();
  const pins = { issuerKey: grant.issuerKey, reviewerKey: grant.reviewerKey, stop: stop.signal };
  const grantDigest = hash("sha256", JSON.stringify(grant));
  const active = vi.fn(async () => true);
  const registry = await listenPreOwner(
    {
      ...pins,
      grantDigest,
      prisma: host.prisma,
      active,
      signOwner: async (bytes) => sign(null, bytes, issuer.privateKey).toString("base64"),
    },
    grant,
    channel,
  );
  onTestFinished(registry.close);
  const config = {
    ...client,
    port: registry.port,
    serverFingerprint: fingerprint(channel.cert),
    grantDigest,
  };
  const read = (options = config) =>
    enrollmentOwner({ ...pins, registry: preOwnerRegistry(options) }, grant, stop.signal);
  await expect(read({ ...config, serverFingerprint: nonce() })).rejects.toThrow();
  await expect(read({ ...config, cert: channel.cert, key: channel.key })).rejects.toThrow();
  expect(findFirst).not.toHaveBeenCalled();
  await expect(read()).resolves.toEqual(grant);
  const transport = preOwnerRegistry(config);
  const q = { nonce: nonce(), grantDigest };
  await transport.query(q, stop.signal);
  await expect(transport.query(q, stop.signal)).rejects.toThrow();
  active.mockResolvedValue(false);
  await expect(read()).rejects.toThrow();
  stop.abort();
  await expect(read()).rejects.toThrow();
});

it("wires private owner mounts independently and closes on Stop without issuing evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "owner-mount-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { server, client } = await certificates(dir);
  const key = () =>
    generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  const now = Date.now();
  const grant = {
    environment: "PRE",
    userId: "owner",
    spaceId: "space",
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
    reviewerKey: key(),
    expiresAt: new Date(now + 60000).toISOString(),
    botCreatedAt: new Date(now - 5000).toISOString(),
    notBefore: new Date(now - 1000).toISOString(),
    issuerKey: key(),
    generation: randomUUID(),
  };
  const binding = {
    environment: "PRE",
    issuerKey: grant.issuerKey,
    reviewerKey: grant.reviewerKey,
    grantDigest: hash("sha256", JSON.stringify(grant)),
    serverFingerprint: fingerprint(server.cert),
    clientFingerprint: fingerprint(client.cert),
  };
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  const signOwner = vi.fn(async (): Promise<string> => {
    throw Error("no signing");
  });
  const findFirst = vi.fn(async () => ({
    id: grant.reviewer,
    userId: grant.userId,
    spaceId: grant.spaceId,
    createdAt: new Date(grant.botCreatedAt),
  }));
  const source = {
    stop: stop.signal,
    tls: server,
    prisma: { bot: { findFirst } } as unknown as PreIssuerHost["prisma"],
    active: vi.fn(async () => true),
    signOwner,
  };
  const listener = vi.spyOn(transport, "listenPreOwner").mockImplementation(async (host) => {
    const close = vi.fn();
    host.stop.addEventListener("abort", close, { once: true });
    return { port: 7443, close };
  });
  const config = vi.spyOn(accountConfig, "preAccountConfig");
  onTestFinished(() => {
    listener.mockRestore();
    config.mockRestore();
  });
  await expect(
    mountPreOwnerSource(source, { ...binding, environment: "LIVE" }, grant),
  ).rejects.toThrow();
  await expect(
    mountPreOwnerSource(
      source,
      { ...binding, clientFingerprint: binding.serverFingerprint },
      grant,
    ),
  ).rejects.toThrow();
  await expect(
    mountPreOwnerSource({ ...source, tls: { ...server, key: client.key } }, binding, grant),
  ).rejects.toThrow();
  await expect(
    mountPreOwnerSource(source, binding, { ...grant, userId: "other" }),
  ).rejects.toThrow();
  expect(findFirst).not.toHaveBeenCalled();
  const interrupted = new AbortController();
  const pending = mountPreOwnerSource(
    {
      ...source,
      stop: interrupted.signal,
      active: async () => {
        queueMicrotask(() => interrupted.abort());
        return new Promise<boolean>(() => {});
      },
    },
    binding,
    grant,
  );
  await expect(pending).rejects.toThrow("PRE owner mount stopped");
  source.active.mockResolvedValueOnce(false);
  await expect(mountPreOwnerSource(source, binding, grant)).rejects.toThrow();
  expect(listener).not.toHaveBeenCalled();
  const mounted = await mountPreOwnerSource(source, binding, grant);
  const sourceHost = listener.mock.calls[0][0];
  expect(sourceHost.prisma).toBe(source.prisma);
  const options = { ...binding, port: mounted.port };
  const origin = "https://127.0.0.1:18443";
  const host = {
    tls: client,
    stop: stop.signal,
    ledger: dir,
    retain: vi.fn(),
    auth: {
      $context: Promise.resolve({
        baseURL: `${origin}/api/auth`,
        isTrustedOrigin: (o: string) => o === origin,
      }),
      api: { getSession: vi.fn() },
    },
  } as unknown as Parameters<typeof mountPreOwnerAccounts>[0];
  await expect(
    mountPreOwnerAccounts({ ...host, ...{ prisma: source.prisma } }, options, grant, {}),
  ).rejects.toThrow();
  await expect(mountPreOwnerAccounts(host, { ...options, port: 0 }, grant, {})).rejects.toThrow();
  await expect(mountPreOwnerAccounts(host, options, grant, {})).rejects.toThrow();
  expect(config.mock.calls[0][0].stop.aborted).toBe(true);
  config.mockResolvedValueOnce({ origin, ownerId: grant.userId } as Awaited<
    ReturnType<typeof accountConfig.preAccountConfig>
  >);
  const accounts = await mountPreOwnerAccounts(host, options, grant, {});
  const reader = config.mock.calls[1][0];
  expect(reader.registry?.grantDigest).toBe(binding.grantDigest);
  expect(reader).not.toHaveProperty("prisma");
  expect(reader).not.toHaveProperty("signOwner");
  stop.abort();
  expect(reader.stop.aborted).toBe(true);
  expect(sourceHost.stop.aborted).toBe(true);
  expect(() => accounts.preview(new Request(origin))).toThrow();
  expect(
    (await accounts.router.request(`${origin}/private/centinela-pre/enroll`, { method: "POST" }))
      .status,
  ).toBe(403);
  expect(signOwner).not.toHaveBeenCalled();
  expect(host.retain).not.toHaveBeenCalled();
});
