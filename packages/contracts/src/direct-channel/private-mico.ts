/**
 * The scoped local API a direct session reaches first: the Private Mico bridge (track 4,
 * specs/home-runtime/spec.md and the Private Mico design). Desktop supplies the bridge; until
 * a Private Mico store exists every method answers `private_mico_unavailable`. Only these
 * methods exist on the channel: no shell, no files outside the bridge's own store, no cloud.
 */
import { isDirectId } from "../../../../../contracts/direct-device-channel.js";
import type { DirectFileOffer, DirectFileReceiver } from "./files.js";
import { type DirectMethods, DirectRpcError } from "./rpc.js";
import type { DirectHostContext, DirectHostSessionApi } from "./session.js";

export const PRIVATE_MICO_TEXT_MAX = 32_000;
export const PRIVATE_MICO_FILES_PER_MESSAGE = 8;
/** Conversations one session may follow at once. */
export const PRIVATE_MICO_STREAMS_PER_SESSION = 8;

export interface PrivateMicoSummary {
  id: string;
  name: string;
}

export interface PrivateConversationSummary {
  id: string;
  micoId: string;
  title: string;
  updatedAt: string;
}

/** One live change in a conversation, as the local store reports it. */
export interface PrivateMicoEvent {
  kind: "message" | "delta" | "status" | "done";
  conversationId: string;
  data: unknown;
}

export interface PrivateMicoBridge {
  list(
    signal: AbortSignal,
  ): Promise<{ micos: PrivateMicoSummary[]; conversations: PrivateConversationSummary[] }>;
  send(
    input: {
      micoId: string;
      conversationId?: string;
      text: string;
      clientNonce: string;
      fileIds?: string[];
    },
    signal: AbortSignal,
  ): Promise<{ conversationId: string; runId: string }>;
  /** Follows one conversation; the returned function stops following it. */
  stream(
    input: { conversationId: string },
    emit: (event: PrivateMicoEvent) => void,
  ): Promise<() => void>;
  stop(input: { runId: string }, signal: AbortSignal): Promise<{ stopped: boolean }>;
}

/** The bridge's own file store: uploads for a message and files a reply produced. */
export interface PrivateMicoFiles {
  put(input: { name: string; mime?: string; bytes: Uint8Array }): Promise<string>;
  get(fileId: string): Promise<{ name: string; mime?: string; bytes: Uint8Array } | undefined>;
}

export class PrivateMicoUnavailableError extends DirectRpcError {
  constructor() {
    super("private_mico_unavailable", "Private Micos are not available on this PC yet.");
  }
}

/** The bridge before a Private Mico store exists on this PC. */
export const unavailablePrivateMicoBridge: PrivateMicoBridge = {
  list: async () => {
    throw new PrivateMicoUnavailableError();
  },
  send: async () => {
    throw new PrivateMicoUnavailableError();
  },
  stream: async () => {
    throw new PrivateMicoUnavailableError();
  },
  stop: async () => {
    throw new PrivateMicoUnavailableError();
  },
};

function params(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new DirectRpcError("bad_params");
  return value as Record<string, unknown>;
}

function id(value: unknown): string {
  if (!isDirectId(value)) throw new DirectRpcError("bad_params");
  return value;
}

/** The topic a conversation's events travel on. */
export const privateConversationTopic = (conversationId: string) =>
  `conversation:${conversationId}`;

/**
 * The rpc methods over a bridge and its files. `release(session)` ends what a closed session
 * still followed; the Desktop host calls it when the session closes.
 */
export function privateMicoMethods(
  bridge: PrivateMicoBridge,
  files?: PrivateMicoFiles,
): {
  methods: DirectMethods<DirectHostContext>;
  receiver: DirectFileReceiver;
  release(session: DirectHostSessionApi): void;
} {
  const streams = new Map<DirectHostSessionApi, Map<string, () => void>>();
  const release = (session: DirectHostSessionApi) => {
    for (const stop of streams.get(session)?.values() ?? []) stop();
    streams.delete(session);
  };
  return {
    release,
    receiver: {
      admit: () => (files ? null : "unavailable"),
      complete: async (offer: DirectFileOffer, bytes: Uint8Array) => {
        if (!files) throw new DirectRpcError("unavailable");
        return {
          fileId: await files.put(
            offer.mime
              ? { name: offer.name, mime: offer.mime, bytes }
              : { name: offer.name, bytes },
          ),
        };
      },
    },
    methods: {
      "privateMico.list": {
        permission: "privateMico.read",
        handle: (_params, { signal }) => bridge.list(signal),
      },
      "privateMico.send": {
        permission: "privateMico.write",
        handle: (value, { signal }) => {
          const input = params(value);
          if (
            typeof input.text !== "string" ||
            !input.text.trim() ||
            input.text.length > PRIVATE_MICO_TEXT_MAX
          )
            throw new DirectRpcError("bad_params");
          const fileIds =
            input.fileIds === undefined
              ? undefined
              : Array.isArray(input.fileIds) &&
                  input.fileIds.length <= PRIVATE_MICO_FILES_PER_MESSAGE
                ? input.fileIds.map(id)
                : (() => {
                    throw new DirectRpcError("bad_params");
                  })();
          const conversationId =
            input.conversationId === undefined ? undefined : id(input.conversationId);
          return bridge.send(
            {
              micoId: id(input.micoId),
              text: input.text,
              clientNonce: id(input.clientNonce),
              ...(conversationId ? { conversationId } : {}),
              ...(fileIds ? { fileIds } : {}),
            },
            signal,
          );
        },
      },
      "privateMico.stream": {
        permission: "privateMico.read",
        handle: async (value, { session }) => {
          const conversationId = id(params(value).conversationId);
          const own = streams.get(session) ?? new Map<string, () => void>();
          if (own.has(conversationId)) return { following: true };
          if (own.size >= PRIVATE_MICO_STREAMS_PER_SESSION) throw new DirectRpcError("busy");
          const topic = privateConversationTopic(conversationId);
          const stop = await bridge.stream({ conversationId }, (event) => {
            if (event.conversationId === conversationId)
              session.publish(topic, "privateMico.read", { kind: event.kind, data: event.data });
          });
          own.set(conversationId, stop);
          streams.set(session, own);
          return { following: true };
        },
      },
      "privateMico.unstream": {
        permission: "privateMico.read",
        handle: async (value, { session }) => {
          const conversationId = id(params(value).conversationId);
          streams.get(session)?.get(conversationId)?.();
          streams.get(session)?.delete(conversationId);
          return { following: false };
        },
      },
      "privateMico.stop": {
        permission: "privateMico.write",
        handle: (value, { signal }) => bridge.stop({ runId: id(params(value).runId) }, signal),
      },
      "files.get": {
        permission: "files.read",
        handle: async (value, { session }) => {
          const fileId = id(params(value).fileId);
          const file = files ? await files.get(fileId) : undefined;
          if (!file) throw new DirectRpcError("not_found");
          await session.sendFile(
            file.bytes,
            file.mime
              ? { name: file.name, mime: file.mime, ref: fileId }
              : { name: file.name, ref: fileId },
          );
          return { sent: true };
        },
      },
    },
  };
}
