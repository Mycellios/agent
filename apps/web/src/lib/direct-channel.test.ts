import { describe, expect, it } from "vitest";
import {
  type DirectKeyPair,
  generateDirectKeyPair,
  signDirectTicket,
} from "../../../../packages/contracts/src/direct-channel/crypto";
import {
  type DirectPorts,
  dataChannelPort,
} from "../../../../packages/contracts/src/direct-channel/ports";
import {
  privateMicoMethods,
  unavailablePrivateMicoBridge,
} from "../../../../packages/contracts/src/direct-channel/private-mico";
import {
  DirectHostSession,
  DirectReplayGuard,
} from "../../../../packages/contracts/src/direct-channel/session";
import { connectDirectChannel, type DirectConnectorEnv } from "./direct-channel";

const hex = (byte: string) => Array.from({ length: 32 }, () => byte).join(":");
const sdp = (byte: string) => `v=0\r\na=fingerprint:sha-256 ${hex(byte)}\r\n`;

class FakeChannel {
  readyState = "connecting";
  bufferedAmount = 0;
  binaryType = "blob";
  other?: FakeChannel;
  private listeners = new Map<string, ((event: { data: unknown }) => void)[]>();
  constructor(readonly label: string) {}
  addEventListener(type: string, listener: (event: { data: unknown }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data?: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
  send(data: string | Uint8Array) {
    const copy = typeof data === "string" ? data : new Uint8Array(data).buffer;
    queueMicrotask(() => this.other?.emit("message", copy));
  }
  close() {
    for (const channel of [this, this.other!]) {
      if (channel.readyState === "closed") continue;
      channel.readyState = "closed";
      queueMicrotask(() => channel.emit("close"));
    }
  }
  open() {
    this.readyState = "open";
    this.emit("open");
  }
}

async function network(
  options: {
    pcs?: string[];
    configStatus?: number;
    bye?: string;
    impostor?: boolean;
    neverAnswer?: boolean;
  } = {},
) {
  const api = await generateDirectKeyPair();
  const pc = await generateDirectKeyPair();
  const impostor = await generateDirectKeyPair();
  const requests: string[] = [];
  const hosts: DirectHostSession[] = [];
  let answered = false;
  const fetch: DirectConnectorEnv["fetch"] = async (url, init) => {
    const path = url.replace(/^.*\/api\/direct-channel\//, "");
    requests.push(path);
    if (path === "config") {
      if (options.configStatus) return new Response("{}", { status: options.configStatus });
      return Response.json({
        enabled: true,
        pcs: (options.pcs ?? ["pc-1"]).map((pcId) => ({ pcId })),
      });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path === "ticket") {
      const now = Date.now();
      const ticket = await signDirectTicket(
        {
          v: 1,
          kid: "k1",
          jti: `t-${requests.length}`,
          sub: "alice",
          spc: "space",
          dev: body.deviceId,
          pc: "pc-1",
          pck: pc.publicId,
          ck: body.clientKey,
          role: body.role,
          iat: now,
          exp: now + 60_000,
        },
        api.privateKey,
      );
      return Response.json({ ticket, pcId: "pc-1", pcKey: pc.publicId, iceServers: [] });
    }
    if (path === "signal") return Response.json({ ok: true });
    if (path === "poll") {
      if (options.bye)
        return Response.json({ signals: [{ session: "s", kind: "bye", payload: options.bye }] });
      if (answered || options.neverAnswer) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return Response.json({ signals: [] });
      }
      answered = true;
      return Response.json({ signals: [{ session: "s", kind: "answer", payload: sdp("CD") }] });
    }
    return new Response("{}", { status: 404 });
  };
  const local = privateMicoMethods({
    ...unavailablePrivateMicoBridge,
    list: async () => ({ micos: [{ id: "m1", name: "Private" }], conversations: [] }),
  });
  const createPeer: DirectConnectorEnv["createPeer"] = () => {
    const channels: FakeChannel[] = [];
    const peer = {
      localDescription: null as { sdp: string } | null,
      remoteDescription: null as { sdp: string } | null,
      connectionState: "new",
      createDataChannel(label: string) {
        const channel = new FakeChannel(label);
        channel.other = new FakeChannel(label);
        channel.other.other = channel;
        channels.push(channel);
        return channel;
      },
      createOffer: async () => ({ type: "offer", sdp: sdp("AB") }),
      setLocalDescription: async (description: { sdp?: string }) => {
        peer.localDescription = { sdp: description.sdp ?? "" };
      },
      setRemoteDescription: async (description: { sdp: string }) => {
        peer.remoteDescription = { sdp: description.sdp };
        // "ICE and DTLS": the PC side opens its channels and starts its session.
        const ports = Object.fromEntries(
          channels.map((c) => [c.label, dataChannelPort(c.other!)]),
        ) as DirectPorts;
        const key: DirectKeyPair = options.impostor ? { ...impostor, publicId: pc.publicId } : pc;
        const host = new DirectHostSession({
          ports,
          pc: { deviceId: "pc-1", accountId: "alice", key },
          ticketKeys: () => new Map([["k1", api.publicId]]),
          fingerprints: { client: `sha-256 ${hex("AB")}`, pc: `sha-256 ${hex("CD")}` },
          replay: new DirectReplayGuard(),
          methods: local.methods,
          context: () => ({}),
          timers: false,
        });
        hosts.push(host);
        setTimeout(() => {
          for (const channel of channels) {
            channel.other!.open();
            channel.open();
          }
          host.start();
        }, 1);
      },
      addIceCandidate: async () => undefined,
      addEventListener: () => undefined,
      close: () => {
        for (const channel of channels) channel.close();
      },
    };
    return peer;
  };
  const pins = new Map<string, string>();
  const env: DirectConnectorEnv = {
    fetch,
    createPeer,
    keys: {
      load: (() => {
        const key = generateDirectKeyPair();
        return async () => ({ key: await key, deviceId: "phone-1" });
      })(),
    },
    pins: { get: (id) => pins.get(id), set: (id, key) => pins.set(id, key) },
    cryptoSupported: async () => true,
  };
  return { env, requests, pins, pc, hosts };
}

describe("connectDirectChannel", () => {
  it("opens the channel to the PC and reaches the Private Mico bridge", async () => {
    const net = await network();
    const result = await connectDirectChannel(net.env);
    expect(result.state).toBe("open");
    if (result.state !== "open") return;
    expect(await result.session.call("privateMico.list")).toEqual({
      micos: [{ id: "m1", name: "Private" }],
      conversations: [],
    });
    expect(net.pins.get("pc-1")).toBe(net.pc.publicId);
    expect(net.requests.slice(0, 3)).toEqual(["config", "ticket", "signal"]);
    result.session.close();
  });

  it("is disabled when the server does not offer it or the runtime lacks WebRTC/Ed25519", async () => {
    const off = await network({ configStatus: 404 });
    expect(await connectDirectChannel(off.env)).toEqual({
      state: "disabled",
      reason: "server_off",
    });
    expect(off.requests).toEqual(["config"]);
    const old = await network();
    expect(await connectDirectChannel({ ...old.env, cryptoSupported: async () => false })).toEqual({
      state: "disabled",
      reason: "unsupported",
    });
    expect(old.requests).toEqual([]);
  });

  it("reports PC not reachable without any cloud fallback", async () => {
    const offline = await network({ pcs: [] });
    expect(await connectDirectChannel(offline.env)).toEqual({
      state: "unreachable",
      reason: "pc_offline",
    });
    expect(offline.requests).toEqual(["config"]);
    const silent = await network({ neverAnswer: true });
    expect(await connectDirectChannel(silent.env, { timeoutMs: 100 })).toMatchObject({
      state: "unreachable",
      reason: "connect_timeout",
    });
    // Only direct-channel signaling was ever asked: no RPC, no relay, no cloud chat.
    expect(new Set(silent.requests)).toEqual(new Set(["config", "ticket", "signal", "poll"]));
    const busy = await network({ bye: "busy" });
    expect(await connectDirectChannel(busy.env)).toMatchObject({
      state: "unreachable",
      reason: "busy",
    });
  });

  it("refuses a PC whose key changed since it was pinned, and an impostor PC", async () => {
    const changed = await network();
    changed.pins.set("pc-1", "B".repeat(43));
    expect(await connectDirectChannel(changed.env)).toEqual({
      state: "unreachable",
      reason: "pc_key_changed",
    });
    expect(changed.requests).toEqual(["config", "ticket"]);
    const impostor = await network({ impostor: true });
    expect(await connectDirectChannel(impostor.env)).toMatchObject({
      state: "unreachable",
      reason: "refused",
      code: "bad_signature",
    });
    expect(impostor.pins.size).toBe(0);
  });
});
