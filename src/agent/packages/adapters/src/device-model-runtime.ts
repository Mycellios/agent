import type { AdapterContext, AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import {
  ANTSEED_PROVIDER_ID, DEVICE_MODEL_MAX_TOKENS, isDeviceModelProvider, OPENAI_COMPATIBLE_PROVIDER_ID, VIDEO_STUDIO_APP_ID,
} from "@mycellios/contracts";

import { focusMagnitudeTurn } from "./magnitude-turn.js";
import { FOLLOW_UP_INSTRUCTIONS, FOLLOW_UP_PROMPT_TIMEOUT_MS, followUpPrompt } from "./follow-up-prompt.js";

/** Desktop's loopback server for one local model (apps/desktop/src/local-models.ts). */
export type DeviceModelEndpoint = {
  baseUrl: string;
  apiKey: string;
  contextWindow: number;
  /** Runtime-only name for an installed model, resolved by Desktop after launch. */
  servedModelId?: string;
};
export type DeviceModelResolver = (modelId: string) => Promise<DeviceModelEndpoint>;

/**
 * Runs Pi turns whose model is served on this PC (specs/local-models/spec.md). The
 * server sends only the model id; this resolves it to Desktop's own loopback server
 * and runs the turn in light mode, so nothing leaves the PC and nothing is billed.
 * Every other turn goes to the ordinary runtime unchanged.
 */
export class DeviceModelRuntime implements AgentRuntime {
  constructor(
    private readonly runtime: AgentRuntime,
    /** Pi sized for small local models: fewer tool schemas sent eagerly. */
    private readonly lightRuntime: AgentRuntime,
    private readonly resolve: DeviceModelResolver | undefined,
    private readonly resolveAntseed?: (
      owner: NonNullable<AdapterContext["pairedAntseedOwner"]>,
      reference: string,
    ) => Promise<DeviceModelEndpoint>,
  ) {}
  describe() { return this.runtime.describe(); }
  async abort(runId: string) {
    await Promise.all([this.runtime.abort(runId), this.lightRuntime.abort(runId)]);
  }
  async *run(request: AgentRunRequest, context?: Partial<AdapterContext>): AsyncIterable<AgentRuntimeEvent> {
    const paired = request.model.pairedAntseed;
    if (paired) {
      if (!this.resolveAntseed || !context?.pairedAntseedOwner)
        throw new Error("The paired AntSeed connection is unavailable on this Desktop.");
      const endpoint = await this.resolveAntseed(context.pairedAntseedOwner, paired.reference);
      yield* this.runtime.run({
        ...request,
        model: {
          provider: ANTSEED_PROVIDER_ID,
          id: request.model.id,
          apiKey: endpoint.apiKey,
          baseUrl: endpoint.baseUrl,
          allowPrivateEndpoint: true,
          contextWindow: request.model.contextWindow ?? endpoint.contextWindow,
          maxTokens: request.model.maxTokens,
          reasoning: request.model.reasoning,
          acceptsImages: request.model.acceptsImages,
        },
        fallbackModels: undefined,
        resolveFallbackModel: undefined,
      }, context);
      return;
    }
    if (!isDeviceModelProvider(request.model.provider)) {
      yield* this.runtime.run(request, context);
      return;
    }
    if (!this.resolve) throw new Error("This version of Mycellios Desktop cannot run models on this PC. Update it to continue.");
    const endpoint = await this.resolve(request.model.id);
    const localRequest: AgentRunRequest = {
      ...request,
      // A full reference drawing can consume a small model's entire response
      // budget. Keep the server's tool list and schemas, with compact directions.
      tools: request.tools.map(tool => {
        if (tool.name === "offer_app") return {
          ...tool,
          description: "To make an animated video, call offer_app immediately with appId " + VIDEO_STUDIO_APP_ID +
            " and suggestions for the topic and style. Wait for the card. If already approved call render_animation.",
        };
        if (tool.name === "render_animation") return {
          ...tool,
          description: "Make the approved local video once. Write a concise story in Spanish with a short title and one " +
            "sentence per scene, within the approved maximum. Choose style only for Automatic. Use the built-in moving " +
            "3D motifs by omitting art for abstract topics. For concrete subjects use distinct, compact SVG silhouettes " +
            'with root <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">, double quotes, shapes and groups ' +
            "only. Skip art instead of truncating the story. The finished MP4 is attached automatically.",
        };
        return tool;
      }),
      model: {
        provider: OPENAI_COMPATIBLE_PROVIDER_ID,
        id: endpoint.servedModelId ?? request.model.id,
        baseUrl: endpoint.baseUrl,
        apiKey: endpoint.apiKey,
        // The endpoint is this PC's own loopback server, started by Desktop.
        allowPrivateEndpoint: true,
        contextWindow: endpoint.contextWindow,
        maxTokens: Math.min(request.model.maxTokens ?? DEVICE_MODEL_MAX_TOKENS, DEVICE_MODEL_MAX_TOKENS),
        thinkingLevel: null,
      },
      // A fallback would leave the PC; a local model has none.
      fallbackModels: undefined,
      resolveFallbackModel: undefined,
    };
    const focus = endpoint.servedModelId ? focusMagnitudeTurn(localRequest) : undefined;
    const events = this.lightRuntime.run(focus?.request ?? localRequest, context);
    async function* replies() {
      for await (const event of events) {
        const reply = focus?.filter ? focus.filter(event) : event;
        if (reply) yield reply;
      }
    }
    if (!request.suggestNextPrompt || !request.nextPromptContext?.length || request.waitingForTasks) {
      yield* replies();
      return;
    }

    let reply = "";
    let completion: Extract<AgentRuntimeEvent, { type: "done" }> | undefined;
    for await (const event of replies()) {
      if (event.type === "text") reply = (event.replace ? "" : reply) + event.text;
      if (event.type === "turn") reply = "";
      if (event.type === "done") completion = event;
      else yield event;
    }
    if (!completion) return;
    const prompt = followUpPrompt(request.nextPromptContext, reply || completion.text || "");
    if (!prompt || context?.signal?.aborted || await request.steeringPending?.().catch(() => true)) {
      yield completion;
      return;
    }

    const timeout = AbortSignal.timeout(FOLLOW_UP_PROMPT_TIMEOUT_MS);
    const signal = context?.signal ? AbortSignal.any([timeout, context.signal]) : timeout;
    let answer = "";
    let nextPrompt: string | null = null;
    try {
      for await (const event of this.lightRuntime.run({
        botId: request.botId, threadId: request.threadId, runId: request.runId,
        instructions: FOLLOW_UP_INSTRUCTIONS, prompt, history: [], tools: [],
        model: { ...localRequest.model, maxTokens: Math.min(localRequest.model.maxTokens ?? 192, 192) },
        allowSilentEmpty: true, ephemeral: true,
      }, { ...context, signal })) {
        if (event.type === "tool" || event.type === "ask" || event.type === "takeover") break;
        if (event.type === "text") answer = ((event.replace ? "" : answer) + event.text).slice(0, 241);
        if (event.type === "done" && !signal.aborted) {
          nextPrompt = (event.text ?? answer).slice(0, 241).trim() || null;
          break;
        }
      }
    } catch {
      // Losing the local endpoint or timing out should leave the original reply intact.
    }
    yield { ...completion, nextPrompt };
  }
}
