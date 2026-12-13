import { describe, expect, it } from "vitest";
import {
  base64UrlDecode,
  base64UrlEncode,
  DIRECT_FILE_CHUNK_BYTES,
  DIRECT_FILE_WINDOW,
  type DirectRole,
  type DirectTicketClaims,
  decodeDirectChunk,
  encodeDirectChunk,
  parseDirectControlFrame,
  parseDirectFileFrame,
  parseDirectRpcFrame,
  sdpFingerprint,
  splitDirectTicket,
} from "../../../../../contracts/direct-device-channel.js";
import {
  type DirectKeyPair,
  generateDirectKeyPair,
  sha256Hex,
  signDirectTicket,
  verifyDirectTicket,
} from "./crypto.js";
import { DirectEventCursor, DirectEventLog } from "./events.js";
import { DirectFileTransfers } from "./files.js";
import {
  type PrivateMicoBridge,
  privateMicoMethods,
  unavailablePrivateMicoBridge,
} from "./private-mico.js";
import { DirectRpcClient, DirectRpcError, DirectRpcServer } from "./rpc.js";
import {
  DirectClientSession,
  DirectHostSession,
  DirectReplayGuard,
  DirectSessionError,
} from "./session.js";
import { fakePortPair, fakePorts, settle } from "./testing.js";

const FP_CLIENT = `sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`;
const FP_PC = `sha-256 ${Array.from({ length: 32 }, () => "CD").join(":")}`;

async function world(
  options: { role?: DirectRole; now?: number; bridge?: PrivateMicoBridge } = {},
) {
  const api = await generateDirectKeyPair();
  const pc = await generateDirectKeyPair();
  const client = await generateDirectKeyPair();
  const now = options.now ?? Date.now();
  let serial = 0;
  const ticket = (overrides: Partial<DirectTicketClaims> = {}, signer: DirectKeyPair = api) =>
    signDirectTicket(
      {
        v: 1,
        kid: "k1",
        jti: `t-${++serial}`,
        sub: "account-a",
        spc: "space-a",
        dev: "phone-1",
        pc: "pc-1",
        pck: pc.publicId,
        ck: client.publicId,
        role: options.role ?? "owner",
        iat: now,
        exp: now + 60_000,
        ...overrides,
      },
      signer.privateKey,
    );
  const replay = new DirectReplayGuard();
  const bridge = options.bridge ?? unavailablePrivateMicoBridge;
  const stored = new Map<string, { name: string; mime?: string; bytes: Uint8Array }>();
  const local = privateMicoMethods(bridge, {
    put: async (file) => {
      const id = `f${stored.size + 1}`;
      stored.set(id, file);
      return id;
    },
    get: async (id) => stored.get(id),
  });
  const host = (
    ports: ReturnType<typeof fakePorts>[1],
    fingerprints = { client: FP_CLIENT, pc: FP_PC },
  ) => {
    const session = new DirectHostSession({
      ports,
      pc: { deviceId: "pc-1", accountId: "account-a", key: pc },
      ticketKeys: () => new Map([["k1", api.publicId]]),
      fingerprints,
      replay,
      methods: local.methods,
      context: () => ({}),
      files: local.receiver,
      timers: false,
      onClose: () => local.release(session),
    });
    session.start();
    return session;
  };
  const connect = async (
    ticketText: string,
    key: DirectKeyPair = client,
    fingerprints = { client: FP_CLIENT, pc: FP_PC },
  ) => {
    const [clientPorts, pcPorts] = fakePorts();
    const session = host(pcPorts);
    const opened = DirectClientSession.connect({
      ports: clientPorts,
      ticket: ticketText,
      key,
      fingerprints,
      timers: false,
      handshakeMs: 2_000,
    });
    return { opened, host: session };
  };
  return { api, pc, client, ticket, connect, host, stored, replay };
}

