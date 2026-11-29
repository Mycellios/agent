import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

/**
 * Relay for the watchOS companion (specs/apple-live-activities/spec.md). The watch holds no
 * token: it asks this app, which checks the request against what it showed the watch and then
 * calls the server with its own session. Off unless built with MYCELLIOS_APPLE_COMPANIONS=1.
 */
export type WatchAsk = {
  askId: string;
  botId: string;
  botName: string;
  runId: string;
  messageId: string;
  text: string;
  actions: Array<{ id: string; label: string }>;
};
export type WatchContext = { pending: WatchAsk[]; micos: Array<{ botId: string; name: string }> };

type Native = {
  setWatchContext(context: WatchContext): void;
  replyToWatch(requestId: string, ok: boolean, error: string | null): void;
  addListener?(
    event: string,
    listener: (payload: Record<string, unknown>) => void,
  ): { remove(): void };
};

const native =
  Platform.OS === "ios" && Constants.expoConfig?.extra?.appleCompanions === true
    ? requireOptionalNativeModule<Native>("MycelliosLiveActivity")
    : null;

const WATCH_REPLY_MAX = 2000;
const WATCH_LIST_MAX = 20;

export function watchContext(pending: WatchAsk[], micos: WatchContext["micos"]): WatchContext {
  return {
    pending: pending.slice(0, WATCH_LIST_MAX).map((ask) => ({
      ...ask,
      botName: ask.botName.slice(0, 60),
      text: ask.text.slice(0, 280),
      actions: ask.actions
        .slice(0, 4)
        .map((action) => ({ id: action.id, label: action.label.slice(0, 40) })),
    })),
    micos: micos
      .slice(0, WATCH_LIST_MAX)
      .map((mico) => ({ botId: mico.botId, name: mico.name.slice(0, 60) })),
  };
}

export type WatchRequest =
  | {
      requestId: string;
      kind: "answer";
      botId: string;
      runId: string;
      messageId: string;
      answer: string;
    }
  | { requestId: string; kind: "reply"; botId: string; text: string };

const id = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 200;

/**
 * Accepts only what the phone offered: an answer must be one of the actions of an ask it sent to
 * the watch, and a reply goes only to a Mico it listed.
 */
export function parseWatchRequest(
  raw: Record<string, unknown>,
  offered: WatchContext,
): WatchRequest | null {
  if (!id(raw.requestId) || String(raw.requestId).length > 64) return null;
  const requestId = String(raw.requestId);
  if (raw.kind === "answer") {
    if (!id(raw.botId) || !id(raw.runId) || !id(raw.messageId) || !id(raw.answer)) return null;
    const ask = offered.pending.find(
      (item) =>
        item.botId === raw.botId && item.runId === raw.runId && item.messageId === raw.messageId,
    );
    if (!ask?.actions.some((action) => action.id === raw.answer)) return null;
    return {
      requestId,
      kind: "answer",
      botId: ask.botId,
      runId: ask.runId,
      messageId: ask.messageId,
      answer: String(raw.answer),
    };
  }
  if (raw.kind === "reply") {
    if (!id(raw.botId) || typeof raw.text !== "string") return null;
    const text = raw.text.trim();
    if (!text || text.length > WATCH_REPLY_MAX) return null;
    if (!offered.micos.some((mico) => mico.botId === raw.botId)) return null;
    return { requestId, kind: "reply", botId: String(raw.botId), text };
  }
  return null;
}

/** Performs a checked request with the app's own session. */
export async function performWatchRequest(
  request: WatchRequest,
  call: (procedure: string, body: unknown) => Promise<unknown>,
  nonce: () => string,
): Promise<void> {
  if (request.kind === "answer") {
    await call("threads/answer", {
      botId: request.botId,
      runId: request.runId,
      messageId: request.messageId,
      answer: request.answer,
      clientNonce: `watch:${request.requestId}`,
    });
    return;
  }
  await call("threads/send", {
    botId: request.botId,
    clientNonce: `watch:${nonce()}`,
    text: request.text,
  });
}

type AskMessage = { id: string; runId?: string | null; blocks: readonly unknown[] };

/** The open conversation's unanswered approvals and questions that have fixed answers. */
export function pendingWatchAsks(
  botId: string,
  botName: string,
  messages: readonly AskMessage[],
): WatchAsk[] {
  const asks: WatchAsk[] = [];
  for (const message of messages) {
    if (!message.runId) continue;
    for (const block of message.blocks) {
      if (!block || typeof block !== "object") continue;
      const ask = block as {
        kind?: unknown;
        status?: unknown;
        input?: unknown;
        text?: unknown;
        actions?: unknown;
      };
      if (ask.kind !== "ask" || ask.status === "answered" || ask.input !== undefined) continue;
      const actions = Array.isArray(ask.actions)
        ? ask.actions.flatMap((action) =>
            action &&
            typeof action === "object" &&
            typeof action.id === "string" &&
            typeof action.label === "string"
              ? [{ id: action.id as string, label: action.label as string }]
              : [],
          )
        : [];
      if (!actions.length) continue;
      asks.push({
        askId: message.id,
        botId,
        botName,
        runId: message.runId,
        messageId: message.id,
        text: typeof ask.text === "string" ? ask.text : "",
        actions,
      });
    }
  }
  return asks;
}

/** Publishes what the watch may act on and answers its requests until the returned stop runs. */
export function startWatchBridge(options: {
  read: () => WatchContext;
  call: (procedure: string, body: unknown) => Promise<unknown>;
  nonce: () => string;
}): { publish: () => void; stop: () => void } {
  if (!native?.addListener) return { publish: () => undefined, stop: () => undefined };
  const publish = () => {
    try {
      native.setWatchContext(options.read());
    } catch {
      // A missing or unpaired watch is not an error.
    }
  };
  const subscription = native.addListener("onWatchRequest", (payload) => {
    const request = parseWatchRequest(payload, options.read());
    const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
    if (!request) {
      if (requestId) native.replyToWatch(requestId, false, "Not available");
      return;
    }
    performWatchRequest(request, options.call, options.nonce).then(
      () => native.replyToWatch(request.requestId, true, null),
      () => native.replyToWatch(request.requestId, false, "Not sent"),
    );
  });
  publish();
  return { publish, stop: () => subscription.remove() };
}

/**
 * While a Mico's conversation is open on the phone, the watch can answer its pending asks and
 * send it a short reply. Leaving the conversation clears what the watch shows.
 */
export function useWatchBridge(input: {
  botId: string | undefined;
  botName: string;
  messages: readonly AskMessage[];
  call: (procedure: string, body: unknown) => Promise<unknown>;
  nonce: () => string;
}) {
  const context = useRef<WatchContext>({ pending: [], micos: [] });
  const bridge = useRef<ReturnType<typeof startWatchBridge> | null>(null);
  const call = useRef(input.call);
  call.current = input.call;
  const nonce = useRef(input.nonce);
  nonce.current = input.nonce;
  useEffect(() => {
    if (!native) return;
    bridge.current = startWatchBridge({
      read: () => context.current,
      call: (procedure, body) => call.current(procedure, body),
      nonce: () => nonce.current(),
    });
    return () => {
      context.current = { pending: [], micos: [] };
      bridge.current?.publish();
      bridge.current?.stop();
      bridge.current = null;
    };
  }, []);
  const { botId, botName, messages } = input;
  useEffect(() => {
    if (!native) return;
    context.current = botId
      ? watchContext(pendingWatchAsks(botId, botName, messages), [{ botId, name: botName }])
      : { pending: [], micos: [] };
    bridge.current?.publish();
  }, [botId, botName, messages]);
}
