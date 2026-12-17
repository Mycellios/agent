import type { AgentRunRequest, AgentToolCompletion } from "@mycellios/adapter-kit";
import { toolFailed } from "./work-continuation.js";

/**
 * A model turn that carries text from the owner's other private conversations (the evening check
 * of open loops, specs/proactive-micos phase 5) runs deny by default: ONE projection of the request
 * keeps only the fields listed here, so every side effect the general executor offers a turn and
 * that is not named below simply does not exist for it.
 *
 * Kept: who and where (bot, thread, run, routine), the engine, the prompt and instructions, the
 * allowed tools (only those in the caller's set: the tool list sent to the provider is exactly this
 * list), the model, usage accounting, tool execution, the content-free tool audit, the gate run
 * before every model call and silence.
 *
 * Gone, by construction: chat history (the check's data travels in its instructions), backups and
 * model switches (they save a resumable transcript), usage-limit waits and every checkpoint (resume,
 * restart, pause), helper models, steering (the person's message waits for its own turn), the work
 * plan and its continuation, finish checks, closing reports, next-prompt suggestions, images, Desktop
 * grants, scripts and the empty-reply fallback. A new request field stays out until it is listed.
 */
type PrivateTurnField =
  | "botId" | "threadId" | "runId" | "routineId" | "agentEngine" | "nativeConfig"
  | "prompt" | "instructions" | "history" | "tools" | "model" | "contextStrategy"
  | "onUsage" | "executeTool" | "onToolCompleted" | "beforeModelCall"
  | "allowSilentEmpty" | "privateContent";

/** Fixed, content-free text for every failure of a private turn: no provider or tool text. */
export const PRIVATE_TURN_ERROR = "The evening check could not finish. Nothing from your chats was kept.";
/** The fixed code logged instead of any failure message of a private turn. */
export const PRIVATE_TURN_FAILURE_CODE = "private_turn_failed";
/** A failed tool's audit row of a private turn says only that it failed. */
export const PRIVATE_TOOL_ERROR = "failed";

export function privateTurnRequest(request: AgentRunRequest, allowedTools: ReadonlySet<string>): AgentRunRequest {
  const tools = request.tools.filter((tool) => allowedTools.has(tool.name));
  const kept: Pick<AgentRunRequest, PrivateTurnField> = {
    botId: request.botId,
    threadId: request.threadId,
    runId: request.runId,
    routineId: request.routineId,
    agentEngine: request.agentEngine,
    nativeConfig: request.nativeConfig,
    prompt: request.prompt,
    instructions: request.instructions,
    history: [],
    tools,
    model: request.model,
    contextStrategy: request.contextStrategy,
    onUsage: request.onUsage,
    // The executor refuses any other tool name itself (with its own message), before anything runs.
    executeTool: request.executeTool,
    onToolCompleted: request.onToolCompleted
      ? (completion) => request.onToolCompleted!(privateToolCompletion(completion))
      : undefined,
    beforeModelCall: request.beforeModelCall,
    allowSilentEmpty: true,
    privateContent: true,
  };
  return kept;
}

/** Name, id, duration and outcome only: never a tool's result or its error text. */
export function privateToolCompletion(completion: AgentToolCompletion): AgentToolCompletion {
  const failed = completion.error !== undefined && completion.error !== null || toolFailed(completion.result);
  return {
    name: completion.name,
    executionId: completion.executionId,
    durationMs: completion.durationMs,
    ...(completion.paused ? { paused: true } : {}),
    ...(failed ? { error: PRIVATE_TOOL_ERROR } : {}),
  };
}
