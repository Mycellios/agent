/**
 * Direct device channel connector (specs/direct-device-channel/spec.md): opens an end-to-end
 * channel from this browser or phone to the owner's PC when the server offers it, the PC is
 * online and this runtime has WebRTC and Ed25519. The API only issues the ticket and relays
 * SDP/ICE; private content travels on the channel alone. When the PC cannot be reached the
 * result is "unreachable": there is deliberately no cloud fallback for private content.
 */
import {
  DIRECT_CHANNEL_LABELS,
  DIRECT_SESSION_AUTH_MS,
  type DirectChannelLabel,
  type DirectRole,
  type DirectSignal,
  sdpFingerprint,
} from "../../../../../contracts/direct-device-channel";
import {
  type DirectKeyPair,
  directCryptoSupported,
  generateDirectKeyPair,
} from "../../../../packages/contracts/src/direct-channel/crypto";
import {
  type DirectPorts,
  dataChannelPort,
} from "../../../../packages/contracts/src/direct-channel/ports";
import {
  DirectClientSession,
  DirectSessionError,
} from "../../../../packages/contracts/src/direct-channel/session";
import { appPath } from "./app-path";
import { withSpaceHeaders } from "./rpc.js";

/** Why the PC could not be reached; the UI shows one plain sentence for all of them. */
export type DirectUnreachableReason =
  | "pc_offline"
  | "pc_ambiguous"
  | "pc_key_changed"
  | "signaling_failed"
  | "connect_timeout"
  | "refused"
  | "busy";

export type DirectConnectResult =
  | { state: "disabled"; reason: "server_off" | "unsupported" }
  | { state: "unreachable"; reason: DirectUnreachableReason; code?: string }
  | { state: "open"; session: DirectClientSession; pcId: string };

/** The sentence a surface shows when a private conversation needs the PC and it is not there. */
export const DIRECT_PC_UNREACHABLE_MESSAGE =
  "PC not reachable. Private Micos work from here only while your PC is on and online.";

