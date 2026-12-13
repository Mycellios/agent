import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateDirectKeyPair } from "../../../packages/contracts/src/direct-channel/crypto.js";
import type { DirectPorts } from "../../../packages/contracts/src/direct-channel/ports.js";
import {
  type PrivateMicoBridge,
  unavailablePrivateMicoBridge,
} from "../../../packages/contracts/src/direct-channel/private-mico.js";
import { DirectClientSession } from "../../../packages/contracts/src/direct-channel/session.js";
import { fakePorts } from "../../../packages/contracts/src/direct-channel/testing.js";
import { mountDirectChannel } from "../../api/src/direct-channel.js";
import { directChannelEnv } from "../../api/src/direct-channel-signaling.js";
import { DirectChannelHost, type DirectPeerFactory } from "./direct-channel-host.js";
import { directChannelKey } from "./direct-channel-key.js";
import { DirectPeerBridge } from "./direct-peer-window.js";

const hex = (byte: string) => Array.from({ length: 32 }, () => byte).join(":");
const sdp = (byte: string) => `v=0\r\na=fingerprint:sha-256 ${hex(byte)}\r\n`;
const FP = (byte: string) => `sha-256 ${hex(byte)}`;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function api() {
  const app = new Hono();
  const signingKey = generateKeyPairSync("ed25519")
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64");
  const stop = mountDirectChannel(app, {
    ...directChannelEnv({
      MYCELLIOS_DIRECT_CHANNEL: "true",
      MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY: signingKey,
    }),
    authenticate: async (request) => {
      const user = request.headers.get("x-test-user");
      return user
        ? {
            actor: {
              userId: user,
              spaceId: "space",
              email: "qa@example.invalid",
              isDeploymentOwner: false,
            } as never,
            sessionId: `${user}-s`,
          }
        : null;
    },
    sameSite: () => true,
  });
  cleanups.push(stop);
  const fetchAs = (user: string) => (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("x-test-user", user);
    return Promise.resolve(
      app.request(url.replace("https://api.example.invalid", ""), { ...init, headers }),
    );
  };
  const browser = async (user: string, action: string, body?: unknown) => {
    const response = await fetchAs(user)(
      `https://api.example.invalid/api/direct-channel/${action}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { "x-mycellios-direct": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return response.json() as Promise<Record<string, unknown>>;
  };
  return { fetchAs, browser };
}

function host(
  server: ReturnType<typeof api>,
  peers: DirectPeerFactory,
  bridge: PrivateMicoBridge,
  allowed = () => true,
) {
  const key = generateDirectKeyPair();
  const instance = new DirectChannelHost({
    context: async () => ({ base: "https://api.example.invalid", fetch: server.fetchAs("alice") }),
    deviceId: async () => "pc-1",
    key: () => key,
    peers,
    bridge,
    allowed,
  });
  cleanups.push(() => instance.stop());
  return instance;
}

/** Peers whose "network" is a pair of fake ports handed to the test. */
function fakePeers() {
  const pending: { resolve(ports: DirectPorts): void }[] = [];
  const offers: string[] = [];
  const factory: DirectPeerFactory = {
    answer: async (input) => {
      offers.push(input.offer);
      const [client, pc] = fakePorts();
      const waiter = pending.shift();
      waiter?.resolve(client);
      setTimeout(() => input.opened(pc), 5);
      return {
        answer: sdp("CD"),
        peer: { addCandidate: () => undefined, close: () => input.closed() },
      };
    },
    close: () => undefined,
  };
  const nextClientPorts = () => new Promise<DirectPorts>((resolve) => pending.push({ resolve }));
  return { factory, offers, nextClientPorts };
}

async function until(check: () => Promise<boolean> | boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("DirectChannelHost", () => {
  it("registers, answers a signaled offer and serves the Private Mico bridge end to end", async () => {
    const server = api();
    const peers = fakePeers();
    const bridge: PrivateMicoBridge = {
      ...unavailablePrivateMicoBridge,
      list: async () => ({ micos: [{ id: "m1", name: "Notes" }], conversations: [] }),
    };
    host(server, peers.factory, bridge).start();
    await until(
      async () => ((await server.browser("alice", "config")).pcs as unknown[]).length === 1,
    );
    const client = await generateDirectKeyPair();
    const issued = await server.browser("alice", "ticket", {
      clientKey: client.publicId,
      deviceId: "phone-1",
    });
    const ticket = issued.ticket as string;
    const ports = peers.nextClientPorts();
    await server.browser("alice", "signal", { ticket, kind: "offer", payload: sdp("AB") });
    const opening = ports.then((clientPorts) =>
      DirectClientSession.connect({
        ports: clientPorts,
        ticket,
        key: client,
        fingerprints: { client: FP("AB"), pc: FP("CD") },
        timers: false,
      }),
    );
    const session = await opening;
    expect(peers.offers).toEqual([sdp("AB")]);
    expect(await session.call("privateMico.list")).toEqual({
      micos: [{ id: "m1", name: "Notes" }],
      conversations: [],
    });
    // The answer was signaled back to the client through the API.
    const signals = (await server.browser("alice", "poll", { ticket })).signals as {
      kind: string;
      payload?: string;
    }[];
    expect(signals.map((s) => s.kind)).toContain("answer");
    expect(signals.find((s) => s.kind === "answer")?.payload).toBe(sdp("CD"));
    session.close();
  });

  it("answers an offer without a DTLS fingerprint with bye and opens no peer", async () => {
    const server = api();
    const peers = fakePeers();
    host(server, peers.factory, unavailablePrivateMicoBridge).start();
    await until(
      async () => ((await server.browser("alice", "config")).pcs as unknown[]).length === 1,
    );
    const client = await generateDirectKeyPair();
    const { ticket } = await server.browser("alice", "ticket", {
      clientKey: client.publicId,
      deviceId: "phone-1",
    });
    await server.browser("alice", "signal", { ticket, kind: "offer", payload: "v=0\r\n" });
    await until(async () => {
      const { signals } = await server.browser("alice", "poll", { ticket });
      return (signals as { kind: string }[]).some((s) => s.kind === "bye");
    });
    expect(peers.offers).toEqual([]);
  });

  it("does not register while the owner's computer consent is missing", async () => {
    const server = api();
    let allowed = false;
    host(server, fakePeers().factory, unavailablePrivateMicoBridge, () => allowed).start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await server.browser("alice", "config")).pcs).toEqual([]);
    allowed = true;
  });
});

describe("DirectPeerBridge", () => {
  function bridgeFixture() {
    const commands: { op: string; id: string; label?: string }[] = [];
    const bridge = new DirectPeerBridge({
      ready: async () => undefined,
      send: (command) => commands.push(command),
      idle: () => undefined,
    });
    return { bridge, commands };
  }

  it("hands ports to the session only after the renderer reports all channels open", async () => {
    const { bridge, commands } = bridgeFixture();
    const opened = vi.fn();
    const closed = vi.fn();
    const candidates: string[] = [];
    const answering = bridge.answer({
      id: "s1",
      offer: sdp("AB"),
      iceServers: [],
      candidate: (c) => candidates.push(c),
      opened,
      closed,
    });
    await Promise.resolve();
    expect(commands[0]).toMatchObject({ op: "answer", id: "s1" });
    bridge.event({ id: "s1", type: "answer", sdp: sdp("CD") });
    const { answer } = await answering;
    expect(answer).toBe(sdp("CD"));
    bridge.event({ id: "s1", type: "candidate", candidate: '{"candidate":"c"}' });
    bridge.event({ id: "s1", type: "message", label: "rpc", data: "{}" });
    expect(opened).not.toHaveBeenCalled();
    bridge.event({ id: "s1", type: "open" });
    const ports = opened.mock.calls[0]![0] as DirectPorts;
    const received: unknown[] = [];
    ports.rpc.onMessage((data) => received.push(data));
    bridge.event({ id: "s1", type: "message", label: "rpc", data: '{"t":"ok"}' });
    bridge.event({ id: "s1", type: "message", label: "shell", data: "x" });
    bridge.event({ id: "other", type: "message", label: "rpc", data: "x" });
    expect(received).toEqual(['{"t":"ok"}']);
    ports.rpc.send("hello");
    expect(ports.rpc.bufferedAmount).toBe(5);
    bridge.event({ id: "s1", type: "buffered", label: "rpc", amount: 0 });
    expect(ports.rpc.bufferedAmount).toBe(0);
    expect(candidates).toEqual(['{"candidate":"c"}']);
    // An oversized frame from the renderer ends the peer.
    bridge.event({ id: "s1", type: "message", label: "rpc", data: "x".repeat(70_000) });
    expect(closed).toHaveBeenCalledOnce();
    expect(commands.at(-1)).toMatchObject({ op: "close", id: "s1" });
    expect(bridge.size).toBe(0);
  });
});

describe("directChannelKey", () => {
  it("seals the PC key with the OS store and reloads the same key", async () => {
    const profile = await mkdtemp(path.join(tmpdir(), "direct-key-"));
    cleanups.push(() => rm(profile, { recursive: true, force: true }));
    const store = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(`sealed:${value}`),
      decryptString: (value: Buffer) => value.toString().replace(/^sealed:/, ""),
    };
    const first = await directChannelKey({ profile, store, platform: "win32" })();
    const second = await directChannelKey({ profile, store, platform: "win32" })();
    expect(second.publicId).toBe(first.publicId);
    const file = JSON.parse(await readFile(path.join(profile, "direct-channel-key.json"), "utf8"));
    expect(Buffer.from(file.value, "base64").toString().startsWith("sealed:")).toBe(true);
    // Without a usable store the key stays in memory only.
    const memory = await directChannelKey({
      profile: path.join(profile, "none"),
      store: { ...store, isEncryptionAvailable: () => false },
      platform: "win32",
    })();
    expect(memory.publicId).not.toBe(first.publicId);
  });
});
