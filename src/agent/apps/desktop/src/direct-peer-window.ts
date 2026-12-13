import path from "node:path";
import {
  DIRECT_CHANNEL_LABELS,
  DIRECT_FILE_CHUNK_BYTES,
  DIRECT_FRAME_MAX_CHARS,
  type DirectChannelLabel,
} from "../../../../contracts/direct-device-channel.js";
import {
  DirectListeners,
  type DirectPort,
  type DirectPorts,
} from "../../../packages/contracts/src/direct-channel/ports.js";
import type { DirectIceServer, DirectPeer, DirectPeerFactory } from "./direct-channel-host.js";

const ANSWER_TIMEOUT_MS = 15_000;
const WINDOW_IDLE_MS = 5 * 60_000;

type Command =
  | { op: "answer"; id: string; offer: string; iceServers: DirectIceServer[] }
  | { op: "candidate"; id: string; candidate: string }
  | { op: "send"; id: string; label: DirectChannelLabel; data: string | Uint8Array }
  | { op: "close"; id: string };

interface PeerState {
  input: Parameters<DirectPeerFactory["answer"]>[0];
  answered?: (sdp: string) => void;
  failed?: (error: Error) => void;
  ports?: DirectPorts;
  buffered: Map<DirectChannelLabel, number>;
  messages: Map<DirectChannelLabel, DirectListeners<[string | Uint8Array]>>;
  closes: DirectListeners<[]>;
  closed: boolean;
}

const isLabel = (value: unknown): value is DirectChannelLabel =>
  (DIRECT_CHANNEL_LABELS as readonly unknown[]).includes(value);

/**
 * Desktop main's side of the hidden peer window: commands go to the renderer, events come
 * back and are checked here (known peer, known label, bounded sizes) before any session sees
 * them. Electron-free so it can be tested with a fake renderer.
 */
export class DirectPeerBridge implements DirectPeerFactory {
  private readonly peers = new Map<string, PeerState>();
  constructor(
    private readonly renderer: {
      ready(): Promise<void>;
      send(command: Command): void;
      idle(): void;
    },
  ) {}

  get size(): number {
    return this.peers.size;
  }

