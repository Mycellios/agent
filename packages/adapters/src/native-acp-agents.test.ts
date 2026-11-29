import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import {
  ACP_AGENT_ENGINES,
  AgentEngineSchema,
  NativeCodingEngineSchema,
} from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACP_AGENT_FLAVORS,
  acpAgentRunError,
  findAcpAgentCommand,
  isNativeSignInRefusal,
  npmBinScript,
} from "./native-acp-agents.js";
import {
  discoverNativeEngines,
  installedCodingEngines,
  isNativeCodingEngine,
  NativeAgentRuntime,
  nativeEngineModels,
  nativeSignInMethods,
  signedInEngines,
  signedOutEngines,
} from "./native-agent-runtime.js";
import { nativeEngineAccount, resetNativeAccountLogins } from "./native-account.js";
import { probeAcpAgent, resetAcpAgentStateCache } from "./native-acp-probe.js";
import { ScriptedAgentRuntime } from "./scripted-runtime.js";
import { readTurnModelSelection } from "./turn-model-selection.js";

it("recognizes a native sign-in refusal without treating quota and transport errors as sign-in", () => {
  const refusal = new Error("The native agent needs you to sign in again. Check its account connection.");
  expect(isNativeSignInRefusal(refusal)).toBe(true);
  expect(isNativeSignInRefusal(acpAgentRunError("gemini", refusal))).toBe(true);
  expect(isNativeSignInRefusal(new Error("The native agent account has reached its usage limit."))).toBe(false);
  expect(isNativeSignInRefusal(new Error("Desktop agent did not finish"))).toBe(false);
});

const roots: string[] = [];
const runtimes: NativeAgentRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.releaseIdleNativeProcesses()));
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
async function tempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
const fixture = fileURLToPath(new URL("./fixtures/native-agent.mjs", import.meta.url));

describe("ACP agent engines", () => {
  it("are engine ids every contract accepts, next to the older ones", () => {
    expect(ACP_AGENT_ENGINES).toEqual(["gemini", "cursor", "kimi"]);
    for (const engine of ["pi", "codex", "claude", "acp", "opencode", ...ACP_AGENT_ENGINES])
      expect(AgentEngineSchema.parse(engine)).toBe(engine);
    expect(NativeCodingEngineSchema.safeParse("acp").success).toBe(false);
    expect(
      readTurnModelSelection({
        agentEngine: "gemini",
        nativeConfig: null,
        provider: "native-gemini",
        modelId: "default",
        credentialId: null,
        thinkingLevel: null,
      })?.agentEngine,
    ).toBe("gemini");
    expect(isNativeCodingEngine("kimi")).toBe(true);
    expect(isNativeCodingEngine("acp")).toBe(false);
    expect(
      installedCodingEngines([
        { id: "pi", name: "Pi", available: true },
        { id: "acp", name: "ACP", available: true },
        { id: "gemini", name: "Gemini CLI", available: true },
        { id: "cursor", name: "Cursor", available: false },
      ] as never),
    ).toEqual(["gemini"]);
  });

  it("start each CLI's own ACP server", () => {
    expect(ACP_AGENT_FLAVORS.gemini).toMatchObject({ executables: ["gemini"], acpArgs: ["--acp"] });
    expect(ACP_AGENT_FLAVORS.cursor).toMatchObject({
      executables: ["cursor-agent"],
      acpArgs: ["acp"],
    });
    expect(ACP_AGENT_FLAVORS.kimi).toMatchObject({ executables: ["kimi"], acpArgs: ["acp"] });
  });

  it("finds a CLI on PATH with its ACP arguments", async () => {
    const dir = await tempDir("mycellios-acp-path-");
    const file = join(dir, process.platform === "win32" ? "cursor-agent.exe" : "cursor-agent");
    await writeFile(file, "");
    await chmod(file, 0o755);
    expect(findAcpAgentCommand("cursor", { PATH: dir })).toEqual({ command: file, args: ["acp"] });
    expect(findAcpAgentCommand("gemini", { PATH: dir })).toBeNull();
  });

  it("runs a Windows global npm install's bin script with Node, never the .cmd shim", async () => {
    const appData = await tempDir("mycellios-acp-npm-");
    const packageDir = join(appData, "npm", "node_modules", "@google", "gemini-cli");
    await mkdir(join(packageDir, "bundle"), { recursive: true });
    await writeFile(join(packageDir, "bundle", "gemini.js"), "");
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ bin: { gemini: "bundle/gemini.js" } }),
    );
    expect(findAcpAgentCommand("gemini", { APPDATA: appData }, "win32", "C:\\node.exe")).toEqual({
      command: "C:\\node.exe",
      args: [join(packageDir, "bundle", "gemini.js"), "--acp"],
    });
  });

  it("rejects bin scripts outside the package or that are not JavaScript", async () => {
    const packageDir = await tempDir("mycellios-acp-bin-");
    await writeFile(join(packageDir, "run.sh"), "");
    for (const bin of [
      "../outside.js",
      "run.sh",
      { gemini: "/abs/gemini.js" },
      { a: "a.js", b: "b.js" },
    ]) {
      await writeFile(join(packageDir, "package.json"), JSON.stringify({ bin }));
      expect(npmBinScript(packageDir, ["gemini"])).toBeNull();
    }
  });

  it("replaces the generic sign-in error with that CLI's own sign-in step", () => {
    const generic = new Error(
      "The native agent needs you to sign in again. Check its account connection.",
    );
    expect(acpAgentRunError("kimi", generic).message).toContain(
      "run `kimi` and sign in with /login",
    );
    expect(acpAgentRunError("codex", generic)).toBe(generic);
    expect(acpAgentRunError("gemini", new Error("Other")).message).toBe("Other");
  });
});

