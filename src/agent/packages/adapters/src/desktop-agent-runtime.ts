import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AdapterContext, AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { DEVICE_MODEL_OFFLINE_ERROR, isDeviceModelProvider } from "@mycellios/contracts";
import { DESKTOP_HOME_OFFLINE_ERROR, DESKTOP_OWNER_UNRESOLVED_ERROR, DESKTOP_RUN_INTERRUPTED_ERROR, isUncertainDesktopRun } from "@mycellios/core";
import { getLogger } from "@mycellios/logging";
import { centinelaAdvisory } from "./centinela-review.js";
import { sendWhenPcHasRoom } from "./desktop-callback-wait.js";
import { DesktopAgentRpc, type AgentRpcMessage } from "./desktop-agent-rpc.js";
import { desktopAgentFrames } from "./desktop-agent-stream.js";
import { resumableAgentFrames, sendWhileResuming, type DesktopAgentLink } from "./desktop-agent-resume.js";
import type { DesktopAgentResume } from "../../../../contracts/desktop-executor.js";
import type { DesktopAgentFrame } from "./desktop-agent-host.js";
import type { HostComputerRequest } from "./host-computer-protocol.js";
import { HOST_COMPUTER_MAX_BYTES } from "./host-computer-protocol.js";
import { desktopModelAccess } from "./desktop-model-access.js";
import { desktopToolModelAccess } from "./desktop-tool-model-bridge.js";
import { ComputerUpdatingError, DesktopUnreachableError } from "./computer-errors.js";
import { desktopAgentSegmentId } from "./desktop-agent-segment.js";
import { isSubagentToolExecution } from "./pi-tool-execution.js";
import { watchSteeringDuringTool } from "./steering-delivery.js";

const RESULT_DELIVERY_ATTEMPTS = 3;
type DesktopImage = NonNullable<AgentRunRequest["currentTurnImages"]>[number];

/** Approximate the JSON wire without expanding Uint8Array image bytes into an object. */
function requestBytesApprox(request: AgentRunRequest): number {
  const plain = {
    ...request,
    currentTurnImages: undefined,
    history: request.history.map((message) => ({ ...message, images: undefined })),
  };
  let bytes = Buffer.byteLength(JSON.stringify(plain));
  const images = [
    ...(request.currentTurnImages ?? []),
    ...request.history.flatMap((message) => message.images ?? []),
  ];
  for (const image of images) bytes += Math.ceil(image.data.byteLength * 4 / 3) + 256;
  return bytes;
}

/** Downscale an attachment so the Desktop bridge can carry it without losing the turn. */
async function shrinkDesktopImage(image: DesktopImage): Promise<DesktopImage> {
  try {
    const { default: sharp } = await import("sharp");
    const input = Buffer.from(image.data);
    const resized = sharp(input, { failOn: "none" })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 });
    const output = await resized.toBuffer();
    if (output.byteLength >= input.byteLength) return image;
    return { ...image, mimeType: "image/jpeg", data: output };
  } catch {
    return image;
  }
}

/**
 * The Desktop bridge caps one request at HOST_COMPUTER_MAX_BYTES, while the model
 * image budget allows more bytes than that. Compress images first, then drop only
 * the oldest history images, so a large screenshot cannot abort the whole turn.
 */
async function fitDesktopRequest(request: AgentRunRequest): Promise<AgentRunRequest> {
  const limit = HOST_COMPUTER_MAX_BYTES - 256 * 1024;
  if (requestBytesApprox(request) <= limit) return request;
  const currentTurnImages = request.currentTurnImages
    ? await Promise.all(request.currentTurnImages.map(shrinkDesktopImage))
    : undefined;
  let history = request.history.map((message) => ({ ...message }));
  for (const message of history) {
    if (message.images?.length) message.images = await Promise.all(message.images.map(shrinkDesktopImage));
  }
  let prepared: AgentRunRequest = { ...request, currentTurnImages, history };
  for (let index = 0; index < history.length && requestBytesApprox(prepared) > limit; index += 1) {
    if (!history[index]?.images?.length) continue;
    history = history.map((message, position) =>
      position === index ? { ...message, images: undefined } : message,
    );
    prepared = { ...prepared, history };
  }
  if (requestBytesApprox(prepared) > limit) {
    throw new Error(
      "This turn is too large for the Desktop bridge even after compressing attachments. Remove an attachment or start a new chat.",
    );
  }
  return prepared;
}

