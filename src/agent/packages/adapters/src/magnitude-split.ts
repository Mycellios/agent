import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";

// Deliberately outside the device catalog. The tail sees model activations.
export const MAGNITUDE_SPLIT_ID = "mycellios-magnitude-split-lfm2.5-1.2b";

export function isMagnitudeSplit(provider?: string | null, id?: string | null) {
  return provider === OPENAI_COMPATIBLE_PROVIDER_ID && id === MAGNITUDE_SPLIT_ID;
}

export function splitChatRequest(request: AgentRunRequest): AgentRunRequest {
  const { model } = request;
  if (!model.allowPrivateEndpoint || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/?$/.test(model.baseUrl ?? "") ||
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