async function setup(engine: "gemini" | "cursor" | "kimi", extra: string[] = []) {
  const dataDir = await tempDir("mycellios-acp-engine-");
  await writeFile(
    join(dataDir, "native-agents.json"),
    JSON.stringify({ authorizedScopes: [{ userId: "user", spaceId: "space" }] }),
  );
  const runtime = new NativeAgentRuntime({
    dataDir,
    fallback: new ScriptedAgentRuntime(),
    commands: { [engine]: { command: process.execPath, args: [fixture, "acp", ...extra] } },
  });
  runtimes.push(runtime);
  const executeTool = vi.fn<NonNullable<AgentRunRequest["executeTool"]>>(async () => ({
    content: "fixture file",
  }));
  const request: AgentRunRequest = {
    agentEngine: engine,
    botId: "bot",
    threadId: "thread",
    runId: "run",
    prompt: "Read notes",
    instructions: "Use authorized tools",
    history: [],
    model: { provider: `native-${engine}`, id: "default" },
    tools: [
      {
        name: "read_file",
        description: "Read a file",
        inputSchema: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ],
    executeTool,
    onCheckpoint: vi.fn(),
    onUsage: vi.fn(),
  };
  return {
    runtime,
    request,
    executeTool,
    context: { spaceId: "space", userId: "user", signal: AbortSignal.timeout(15000) },
  };
}

async function drain(events: AsyncIterable<AgentRuntimeEvent>) {
  const seen: AgentRuntimeEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

describe("ACP agent runs", () => {
  it.each(ACP_AGENT_ENGINES)(
    "bridges %s tools through the Mico's executor over ACP",
    async (engine) => {
      const test = await setup(engine);
      const events = await drain(test.runtime.run(test.request, test.context));
      expect(test.executeTool).toHaveBeenCalledOnce();
      expect(test.executeTool.mock.calls[0]?.slice(0, 2)).toEqual([
        "read_file",
        { path: "notes.txt" },
      ]);
      expect(events).toContainEqual({ type: "text", text: "Fixture complete" });
      expect(events.at(-1)).toEqual({ type: "done" });
    },
    25000,
  );

  it("tells the person how to sign the CLI in when it reports no account", async () => {
    const test = await setup("gemini", ["--fixture-acp-auth-required"]);
    await expect(drain(test.runtime.run(test.request, test.context))).rejects.toThrow(
      ACP_AGENT_FLAVORS.gemini.signInHint,
    );
    expect(test.executeTool).not.toHaveBeenCalled();
  }, 25000);

  it("refuses a CLI that cannot reach the Mico's tools instead of running without them", async () => {
    const test = await setup("cursor", ["--fixture-acp-no-http-mcp"]);
    await expect(drain(test.runtime.run(test.request, test.context))).rejects.toThrow(
      "cannot use the Mico's tools",
    );
    expect(test.executeTool).not.toHaveBeenCalled();
  }, 25000);

  it("names the missing CLI when it is not installed", async () => {
    const dataDir = await tempDir("mycellios-acp-missing-");
    await writeFile(
      join(dataDir, "native-agents.json"),
      JSON.stringify({ authorizedScopes: [{ userId: "user", spaceId: "space" }] }),
    );
    const previous = {
      PATH: process.env.PATH,
      Path: process.env.Path,
      APPDATA: process.env.APPDATA,
      USERPROFILE: process.env.USERPROFILE,
      HOME: process.env.HOME,
    };
    Object.assign(process.env, {
      PATH: dataDir,
      Path: dataDir,
      APPDATA: dataDir,
      USERPROFILE: dataDir,
      HOME: dataDir,
    });
    try {
      const runtime = new NativeAgentRuntime({ dataDir, fallback: new ScriptedAgentRuntime() });
      runtimes.push(runtime);
      const request = { ...(await setup("kimi")).request };
      await expect(
        drain(
          runtime.run(request, {
            spaceId: "space",
            userId: "user",
            signal: AbortSignal.timeout(15000),
          }),
        ),
      ).rejects.toThrow("Install Kimi Code on the computer that runs this Mico");
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 25000);
});

describe("ACP agent sign-in state and models", () => {
  afterEach(async () => {
    resetAcpAgentStateCache();
    await resetNativeAccountLogins();
  });
  const command = (...extra: string[]) => ({ command: process.execPath, args: [fixture, "acp", ...extra] });
  const browserMethod = { id: "fixture-login", name: "Fixture login", kind: "browser" as const };

  it("reads sign-in methods, sign-in state and models without a prompt, keeping only allowlisted fields", async () => {
    const log = join(await tempDir("mycellios-acp-probe-"), "protocol.log");
    const state = await probeAcpAgent(command("--fixture-acp-models", "--protocol-log", log));
    expect(state).toEqual({
      signedIn: true,
      models: [
        { id: "fixture-fast", label: "Fixture Fast", isDefault: true, thinkingLevels: [], fast: false },
        { id: "fixture-pro", label: "Fixture Pro", isDefault: false, thinkingLevels: [], fast: false },
      ],
      // A method that needs a key typed into the environment is never offered.
      methods: [browserMethod],
    });
    expect(JSON.stringify(state)).not.toContain("synthetic-private-description");
    expect((await readFile(log, "utf8")).trim().split(/\r?\n/)).toEqual(["initialize", "session/new"]);
    expect(await probeAcpAgent(command("--fixture-acp-auth-required"))).toEqual({ signedIn: false, methods: [browserMethod] });
    expect(await probeAcpAgent({ command: join(tmpdir(), "missing-acp-cli") })).toEqual({});
  }, 25000);

  it("reports an ACP CLI's sign-in and models only when Desktop asks for them", async () => {
    const dataDir = await tempDir("mycellios-acp-discovery-");
    await writeFile(join(dataDir, "native-agents.json"), JSON.stringify({ gemini: command(), cursor: command() }));
    const models = [{ id: "fixture-pro", label: "Fixture Pro", isDefault: true, thinkingLevels: [], fast: false }];
    const acpState = vi.fn(async (engine: string) => engine === "gemini"
      ? { signedIn: true, models, methods: [browserMethod] }
      : { signedIn: false, models, methods: [] });
    // No other CLI of this computer is found (or asked) during the test.
    const previous = { PATH: process.env.PATH, Path: process.env.Path, APPDATA: process.env.APPDATA,
      USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
    Object.assign(process.env, { PATH: dataDir, Path: dataDir, APPDATA: dataDir, USERPROFILE: dataDir, HOME: dataDir });
    try {
      const found = await discoverNativeEngines(dataDir, { probeAcp: true, acpState, storeRoot: join(dataDir, "store") });
      expect(found.find(engine => engine.id === "gemini")).toMatchObject({ available: true, signedIn: true, models,
        signInMethods: [browserMethod] });
      // A signed-out CLI lists no models.
      expect(found.find(engine => engine.id === "cursor")).toEqual({ id: "cursor", name: "Cursor", available: true, signedIn: false });
      expect(signedOutEngines(found)).toEqual(["cursor"]);
      expect(signedInEngines(found)).toEqual(["gemini"]);
      expect(nativeEngineModels(found)).toEqual({ gemini: models });
      expect(nativeSignInMethods(found)).toEqual({ gemini: [browserMethod] });
      // A server host only finds them.
      acpState.mockClear();
      const server = await discoverNativeEngines(dataDir, { acpState, storeRoot: join(dataDir, "store") });
      expect(acpState).not.toHaveBeenCalled();
      expect(server.find(engine => engine.id === "gemini")).toEqual({ id: "gemini", name: "Gemini CLI", available: true });
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("sets the chosen model on each new session, and keeps the CLI's own when it lists none", async () => {
    const log = join(await tempDir("mycellios-acp-model-"), "models.log");
    const run = async (modelId: string | undefined, extra: string[]) => {
      const test = await setup("gemini", extra);
      return drain(test.runtime.run({ ...test.request, nativeConfig: modelId ? { modelId } : null }, test.context));
    };
    expect((await run("fixture-pro", ["--fixture-acp-models", "--fixture-set-model-log", log])).at(-1)).toEqual({ type: "done" });
    expect(await readFile(log, "utf8")).toBe("fixture-acp:fixture-pro\n");
    // The CLI's current model needs no change; a CLI that lists no models keeps its own.
    await run("fixture-fast", ["--fixture-acp-models", "--fixture-set-model-log", log]);
    await run("fixture-pro", ["--fixture-set-model-log", log]);
    expect(await readFile(log, "utf8")).toBe("fixture-acp:fixture-pro\n");
    // A model the CLI no longer lists fails clearly instead of running another one.
    await expect(run("retired", ["--fixture-acp-models"])).rejects.toThrow("no longer offers the model chosen for this Mico");
  }, 60000);

  it("signs an ACP CLI in with its own method and never types a credential", async () => {
    const dir = await tempDir("mycellios-acp-signin-");
    const authFile = join(dir, "signed-in");
    const cli = command("--fixture-acp-auth-file", authFile);
    expect(await probeAcpAgent(cli)).toMatchObject({ signedIn: false });
    expect(await nativeEngineAccount({ action: "signIn", engine: "gemini", flow: "browser" }, cli, {})).toEqual({ status: "browser" });
    // The CLI ran its own sign-in (here: the fixture's credential file); Mycellios only learns that it finished.
    await vi.waitFor(async () => expect(await readFile(authFile, "utf8")).toBe("fixture-login"));
    expect(await probeAcpAgent(cli)).toMatchObject({ signedIn: true });

    await expect(nativeEngineAccount({ action: "signIn", engine: "gemini", flow: "browser", method: "fixture-key" }, cli))
      .rejects.toThrow("does not offer that sign-in");
    await expect(nativeEngineAccount({ action: "signIn", engine: "gemini", flow: "device" }, cli)).rejects.toThrow("signs in on the PC");
    await expect(nativeEngineAccount({ action: "signOut", engine: "gemini" }, cli)).rejects.toThrow("signs out in its own terminal");
    await expect(nativeEngineAccount({ action: "signIn", engine: "kimi", flow: "browser" }, command("--fixture-acp-auth-fails")))
      .rejects.toThrow("Kimi Code could not start its sign-in");
  }, 25000);

  it("opens a terminal method in a visible terminal, with Node told to run as Node", async () => {
    const launch = vi.fn();
    const result = await nativeEngineAccount({ action: "signIn", engine: "cursor", flow: "browser" },
      command("--fixture-acp-terminal-auth"), { launch, platform: "win32" });
    expect(result).toEqual({ status: "terminal" });
    expect(launch).toHaveBeenCalledOnce();
    const [file, args, options] = launch.mock.calls[0]!;
    expect(file).toMatch(/cmd\.exe$/);
    expect(args[0]).toContain(`"${fixture}" "acp" "--fixture-acp-terminal-auth" "login" "--fixture"`);
    expect(options).toEqual({ verbatim: true, env: { ELECTRON_RUN_AS_NODE: "1" } });
  }, 25000);
});