function retryableResultDelivery(error: unknown): boolean {
  if (error instanceof ComputerUpdatingError || !(error instanceof Error) || error.name === "AbortError") return false;
  return [
    "Desktop execution interrupted",
    "Desktop execution disconnected",
    "Desktop executor unavailable",
    "Desktop operation interrupted",
    "Desktop delivery was interrupted",
    "Desktop response disconnected",
    "Local computer disconnected",
  ].some((prefix) => error.message === prefix || error.message.startsWith(prefix));
}

async function deliverAgentResult(
  send: () => Promise<void>,
  runId: string,
  signal: AbortSignal,
): Promise<void> {
  const started = Date.now();
  let lastError: unknown;
  for (let attempt = 1; attempt <= RESULT_DELIVERY_ATTEMPTS; attempt += 1) {
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Desktop execution aborted");
    try {
      await send();
      if (attempt > 1) getLogger().info("desktop.agent.result_acknowledged", {
        "run.id": runId, "desktop.attempt": attempt, "desktop.elapsed_ms": Date.now() - started,
      });
      return;
    } catch (error) {
      lastError = error;
      if (!retryableResultDelivery(error) || attempt === RESULT_DELIVERY_ATTEMPTS) break;
      getLogger().warn("desktop.agent.result_unacknowledged", {
        "run.id": runId, "desktop.attempt": attempt, "desktop.elapsed_ms": Date.now() - started,
      });
      await delay(250, undefined, { signal });
    }
  }
  throw lastError;
}

/**
 * A message the person sends while a main-turn tool runs moves its shell command to the
 * background, as on the server. Helper calls never yield: only the main turn takes the message.
 */
function yieldToSteering(request: AgentRunRequest, signal: AbortSignal): NonNullable<AgentRunRequest["executeTool"]> {
  const execute = request.executeTool!;
  return async (name, args, executionId, route, observer) => {
    const watch = isSubagentToolExecution(executionId) ? undefined : watchSteeringDuringTool(request, signal);
    try {
      return await execute(name, args, executionId, route, watch?.signal ? { ...observer, yieldSignal: watch.signal } : observer);
    } finally {
      watch?.stop();
    }
  };
}

