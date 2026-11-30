import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { finishCheckGap, finishCheckInput } from "./finish-check.js";
import { NativeAgentProcess, type NativeCommand, type WireMessage } from "./native-agent-process.js";
import { prepareOpenCodeProfile } from "./opencode-profile.js";

type Review = ReturnType<typeof finishCheckInput>;
type Engine = "codex" | "claude" | "opencode";
type Event = WireMessage & {
  type?: string; subtype?: string; is_error?: boolean; result?: unknown;
  item?: { type: string; text?: string };
};

export const NATIVE_REVIEW_TIMEOUT_MS = 30_000;

/** The reviewer has its own process and directory and never receives the conversation's MCP bridge. */
export async function reviewNativeCompletion(options: {
  engine: Engine; command: NativeCommand; cwd: string; review: Review;
  codexModel?: string; claudeArgs: string[]; signal: AbortSignal;
}): Promise<string | undefined> {
  const { engine, command, cwd, review, codexModel, claudeArgs, signal } = options;
  signal.throwIfAborted();
  const directory = await mkdtemp(join(cwd, "completion-review-"));
  let child: NativeAgentProcess | undefined;
  const stop = () => { void child?.stop(); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const answer = await new Promise<string>((done, reject) => {
      if (signal.aborted) return reject(signal.reason);
      let result = "";
      if (engine === "codex") {
        child = new NativeAgentProcess(command, [
          "exec", "--json", "--ephemeral", "--skip-git-repo-check",
          "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only",
          "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
          ...["shell_tool", "unified_exec", "plugins", "apps", "multi_agent", "multi_agent_v2",
            "request_permissions_tool"].flatMap(feature => ["--disable", feature]),
          ...(codexModel ? ["--model", codexModel] : []), "-",
        ], directory, (wire: Event) => {
          if (wire.type === "item.completed" && wire.item?.type === "agent_message") result = wire.item.text ?? "";
          if (wire.type === "turn.completed") done(result);
          if (wire.type === "turn.failed") done("");
        }, reject);
        child.child.stdin.end(`${review.systemPrompt}\n\n${review.prompt}`);
      } else if (engine === "claude") {
        child = new NativeAgentProcess(command, [
          "--restricted", ...claudeArgs, "-p", "--input-format", "stream-json",
          "--output-format", "stream-json", "--verbose", "--no-session-persistence",
          "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
          "--permission-mode", "dontAsk", "--system-prompt", review.systemPrompt,
        ], directory, (wire: Event) => {
          if (wire.type === "result") done(!wire.is_error && wire.subtype === "success" &&
            typeof wire.result === "string" ? wire.result : "");
        }, reject);
        child.send({ type: "user", message: { role: "user", content: [{ type: "text", text: review.prompt }] } });
      } else {
        void (async () => {
          const profile = await prepareOpenCodeProfile(directory);
          signal.throwIfAborted();
          child = new NativeAgentProcess(command, [], directory, (wire) => {
            if (wire.id !== undefined && wire.method) {
              child?.send(wire.method === "session/request_permission"
                ? { jsonrpc: "2.0", id: wire.id, result: { outcome: { outcome: "cancelled" } } }
                : { jsonrpc: "2.0", id: wire.id, error: { code: -32601, message: "Review has no host access" } });
            }
            if (wire.method !== "session/update") return;
            const update = wire.params?.update as { sessionUpdate?: string; content?: { type: string; text?: string } } | undefined;
            if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && result.length < 4096)
              result += update.content.text?.slice(0, 4096 - result.length) ?? "";
          }, reject, {
            HOME: directory, USERPROFILE: directory, APPDATA: directory, LOCALAPPDATA: directory,
            XDG_CONFIG_HOME: join(directory, "config"), XDG_DATA_HOME: join(directory, "data"),
            XDG_CACHE_HOME: join(directory, "cache"), XDG_STATE_HOME: join(directory, "state"),
            OPENCODE_PURE: "true", OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_AUTOUPDATE: "true",
            OPENCODE_DISABLE_LSP_DOWNLOAD: "true", OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
            OPENCODE_DISABLE_CLAUDE_CODE: "true",
            OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...profile, permission: { "*": "deny" } }),
          });
          await child.request("initialize", { protocolVersion: 1, clientCapabilities: {},
            clientInfo: { name: "completion-review", version: "1" } });
          const { sessionId } = await child.request<{ sessionId: string }>("session/new", { cwd: directory, mcpServers: [] });
          const outcome = await child.request<{ stopReason: string }>("session/prompt", {
            sessionId, prompt: [{ type: "text", text: `${review.systemPrompt}\n\n${review.prompt}` }],
          });
          done(outcome.stopReason === "end_turn" ? result : "");
        })().catch(reject);
      }
    });
    if (!signal.aborted) return finishCheckGap(answer);
  } finally {
    signal.removeEventListener("abort", stop);
    await child?.stop();
    if (dirname(resolve(directory)) === resolve(cwd))
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