describe("direct device channel contract", () => {
  it("round-trips base64url, chunks and SDP fingerprints", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
    expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes);
    const chunk = decodeDirectChunk(encodeDirectChunk(7, 3, new Uint8Array([9, 8])));
    expect(chunk).toMatchObject({ x: 7, index: 3 });
    expect([...chunk.data]).toEqual([9, 8]);
    expect(() => encodeDirectChunk(1, 0, new Uint8Array(DIRECT_FILE_CHUNK_BYTES + 1))).toThrow();
    const hex = Array.from({ length: 32 }, () => "ab").join(":");
    expect(sdpFingerprint(`v=0\r\na=fingerprint:sha-256 ${hex}\r\n`)).toBe(
      `sha-256 ${hex.toUpperCase()}`,
    );
    expect(sdpFingerprint("v=0\r\n")).toBeNull();
    expect(
      sdpFingerprint(
        `a=fingerprint:sha-256 ${hex}\na=fingerprint:sha-256 ${hex.replace("ab", "cd")}`,
      ),
    ).toBeNull();
  });

  it("rejects malformed and oversized frames", () => {
    expect(() => parseDirectControlFrame("{}")).toThrow();
    expect(() => parseDirectControlFrame("x".repeat(70_000))).toThrow();
    expect(() =>
      parseDirectRpcFrame(JSON.stringify({ t: "call", id: 1, m: "shell.exec;rm" })),
    ).toThrow();
    expect(
      parseDirectRpcFrame(JSON.stringify({ t: "call", id: 1, m: "privateMico.list" })),
    ).toEqual({ t: "call", id: 1, m: "privateMico.list" });
    expect(() =>
      parseDirectFileFrame(
        JSON.stringify({ t: "offer", x: 1, name: "../etc", size: 1, sha256: "0".repeat(64) }),
      ),
    ).toThrow();
  });

  it("signs tickets that only the API key verifies and refuses expired or tampered ones", async () => {
    const { api, ticket } = await world();
    const keys = new Map([["k1", api.publicId]]);
    const good = await ticket();
    expect("claims" in (await verifyDirectTicket(good, keys, Date.now()))).toBe(true);
    expect(
      await verifyDirectTicket(await ticket({}, await generateDirectKeyPair()), keys, Date.now()),
    ).toEqual({ error: "bad_ticket" });
    expect(await verifyDirectTicket(good, keys, Date.now() + 200_000)).toEqual({
      error: "ticket_expired",
    });
    const { payload, signature } = splitDirectTicket(good);
    const forged = base64UrlEncode(
      new TextEncoder().encode(
        JSON.stringify({ ...splitDirectTicket(good).claims, sub: "account-b" }),
      ),
    );
    expect(payload).not.toBe(forged);
    expect(await verifyDirectTicket(`${forged}.${signature}`, keys, Date.now())).toEqual({
      error: "bad_ticket",
    });
    expect(() => splitDirectTicket(`${payload}.${signature}.x`)).toThrow();
  });
});

