import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import readline from "node:readline";

const engine = process.argv[2];
if (engine === "claude" && process.argv.includes("auth") && process.argv.includes("status")) {
  const loggedIn = !process.argv.includes("--fixture-claude-signed-out");
  writeFileSync(1, JSON.stringify({ loggedIn }));
  process.exit(loggedIn ? 0 : 1);
}
// Answers with the tool result it received, so tests can see what reached the engine.
const loadAcpSession = process.argv.includes("--fixture-load-acp");
const echoToolResult = process.argv.includes("--fixture-echo-tool-result");
const toolArguments = process.argv.includes("--fixture-questionnaire") ? {
  question: "Your trip", questions: [
    { question: "Where?", options: [{ label: "Paris", description: "Museums" }, "London"], multiSelect: true },
    { question: "When?" },
  ],
} : process.argv.includes("--fixture-takeover") ? { reason: "Sign in on the screen." } : { path: "notes.txt" };
// Records each started process, so tests can tell which runs shared a CLI process.
const pidLog = process.argv.indexOf("--fixture-pid-log");
if (pidLog >= 0) appendFileSync(process.argv[pidLog + 1], `${process.pid}\n`);
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const reply = (message, result) => send({ jsonrpc: "2.0", id: message.id, result });
const finishCheck = process.argv.includes("--fixture-finish-check");
const persistent = process.argv.includes("--fixture-persistent");
const premature = process.argv.includes("--fixture-premature");
const prematureCard = process.argv.includes("--fixture-premature-card");
if (finishCheck && engine === "codex" && process.argv.includes("exec")) {
  let input = "";
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    if (!process.argv.includes("--ephemeral") || !process.argv.includes("shell_tool") ||
        !process.argv.includes("mcp_servers={}") || !input.includes("completion reviewer")) {
      process.exitCode = 1;
      return;
    }
    const response = input.includes("SECOND_SOURCE_FOUND")
      ? { verdict: "done" } : { verdict: "continue", gap: "Check the backup source.",
        ...(premature || prematureCard ? { canProceedWithoutUser: true } : {}) };
    send({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(response) } });
    send({ type: "turn.completed" });
  });
} else {

setInterval(() => {}, 1000);
const lines = readline.createInterface({ input: process.stdin });
let bridge;
let claudeBridgeName;
let codexTurnNumber = 0;
let codexTurnId;
let claudeSuggest = false;
let claudeBridgeLost = false;
const recoveryIndex = process.argv.indexOf("--fixture-claude-mcp-recovery");
const recoveryMode = recoveryIndex < 0 ? undefined : process.argv[recoveryIndex + 1];
const recoveryLog = recoveryIndex < 0 ? undefined : process.argv[recoveryIndex + 2];
const codexFileTool = "rakazo_0";
let codexQuestionTool;
if (engine === "claude") {
  const config = JSON.parse(process.argv[process.argv.indexOf("--mcp-config") + 1]);
  // The model catalog probe starts without MCP servers.
  [claudeBridgeName, bridge] = Object.entries(config.mcpServers)[0] ?? [];
}
lines.on("line", (line) => {
  const message = JSON.parse(line);
  const logIndex = process.argv.indexOf("--protocol-log");
  if (logIndex >= 0 && typeof message.method === "string") appendFileSync(process.argv[logIndex + 1], `${message.method}\n`);
  void (async () => {
    if (engine === "codex") {
      if (
        ["thread/start", "thread/resume", "turn/start"].includes(message.method) &&
        (message.params.approvalPolicy !== "untrusted" ||
          message.params.permissions !== "rakazo-runtime" ||
          message.params.sandbox ||
          message.params.sandboxPolicy)
      ) {
        send({
          id: message.id,
          error: { code: -32600, message: "Invalid strict native permission profile" },
        });
        return;
      }
      if (message.method === "initialize") reply(message, { userAgent: "fixture" });
      else if (message.method === "account/read") reply(message, { account: process.argv.includes("--fixture-signed-out") ? null : { type: "chatgpt" } });
      else if (message.method === "account/login/start") {
        if (message.params?.type === "chatgptDeviceCode")
          reply(message, { type: "chatgptDeviceCode", loginId: "fixture-login", verificationUrl: "https://auth.example.test/device", userCode: "ABCD-1234" });
        else reply(message, { type: "chatgpt", loginId: "fixture-login",
          authUrl: process.argv.includes("--fixture-http-login") ? "http://auth.example.test/start" : "https://auth.example.test/start?state=synthetic" });
        if (process.argv.includes("--fixture-login-completes"))
          setTimeout(() => send({ method: "account/login/completed", params: { loginId: "fixture-login", success: true, error: null } }), 20);
      }
      else if (message.method === "account/login/cancel") reply(message, { status: "canceled" });
      else if (message.method === "account/logout") reply(message, {});
      else if (message.method === "account/rateLimits/read") reply(message, { rateLimits: { primary: { usedPercent: 8, windowDurationMins: 10080, resetsAt: 1900000000 }, secondary: null, planType: "plus" }, accountId: "private-account" });
      else if (message.method === "model/list") reply(message, { data: [{ id: "fixture-model", model: "fixture-model", isDefault: true, serviceTiers: [{ id: "priority" }], supportedReasoningEfforts: [{ reasoningEffort: persistent ? "persistent" : "medium" }] }] });
      else if (message.method === "thread/sample") {
        if (message.params.threadId !== "fixture-thread" || message.params.expectedTurnId !== codexTurnId || message.params.effort !== "low") {
          throw new Error("Expected a low-effort sample of the completed turn in this session");
        }
        if (process.argv.includes("--fixture-sample-unsupported"))
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
        else if (process.argv.includes("--fixture-sample-slow"))
          setTimeout(() => reply(message, { text: "Check the mobile flow next." }), 3_500);
        else reply(message, { text: "Check the mobile flow next." });
      } else if (message.method === "thread/start" || message.method === "thread/resume") {
        if (prematureCard) {
          codexQuestionTool = message.params.dynamicTools?.find(tool => tool.description?.startsWith("ask_user:"))?.name;
          if (!codexQuestionTool) throw new Error("The question fixture requires ask_user");
        }
        reply(message, { thread: { id: "fixture-thread" } });
      } else if (message.method === "turn/start") {
        const input = message.params.input?.[0]?.text;
        if (logIndex >= 0 && input?.includes("fixture history marker")) appendFileSync(process.argv[logIndex + 1], "history handoff\n");
        if (process.argv.includes("--fixture-fast") && (message.params.model !== "fixture-model" || message.params.effort !== "medium" || message.params.serviceTier !== "priority")) throw new Error("Fast settings were not forwarded");
        if (persistent && (message.params.model !== "fixture-model" || message.params.effort !== "persistent" ||
            message.params.serviceTier !== "default")) throw new Error("Missing persistent effort on a Codex turn");
        const previousTurn = codexTurnId;
        codexTurnId = "fixture-turn-" + ++codexTurnNumber;
        reply(message, { turn: { id: codexTurnId } });
        if (previousTurn && process.argv.includes("--fixture-late-turn")) {
          send({ method: "turn/started", params: { threadId: "fixture-thread", turn: { id: previousTurn } } });
          send({
            id: 902,
            method: "item/tool/call",
            params: { threadId: "fixture-thread", turnId: previousTurn, callId: "late", tool: codexFileTool, arguments: toolArguments },
          });
          send({
            method: "item/agentMessage/delta",
            params: { threadId: "fixture-thread", turnId: previousTurn, delta: "stale output" },
          });
        }
        if (process.argv.includes("--fixture-hang")) return;
        if (process.argv.includes("--fixture-model-unavailable") || process.argv.includes("--fixture-quota")) {
          send({
            method: "turn/started",
            params: { threadId: "fixture-thread", turn: { id: codexTurnId } },
          });
          send({
            method: "turn/completed",
            params: {
              threadId: "fixture-thread",
              turn: {
                id: codexTurnId,
                status: "failed",
                error: { message: JSON.stringify({ error: { code: process.argv.includes("--fixture-quota") ? "insufficient_quota" : "model_not_found", detail: "synthetic-private-token" } }) },
              },
            },
          });
          return;
        }
        send({
          method: "turn/started",
          params: { threadId: "fixture-thread", turn: { id: codexTurnId } },
        });
        if (premature && codexTurnNumber === 1) {
          send({ method: "item/agentMessage/delta", params: { threadId: "fixture-thread", turnId: codexTurnId, delta: "Should I read the report?" } });
          send({ method: "turn/completed", params: { threadId: "fixture-thread", turn: { id: codexTurnId, status: "completed" } } });
          return;
        }
        if (process.argv.includes("--fixture-reasoning")) {
          send({
            method: "item/reasoning/summaryTextDelta",
            params: { threadId: "fixture-thread", turnId: codexTurnId, delta: "synthetic private summary" },
          });
          send({
            method: "item/reasoning/textDelta",
            params: { threadId: "fixture-thread", turnId: codexTurnId, delta: "synthetic private reasoning" },
          });
        }
        if (process.argv.includes("--fixture-stale-reasoning")) {
          send({
            method: "item/reasoning/summaryTextDelta",
            params: { threadId: "foreign-thread", turnId: codexTurnId, delta: "foreign thread" },
          });
          send({
            method: "item/reasoning/textDelta",
            params: { threadId: "fixture-thread", turnId: "stale-turn", delta: "stale turn" },
          });
        }
        send({
          id: 901,
          method: "item/tool/call",
          params: {
            threadId: "foreign-thread",
            turnId: codexTurnId,
            callId: "stale",
            tool: codexFileTool,
            arguments: {},
          },
        });
        send({
          id: 900,
          method: "item/tool/call",
          params: {
            threadId: "fixture-thread",
            turnId: codexTurnId,
            callId: finishCheck ? codexTurnId : "call-1",
            tool: prematureCard && codexTurnNumber === 1 ? codexQuestionTool : codexFileTool,
            arguments: prematureCard && codexTurnNumber === 1 ? { question: "Should I start?" }
              : finishCheck && codexTurnNumber > 1 ? { path: "backup.txt" } : toolArguments,
          },
        });
      } else if (message.id === 900 || (prematureCard && message.id === 903)) {
        if (!message.result?.success) throw new Error("Tool bridge rejected fixture call");
        if (prematureCard && message.id === 900) {
          if (!JSON.stringify(message.result.contentItems).includes("Check the backup source."))
            throw new Error("The card was answered instead of deferred");
          // 902 belongs to a deliberately stale call from the previous turn.
          send({ id: 903, method: "item/tool/call", params: {
            threadId: "fixture-thread", turnId: codexTurnId, callId: "read-after-review",
            tool: codexFileTool, arguments: { path: "backup.txt" },
          } });
          return;
        }
        send({
          method: "item/agentMessage/delta",
          params: {
            threadId: "fixture-thread",
            turnId: codexTurnId,
            delta: finishCheck ? (codexTurnNumber > 1 || prematureCard ? "SECOND_SOURCE_FOUND" : "The first source had no result.")
              : echoToolResult ? JSON.stringify(message.result.contentItems) : "Fixture complete",
          },
        });
        send({
          method: "turn/completed",
          params: { threadId: "fixture-thread", turn: { id: codexTurnId, status: "completed" } },
        });
      }
    } else if (engine === "claude" && message.type === "control_request" && message.request?.subtype === "initialize") {
      claudeSuggest = message.request.promptSuggestions === true;
      send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {
        account: { email: "synthetic-private-account" },
        models: [
          { value: "default", displayName: "Default (recommended)", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
          { value: "fixture-claude", displayName: "Fixture Claude", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
          { value: "fixture-plain", displayName: "Fixture Plain" },
        ],
      } } });
    } else if (engine === "claude" && message.type === "control_request") {
      const request = message.request;
      if (recoveryLog) appendFileSync(recoveryLog, request.subtype + "\n");
      const respond = (response, requestId = message.request_id) => send({
        type: "control_response", response: { request_id: requestId, ...response },
      });
      if (request.subtype === "mcp_status") {
        respond({ subtype: "success", response: { mcpServers: [{
          name: claudeBridgeName,
          status: claudeBridgeLost ? "failed" : "connected",
          config: { type: "http", url: recoveryMode === "foreign" ? "http://127.0.0.1:1/mcp" : bridge.url },
        }] } });
      } else if (request.subtype === "mcp_reconnect") {
        if (recoveryMode === "timeout") return;
        if (recoveryMode === "recover" && request.serverName === claudeBridgeName) {
          respond({ subtype: "error" }, "mycellios-mcp-stale");
          claudeBridgeLost = false;
          respond({ subtype: "success", response: {} });
        } else {
          respond({ subtype: "error", error: "Fixture server is unavailable" });
        }
      }
    } else if (engine === "claude" && message.type === "user") {
      if (recoveryLog) appendFileSync(recoveryLog, "user\n");
      if (process.argv.includes("--fixture-claude-auth-envelope")) {
        send({ type: "assistant", error: "authentication_failed" });
        send({ type: "result", subtype: "error_during_execution", is_error: true });
        return;
      }
      if (process.argv.includes("--fixture-claude-quota-envelope")) {
        send({ type: "assistant", error: "rate_limit", message: {
          content: [{ type: "text", text: "You've hit your limit · resets 5pm (fixture private detail)" }],
        } });
        send({ type: "result", subtype: "error_during_execution", is_error: true });
        return;
      }
      const limitEvent = process.argv.indexOf("--fixture-claude-limit-event");
      if (limitEvent >= 0) {
        send({ type: "rate_limit_event", rate_limit_info: { status: process.argv[limitEvent + 1] } });
        send({ type: "result", subtype: "error_during_execution", is_error: true });
        return;
      }
      const launchLog = process.argv.indexOf("--claude-launch-log");
      if (launchLog >= 0) appendFileSync(process.argv[launchLog + 1], `${JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(3) })}\n`);
      send({ type: "system", subtype: "init", session_id: "fixture-session" });
      if (process.argv.includes("--fixture-mcp-sdk")) {
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        const { StreamableHTTPClientTransport } = await import(
          "@modelcontextprotocol/sdk/client/streamableHttp.js"
        );
        const client = new Client({ name: "native-fixture", version: "1" });
        await client.connect(
          new StreamableHTTPClientTransport(new URL(bridge.url), {
            requestInit: { headers: bridge.headers },
          }),
        );
        const listed = await client.listTools();
        if (listed.tools.length !== 2 || listed.tools[0].name !== "tool_0")
          throw new Error("Unexpected MCP tool catalog");
        await client.callTool({ name: "tool_0", arguments: toolArguments });
        await client.close();
      } else if (!claudeBridgeLost) {
        const response = await fetch(bridge.url, {
          method: "POST",
          headers: {
            Authorization: bridge.headers.Authorization,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "tool_0", arguments: toolArguments },
          }),
        });
        if (!response.ok) throw new Error("MCP bridge failed");
        if (echoToolResult)
          send({
            type: "stream_event",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: JSON.stringify((await response.json()).result.content) },
            },
          });
        if (process.argv.includes("--fixture-retry-mcp")) {
          const retried = await fetch(bridge.url, {
            method: "POST",
            headers: {
              Authorization: bridge.headers.Authorization,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "tool_0", arguments: toolArguments },
            }),
          });
          if (!retried.ok) throw new Error("MCP retry failed");
        }
      }
      send({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Fixture complete" },
        },
      });
      if (recoveryMode) claudeBridgeLost = true;
      send({ type: "result", subtype: "success", is_error: false });
      if (claudeSuggest) send({ type: "prompt_suggestion", session_id: "fixture-session", suggestion: "Check the mobile flow next." });
    } else if (engine === "acp") {
      // A sign-in that `authenticate` completes: the file stands for the CLI's own credential store.
      const authFile = process.argv.indexOf("--fixture-acp-auth-file");
      const signedIn = authFile < 0 || existsSync(process.argv[authFile + 1]);
      const setModelLog = process.argv.indexOf("--fixture-set-model-log");
      if (message.method === "initialize")
        reply(message, {
          protocolVersion: 1,
          agentCapabilities: {
            mcpCapabilities: { http: !process.argv.includes("--fixture-acp-no-http-mcp") },
            ...(loadAcpSession ? { loadSession: true } : {}),
          },
          authMethods: [
            ...(process.argv.includes("--fixture-acp-terminal-auth")
              ? [{ id: "fixture-terminal", name: "Fixture terminal", type: "terminal", args: ["login", "--fixture"] }]
              : [{ id: "fixture-login", name: "Fixture login" }]),
            { id: "fixture-key", name: "Fixture key", type: "env_var", vars: [{ name: "FIXTURE_KEY" }] },
          ],
        });
      else if (message.method === "authenticate") {
        if (process.argv.includes("--fixture-acp-auth-fails"))
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Unsupported sign-in" } });
        else {
          if (authFile >= 0) writeFileSync(process.argv[authFile + 1], message.params.methodId);
          reply(message, {});
        }
      } else if (message.method === "session/new" && (process.argv.includes("--fixture-acp-auth-required") || !signedIn))
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Authentication required" } });
      else if (message.method === "session/set_model") {
        if (setModelLog >= 0) appendFileSync(process.argv[setModelLog + 1], `${message.params.sessionId}:${message.params.modelId}\n`);
        reply(message, {});
      } else if (message.method === "session/new" || message.method === "session/load") {
        const workspaceLog = process.argv.indexOf("--workspace-log");
        if (workspaceLog >= 0) appendFileSync(process.argv[workspaceLog + 1], JSON.stringify({
          method: message.method,
          cwd: process.cwd(),
          sessionCwd: message.params.cwd,
          home: process.env.HOME,
        }) + "\n");
        bridge = message.params.mcpServers[0];
        reply(message, message.method === "session/load" ? {} : {
          sessionId: "fixture-acp",
          ...(process.argv.includes("--fixture-acp-models") ? { models: {
            availableModels: [
              { modelId: "fixture-fast", name: "Fixture Fast", description: "synthetic-private-description" },
              { modelId: "fixture-pro", name: "Fixture Pro" },
              { modelId: "fixture-fast", name: "Duplicate" },
              { name: "No id" },
            ],
            currentModelId: "fixture-fast",
          } } : {}),
        });
      } else if (message.method === "session/prompt") {
        if (process.argv.includes("--fixture-opencode-quota")) {
          // Older OpenCode releases log the refusal and never answer the prompt.
          process.stderr.write('level=ERROR message="stream error" small=false error.error="AI_APICallError: Free usage limit reached. synthetic private diagnostic"\n');
          return;
        }
        if (!bridge && process.argv.includes("--fixture-opencode-follow-up")) {
          const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
          const input = message.params.prompt[0].text;
          if (config.model !== "opencode/fixture" || JSON.stringify(config.permission) !== '{"*":"deny"}' ||
              !input.includes("Visible user request") || !input.includes("Fixture complete") || input.includes("Private runtime prompt"))
            throw new Error("Expected only the recorded model and visible chat in the tool-free suggestion");
          send({ method: "session/update", params: { update: {
            sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Show me the next step." },
          } } });
          reply(message, { stopReason: "end_turn" });
          return;
        }
        const authorization = bridge.headers.find(
          (header) => header.name === "Authorization",
        ).value;
        const mcp = (id, method, params) => fetch(bridge.url, {
          method: "POST",
          headers: { Authorization: authorization, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        });
        let name = "tool_0";
        const namedTool = process.argv.indexOf("--named-file-tool");
        if (namedTool >= 0) {
          const listed = await mcp(0, "tools/list").then(response => response.json());
          name = process.argv[namedTool + 1];
          if (!listed.result.tools.every(tool => tool.inputSchema.type === "object") ||
            !listed.result.tools.some(tool => tool.name === name) ||
            !message.params.prompt[0].text.includes(`${bridge.name}_${name}`))
            throw new Error("The file tool must be registered and named in the OpenCode prompt");
        }
        const called = await mcp(1, "tools/call", { name, arguments: toolArguments });
        if (echoToolResult)
          send({
            method: "session/update",
            params: {
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: JSON.stringify((await called.json()).result.content) },
              },
            },
          });
        send({
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Fixture complete" },
            },
          },
        });
        reply(message, { stopReason: "end_turn" });
      }
    }
  })().catch(() => process.exit(1));
});

}