  async answer(
    input: Parameters<DirectPeerFactory["answer"]>[0],
  ): Promise<{ answer: string; peer: DirectPeer }> {
    await this.renderer.ready();
    if (this.peers.has(input.id)) throw new Error("Peer exists");
    const state: PeerState = {
      input,
      buffered: new Map(),
      closes: new DirectListeners(),
      closed: false,
      messages: new Map(
        DIRECT_CHANNEL_LABELS.map((label) => [label, new DirectListeners<[string | Uint8Array]>()]),
      ),
    };
    this.peers.set(input.id, state);
    const answer = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No answer")), ANSWER_TIMEOUT_MS);
      state.answered = (sdp) => {
        clearTimeout(timer);
        resolve(sdp);
      };
      state.failed = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      this.renderer.send({
        op: "answer",
        id: input.id,
        offer: input.offer,
        iceServers: input.iceServers,
      });
    }).catch((error: unknown) => {
      this.closePeer(input.id, true);
      throw error;
    });
    return {
      answer,
      peer: {
        addCandidate: (candidate) => {
          if (candidate.length <= 2_048 && this.peers.has(input.id))
            this.renderer.send({ op: "candidate", id: input.id, candidate });
        },
        close: () => this.closePeer(input.id, true),
      },
    };
  }

  private ports(id: string, state: PeerState): DirectPorts {
    const ports = {} as DirectPorts;
    for (const label of DIRECT_CHANNEL_LABELS) {
      const port: DirectPort = {
        send: (data) => {
          if (state.closed) throw new Error("Channel closed");
          state.buffered.set(
            label,
            (state.buffered.get(label) ?? 0) +
              (typeof data === "string" ? data.length : data.byteLength),
          );
          this.renderer.send({ op: "send", id, label, data });
        },
        get bufferedAmount() {
          return state.buffered.get(label) ?? 0;
        },
        onMessage: (listener) => state.messages.get(label)!.add(listener),
        onClose: (listener) => state.closes.add(listener),
        close: () => this.closePeer(id, true),
      };
      ports[label] = port;
    }
    return ports;
  }

  private closePeer(id: string, tellRenderer: boolean): void {
    const state = this.peers.get(id);
    if (!state) return;
    this.peers.delete(id);
    state.closed = true;
    state.failed?.(new Error("Peer closed"));
    if (tellRenderer) this.renderer.send({ op: "close", id });
    state.closes.emit();
    state.input.closed();
    if (!this.peers.size) this.renderer.idle();
  }

  /** One event from the renderer. Anything unexpected is dropped. */
  event(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const event = value as {
      id?: unknown;
      type?: unknown;
      sdp?: unknown;
      candidate?: unknown;
      label?: unknown;
      data?: unknown;
      amount?: unknown;
    };
    if (typeof event.id !== "string") return;
    const state = this.peers.get(event.id);
    if (!state) return;
    switch (event.type) {
      case "answer":
        if (typeof event.sdp === "string" && event.sdp.length <= 16_384)
          state.answered?.(event.sdp);
        state.answered = undefined;
        return;
      case "candidate":
        if (typeof event.candidate === "string" && event.candidate.length <= 2_048)
          state.input.candidate(event.candidate);
        return;
      case "open":
        if (state.ports) return;
        state.ports = this.ports(event.id, state);
        state.input.opened(state.ports);
        return;
      case "buffered":
        if (isLabel(event.label) && typeof event.amount === "number" && event.amount >= 0)
          state.buffered.set(event.label, event.amount);
        return;
      case "message": {
        if (!state.ports || !isLabel(event.label)) return;
        const data = event.data;
        const valid =
          typeof data === "string"
            ? data.length <= DIRECT_FRAME_MAX_CHARS
            : data instanceof Uint8Array && data.byteLength <= DIRECT_FILE_CHUNK_BYTES + 9;
        if (valid) state.messages.get(event.label)!.emit(data as string | Uint8Array);
        else this.closePeer(event.id, true);
        return;
      }
      case "closed":
        this.closePeer(event.id, false);
        return;
      default:
        return;
    }
  }

  close(): void {
    for (const id of [...this.peers.keys()]) this.closePeer(id, true);
  }
}

/**
 * The Electron peer window: hidden, sandboxed, in its own in-memory session with every
 * permission refused, no navigation and no popups. Created on the first offer and closed after
 * five idle minutes.
 */
export async function installDirectPeerWindow(dirname: string): Promise<DirectPeerBridge> {
  const { BrowserWindow, ipcMain, session } = await import("electron");
  let win: InstanceType<typeof BrowserWindow> | undefined;
  let loading: Promise<void> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const bridge: DirectPeerBridge = new DirectPeerBridge({
    ready: () => {
      clearTimeout(idleTimer);
      if (win && !win.isDestroyed() && loading) return loading;
      const peerSession = session.fromPartition("direct-peer");
      peerSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false),
      );
      peerSession.setPermissionCheckHandler(() => false);
      const created = new BrowserWindow({
        show: false,
        width: 1,
        height: 1,
        skipTaskbar: true,
        focusable: false,
        title: "Mycellios direct channel",
        webPreferences: {
          preload: path.join(dirname, "direct-peer-preload.cjs"),
          session: peerSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
          spellcheck: false,
        },
      });
      win = created;
      created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      created.webContents.on("will-navigate", (event) => event.preventDefault());
      created.on("closed", () => {
        if (win === created) {
          win = undefined;
          loading = undefined;
          bridge.close();
        }
      });
      loading = created.loadFile(path.join(dirname, "direct-peer.html"));
      return loading;
    },
    send: (command) => {
      if (win && !win.isDestroyed()) win.webContents.send("direct-peer:command", command);
    },
    idle: () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (!bridge.size && win && !win.isDestroyed()) win.destroy();
      }, WINDOW_IDLE_MS);
      idleTimer.unref?.();
    },
  });
  ipcMain.on("direct-peer:event", (event, value) => {
    // Only this window speaks for its peers.
    if (win && !win.isDestroyed() && event.sender === win.webContents) bridge.event(value);
  });
  return bridge;
}