describe("direct session handshake", () => {
  it("opens with mutual device-key authentication and the role's permissions", async () => {
    const w = await world();
    const { opened, host } = await w.connect(await w.ticket());
    const session = await opened;
    expect(host.open).toBe(true);
    expect(session.capabilities).toEqual({ rpc: 1, events: 1, files: 1 });
    expect([...session.permissions].sort()).toEqual([
      "files.read",
      "files.write",
      "privateMico.read",
      "privateMico.write",
    ]);
    await expect(session.call("privateMico.list")).rejects.toMatchObject({
      code: "private_mico_unavailable",
    });
  });

  it.each([
    ["another PC", { pc: "pc-2" }, "wrong_pc"],
    ["another account", { sub: "account-b" }, "wrong_account"],
    [
      "an expired ticket",
      { iat: Date.now() - 300_000, exp: Date.now() - 250_000 },
      "ticket_expired",
    ],
  ] as const)("refuses %s", async (_name, overrides, code) => {
    const w = await world();
    const { opened, host } = await w.connect(await w.ticket(overrides));
    await expect(opened).rejects.toMatchObject({ code });
    expect(host.open).toBe(false);
  });

  it("refuses a replayed ticket and a ticket signed by another key", async () => {
    const w = await world();
    const ticket = await w.ticket();
    await (await w.connect(ticket)).opened;
    await expect((await w.connect(ticket)).opened).rejects.toMatchObject({
      code: "ticket_replayed",
    });
    await expect(
      (await w.connect(await w.ticket({}, await generateDirectKeyPair()))).opened,
    ).rejects.toMatchObject({ code: "bad_ticket" });
  });

  it("refuses a client that does not hold the ticket's key", async () => {
    const w = await world();
    const thief = await generateDirectKeyPair();
    // The thief presents the stolen ticket as if it were its own key.
    const stolen = await w.ticket();
    await expect(
      DirectClientSession.connect({
        ports: fakePorts()[0],
        ticket: stolen,
        key: thief,
        fingerprints: { client: FP_CLIENT, pc: FP_PC },
        timers: false,
      }),
    ).rejects.toMatchObject({ code: "bad_ticket" });
    // A thief that claims the ticket's public key but signs with its own is refused by the PC.
    const { opened } = await w.connect(stolen, { ...thief, publicId: w.client.publicId });
    await expect(opened).rejects.toMatchObject({ code: "bad_signature" });
  });

  it("fails when the DTLS fingerprints differ, as with a relay that terminated DTLS", async () => {
    const w = await world();
    const ticket = await w.ticket();
    const [clientPorts, pcPorts] = fakePorts();
    w.host(pcPorts, { client: FP_PC, pc: FP_CLIENT });
    await expect(
      DirectClientSession.connect({
        ports: clientPorts,
        ticket,
        key: w.client,
        fingerprints: { client: FP_CLIENT, pc: FP_PC },
        timers: false,
        handshakeMs: 2_000,
      }),
    ).rejects.toMatchObject({ code: "bad_signature" });
  });

  it("refuses a PC that cannot sign with the ticket's PC key", async () => {
    const w = await world();
    const impostor = await generateDirectKeyPair();
    const ticket = await w.ticket();
    const [clientPorts, pcPorts] = fakePorts();
    const host = new DirectHostSession({
      ports: pcPorts,
      pc: {
        deviceId: "pc-1",
        accountId: "account-a",
        key: { ...impostor, publicId: w.pc.publicId },
      },
      ticketKeys: () => new Map([["k1", w.api.publicId]]),
      fingerprints: { client: FP_CLIENT, pc: FP_PC },
      replay: new DirectReplayGuard(),
      methods: {},
      context: () => ({}),
      timers: false,
    });
    host.start();
    await expect(
      DirectClientSession.connect({
        ports: clientPorts,
        ticket,
        key: w.client,
        fingerprints: { client: FP_CLIENT, pc: FP_PC },
        timers: false,
        handshakeMs: 2_000,
      }),
    ).rejects.toEqual(new DirectSessionError("bad_signature"));
  });

  it("reauthenticates with a fresh ticket for the same key and refuses one for another device", async () => {
    const w = await world();
    const session = await (await w.connect(await w.ticket())).opened;
    expect(await session.reauth(await w.ticket())).toBeGreaterThan(Date.now());
    const other = await w.ticket({ dev: "laptop-9" });
    const closed = new Promise((resolve) => session.onClose(resolve));
    void session.reauth(other).catch(() => undefined);
    expect(await closed).toBe("bad_ticket");
  });
});