interface PeerLike {
  readonly localDescription: { sdp: string } | null;
  readonly remoteDescription: { sdp: string } | null;
  readonly connectionState: string;
  createDataChannel(label: string, init: { ordered: boolean }): ChannelLike;
  createOffer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(description: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(description: { type: "answer"; sdp: string }): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  addEventListener(
    type: "icecandidate",
    listener: (event: { candidate: { toJSON(): unknown } | null }) => void,
  ): void;
  addEventListener(type: "connectionstatechange", listener: () => void): void;
  close(): void;
}

type ChannelLike = Parameters<typeof dataChannelPort>[0] & {
  addEventListener(type: "open", listener: () => void): void;
};

export interface DirectDeviceKeys {
  /** This device's key and id; the private key stays non-extractable where the browser allows. */
  load(): Promise<{ key: DirectKeyPair; deviceId: string }>;
}

/** PC keys this device has seen, so a changed PC key is noticed even if the server vouches for it. */
export interface DirectPinStore {
  get(pcId: string): string | undefined;
  set(pcId: string, publicKey: string): void;
}

export interface DirectConnectorEnv {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  createPeer?: (config: {
    iceServers: unknown[];
    iceTransportPolicy: "all";
    bundlePolicy: "max-bundle";
  }) => PeerLike;
  keys: DirectDeviceKeys;
  pins: DirectPinStore;
  cryptoSupported?: () => Promise<boolean>;
}

const CONNECT_TIMEOUT_MS = 20_000;
/** Reauthenticate well before the PC's limit. */
const REAUTH_EVERY_MS = DIRECT_SESSION_AUTH_MS - 3 * 60_000;

async function post(
  env: DirectConnectorEnv,
  path: string,
  body: unknown,
  spaceId: string | null,
  signal?: AbortSignal,
) {
  return env.fetch(appPath(`/api/direct-channel/${path}`), {
    method: "POST",
    credentials: "include",
    headers: withSpaceHeaders(
      { "content-type": "application/json", "x-mycellios-direct": "1" },
      spaceId,
    ),
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

async function ticket(
  env: DirectConnectorEnv,
  input: {
    key: DirectKeyPair;
    deviceId: string;
    pcId?: string;
    role: DirectRole;
    reauth?: boolean;
  },
  spaceId: string | null,
) {
  const response = await post(
    env,
    "ticket",
    {
      clientKey: input.key.publicId,
      deviceId: input.deviceId,
      role: input.role,
      ...(input.pcId ? { pcId: input.pcId } : {}),
      ...(input.reauth ? { reauth: true } : {}),
    },
    spaceId,
  );
  const body = (await response.json().catch(() => ({}))) as {
    ticket?: string;
    pcId?: string;
    pcKey?: string;
    iceServers?: unknown[];
    code?: string;
  };
  return { response, body };
}

function waitOpen(channels: ChannelLike[], signal: AbortSignal): Promise<void> {
  return Promise.all(
    channels.map(
      (channel) =>
        new Promise<void>((resolve, reject) => {
          if (channel.readyState === "open") return resolve();
          channel.addEventListener("open", () => resolve());
          channel.addEventListener("close", () => reject(new Error("closed")));
          signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
        }),
    ),
  ).then(() => undefined);
}

/**
 * Opens the direct channel to the owner's PC (the only online one, or `pcId`). Every failure
 * after the server said the feature exists is "unreachable"; nothing falls back to the cloud.
 */
export async function connectDirectChannel(
  env: DirectConnectorEnv,
  options: { pcId?: string; role?: DirectRole; spaceId?: string | null; timeoutMs?: number } = {},
): Promise<DirectConnectResult> {
  const spaceId = options.spaceId ?? null;
  const role = options.role ?? "owner";
  const createPeer: DirectConnectorEnv["createPeer"] =
    env.createPeer ??
    (typeof RTCPeerConnection === "function"
      ? (config) => new RTCPeerConnection(config as RTCConfiguration) as unknown as PeerLike
      : undefined);
  if (!createPeer || !(await (env.cryptoSupported ?? directCryptoSupported)()))
    return { state: "disabled", reason: "unsupported" };
  const config = await env
    .fetch(appPath("/api/direct-channel/config"), {
      credentials: "include",
      headers: withSpaceHeaders({ "x-mycellios-direct": "1" }, spaceId),
    })
    .catch(() => null);
  if (!config || config.status === 404) return { state: "disabled", reason: "server_off" };
  if (!config.ok) return { state: "unreachable", reason: "signaling_failed" };
  const { pcs } = (await config.json().catch(() => ({}))) as { pcs?: { pcId: string }[] };
  if (!pcs?.length || (options.pcId && !pcs.some((pc) => pc.pcId === options.pcId)))
    return { state: "unreachable", reason: "pc_offline" };

  const { key, deviceId } = await env.keys.load();
  const issued = await ticket(
    env,
    { key, deviceId, role, ...(options.pcId ? { pcId: options.pcId } : {}) },
    spaceId,
  ).catch(() => null);
  if (!issued?.response.ok || !issued.body.ticket || !issued.body.pcId || !issued.body.pcKey) {
    const code = issued?.body.code;
    return {
      state: "unreachable",
      reason:
        code === "pc_ambiguous"
          ? "pc_ambiguous"
          : code === "too_many"
            ? "busy"
            : code === "pc_unreachable"
              ? "pc_offline"
              : "signaling_failed",
    };
  }
  const { pcId, pcKey } = issued.body;
  const ticketText = issued.body.ticket;
  const pinned = env.pins.get(pcId);
  if (pinned && pinned !== pcKey) return { state: "unreachable", reason: "pc_key_changed" };

  const peer = createPeer({
    iceServers: issued.body.iceServers ?? [],
    iceTransportPolicy: "all",
    bundlePolicy: "max-bundle",
  });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), options.timeoutMs ?? CONNECT_TIMEOUT_MS);
  const channels = new Map<DirectChannelLabel, ChannelLike>();
  for (const label of DIRECT_CHANNEL_LABELS)
    channels.set(label, peer.createDataChannel(label, { ordered: true }));
  const ports = Object.fromEntries(
    [...channels].map(([label, channel]) => [label, dataChannelPort(channel)]),
  ) as DirectPorts;
  const signal = (kind: "offer" | "candidate" | "bye", payload?: string) =>
    post(
      env,
      "signal",
      payload === undefined ? { ticket: ticketText, kind } : { ticket: ticketText, kind, payload },
      spaceId,
    )
      .then((response) => response.body?.cancel())
      .catch(() => undefined);
  const fail = (reason: DirectUnreachableReason, code?: string): DirectConnectResult => {
    clearTimeout(timer);
    deadline.abort();
    void signal("bye");
    try {
      peer.close();
    } catch {
      /* Already closed. */
    }
    return code ? { state: "unreachable", reason, code } : { state: "unreachable", reason };
  };
  let bye: string | undefined;
  try {
    peer.addEventListener("icecandidate", (event) => {
      if (event.candidate) void signal("candidate", JSON.stringify(event.candidate.toJSON()));
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const local = peer.localDescription?.sdp;
    if (!local || !sdpFingerprint(local)) return fail("signaling_failed");
    await signal("offer", local);
    // Signaling until the channels are open: the answer, then the PC's candidates.
    const opened = waitOpen([...channels.values()], deadline.signal);
    const connected = new AbortController();
    void opened.then(
      () => connected.abort(),
      () => undefined,
    );
    const pollSignal = AbortSignal.any([deadline.signal, connected.signal]);
    void (async () => {
      while (!pollSignal.aborted && !bye) {
        const response = await post(
          env,
          "poll",
          { ticket: ticketText, wait: true },
          spaceId,
          pollSignal,
        ).catch(() => null);
        if (pollSignal.aborted) return;
        if (!response?.ok) {
          if (response?.status === 404 || response?.status === 403) return;
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
        const { signals } = (await response.json().catch(() => ({}))) as {
          signals?: DirectSignal[];
        };
        for (const item of signals ?? []) {
          if (item.kind === "answer" && item.payload && !peer.remoteDescription)
            await peer.setRemoteDescription({ type: "answer", sdp: item.payload });
          else if (item.kind === "candidate" && item.payload) {
            try {
              await peer.addIceCandidate(JSON.parse(item.payload));
            } catch {
              /* A bad candidate only narrows ICE. */
            }
          } else if (item.kind === "bye") {
            bye = item.payload ?? "bye";
            deadline.abort();
          }
        }
      }
    })();
    try {
      await opened;
    } catch {
      return fail(bye ? (bye === "busy" ? "busy" : "refused") : "connect_timeout", bye);
    }
    const clientFingerprint = sdpFingerprint(peer.localDescription?.sdp ?? "");
    const pcFingerprint = sdpFingerprint(peer.remoteDescription?.sdp ?? "");
    if (!clientFingerprint || !pcFingerprint) return fail("signaling_failed");
    const session = await DirectClientSession.connect({
      ports,
      ticket: ticketText,
      key,
      fingerprints: { client: clientFingerprint, pc: pcFingerprint },
    });
    clearTimeout(timer);
    env.pins.set(pcId, pcKey);
    const reauth = setInterval(
      () =>
        void (async () => {
          const fresh = await ticket(
            env,
            { key, deviceId, role, pcId, reauth: true },
            spaceId,
          ).catch(() => null);
          if (fresh?.body.ticket)
            await session.reauth(fresh.body.ticket).catch(() => session.close("auth_expired"));
        })(),
      REAUTH_EVERY_MS,
    );
    session.onClose(() => {
      clearInterval(reauth);
      try {
        peer.close();
      } catch {
        /* Already closed. */
      }
    });
    return { state: "open", session, pcId };
  } catch (error) {
    return fail("refused", error instanceof DirectSessionError ? error.code : undefined);
  }
}

/** A device key kept in IndexedDB as a non-extractable CryptoKey; in memory when storage is unavailable. */
export function browserDeviceKeys(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
): DirectDeviceKeys {
  let loading: Promise<{ key: DirectKeyPair; deviceId: string }> | undefined;
  const fresh = async () => ({
    key: await generateDirectKeyPair(false),
    deviceId: crypto.randomUUID(),
  });
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDb!.open("mycellios-direct-channel", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("keys");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const load = async () => {
    if (!indexedDb) return fresh();
    try {
      const db = await open();
      const read = await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction("keys").objectStore("keys").get("device");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const stored = read as { key?: DirectKeyPair; deviceId?: string } | undefined;
      if (stored?.key?.privateKey && stored.key.publicId && stored.deviceId)
        return { key: stored.key, deviceId: stored.deviceId };
      const created = await fresh();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("keys", "readwrite");
        transaction.objectStore("keys").put(created, "device");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      return created;
    } catch {
      return fresh();
    }
  };
  return { load: () => (loading ??= load()) };
}

/** Pins in localStorage (a per-device convenience); a missing or blocked store pins nothing. */
export function browserPinStore(
  storage: () => Storage | undefined = () => globalThis.localStorage,
): DirectPinStore {
  const KEY = "mycellios:direct-pc-keys";
  const read = (): Record<string, string> => {
    try {
      const value = JSON.parse(storage()?.getItem(KEY) ?? "{}") as unknown;
      return value && typeof value === "object" ? (value as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  return {
    get: (pcId) => read()[pcId],
    set: (pcId, publicKey) => {
      try {
        storage()?.setItem(KEY, JSON.stringify({ ...read(), [pcId]: publicKey }));
      } catch {
        // Not pinned on this device.
      }
    },
  };
}
