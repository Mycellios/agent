import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { isMagnitudeLoopback, isMagnitudeSplitId, MAGNITUDE_SPLIT_ID, OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
export { MAGNITUDE_SPLIT_ID };

export function isMagnitudeSplit(provider?: string | null, id?: string | null) {
  return provider === OPENAI_COMPATIBLE_PROVIDER_ID && isMagnitudeSplitId(id);
}

export function splitChatRequest(request: AgentRunRequest): AgentRunRequest {
  const { model } = request;
  if (!isMagnitudeSplit(model.provider, model.id) || !model.allowPrivateEndpoint || !isMagnitudeLoopback(model.baseUrl) ||
      !/^[a-zA-Z0-9_-]{32,128}$/.test(model.apiKey ?? "") || model.desktopTransport || model.oauth ||
      model.headers && Object.keys(model.headers).length) {
    throw new Error("Distributed Magnitude needs the authenticated Engine loopback connection on a private worker.");
  }
  if (request.turnCheckpoint || request.approvedBackup || request.currentTurnImages?.length ||
      request.history.some(message => message.images?.length) || request.privateContent || request.routineId) {
    throw new Error("Distributed Magnitude only supports direct text chat.");
  }
  return {
    ...request,
    tools: [], executeTool: undefined, finishCheck: undefined,
    fallbackModels: [], resolveFallbackModel: undefined, resolveModel: undefined,
    model: {
      ...model, acceptsImages: false, reasoning: false, thinkingLevel: null,
      contextWindow: Math.min(model.contextWindow ?? 2048, 2048),
      maxTokens: Math.min(model.maxTokens ?? 256, 256),
    },
  };
}