describe("direct rpc", () => {
  it("filters methods by the ticket's role", async () => {
    const sent: unknown[] = [];
    const bridge: PrivateMicoBridge = {
      ...unavailablePrivateMicoBridge,
      list: async () => ({ micos: [{ id: "m1", name: "Private" }], conversations: [] }),
      send: async (input) => {
        sent.push(input);
        return { conversationId: "c1", runId: "r1" };
      },
    };
    const viewer = await world({ role: "viewer", bridge });
    const session = await (await viewer.connect(await viewer.ticket())).opened;
    expect(await session.call("privateMico.list")).toEqual({
      micos: [{ id: "m1", name: "Private" }],
      conversations: [],
    });
    await expect(
      session.call("privateMico.send", { micoId: "m1", text: "hi", clientNonce: "n1" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(session.call("system.shell", {})).rejects.toMatchObject({
      code: "unknown_method",
    });
    expect(sent).toEqual([]);
    const owner = await world({ bridge });
    const ownerSession = await (await owner.connect(await owner.ticket())).opened;
    await expect(
      ownerSession.call("privateMico.send", { micoId: "m1", text: "hi", clientNonce: "n1" }),
    ).resolves.toEqual({ conversationId: "c1", runId: "r1" });
    await expect(
      ownerSession.call("privateMico.send", { micoId: "m1", text: "", clientNonce: "n1" }),
    ).rejects.toMatchObject({ code: "bad_params" });
  });

  it("cancels a call and rejects pending calls when the channel closes", async () => {
    const [a, b] = fakePortPair();
    let aborted = false;
    new DirectRpcServer(
      b,
      {
        "slow.wait": {
          permission: "privateMico.read",
          handle: (_p, { signal }) =>
            new Promise((_resolve, reject) =>
              signal.addEventListener("abort", () => {
                aborted = true;
                reject(new DirectRpcError("cancelled"));
              }),
            ),
        },
      },
      () => ({}),
      () => new Set(["privateMico.read"]),
    );
    const client = new DirectRpcClient(a);
    const controller = new AbortController();
    const call = client.call("slow.wait", undefined, { signal: controller.signal });
    await settle();
    controller.abort();
    await expect(call).rejects.toMatchObject({ code: "cancelled" });
    await settle();
    expect(aborted).toBe(true);
    const pending = client.call("slow.wait");
    a.close();
    await expect(pending).rejects.toMatchObject({ code: "closed" });
  });
});

describe("direct events", () => {
  it("numbers only readable events, so filtering never looks like loss", async () => {
    const [a, b] = fakePortPair();
    const log = new DirectEventLog(b, () => new Set(["privateMico.read"]));
    const seen: number[] = [];
    let resets = 0;
    new DirectEventCursor(a, { event: (_t, _d, seq) => seen.push(seq), reset: () => resets++ });
    expect(log.publish("conversation:c1", "privateMico.read", { n: 1 })).toBe(1);
    expect(log.publish("conversation:c1", "privateMico.write", { secret: true })).toBeUndefined();
    expect(log.publish("conversation:c1", "privateMico.read", { n: 2 })).toBe(2);
    await settle();
    expect(seen).toEqual([1, 2]);
    expect(resets).toBe(0);
  });

  it("resyncs after events the PC held back on a slow channel", async () => {
    let buffered = 0;
    const [a, b] = fakePortPair({ buffered: () => buffered });
    const log = new DirectEventLog(b, () => new Set(["privateMico.read"]), { highWater: 100 });
    const seen: number[] = [];
    new DirectEventCursor(a, { event: (_t, _d, seq) => seen.push(seq), reset: () => undefined });
    log.publish("conversation:c1", "privateMico.read", 1);
    buffered = 1_000;
    log.publish("conversation:c1", "privateMico.read", 2);
    log.publish("conversation:c1", "privateMico.read", 3);
    buffered = 0;
    log.publish("conversation:c1", "privateMico.read", 4);
    await settle();
    expect(seen).toEqual([1]);
    log.announceHead();
    await settle();
    await settle();
    expect(seen).toEqual([1, 2, 3, 4]);
    log.publish("conversation:c1", "privateMico.read", 5);
    await settle();
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it("resets when the asked range is no longer kept", async () => {
    let buffered = 0;
    const [a, b] = fakePortPair({ buffered: () => buffered });
    const log = new DirectEventLog(b, () => new Set(["privateMico.read"]), {
      buffer: 2,
      highWater: 100,
    });
    const seen: number[] = [];
    const resets: number[] = [];
    const cursor = new DirectEventCursor(a, {
      event: (_t, _d, seq) => seen.push(seq),
      reset: (seq) => resets.push(seq),
    });
    buffered = 1_000;
    for (let i = 0; i < 5; i++) log.publish("conversation:c1", "privateMico.read", i);
    buffered = 0;
    log.announceHead();
    await settle();
    await settle();
    expect(seen).toEqual([]);
    expect(resets).toEqual([5]);
    expect(cursor.position).toBe(5);
    log.publish("conversation:c1", "privateMico.read", 6);
    await settle();
    expect(seen).toEqual([6]);
  });
});

describe("direct files", () => {
  const receiver = (store: Map<string, Uint8Array>) => ({
    admit: () => null,
    complete: async (_offer: unknown, bytes: Uint8Array) => {
      const id = `f${store.size + 1}`;
      store.set(id, bytes);
      return { fileId: id };
    },
  });

  it("sends in acknowledged chunks within the window and verifies the digest", async () => {
    const [a, b] = fakePortPair();
    const store = new Map<string, Uint8Array>();
    const sender = new DirectFileTransfers(a, "client", {
      admit: () => "unexpected",
      complete: async () => undefined,
    });
    new DirectFileTransfers(b, "pc", receiver(store));
    const bytes = new Uint8Array(DIRECT_FILE_CHUNK_BYTES * 20 + 5).map((_, i) => i % 251);
    let maxAhead = 0;
    const acks: number[] = [];
    b.onMessage(() => {
      const chunks = a.sent.filter((frame) => typeof frame !== "string").length;
      maxAhead = Math.max(maxAhead, chunks - acks.length);
    });
    a.onMessage((data) => {
      if (typeof data === "string" && data.includes('"ack"')) acks.push(1);
    });
    await expect(sender.send(bytes, { name: "notes.bin" })).resolves.toEqual({ fileId: "f1" });
    expect(await sha256Hex(store.get("f1")!)).toBe(await sha256Hex(bytes));
    expect(maxAhead).toBeLessThanOrEqual(DIRECT_FILE_WINDOW + 1);
    await expect(sender.send(new Uint8Array(0), { name: "empty.txt" })).resolves.toEqual({
      fileId: "f2",
    });
  });

  it("refuses files over the limit before sending any byte", async () => {
    const [a, b] = fakePortPair();
    const sender = new DirectFileTransfers(
      a,
      "client",
      { admit: () => "unexpected", complete: async () => undefined },
      { maxBytes: 10 },
    );
    new DirectFileTransfers(b, "pc", receiver(new Map()), { maxBytes: 4 });
    await expect(sender.send(new Uint8Array(11), { name: "big" })).rejects.toMatchObject({
      code: "too_large",
    });
    await expect(sender.send(new Uint8Array(8), { name: "big" })).rejects.toMatchObject({
      code: "too_large",
    });
    expect(a.sent.some((frame) => typeof frame !== "string")).toBe(false);
  });

  it("aborts on an out-of-order chunk", async () => {
    const [a, b] = fakePortPair();
    new DirectFileTransfers(b, "pc", receiver(new Map()));
    const answers: string[] = [];
    a.onMessage((data) => typeof data === "string" && answers.push(JSON.parse(data).t));
    a.send(JSON.stringify({ t: "offer", x: 1, name: "a", size: 4, sha256: "0".repeat(64) }));
    await settle();
    a.send(encodeDirectChunk(1, 1, new Uint8Array(4)));
    await settle();
    expect(answers).toEqual(["accept", "abort"]);
  });

  it("uploads through the session and downloads only files the client asked for", async () => {
    const w = await world();
    const session = await (await w.connect(await w.ticket())).opened;
    const { fileId } = await session.upload(new TextEncoder().encode("hello"), {
      name: "hello.txt",
      mime: "text/plain",
    });
    expect(fileId).toBe("f1");
    const file = await session.download("f1");
    expect(new TextDecoder().decode(file.bytes)).toBe("hello");
    expect(file).toMatchObject({ name: "hello.txt", mime: "text/plain" });
    await expect(session.download("missing")).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not let a viewer upload", async () => {
    const w = await world({ role: "viewer" });
    const session = await (await w.connect(await w.ticket())).opened;
    await expect(session.upload(new Uint8Array(3), { name: "x" })).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(w.stored.size).toBe(0);
  });
});

describe("private mico stream", () => {
  it("forwards a followed conversation's events and stops when the session closes", async () => {
    let emit:
      | ((event: { kind: "delta"; conversationId: string; data: unknown }) => void)
      | undefined;
    let stopped = 0;
    const bridge: PrivateMicoBridge = {
      ...unavailablePrivateMicoBridge,
      stream: async (_input, sink) => {
        emit = sink;
        return () => stopped++;
      },
    };
    const w = await world({ bridge });
    const { opened, host } = await w.connect(await w.ticket());
    const session = await opened;
    const events: unknown[] = [];
    session.onEvent((topic, data) => events.push([topic, data]));
    await session.call("privateMico.stream", { conversationId: "c1" });
    emit?.({ kind: "delta", conversationId: "c1", data: { text: "Hel" } });
    emit?.({ kind: "delta", conversationId: "c2", data: { text: "other" } });
    await settle();
    expect(events).toEqual([["conversation:c1", { kind: "delta", data: { text: "Hel" } }]]);
    host.close();
    await settle();
    expect(stopped).toBe(1);
    expect(session.closed).toBe(true);
  });
});
