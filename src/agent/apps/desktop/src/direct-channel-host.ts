import { type DirectSignal, sdpFingerprint } from "../../../../contracts/direct-device-channel.js";
import type { DirectKeyPair } from "../../../packages/contracts/src/direct-channel/crypto.js";
import type { DirectPorts } from "../../../packages/contracts/src/direct-channel/ports.js";
import {
  type PrivateMicoBridge,
  type PrivateMicoFiles,
  privateMicoMethods,
} from "../../../packages/contracts/src/direct-channel/private-mico.js";
import {
  DirectHostSession,
  DirectReplayGuard,
} from "../../../packages/contracts/src/direct-channel/session.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface DirectIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** One WebRTC peer on the PC (the hidden peer window in Desktop, a fake in tests). */
export interface DirectPeer {
  addCandidate(candidate: string): void;
  close(): void;
}

export interface DirectPeerFactory {
  /** Answers an offer; `opened` fires once the client's four channels are open. */
  answer(input: {
    id: string;
    offer: string;
    iceServers: DirectIceServer[];
    candidate(candidate: string): void;
    opened(ports: DirectPorts): void;
    closed(): void;
  }): Promise<{ answer: string; peer: DirectPeer }>;
  close(): void;
}

/** Direct sessions one PC carries at once. */
export const DIRECT_PEERS_MAX = 4;
const REGISTER_EVERY_MS = 5 * 60_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
/** A server without the feature is asked again this rarely. */
const DISABLED_RETRY_MS = 10 * 60_000;

/**
 * The PC's end of the direct device channel (specs/direct-device-channel/spec.md). It
 * registers its device key with the account's API, long-polls signaling, answers offers in the
 * peer window and runs one DirectHostSession per peer over the Private Mico bridge. Only the
 * signed-in owner's tickets for this PC and key open a session; content never reaches the API.
 */
export class DirectChannelHost {
  private stopped = true;
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private registeredAt = 0;
  private failures = 0;
  private ticketKeys = new Map<string, string>();
  private accountId = "";
  private iceServers: DirectIceServer[] = [];
  private readonly peers = new Map<
    string,
    { peer?: DirectPeer; session?: DirectHostSession; pending: string[] }
  >();
  private readonly replay = new DirectReplayGuard();
  private readonly local: ReturnType<typeof privateMicoMethods>;

  constructor(
    private readonly options: {
      context(): Promise<{ base: string; fetch: Fetch } | null>;
      deviceId(): Promise<string>;
      key(): Promise<DirectKeyPair>;
      peers: DirectPeerFactory;
      bridge: PrivateMicoBridge;
      files?: PrivateMicoFiles;
      /** The owner's remembered computer consent; without it nothing is registered. */
      allowed(): boolean;
      now?: () => number;
      log?(event: string, fields?: Record<string, string | number>): void;
    },
  ) {
    this.local = privateMicoMethods(options.bridge, options.files);
  }

