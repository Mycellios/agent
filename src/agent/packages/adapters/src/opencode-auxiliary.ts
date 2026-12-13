import { acpSessionModels } from "./native-acp-probe.js";
import { NativeAgentProcess, type NativeCommand } from "./native-agent-process.js";
import { openCodeEnvironment, type prepareOpenCodeProfile } from "./opencode-profile.js";

export async function runOpenCodeAuxiliary(options: {
  command: NativeCommand;
  directory: string;
  profile: Awaited<ReturnType<typeof prepareOpenCodeProfile>>;
  prompt: string;
  signal: AbortSignal;
  maxChars: number;
}): Promise<string> {
  const { command, directory, profile, prompt, signal, maxChars } = options;
  signal.throwIfAborted();
  let answer = "";
  let attemptedTool = false;
  const child = new NativeAgentProcess(command, [], directory, wire => {
    if (wire.id !== undefined && wire.method) {
      child.send(wire.method === "session/request_permission"
        ? { jsonrpc: "2.0", id: wire.id, result: { outcome: { outcome: "cancelled" } } }
        : { jsonrpc: "2.0", id: wire.id, error: { code: -32601, message: "Auxiliary prompts have no host access" } });
      attemptedTool = true;
    }
    if (wire.method !== "session/update") return;
    const update = wire.params?.update as { sessionUpdate?: string; content?: { type: string; text?: string } } | undefined;
    if (update?.sessionUpdate === "tool_call" || update?.sessionUpdate === "tool_call_update") attemptedTool = true;
    if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && answer.length < maxChars) {
      answer += update.content.text?.slice(0, maxChars - answer.length) ?? "";
    }
  }, () => undefined, openCodeEnvironment(directory, { ...profile, permission: { "*": "deny" } }));
  const stop = () => { void child.stop(); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    await child.request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "mycellios-auxiliary", version: "1" },
    });
    const started = await child.request<{ sessionId: string }>("session/new", { cwd: directory, mcpServers: [] });
    const { current } = acpSessionModels(started);
    if (profile.model && current && current !== profile.model) return "";
    const result = await child.request<{ stopReason: string }>("session/prompt", {
      sessionId: started.sessionId, prompt: [{ type: "text", text: prompt }],
    });
    return !attemptedTool && !signal.aborted && result.stopReason === "end_turn" ? answer : "";
  } finally {
    signal.removeEventListener("abort", stop);
    await child.stop();
  }
}
