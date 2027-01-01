import type { AgentRunModel, AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import type { AssistantMessage, AssistantMessageEvent, Context, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { isCodexModel, reliableModelStream, renewExpiredCodexSession, resolveRuntimeModel } from "./pi-runtime.js";
import { MODEL_STREAM_TIMEOUT_MS } from "./pi-runtime-limits.js";
import { withCloudflareAuth } from "./cloudflare-ai-gateway.js";
import { maximumModelCallCost, observedPiStream } from "./pi-usage.js";
import { readModelBatch } from "./desktop-model-batch.js";
import type { ModelBatchState } from "./desktop-model-batch.js";
import { withAbort } from "./web-ssrf.js";

type PushedBatch = Awaited<ReturnType<typeof readModelBatch>> | { failed: true };

/**
 * Sends a stream's batches to the PC in order, one at a time: each send returns once the PC
 * received it, so batches never overtake one another. A stream that breaks is released and the
 * PC is told once; a PC that cannot hear it has lost the run's transport as well.
 */
export async function pushModelBatches(read: () => Promise<Awaited<ReturnType<typeof readModelBatch>>>,
  push: (seq: number, batch: PushedBatch) => unknown, stop: () => Promise<void>) {
  let seq = 0;
  try {
    for (;;) {
      const batch = await read();
      await push(++seq, batch);
      if (batch.done) return;
    }
  } catch {
    await stop().catch(() => undefined);
    await Promise.resolve(push(++seq, { failed: true })).catch(() => undefined);
  }
}

/** Cloud retains keys, OAuth refresh and private connection endpoints for every provider. */
export function desktopModelAccess(config: AgentRunModel, signal: AbortSignal, cleanup: Set<() => void>, accounting: {
  runId: string; userId: string; operationKind: AgentRunRequest["usageOperationKind"];
  onUsage: AgentRunRequest["onUsage"]; push(event: AgentRuntimeEvent): void;
  /** A private turn makes one request per call, as in the server's own loop. */
  privateContent?: boolean;
  /**
   * "local-tool" (a Desktop tool) and "private" (a Private Mico's Credit call) hold for the full
   * context window and never retry: each one is a single paid request.
   */
}, mode?: "local-tool" | "private"): AgentRunModel {
  const target = resolveRuntimeModel(config);
  const model = target.model;
  const { credentials } = target;
  if (!model) throw Error("The selected account model is unavailable");
  const metadata: AgentRunModel = { provider:config.provider,id:config.id,connectionId:config.connectionId,cacheCapabilities:config.cacheCapabilities,reasoning:config.reasoning,acceptsImages:config.acceptsImages,maxImagesPerPrompt:config.maxImagesPerPrompt,maxTokens:config.maxTokens,contextWindow:config.contextWindow,thinkingLevel:config.thinkingLevel };
  const publicKeys = ["id","name","api","provider","reasoning","input","cost","contextWindow","maxTokens","compat"];
  const descriptor = Object.fromEntries(Object.entries(model).filter(([key])=>publicKeys.includes(key)));
  // Tool calls hold for a full context window until a tighter bound is qualified.
  const ordinaryObserver = config.callObserver;
  const observer = mode && ordinaryObserver ? {
    ...ordinaryObserver,
    beforeCall: (call: Parameters<typeof ordinaryObserver.beforeCall>[0]) =>
      ordinaryObserver.beforeCall({
        ...call,
        maxCostUsd: maximumModelCallCost(model.cost, model.contextWindow,
          call.maxOutputTokens, call.cacheWriteRetention),
      }),
  } : ordinaryObserver;
  let opened = 0;
  return { ...metadata, desktopTransport: { model: { ...descriptor, baseUrl: "https://account-model.invalid" }, open: async (context, options, accept) => {
    signal.throwIfAborted();
    if (++opened > 512) throw Error("Desktop model call limit reached");
    if (!context || typeof context !== "object" || !Array.isArray((context as Context).messages)) throw Error("Invalid model context");
    const controller = new AbortController(), ownedSignal = AbortSignal.any([signal, controller.signal]);
    const cancel = () => controller.abort(); cleanup.add(cancel);
    const safe = Object.fromEntries(Object.entries(options).filter(([key, value]) => !["apiKey", "headers", "fetch", "signal", "onResponse", "onPayload"].includes(key) && typeof value !== "function"));
    if (mode) {
      safe.maxRetries = 0;
      delete safe.cacheRetention;
    }
    // Only the PC runs this turn's loop, and it never holds the credential: a session the provider
    // rejects as expired before any output is renewed here and that one request repeated once.
    // Tool and private calls make a single request.
    const renewable = !mode && !accounting.privateContent && Boolean(config.oauth?.renew) && isCodexModel(model);
    const startedAt = Date.now();
    const timeoutMs = typeof safe.timeoutMs === "number" ? safe.timeoutMs : MODEL_STREAM_TIMEOUT_MS;
    let providerRejection: AssistantMessage | undefined;
    const request = (access: string | undefined, limits?: { timeoutMs: number }) => reliableModelStream(target.models, model, context as Context, withCloudflareAuth(config, { ...safe, ...limits, signal: ownedSignal, apiKey: access ?? target.apiKey } as ModelsSimpleStreamOptions), config.maxTokens, () => credentials?.accessToken ?? target.apiKey,
      options => observedPiStream(target.models, model, context as Context, options, accounting.push, observer,
        { operationKind: accounting.operationKind ?? "answer", userId: accounting.userId, runId: accounting.runId, allowPrivateEndpoint: config.allowPrivateEndpoint },
        { privateContent: mode === "private" || accounting.privateContent, recordUsage: accounting.onUsage, ...(renewable ? { onProviderError: (message: AssistantMessage) => { providerRejection = message; } } : {}) }));
    // Another call can renew the shared credential while this one is in flight.
    const sentAccess = credentials?.accessToken;
    let stream = request(sentAccess);
    const renewed = async (rejection: AssistantMessage) => {
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (rejection !== providerRejection || rejection.content.length || remainingMs <= 0) return false;
      // Stop does not wait for a renewal: once asked, it finishes and stores its answer by itself.
      const done = await withAbort(renewExpiredCodexSession({ config, model, credentials }, sentAccess, rejection, ownedSignal, remainingMs, accounting.runId), ownedSignal);
      ownedSignal.throwIfAborted();
      return done && Date.now() - startedAt < timeoutMs;
    };
    const events = async function* (): AsyncGenerator<AssistantMessageEvent> {
      let retryable = renewable, started = false;
      for (;;) {
        let repeat = false;
        for await (const event of stream) {
          if (retryable && event.type === "error" && event.reason === "error" && await renewed(event.error)) {
            repeat = true;
            break;
          }
          if (event.type !== "start") retryable = false;
          else if (started) continue;
          else started = true;
          yield event;
        }
        if (!repeat) return;
        retryable = false;
        stream = request(credentials?.accessToken, { timeoutMs: Math.max(1, timeoutMs - (Date.now() - startedAt)) });
      }
    };
    const iterator: AsyncIterator<AssistantMessageEvent> = events();
    let reading = false;
    const state: ModelBatchState = {};
    const stop = async () => { cancel(); cleanup.delete(cancel); await iterator.return?.(); };
    const read = async () => {
      if (reading) throw Error("Concurrent Desktop model reads are unavailable");
      reading = true;
      try {
        ownedSignal.throwIfAborted();
        const batch = await readModelBatch(iterator, state, () => stream.result());
        if (batch.done) cleanup.delete(cancel);
        return batch;
      } finally { reading = false; }
    };
    // A Desktop that asks for it gets the first events with the stream, one round trip sooner.
    // A call that may be renewed answers at once instead: the PC can only cancel a stream it
    // already holds, and a stopped call must not be repeated once its renewal ends. Its first
    // events are pushed, or read by a PC without a push sink.
    let first: Awaited<ReturnType<typeof read>> | undefined;
    if (accept?.firstBatch === true && !renewable) {
      try {
        first = await read();
      } catch (error) {
        await stop().catch(() => undefined);
        throw error;
      }
    }
    // A Desktop that offers a sink gets every later batch sent to it without asking: one one-way
    // operation per batch, and the next batch gathers while the previous one travels.
    const push = typeof accept?.push === "function" ? accept.push : undefined;
    if (!push) return first ? { cancel: stop, read, first } : { cancel: stop, read };
    if (!first?.done) void pushModelBatches(read, push, stop);
    return first ? { cancel: stop, read, first, pushed: true as const } : { cancel: stop, read, pushed: true as const };
  } } };
}