  get activeSessions(): number {
    return [...this.peers.values()].filter((entry) => entry.session?.open).length;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.controller?.abort();
    for (const id of [...this.peers.keys()]) this.endPeer(id);
    this.options.peers.close();
    void this.leave();
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.cycle(), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const context = await this.options.context();
    if (!context) throw Object.assign(new Error("No account"), { status: 0 });
    return context.fetch(`${context.base}/api/direct-channel/pc/${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(10_000),
    });
  }

  private async leave(): Promise<void> {
    if (!this.registeredAt) return;
    this.registeredAt = 0;
    try {
      await this.post("leave", { deviceId: await this.options.deviceId() });
    } catch {
      // Offline: the server's lease ends on its own.
    }
  }

  /** One registration (when due) and one held poll. */
  async cycle(): Promise<void> {
    if (this.stopped) return;
    if (!this.options.allowed()) {
      for (const id of [...this.peers.keys()]) this.endPeer(id);
      await this.leave();
      return this.schedule(30_000);
    }
    try {
      const deviceId = await this.options.deviceId();
      const now = (this.options.now ?? Date.now)();
      if (!this.registeredAt || now - this.registeredAt > REGISTER_EVERY_MS) {
        const key = await this.options.key();
        const response = await this.post("register", {
          deviceId,
          publicKey: key.publicId,
          caps: { rpc: 1, events: 1, files: 1 },
        });
        if (response.status === 404) {
          await response.body?.cancel();
          this.registeredAt = 0;
          return this.schedule(DISABLED_RETRY_MS);
        }
        if (!response.ok) throw Object.assign(new Error("register"), { status: response.status });
        const body = (await response.json()) as {
          accountId?: unknown;
          ticketKeys?: unknown;
          iceServers?: unknown;
        };
        const keys = Array.isArray(body.ticketKeys) ? body.ticketKeys : [];
        this.ticketKeys = new Map(
          keys.flatMap((k: { kid?: unknown; publicKey?: unknown }) =>
            typeof k?.kid === "string" && typeof k.publicKey === "string"
              ? [[k.kid, k.publicKey] as [string, string]]
              : [],
          ),
        );
        this.accountId = typeof body.accountId === "string" ? body.accountId : "";
        this.iceServers = Array.isArray(body.iceServers)
          ? (body.iceServers as DirectIceServer[])
          : [];
        this.registeredAt = now;
      }
      this.controller = new AbortController();
      const timeout = AbortSignal.timeout(40_000);
      const response = await this.post(
        "poll",
        { deviceId, wait: true },
        AbortSignal.any([this.controller.signal, timeout]),
      );
      if (response.status === 404) {
        await response.body?.cancel();
        this.registeredAt = 0;
        return this.schedule(RETRY_MIN_MS);
      }
      if (!response.ok) throw Object.assign(new Error("poll"), { status: response.status });
      const { signals } = (await response.json()) as { signals?: DirectSignal[] };
      for (const signal of Array.isArray(signals) ? signals : [])
        await this.signal(deviceId, signal);
      this.failures = 0;
      this.schedule(0);
    } catch (error) {
      if (this.stopped) return;
      const status = (error as { status?: number }).status;
      if (status === 401 || status === 403) this.registeredAt = 0;
      this.failures++;
      this.options.log?.("direct.host.retry", {
        failures: this.failures,
        ...(status ? { status } : {}),
      });
      this.schedule(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(this.failures, 6)));
    }
  }

  private async send(
    deviceId: string,
    session: string,
    kind: "answer" | "candidate" | "bye",
    payload?: string,
  ): Promise<void> {
    try {
      const response = await this.post(
        "signal",
        payload === undefined ? { deviceId, session, kind } : { deviceId, session, kind, payload },
      );
      await response.body?.cancel();
    } catch {
      // A lost candidate only narrows ICE; a lost answer ends in the client's timeout.
    }
  }

  private endPeer(id: string): void {
    const entry = this.peers.get(id);
    if (!entry) return;
    this.peers.delete(id);
    entry.session?.close();
    entry.peer?.close();
  }

  private async signal(deviceId: string, signal: DirectSignal): Promise<void> {
    if (typeof signal?.session !== "string") return;
    const id = signal.session;
    if (signal.kind === "bye") return this.endPeer(id);
    if (signal.kind === "candidate" && typeof signal.payload === "string") {
      const entry = this.peers.get(id);
      if (entry?.peer) entry.peer.addCandidate(signal.payload);
      else if (entry && entry.pending.length < 64) entry.pending.push(signal.payload);
      return;
    }
    if (signal.kind !== "offer" || typeof signal.payload !== "string" || this.peers.has(id)) return;
    const clientFingerprint = sdpFingerprint(signal.payload);
    if (!clientFingerprint || this.peers.size >= DIRECT_PEERS_MAX)
      return this.send(deviceId, id, "bye", clientFingerprint ? "busy" : "bad_offer");
    const entry: { peer?: DirectPeer; session?: DirectHostSession; pending: string[] } = {
      pending: [],
    };
    this.peers.set(id, entry);
    let pcFingerprint: string | null = null;
    let opened: DirectPorts | undefined;
    const startSession = (ports: DirectPorts) => {
      if (!pcFingerprint || this.peers.get(id) !== entry || entry.session) return;
      const key = this.options.key();
      void key.then((pair) => {
        if (this.peers.get(id) !== entry) return;
        const session: DirectHostSession = new DirectHostSession({
          ports,
          pc: { deviceId, accountId: this.accountId, key: pair },
          ticketKeys: () => this.ticketKeys,
          fingerprints: { client: clientFingerprint, pc: pcFingerprint! },
          replay: this.replay,
          methods: this.local.methods,
          context: () => ({}),
          files: this.local.receiver,
          onOpen: () => this.options.log?.("direct.session.open"),
          onClose: (code) => {
            this.local.release(session);
            this.options.log?.("direct.session.closed", code ? { code } : {});
            this.endPeer(id);
          },
        });
        entry.session = session;
        session.start();
      });
    };
    try {
      const { answer, peer } = await this.options.peers.answer({
        id,
        offer: signal.payload,
        iceServers: this.iceServers,
        candidate: (candidate) => void this.send(deviceId, id, "candidate", candidate),
        opened: (ports) => {
          opened = ports;
          startSession(ports);
        },
        closed: () => this.endPeer(id),
      });
      if (this.peers.get(id) !== entry) return peer.close();
      pcFingerprint = sdpFingerprint(answer);
      if (!pcFingerprint) {
        peer.close();
        this.peers.delete(id);
        return this.send(deviceId, id, "bye", "bad_answer");
      }
      entry.peer = peer;
      for (const candidate of entry.pending.splice(0)) peer.addCandidate(candidate);
      await this.send(deviceId, id, "answer", answer);
      if (opened) startSession(opened);
    } catch {
      this.peers.delete(id);
      await this.send(deviceId, id, "bye", "peer_failed");
    }
  }
}