export class DesktopAgentRuntime implements AgentRuntime {
  private active = new Map<string, AbortController>();
  constructor(private readonly options: {
    fallback: AgentRuntime;
    /**
     * unresolved: a PC of the account is online but none holds this Mico alone.
     * homeOffline: the Mico's home PC is not among them (specs/desktop-mico-ownership/spec.md).
     */
    select(context: AdapterContext): Promise<{ available: boolean; preferred: boolean; unresolved?: boolean; homeOffline?: boolean }>;
    transport(request: HostComputerRequest, context: AdapterContext): Promise<Response>;
    /**
     * Reattaches to a run whose stream broke (specs/desktop-relay-resume/spec.md). Without it
     * no run is resumable and a broken stream fails the run, as before.
     */
    resume?(input: DesktopAgentResume, context: AdapterContext): Promise<Response>;
    /** How long a resumable run waits for its relay and PC to come back. */
    resumeGraceMs?: number;
  }) {}
  describe() { return this.options.fallback.describe(); }
  async abort(runId: string) { this.active.get(runId)?.abort(); await this.options.fallback.abort(runId); }
  async *run(request: AgentRunRequest, partial?: Partial<AdapterContext>): AsyncIterable<AgentRuntimeEvent> {
    if (!partial?.userId || !partial.spaceId || !partial.signal) throw Error("Desktop execution requires an authenticated run");
    const context = { ...partial, botId: request.botId, runId: request.runId } as AdapterContext;
    // The approval judge is a server authority, not another Desktop task waiting for
    // a runtime slot held by the very operation it is deciding whether to admit.
    const isNative = Boolean(request.agentEngine && request.agentEngine !== "pi");
    // A model on the person's PC exists only there: never hand its turn to the server.
    const deviceModel = !isNative && isDeviceModelProvider(request.model.provider);
    const targetDesktopDeviceKey = request.model.pairedAntseed?.deviceKey;
    if (request.usageOperationKind === "setup" && !request.tools.length || request.script) {
      if (deviceModel) throw Error(DEVICE_MODEL_OFFLINE_ERROR);
      yield* this.options.fallback.run(request, context); return;
    }
    const isolatedServerRun = context.isolatedWorkspace && !isNative && !request.nativeSignInBackup;
    const nativeServerRun = isNative && context.desktopWorkspace === false;
    // A Pi turn that started while its PC was away keeps its loop here, also once the PC is back;
    // its computer calls still reach the PC (specs/pc-away-work).
    if (context.serverLoop && !isNative) {
      if (deviceModel) throw Error(DEVICE_MODEL_OFFLINE_ERROR);
      yield* this.options.fallback.run(request, context);
      return;
    }
    if (context.cloudWorkspace || isolatedServerRun || nativeServerRun) {
      if (deviceModel) throw Error(DEVICE_MODEL_OFFLINE_ERROR);
      yield* this.options.fallback.run({
        ...request,
        instructions: context.cloudWorkspace
          ? `${request.instructions}\nThis turn uses a server workspace separate from Desktop. For work that requires files only on the PC, explain which files are needed.`
          : context.isolatedWorkspace
            ? `${request.instructions}\nThis Mico has selected an isolated server computer. Do not switch to Desktop or claim access to files on the PC.`
            : request.instructions,
      }, context);
      return;
    }
    const route = await this.options.select(targetDesktopDeviceKey ? { ...context, targetDesktopDeviceKey } : context);
    if (!route.available) {
      // Online PCs that cannot tell which one owns this Mico are not an offline PC:
      // never guess one and never move the turn to the server.
      if (targetDesktopDeviceKey) throw Error("The Desktop selected for AntSeed is unavailable for this Mico.");
      if (route.unresolved) throw Error(route.homeOffline ? DESKTOP_HOME_OFFLINE_ERROR : DESKTOP_OWNER_UNRESOLVED_ERROR);
      if (deviceModel) throw Error(DEVICE_MODEL_OFFLINE_ERROR);
      // The executor also supplies resumeToolResult on fresh turns. Only an
      // actual checkpoint or project binding requires the original Desktop.
      if ((route.preferred || context.desktopWorkspace) && (context.projectSessionId || request.resumeFromCheckpoint || request.turnCheckpoint)) {
        throw Error("This task is bound to your Desktop. Reconnect the PC to resume it.");
      }
      if (route.preferred || context.desktopWorkspace || request.nativeSignInBackup) {
        // Local-first: never move a Desktop turn to the cloud without consent.
        // The user can switch this Mico's computer explicitly from its settings.
        throw Error("Your Desktop is offline. Reconnect it to continue. This Mico did not move to the cloud; switch its computer explicitly if you want to run it there.");
      }
      yield* this.options.fallback.run(request, context);
      return;
    }
    // The PNGs stay in the server's per-attempt store. A Desktop would receive
    // only capture indices. Reject before dispatch without changing computers.
    if (centinelaAdvisory(context)) throw Error("Centinela QA requires a server workspace.");
    if (this.active.has(request.runId)) throw Error("Desktop run already active");
    const controller = new AbortController(), sessionId = randomUUID();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    this.active.set(request.runId, controller);
    const owned = { ...context, signal };
    let callbackError: unknown;
    const link: DesktopAgentLink = { resumable: false, finished: false };
    const segmentId = desktopAgentSegmentId(request);
    const rpc = new DesktopAgentRpc(async (message: AgentRpcMessage) => {
      const post = () => sendWhenPcHasRoom(async () => {
        const response = await this.options.transport({ method: "agentMessage", botId: request.botId, runId: request.runId, sessionId, message, ...(context.projectSessionId ? { projectSessionId: context.projectSessionId } : {}) }, owned);
        for await (const _ of desktopAgentFrames(response, signal, "callback")) { /* consume the complete acknowledgement */ }
      }, request.runId, signal);
      // A resumable run sends a message again while its relay restarts or its PC reconnects.
      await sendWhileResuming(message.kind === "result" ? () => deliverAgentResult(post, request.runId, signal) : post,
        link, request.runId, signal, this.options.resumeGraceMs);
    });
    const resumeInput = (fromSeq: number, cancel?: true): DesktopAgentResume => ({
      botId: request.botId, runId: request.runId, sessionId, operationId: link.operationId!, fromSeq,
      ...(segmentId ? { segmentId } : {}), ...(context.projectSessionId ? { projectSessionId: context.projectSessionId } : {}),
      ...(cancel ? { cancel } : {}),
      ...(targetDesktopDeviceKey ? { targetDesktopDeviceKey } : {}),
    });
    const resume = this.options.resume;
    const reopen = resume ? (fromSeq: number) => resume(resumeInput(fromSeq), owned) : undefined;
    const capture = request.onCheckpoint;
    const cleanup = new Set<() => void>();
    const nativeEngine = Boolean(request.agentEngine && request.agentEngine !== "pi");
    const trustedUsage: AgentRuntimeEvent[] = [];
    const accounting = { runId: request.runId, userId: context.userId, operationKind: request.usageOperationKind, onUsage: request.onUsage, push: (event: AgentRuntimeEvent) => trustedUsage.push(event), privateContent: request.privateContent };
    let toolModel: AgentRunRequest["desktopToolModel"];
    if (request.desktopToolGrant) {
      try {
        toolModel = desktopToolModelAccess(request.desktopToolGrant, signal, cleanup, accounting);
      } catch {
        // The account model can become unavailable before dispatch.
      }
    }
    const encodeRequest = (input: AgentRunRequest = request) => rpc.encode({
      ...input,
      desktopToolGrant: undefined,
      desktopToolModel: toolModel,
      // A native client may not self-report paid usage or bypass a reservation. Provider
      // credentials, credit observers and genuine usage stay at the cloud model boundary.
      onUsage: async () => undefined,
      // A native engine runs its own model from its local configuration; handing it
      // the account model made every native run fail as unavailable.
      // A model on the PC carries no key or endpoint: Desktop resolves it to its own
      // loopback server. Every other Pi model stays behind the cloud model boundary.
      model: nativeEngine || deviceModel ? request.model : desktopModelAccess(request.model, signal, cleanup, accounting),
      ...(request.resolveModel ? { resolveModel: async (provider: string, id: string) => nativeEngine ? request.resolveModel!(provider, id) : desktopModelAccess(await request.resolveModel!(provider, id), signal, cleanup, accounting) } : {}),
      ...(request.resolveFallbackModel ? { resolveFallbackModel: async (provider: string, id: string, connection?: string) => nativeEngine ? request.resolveFallbackModel!(provider, id, connection) : desktopModelAccess(await request.resolveFallbackModel!(provider, id, connection), signal, cleanup, accounting) } : {}),
      // Both are fire-and-forget on the PC, so a Desktop that understands notifications sends
      // them one-way: no reply operation crosses the relay for them. A checkpoint that fails to
      // save still fails this run through accept(); a tool-completion audit stays best effort.
      ...(capture ? { onCheckpoint: rpc.notify((blob: string, id: string) => capture(() => blob, id)) } : {}),
      ...(input.onToolCompleted ? { onToolCompleted: rpc.notify(async (completion: Parameters<NonNullable<AgentRunRequest["onToolCompleted"]>>[0]) => {
        await Promise.resolve(input.onToolCompleted?.(completion)).catch(() => undefined);
      }) } : {}),
      // A detached prediction outlives the turn; only its text crosses back.
      ...(input.onNextPrompt ? { onNextPrompt: rpc.notify(async (text: string | null) => {
        await Promise.resolve(input.onNextPrompt?.(text)).catch(() => undefined);
      }) } : {}),
      // Given steeringPending, the engine hands every tool call an AbortSignal, which the
      // bridge cannot carry: each tool failed. The server watches for steering instead.
      steeringPending: undefined,
      ...(request.executeTool ? { executeTool: yieldToSteering(request, signal) } : {}),
    });
    const callbacks = new Set<Promise<void>>();
    let completion: Extract<AgentRuntimeEvent, { type: "done" }> | undefined;
    let nativeUsage = false;
    let dispatched = false;
    let receivedFailure = false;
    try {
      const wire = encodeRequest(await fitDesktopRequest(request));
      dispatched = true;
      context.onDesktopRunDispatched?.();
      const response = await this.options.transport({
        method: "agentRun", botId: request.botId, runId: request.runId, sessionId, segmentId, request: wire,
        ...(request.agentEngine === "codex" && request.nativeConfig?.thinkingLevel === "persistent" ? { persistentCodex: 1 as const } : {}),
        ...(targetDesktopDeviceKey ? { targetDesktopDeviceKey } : {}),
        ...(context.projectSessionId ? { projectSessionId: context.projectSessionId } : {}),
        ...(reopen ? { resumable: 1 as const } : {}),
      }, owned);
      // No fallback after dispatch: a lost response can conceal real local effects. A resumable
      // run reattaches to the same PC run instead; it never starts it again.
      for await (const raw of resumableAgentFrames(response, signal, { reopen, graceMs: this.options.resumeGraceMs, link, runId: request.runId })) {
        for (const usage of trustedUsage.splice(0)) yield usage;
        const frame = raw as DesktopAgentFrame;
        if (frame.kind === "rpc") {
          const task = rpc.accept(frame.message).catch(error => { callbackError = error; controller.abort(); }).finally(() => callbacks.delete(task));
          callbacks.add(task);
        } else if (frame.kind === "failure") {
          const failure = rpc.decode(frame.value);
          receivedFailure = true;
          throw failure;
        }
        else if (frame.kind === "event") {
          const event = rpc.decode(frame.value) as AgentRuntimeEvent;
          if (!event || typeof event.type !== "string" || completion) throw Error("Invalid Desktop agent event");
          if (event.type === "usage") {
            if (request.agentEngine && request.agentEngine !== "pi" && !nativeUsage) {
              nativeUsage = true;
              const usage = { type: "usage" as const, provider: request.model.provider, model: request.model.id, inputTokens: null, outputTokens: null, costUsd: null, usageSource: "native-cli" };
              await request.onUsage?.(usage); yield { ...usage, ...(request.onUsage ? { accounted: true } : {}) };
            }
            continue; // Untrusted host token/cost numbers are never billed.
          }
          if (event.type === "done") completion = event;
          else yield event;
        } else throw Error("Invalid Desktop agent stream");
      }
      await Promise.all(callbacks);
      if (callbackError) throw callbackError;
      signal.throwIfAborted();
      for (const usage of trustedUsage.splice(0)) yield usage;
      if (!completion) throw Error("Desktop agent did not finish; check existing results before retrying");
      yield completion;
    } catch (error) {
      const failure = callbackError ?? error;
      if (failure instanceof ComputerUpdatingError) {
        context.onComputerUpdate?.(failure.dispatched);
      } else if (dispatched && (!receivedFailure || callbackError) && !context.signal.aborted &&
        // The relay says no PC took the start: nothing ran there, so it is not uncertain.
        !(failure instanceof DesktopUnreachableError) &&
        !(failure instanceof Error && isUncertainDesktopRun(failure.message))) {
        // An unconfirmed transport or protocol failure can hide local side effects.
        throw Error(DESKTOP_RUN_INTERRUPTED_ERROR, { cause: failure });
      }
      throw failure;
    }
    finally {
      controller.abort(); for (const cancel of cleanup) cancel(); cleanup.clear(); rpc.close(); await Promise.allSettled(callbacks); this.active.delete(request.runId);
      // A resumable run outlives its stream on the relay: end it there, as a dropped stream did before.
      if (resume && link.resumable && !link.finished && link.operationId) {
        void resume(resumeInput(0, true), { ...context, signal: AbortSignal.timeout(5_000) })
          .then(response => response.body?.cancel()).catch(() => undefined);
      }
    }
  }
}
