import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { finishCheckGap, type finishCheckInput } from "./finish-check.js";
import { NativeAgentProcess, type NativeCommand, type WireMessage } from "./native-agent-process.js";
import { prepareOpenCodeProfile } from "./opencode-profile.js";
import { runOpenCodeAuxiliary } from "./opencode-auxiliary.js";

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
  codexModel?: string; claudeArgs: string[]; signal: AbortSignal; raw?: boolean;
}): Promise<string | undefined> {
  const { engine, command, cwd, review, codexModel, claudeArgs, signal } = options;
  signal.throwIfAborted();
  const directory = await mkdtemp(join(cwd, "completion-review-"));
  let child: NativeAgentProcess | undefined;
  const stop = () => { void child?.stop(); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (engine === "opencode") {
      const profile = await prepareOpenCodeProfile(directory);
      const answer = await runOpenCodeAuxiliary({
        command, directory, profile, prompt: `${review.systemPrompt}\n\n${review.prompt}`, signal, maxChars: 4096,
      });
      return signal.aborted ? undefined : options.raw ? answer : finishCheckGap(answer, review.mode);
    }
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
      }
    });
    if (!signal.aborted) return options.raw ? answer : finishCheckGap(answer, review.mode);
  } finally {
    signal.removeEventListener("abort", stop);
    await child?.stop();
    if (dirname(resolve(directory)) === resolve(cwd))
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
