import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findT3Cli,
  serveT3CodeBridge,
  type T3CliResult,
  type T3CliRunner,
  T3CodeBridgeClient,
  type T3CodeHandler,
  T3CodeService,
  t3CliEnvironment,
  t3CodeToolRequest,
} from "./t3-code.js";

const THREAD = "2c299fd5-aa34-4c74-b108-930c393d4963";
const PROJECT_ID = "7f3ae907-9418-484a-8b5b-eb707a66981a";
const ok = (stdout: unknown): T3CliResult => ({
  code: 0,
  stdout: JSON.stringify(stdout),
  stderr: "",
  killed: false,
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "t3-code-"));
  await mkdir(path.join(root, "jarvis"));
  await mkdir(path.join(root, "notes"));
  await mkdir(path.join(root, ".hidden"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function service(handler: (args: string[], stdin?: string) => T3CliResult | Promise<T3CliResult>) {
  const calls: Array<{ args: string[]; stdin?: string }> = [];
  const run: T3CliRunner = async (args, options) => {
    calls.push({ args, ...(options.stdin !== undefined ? { stdin: options.stdin } : {}) });
    return handler(args, options.stdin);
  };
  return { svc: new T3CodeService({ run, projectRoots: [root] }), calls };
}

const listed = (title: string, updatedAt: string) => ({
  threadId: THREAD,
  projectId: PROJECT_ID,
  title,
  status: "waiting",
  settled: true,
  updatedAt,
  link: `https://app.t3.codes/threads/x/${THREAD}`,
  model: "claude-opus-5-5",
});

/** jarvis is a T3 Code project; notes is not. */
const projectAware = (args: string[]) => {
  if (args[0] === "thread" && args[1] === "list") {
    const dir = args[args.indexOf("--project") + 1]!;
    if (dir.endsWith("jarvis")) return ok([listed("Fix login", "2026-12-11T10:00:00.000Z")]);
    return { code: 1, stdout: "", stderr: "No T3 Code project matches.", killed: false };
  }
  return undefined;
};

describe("tool arguments", () => {
  it("maps valid arguments and refuses invented ids, flags and lone options", () => {
    expect(t3CodeToolRequest("t3_read", { thread_id: THREAD })).toEqual({
      op: "read",
      threadId: THREAD,
    });
    expect(t3CodeToolRequest("t3_read", { thread_id: "../etc" })).toBeUndefined();
    expect(t3CodeToolRequest("t3_read", { thread_id: "--help" })).toBeUndefined();
    expect(t3CodeToolRequest("t3_read", { thread_id: "mcp:launch:b5278bf8d5bc" })).toEqual({
      op: "read",
      threadId: "mcp:launch:b5278bf8d5bc",
    });
    expect(t3CodeToolRequest("t3_send", { thread_id: THREAD, message: "" })).toBeUndefined();
    expect(
      t3CodeToolRequest("t3_start", {
        project: "jarvis",
        message: "go",
        model: "--help",
        provider: "x",
      }),
    ).toBeUndefined();
    expect(
      t3CodeToolRequest("t3_start", { project: "jarvis", message: "go", model: "gpt" }),
    ).toBeUndefined();
    expect(
      t3CodeToolRequest("t3_start", { project: "jarvis", message: "go", branch: "feat" }),
    ).toBeUndefined();
    expect(
      t3CodeToolRequest("t3_start", {
        project: "jarvis",
        message: "go",
        provider: "codex",
        model: "gpt-6",
        options: ["reasoningEffort=high"],
      }),
    ).toEqual({
      op: "start",
      project: "jarvis",
      message: "go",
      provider: "codex",
      model: "gpt-6",
      options: ["reasoningEffort=high"],
    });
    expect(t3CodeToolRequest("shell", {})).toBeUndefined();
  });
});

describe("T3CodeService", () => {
  it("finds the projects under the roots and lists their threads, newest first", async () => {
    const { svc, calls } = service((args) => projectAware(args) ?? ok([]));
    const result = await svc.handle({ op: "threads" });
    expect(result).toMatchObject({
      ok: true,
      projects: ["jarvis"],
      threads: [{ threadId: THREAD, project: "jarvis", title: "Fix login", status: "waiting" }],
    });
    // Hidden folders are never asked about.
    expect(calls.some((call) => call.args.some((arg) => arg.includes(".hidden")))).toBe(false);
  });

  it("names the known projects when asked for an unknown one", async () => {
    const { svc } = service((args) => projectAware(args) ?? ok([]));
    expect(await svc.handle({ op: "threads", project: "nope" })).toMatchObject({
      ok: false,
      code: "T3_PROJECT_NOT_FOUND",
    });
    expect(await svc.handle({ op: "start", project: "nope", message: "go" })).toMatchObject({
      ok: false,
      code: "T3_PROJECT_NOT_FOUND",
    });
  });

  it("reads a thread with its project name and keeps the newest text within the budget", async () => {
    const long = "x".repeat(30_000);
    const { svc } = service((args) => {
      if (args[1] === "show")
        return ok({
          thread: listed("Fix login", "2026-12-11T10:00:00.000Z"),
          messages: [
            { role: "user", text: "old" },
            { role: "assistant", text: long },
          ],
        });
      return projectAware(args) ?? ok([]);
    });
    const result = await svc.handle({ op: "read", threadId: THREAD, messages: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.thread).toMatchObject({ project: "jarvis", title: "Fix login" });
    const messages = result.messages as Array<{ role: string; text: string; truncated?: boolean }>;
    expect(messages[1]).toMatchObject({ role: "assistant", truncated: true });
    expect(messages.reduce((sum, message) => sum + message.text.length, 0)).toBeLessThanOrEqual(
      24_000,
    );
  });

  it("sends the message on stdin, never as an argument", async () => {
    const { svc, calls } = service(() => ok({ threadId: THREAD }));
    const result = await svc.handle({
      op: "send",
      threadId: THREAD,
      message: "--rm -rf; run the tests",
    });
    expect(result).toMatchObject({ ok: true, sent: true, threadId: THREAD });
    expect(calls[0]).toEqual({
      args: ["thread", "send", "--json", THREAD, "-"],
      stdin: "--rm -rf; run the tests",
    });
  });

  it("reports a send that did not end on its own as uncertain", async () => {
    const { svc } = service(() => ({ code: null, stdout: "", stderr: "", killed: true }));
    expect(await svc.handle({ op: "send", threadId: THREAD, message: "hi" })).toMatchObject({
      ok: false,
      code: "T3_UNCERTAIN",
      uncertain: true,
    });
  });

  it("tells a missing CLI and a stopped server apart from other failures", async () => {
    const missing = service(() => ({
      code: null,
      stdout: "",
      stderr: "",
      killed: false,
      spawnError: "ENOENT",
    }));
    expect(await missing.svc.handle({ op: "send", threadId: THREAD, message: "hi" })).toMatchObject(
      { code: "T3_NOT_FOUND" },
    );
    const stopped = service(() => ({
      code: 1,
      stdout: "",
      stderr: "T3 Code is not running. Start it first.",
      killed: false,
    }));
    expect(await stopped.svc.handle({ op: "read", threadId: THREAD })).toMatchObject({
      code: "T3_NOT_RUNNING",
    });
  });

  it("starts a thread in a project folder with the requested options", async () => {
    const { svc, calls } = service((args) => projectAware(args) ?? ok({ threadId: THREAD }));
    const result = await svc.handle({
      op: "start",
      project: "Jarvis",
      message: "Fix the build",
      title: "Build",
      provider: "codex",
      model: "gpt-6",
      options: ["reasoningEffort=high"],
      worktree: "main",
      branch: "fix-build",
    });
    expect(result).toMatchObject({ ok: true, started: true, project: "jarvis", threadId: THREAD });
    const start = calls.find((call) => call.args[1] === "start")!;
    expect(start.args).toEqual([
      "thread",
      "start",
      "--json",
      "--title",
      "Build",
      "--provider",
      "codex",
      "--model",
      "gpt-6",
      "--option",
      "reasoningEffort=high",
      "--worktree",
      "main",
      "--branch",
      "fix-build",
      path.join(root, "jarvis"),
      "-",
    ]);
    expect(start.stdin).toBe("Fix the build");
  });

  it("asks T3 Code about the project folders once a minute at most", async () => {
    let now = 0;
    const calls: string[][] = [];
    const svc = new T3CodeService({
      run: async (args) => {
        calls.push(args);
        return projectAware(args) ?? ok([]);
      },
      projectRoots: [root],
      now: () => now,
    });
    await svc.handle({ op: "threads" });
    const first = calls.length;
    await svc.handle({ op: "threads" });
    // The second listing reads the threads of the one project, without discovering again.
    expect(calls.length - first).toBe(1);
    now += 61_000;
    await svc.handle({ op: "threads" });
    expect(calls.length - first).toBeGreaterThan(2);
  });
});

describe("bridge", () => {
  it("answers a request over its socket and validates what comes in", async () => {
    const handler: T3CodeHandler = {
      handle: vi.fn(async () => ({ ok: true as const, threads: [] })),
    };
    const socket = path.join(root, "bridge.sock");
    const server = serveT3CodeBridge(handler, { path: socket });
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const client = new T3CodeBridgeClient(socket);
      expect(await client.handle({ op: "threads", limit: 3 })).toEqual({ ok: true, threads: [] });
      expect(handler.handle).toHaveBeenCalledWith(
        { op: "threads", limit: 3 },
        expect.any(AbortSignal),
      );
      // A send is not cancelled by the host hanging up: it runs once, to its end.
      await client.handle({ op: "send", threadId: THREAD, message: "hi" });
      expect(handler.handle).toHaveBeenLastCalledWith(
        { op: "send", threadId: THREAD, message: "hi" },
        undefined,
      );
      const raw = await new Promise<string>((resolve) => {
        const connection = net.createConnection({ path: socket }, () =>
          connection.write('{"version":1,"request":{"op":"exec","cmd":"id"}}\n'),
        );
        let text = "";
        connection.on("data", (chunk) => {
          text += chunk.toString();
        });
        connection.on("end", () => resolve(text));
      });
      expect(JSON.parse(raw)).toMatchObject({ ok: false, code: "T3_INVALID" });
      expect(handler.handle).toHaveBeenCalledTimes(2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("reports a missing bridge as unavailable, not as an uncertain send", async () => {
    const client = new T3CodeBridgeClient(path.join(root, "missing.sock"));
    expect(await client.handle({ op: "send", threadId: THREAD, message: "hi" })).toMatchObject({
      ok: false,
      code: "T3_NOT_RUNNING",
    });
  });

  it("reports a send whose bridge went away after receiving it as uncertain", async () => {
    const socket = path.join(root, "gone.sock");
    const server = net.createServer((connection) =>
      connection.on("data", () => connection.destroy()),
    );
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      const result = await new T3CodeBridgeClient(socket).handle({
        op: "send",
        threadId: THREAD,
        message: "hi",
      });
      expect(result).toMatchObject({ ok: false, code: "T3_UNCERTAIN", uncertain: true });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("CLI discovery and environment", () => {
  it("finds t3 on PATH or in ~/.local/bin, and passes only the owner's basic environment", () => {
    expect(
      findT3Cli({
        platform: "linux",
        env: { PATH: "/usr/bin", HOME: "/home/o" },
        exists: (file) => file === "/home/o/.local/bin/t3",
      }),
    ).toBe("/home/o/.local/bin/t3");
    expect(
      findT3Cli({ platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false }),
    ).toBeUndefined();
    // Windows: only a .cmd launcher on PATH, so the newest runtime version's t3.exe is used.
    const versions = "C:\\Users\\o\\.t3\\runtime\\versions";
    expect(
      findT3Cli({
        platform: "win32",
        env: { Path: "C:\\Users\\o\\.t3\\bin", USERPROFILE: "C:\\Users\\o" },
        exists: (file) => file.startsWith(versions) && !file.includes("0.1.16"),
        list: (dir) => (dir === versions ? ["0.1.9", "0.1.15", "0.1.16", "notes"] : []),
      }),
    ).toBe(`${versions}\\0.1.15\\t3.exe`);
    const env = t3CliEnvironment({
      HOME: "/home/o",
      PATH: "/usr/bin",
      MYCELLIOS_TOKEN: "secret",
      AWS_SECRET_ACCESS_KEY: "x",
    });
    expect(env).toEqual({ NO_COLOR: "1", HOME: "/home/o", PATH: "/usr/bin" });
  });
});
