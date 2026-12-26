import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ComputerRef, ProcessEvent } from "@mycellios/adapter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkpointComputerWorkspace,
  ensureComputerWorkspaceLayout,
  removeComputerWorkspaceDirectories,
} from "./computer-workspace.js";
import { win32NtRelativeAvailable } from "./desktop-sandbox-win32-path.js";
import { resolveBotWorkspacePath } from "./computer-support.js";
import { LocalAgentHomeStore } from "./home.js";
import { hostComputerDeadlineMs, hostComputerRequest } from "./host-computer-protocol.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";
import { isBashShell, nativeShellCommandArgv } from "./native-shell.js";

const context = {
  operationId: "test",
  traceId: "test",
  spaceId: "test",
  userId: "test",
  signal: new AbortController().signal,
};
const token = "ab".repeat(32);
// Host commands get a minimal environment, so under headless Electron the child needs to be
// told to run as Node again.
const nodeEnv: Record<string, string> = process.versions.electron
  ? { ELECTRON_RUN_AS_NODE: "1" }
  : {};

describe("native host computer transport", () => {
  let root: string;
  let server: Awaited<ReturnType<typeof startHostComputerServer>>;
  let client: HostComputerSandbox;
  let url: string;
  let computer: ComputerRef;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-host-test-")));
    server = await startHostComputerServer({ root, token, hostname: "127.0.0.1" });
    url = `http://127.0.0.1:${server.port}`;
    client = new HostComputerSandbox(url, token);
    server.setEnabled(true);
    computer = await client.provision({ botId: "test-bot", homePath: "/unused" }, context);
  });
  afterEach(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  it.skipIf(process.platform !== "win32")(
    "uses the running runtime for Windows native handles",
    () => {
      expect(win32NtRelativeAvailable()).toBe(true);
    },
  );

  it("serializes competing edits, rejects a stale version and never recreates a missing note", async () => {
    const file = "notas/plan.md";
    await client.createFile(computer, { path: file, content: Buffer.from("lunes") }, context);
    const expectedSha256 = createHash("sha256").update("lunes").digest("hex");
    const change = (text: string, path = file) =>
      client.replaceFile(computer, { path, expectedSha256, content: Buffer.from(text) }, context);
    expect(await change("martes", "notas/ausente.md")).toBe("conflict");
    const results = await Promise.all([change("martes"), change("jueves")]);
    expect([...results].sort()).toEqual(["conflict", "replaced"]);
    expect(await change("viernes")).toBe("conflict");
    expect(Buffer.from(await client.readFile(computer, file, context)).toString())
      .toBe(results[0] === "replaced" ? "martes" : "jueves");
    expect((await client.listFiles(computer, "notas", context)).map(entry => entry.path)).toEqual([file]);
  });

  it("creates a note only once even when two clients race", async () => {
    const file = "notas/plan.md";
    const create = (text: string) => client.createFile(computer, { path: file, content: Buffer.from(text) }, context);
    const outcomes = await Promise.all([create("uno"), create("dos")]);
    expect([...outcomes].sort()).toEqual(["created", "exists"]);
    expect(await create("tres")).toBe("exists");
    expect(Buffer.from(await client.readFile(computer, file, context)).toString())
      .toBe(outcomes[0] === "created" ? "uno" : "dos");
    await expect(client.createFile(computer, { path: "../escape.md", content: Buffer.from("x") }, context))
      .rejects.toThrow();
  });

  it("flushes headers and keeps quiet native commands active on the HTTP stream", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(`${url}/computer`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          method: "execute",
          botId: computer.botId,
          command: { env: nodeEnv, argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"] },
        }),
      });
      expect(response.status).toBe(200);
      reader = response.body!.getReader();
      const frame = reader.read();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(new TextDecoder().decode((await frame).value)).toBe('{"heartbeat":true}\n');
    } finally {
      await reader?.cancel();
      vi.useRealTimers();
    }
  });

  it("consumes keepalive frames without exposing them as command output", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"heartbeat":true}\n{"value":{"type":"exit","code":0}}\n{"done":true}\n', {
        status: 200,
      }),
    );
    try {
      expect(await collect(client.execute(computer, { argv: ["command"] }, context))).toEqual([
        { type: "exit", code: 0 },
      ]);
    } finally {
      mock.mockRestore();
    }
  });

  it("requires both native consent and authentication and rejects browser origins", async () => {
    const body = JSON.stringify({ method: "provision", botId: "test" });
    expect((await fetch(`${url}/computer`, { method: "POST", body })).status).toBe(401);
    expect(
      (
        await fetch(`${url}/computer`, {
          method: "POST",
          body,
          headers: { authorization: `Bearer ${"cd".repeat(32)}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${url}/computer`, {
          method: "POST",
          body,
          headers: { authorization: `Bearer ${token}`, origin: "https://example.test" },
        })
      ).status,
    ).toBe(401);
    server.setEnabled(false);
    await expect(client.provision({ botId: "no-consent", homePath: "" }, context)).rejects.toThrow(
      "unavailable",
    );
    server.setEnabled(true);
    expect(
      (
        await fetch(`${url}/computer`, {
          method: "POST",
          body: JSON.stringify({ method: "execute", botId: "test", command: { argv: "bad" } }),
          headers: { authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(400);
  });

  it("streams real host commands and preserves literal arguments and environment removals", async () => {
    const payload = "$(echo unsafe); & |";
    const events = await collect(
      client.execute(
        computer,
        {
          argv: [
            process.execPath,
            "-e",
            "console.log(process.argv[1]); console.error(process.env.RAKAZO_TEST_REMOVED ?? 'unset')",
            payload,
          ],
          env: { ...nodeEnv, RAKAZO_TEST_REMOVED: "remove" },
          unsetEnv: ["RAKAZO_TEST_REMOVED"],
        },
        context,
      ),
    );
    expect(
      events
        .filter((event) => event.type === "stdout")
        .map((event) => event.data)
        .join(""),
    ).toBe(`${payload}\n`);
    expect(events).toContainEqual({ type: "stderr", data: "unset\n" });
    expect(events.at(-1)).toEqual({ type: "exit", code: 0 });
    expect(await client.environment(computer, context)).toMatchObject({
      platform: process.platform,
    });
  });

  it("uses the host shell for the real shell tool, including PowerShell on Windows", async () => {
    const environment = await client.environment(computer, context);
    const command = isBashShell(environment.shell)
      ? "printf 'native-shell-ok\\n'"
      : environment.platform === "win32"
        ? "Write-Output 'native-shell-ok'"
        : "printf 'native-shell-ok\\n'";
    const events = await collect(
      client.execute(computer, { argv: nativeShellCommandArgv(command, environment) }, context),
    );
    expect(
      events
        .filter((event) => event.type === "stdout")
        .map((event) => event.data)
        .join("")
        .trim(),
      JSON.stringify(events),
    ).toBe("native-shell-ok");
    expect(events.at(-1), JSON.stringify(events)).toEqual({ type: "exit", code: 0 });
  });

  it("creates and cleans Team folders without Unix command tools", async () => {
    await ensureComputerWorkspaceLayout(client, computer, "team", "bot-1", context);
    expect(await client.workspaceDirectories(computer, { action: "list" }, context)).toEqual([
      "bots/bot-1",
    ]);
    await client.writeFile(
      computer,
      { path: "bots/bot-1/file.txt", content: new TextEncoder().encode("test") },
      context,
    );
    await expect(
      removeComputerWorkspaceDirectories(client, computer, "bots", ["../shared", "bot-1"], context),
    ).rejects.toThrow("escapes");
    expect(await client.workspaceDirectories(computer, { action: "list" }, context)).toEqual([]);
  });

  it("unlinks a deleted bot's symlink without following it and refuses a linked parent", async () => {
    await ensureComputerWorkspaceLayout(client, computer, "team", "bot-1", context);
    const [directory] = await readdir(path.join(root, "desktop-computers"));
    const home = path.join(root, "desktop-computers", directory!);
    const outside = path.join(root, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "keep.txt"), "keep");
    await symlink(
      outside,
      path.join(home, "bots", "linked-bot"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await removeComputerWorkspaceDirectories(client, computer, "bots", ["linked-bot"], context);
    expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
    await symlink(
      outside,
      path.join(home, ".browser-profiles"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      removeComputerWorkspaceDirectories(
        client,
        computer,
        ".browser-profiles",
        [`chromium-bot-${"a".repeat(32)}`],
        context,
      ),
    ).rejects.toThrow("escapes");
    expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it("cancels only commands belonging to the requested run", async () => {
    let ready!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const running = (async () => {
      for await (const event of client.execute(
        computer,
        {
          env: nodeEnv,
          argv: [process.execPath, "-e", "console.log('ready'); setInterval(() => {}, 1000)"],
        },
        { ...context, runId: "target-run" },
      )) {
        if (event.type === "stdout") ready();
      }
    })();
    const rejected = expect(running).rejects.toThrow();
    await started;
    await client.cancelRunWork(computer, "computer-id", "another-run", context);
    expect(await client.isRunning(computer, context)).toBe(true);
    await client.cancelRunWork(computer, "computer-id", "target-run", context);
    await rejected;
    expect(await client.isRunning(computer, context)).toBe(true);
  });

  it("keeps cancellation available when every execution slot is occupied", async () => {
    let ready!: () => void;
    let started = 0;
    const allStarted = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const runs = Array.from({ length: 16 }, () =>
      (async () => {
        for await (const event of client.execute(
          computer,
          {
            env: nodeEnv,
            argv: [process.execPath, "-e", "console.log('ready'); setInterval(() => {}, 1000)"],
          },
          { ...context, runId: "saturated-run" },
        )) {
          if (event.type === "stdout" && ++started === 16) ready();
        }
      })(),
    );
    const settled = Promise.allSettled(runs);
    await allStarted;
    await client.cancelRunWork(computer, "computer-id", "saturated-run", context);
    expect((await settled).every((result) => result.status === "rejected")).toBe(true);
  });

  it("opens a plain selected folder for file tools and native commands without Git", async () => {
    const folder = path.join(root, "My documents");
    await mkdir(folder);
    await writeFile(path.join(folder, "notes.txt"), "original");
    const other = await client.provision({ botId: "other-mico", homePath: "" }, context);
    await server.selectProject(computer.botId, folder);
    expect(await client.environment(computer, context)).toMatchObject({ projectPath: folder, projectRoot: false });
    expect(await client.environment(other, context)).not.toHaveProperty("projectPath");
    const teamPath = resolveBotWorkspacePath("team", computer.botId, "/project/notes.txt");
    expect(Buffer.from(await client.readFile(computer, teamPath, context)).toString()).toBe("original");
    await client.writeFile(computer, { path: "/project/notes.txt", content: Buffer.from("updated") }, context);
    expect(await readFile(path.join(folder, "notes.txt"), "utf8")).toBe("updated");
    const events = await collect(client.execute(computer, {
      env: nodeEnv, argv: [process.execPath, "-e", "console.log(require('fs').readFileSync('notes.txt', 'utf8'))"],
    }, context));
    expect(events).toContainEqual(expect.objectContaining({ type: "stdout", data: expect.stringContaining("updated") }));
    expect(events).toContainEqual({ type: "exit", code: 0 });
  });

  it("round trips portable files and never treats an opaque reference as a host path", async () => {
    const content = new Uint8Array([0, 255, 13, 10, 128]);
    await client.writeFile(
      { ...computer, providerRef: path.parse(root).root },
      { path: "nested/file.bin", content },
      context,
    );
    expect(await client.readFile(computer, "nested/file.bin", context)).toEqual(content);
    // attach_file supplies its 10 MiB limit even when the requested file is tiny.
    expect(
      await client.readFile(computer, "nested/file.bin", context, { maxBytes: 10 * 1024 * 1024 }),
    ).toEqual(content);
    expect(await client.listFiles(computer, "nested", context)).toMatchObject([
      { path: "nested/file.bin", kind: "file", size: 5 },
    ]);
    const files = await collect(client.exportWorkspace(computer, context));
    expect(files).toMatchObject([{ path: "nested/file.bin", content }]);
    await writeFile(
      path.join(root, "desktop-computers", computer.id.slice("desktop-".length), "large.bin"),
      Buffer.alloc(8 * 1024 * 1024 + 1),
    );
    await expect(
      client.readFile(computer, "large.bin", context, { maxBytes: 10 * 1024 * 1024 }),
    ).rejects.toThrow("exceeds");
    // A caller that cannot reassemble pieces still gets the old whole-file refusal.
    const request = (
      client as unknown as { request(input: unknown, context: unknown): AsyncIterable<unknown> }
    ).request.bind(client);
    await expect(
      collect(request({ method: "exportWorkspace", botId: computer.botId }, context)),
    ).rejects.toThrow("exceeds");
    await expect(client.readFile(computer, "../../outside", context)).rejects.toThrow();
    await expect(
      client.writeFile(computer, { path: "../outside", content }, context),
    ).rejects.toThrow();
    await expect(
      client.readFile(computer, "nested/file.bin", context, { maxBytes: 2 }),
    ).rejects.toThrow();
  });

  it("saves a PC workspace whose files are larger than one transfer frame", async () => {
    const home = new LocalAgentHomeStore(path.join(root, "saved"));
    const pcHome = path.join(root, "desktop-computers", computer.id.slice("desktop-".length));
    const video = Buffer.from(new Uint8Array(17 * 1024 * 1024 + 5).map((_, index) => index % 253));
    await mkdir(path.join(pcHome, "artifacts"), { recursive: true });
    await writeFile(path.join(pcHome, "artifacts/video.mp4"), video);
    await writeFile(path.join(pcHome, "notes.md"), "notes");
    await checkpointComputerWorkspace(home, client, "test-bot", computer, context);
    const saved = await readFile(path.join(home.pathFor("test-bot"), "artifacts/video.mp4"));
    expect(Buffer.compare(saved, video)).toBe(0);
    expect(await readFile(path.join(home.pathFor("test-bot"), "notes.md"), "utf8")).toBe("notes");
  });

  it("seeds a PC workspace with large files in verified pieces and never sends excluded paths", async () => {
    const pcHome = path.join(root, "desktop-computers", computer.id.slice("desktop-".length));
    const large = new Uint8Array(9 * 1024 * 1024 + 3).map((_, index) => index % 251);
    async function* files() {
      yield { path: "repo/.git/objects/pack/pack-1.pack", content: new Uint8Array([1, 2, 3]) };
      yield { path: "repo/data/large.bin", content: large };
      yield { path: "notes.md", content: new TextEncoder().encode("notes") };
    }
    await client.importWorkspace(computer, files(), context);
    expect(Buffer.compare(await readFile(path.join(pcHome, "repo/data/large.bin")), Buffer.from(large))).toBe(0);
    expect(await readFile(path.join(pcHome, "notes.md"), "utf8")).toBe("notes");
    await expect(readFile(path.join(pcHome, "repo/.git/objects/pack/pack-1.pack"))).rejects.toThrow();
    expect(await readdir(path.join(root, "transfer-staging"))).toEqual([]);
  });

  it("leaves a large file out instead of failing on a PC without piece support", async () => {
    const pcHome = path.join(root, "desktop-computers", computer.id.slice("desktop-".length));
    vi.spyOn(client, "environment").mockResolvedValue({ platform: "win32", home: "", shell: "" });
    async function* files() {
      yield { path: "large.bin", content: new Uint8Array(9 * 1024 * 1024) };
      yield { path: "notes.md", content: new TextEncoder().encode("notes") };
    }
    await client.importWorkspace(computer, files(), context);
    expect(await readFile(path.join(pcHome, "notes.md"), "utf8")).toBe("notes");
    await expect(readFile(path.join(pcHome, "large.bin"))).rejects.toThrow();
  });

  it("refuses an assembled file whose checksum does not match", async () => {
    const one = (client as unknown as { one(input: unknown, context: unknown): Promise<unknown> }).one.bind(client);
    await expect(
      one(
        {
          method: "writeFileChunk",
          botId: computer.botId,
          file: { path: "wrong.bin", offset: 0, size: 3, sha256: "0".repeat(64), content: Buffer.from([1, 2, 3]).toString("base64") },
        },
        context,
      ),
    ).rejects.toThrow("Local computer operation failed");
    await expect(
      readFile(path.join(root, "desktop-computers", computer.id.slice("desktop-".length), "wrong.bin")),
    ).rejects.toThrow();
  });

  it("keeps the saved copy of paths a PC never sends", async () => {
    const home = new LocalAgentHomeStore(path.join(root, "saved"));
    await client.writeFile(computer, { path: "repo/README.md", content: new TextEncoder().encode("pc") }, context);
    await client.writeFile(computer, { path: "repo/.git/HEAD", content: new TextEncoder().encode("pc head") }, context);
    await checkpointComputerWorkspace(home, client, "test-bot", computer, context);
    await expect(readFile(path.join(home.pathFor("test-bot"), "repo/.git/HEAD"))).rejects.toThrow();
    await mkdir(path.join(home.pathFor("test-bot"), "repo/.git"), { recursive: true });
    await writeFile(path.join(home.pathFor("test-bot"), "repo/.git/HEAD"), "saved head");
    await checkpointComputerWorkspace(home, client, "test-bot", computer, context);
    expect(await readFile(path.join(home.pathFor("test-bot"), "repo/.git/HEAD"), "utf8")).toBe("saved head");
    expect(await readFile(path.join(home.pathFor("test-bot"), "repo/README.md"), "utf8")).toBe("pc");
  });

  it.each(["revoke", "cancel"])(
    "%s owns background children after their shell request finishes",
    async (action) => {
      const command =
        "const {spawn} = require('node:child_process'); const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore', detached: process.platform === 'win32'}); child.unref(); console.log(child.pid)";
      const result = await collect(
        client.execute(
          computer,
          { env: nodeEnv, argv: [process.execPath, "-e", command] },
          { ...context, runId: "background-run" },
        ),
      );
      const pid = Number(
        result
          .filter((event) => event.type === "stdout")
          .map((event) => event.data)
          .join("")
          .trim(),
      );
      expect(result.at(-1)).toEqual({ type: "exit", code: 0 });
      expect(processExists(pid)).toBe(true);
      if (action === "revoke") server.setEnabled(false);
      else await client.cancelRunWork(computer, "computer-id", "background-run", context);
      await expect.poll(() => processExists(pid)).toBe(false);
    },
  );

  it("revocation terminates running commands and refuses subsequent operations", async () => {
    const events: ProcessEvent[] = [];
    let pid = 0;
    let ready!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const running = (async () => {
      for await (const event of client.execute(
        computer,
        {
          env: nodeEnv,
          argv: [process.execPath, "-e", "console.log(process.pid); setInterval(() => {}, 1000)"],
        },
        context,
      )) {
        events.push(event);
        if (event.type === "stdout") {
          pid = Number(event.data.trim());
          ready();
        }
      }
    })();
    const rejected = expect(running).rejects.toThrow();
    await started;
    server.setEnabled(false);
    await rejected;
    await expect.poll(() => processExists(pid)).toBe(false);
    expect(events.some((event) => event.type === "stdout")).toBe(true);
    await expect(client.readFile(computer, "file", context)).rejects.toThrow("unavailable");
  });

  it.each([false, true])(
    "cancels response-body reads and buffered frames (buffered=%s)",
    async (buffered) => {
      const controller = new AbortController();
      const cancel = vi.fn(() => new Promise<void>(() => undefined));
      const response = new Response(
        new ReadableStream({
          start(body) {
            body.enqueue(
              new TextEncoder().encode(
                '{"value":{"type":"stdout","data":"ready"}}\n' +
                  (buffered ? '{"value":{"type":"exit","code":0}}\n' : ""),
              ),
            );
          },
          cancel,
        }),
      );
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
      try {
        const iterator = client
          .execute(
            computer,
            { argv: ["fixture-command"] },
            { ...context, signal: controller.signal },
          )
          [Symbol.asyncIterator]();
        expect((await iterator.next()).value).toEqual({ type: "stdout", data: "ready" });
        const pending = buffered ? undefined : iterator.next();
        controller.abort();
        await expect(pending ?? iterator.next()).rejects.toThrow();
        expect(cancel).toHaveBeenCalledOnce();
        expect(response.body?.locked).toBe(false);
        expect(fetchMock).toHaveBeenCalledOnce();
      } finally {
        fetchMock.mockRestore();
      }
    },
  );

  it("cancels the host process on client abort and rejects graphical operations", async () => {
    const controller = new AbortController();
    let pid = 0;
    let ready!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const running = (async () => {
      for await (const event of client.execute(
        computer,
        {
          env: nodeEnv,
          argv: [process.execPath, "-e", "console.log(process.pid); setInterval(() => {}, 1000)"],
        },
        { ...context, signal: controller.signal },
      )) {
        if (event.type === "stdout") {
          pid = Number(event.data.trim());
          ready();
        }
      }
    })();
    const rejected = expect(running).rejects.toThrow();
    await started;
    controller.abort();
    await rejected;
    await expect.poll(() => processExists(pid)).toBe(false);
    await expect(client.connectScreen()).rejects.toThrow("unavailable");
    expect(client.describe().capabilities.graphical).toBe(false);
  });
});

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const item of items) values.push(item);
  return values;
}

function processExists(pid: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it.each([1, 5 * 60_000, 15 * 60_000, 60 * 60_000])(
  "keeps the native transport open beyond a %s ms command deadline",
  (timeoutMs) => {
    expect(
      hostComputerDeadlineMs({
        method: "execute",
        botId: "bot",
        command: { argv: ["command"], timeoutMs },
      }),
    ).toBe(timeoutMs + 30_000);
  },
);

it("keeps native transport open throughout an adaptive search without changing its initial deadline", () => {
  expect(hostComputerDeadlineMs({ method: "execute", botId: "bot", command: {
    argv: ["rg", "-n", "pattern", "src"], timeoutMs: 45_000,
    searchProgress: { maxMs: 180_000, roots: ["src"] },
  } })).toBe(210_000);
});

it.each([
  [429, undefined, "queue is full"],
  [413, undefined, "too large"],
  [401, undefined, "session or computer permission"],
  [409, "desktop_disconnected", "paired PC is disconnected"],
  [409, "desktop_connection_changed", "connection changed"],
  [409, undefined, "bridge could not accept"],
] as const)("reports PC transport failures accurately without replaying (%s/%s)",async(status,code,message)=>{
  const transport=vi.fn(async()=>new Response("private backend diagnostics",{status,headers:code?{"x-mycellios-desktop-error":code}:{}}));
  const client=new HostComputerSandbox("","",transport);
  await expect(client.environment({id:"host",botId:"test-bot",kind:"desktop",providerRef:"/home"},context)).rejects.toThrow(message);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("drains a completed result instead of cancelling the relay before the PC acknowledges it", async () => {
  let cancelled = false;
  const encoder = new TextEncoder();
  const transport = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ value: { platform: "win32", home: "", shell: "" } }) + "\n" + JSON.stringify({ done: true }) + "\n"));
      // The relay closes only after the PC's final acknowledgement arrives.
      setTimeout(() => controller.close(), 20);
    },
    cancel() { cancelled = true; },
  })));
  const client = new HostComputerSandbox("", "", transport);
  await expect(client.environment({ id: "host", botId: "test-bot", kind: "desktop", providerRef: "/home" }, context))
    .resolves.toMatchObject({ platform: "win32" });
  expect(cancelled).toBe(false);
});

it("answers a turn's environment without reading the PC's CLI engines, which the picker still gets", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-host-engines-")));
  const nativeEngineState = vi.fn(async () => ({ engines: ["codex" as const], signedOut: [], desktopQuotaContinuation: true as const }));
  const nativeEngines = vi.fn(async () => ["codex" as const]);
  const agentRuntime = {
    describe: () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: true, scripted: true } }),
    abort: vi.fn(), async *run() {}, nativeEngineState, nativeEngines,
  };
  const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", agentRuntime });
  const client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
  const scoped = { ...context, botId: "test-bot" };
  try {
    server.setEnabled(true);
    const environment = await client.environment({ id: "host", botId: "test-bot", kind: "desktop", providerRef: root }, scoped);
    expect(environment).toMatchObject({ chunkedWrites: true });
    expect(environment).not.toHaveProperty("nativeEngines");
    expect(nativeEngineState).not.toHaveBeenCalled();
    expect(nativeEngines).not.toHaveBeenCalled();
    expect(await client.nativeEngineState(scoped)).toMatchObject({ engines: ["codex"], desktopQuotaContinuation: true });
    expect(nativeEngineState).toHaveBeenCalledOnce();
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

it("offers agentWarm in the environment and warms the runtime without touching a Mico folder", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-host-warm-")));
  const warm = vi.fn(async () => { throw new Error("warm-up failed"); });
  const agentRuntime = {
    describe: () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: true, scripted: true } }),
    abort: vi.fn(), async *run() {}, warm,
  };
  const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", agentRuntime });
  const client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
  const computer = { id: "host", botId: "test-bot", kind: "desktop" as const, providerRef: root };
  const scoped = { ...context, botId: "test-bot" };
  try {
    server.setEnabled(true);
    expect(await client.environment(computer, scoped)).toMatchObject({ agentWarm: 1 });
    const before = await readdir(root);
    // A failed warm-up is only a cold start: the request still succeeds.
    await expect(client.warmAgent(computer, scoped, { agentEngine: "claude" })).resolves.toBeUndefined();
    expect(warm).toHaveBeenCalledWith({ agentEngine: "claude" });
    expect(await readdir(root)).toEqual(before);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

it("signs the PC's CLIs in only with local consent and passes on only a checked answer", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-host-account-")));
  const nativeEngineAccount = vi.fn().mockResolvedValue({ status: "device", userCode: "ABCD-1234", verificationUrl: "https://auth.example.test/device" });
  const agentRuntime = {
    describe: () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: true, scripted: true } }),
    abort: vi.fn(), async *run() {},
    nativeEngineState: async () => ({ engines: ["codex" as const], signedOut: ["codex" as const], account: true }),
    nativeEngineAccount,
    nativeEngineUsage: vi.fn().mockResolvedValueOnce({ codex: { credentialId: "native:codex", provider: "openai-codex", label: "ChatGPT",
      authKind: "oauth", status: "available", plan: null, windows: [], checkedAt: "2026-11-25T08:00:00.000Z",
      measuredAt: "2026-11-25T08:00:00.000Z", retryAt: null, reason: null } })
      .mockResolvedValueOnce({ codex: { credentialId: "native:codex", accountId: "private" } }),
  };
  const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", agentRuntime });
  const client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
  const scoped = { ...context, botId: "test-bot" };
  const signIn = { action: "signIn", engine: "codex", flow: "device" } as const;
  try {
    await expect(client.nativeEngineAccount(scoped, signIn)).rejects.toThrow();
    expect(nativeEngineAccount).not.toHaveBeenCalled();
    server.setEnabled(true);
    expect(await client.nativeEngineState(scoped)).toMatchObject({ engines: ["codex"], signedOut: ["codex"], account: true });
    await expect(client.nativeEngineAccount(scoped, signIn)).resolves.toEqual({
      status: "device", userCode: "ABCD-1234", verificationUrl: "https://auth.example.test/device" });
    expect(nativeEngineAccount).toHaveBeenCalledWith(signIn);
    nativeEngineAccount.mockResolvedValueOnce({ status: "device", userCode: "x", verificationUrl: "http://plain.example.test" });
    await expect(client.nativeEngineAccount(scoped, signIn)).rejects.toThrow("invalid sign-in answer");
    // Plan usage passes on only a well-formed allowlisted reading.
    expect((await client.nativeEngineUsage(scoped)).codex).toMatchObject({ credentialId: "native:codex", label: "ChatGPT" });
    expect(await client.nativeEngineUsage(scoped)).toEqual({});
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

it("installs a missing CLI only with local consent and passes on only a checked answer", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-host-install-")));
  const nativeEngineInstall = vi.fn().mockResolvedValue({ status: "installing" });
  const release = { engine: "claude" as const, version: "2.1.326", source: "npm" as const,
    package: "@anthropic-ai/claude-code-win32-x64", bytes: 174_663_115 };
  const agentRuntime = {
    describe: () => ({ id: "fixture", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, tools: true, compaction: true, scripted: true } }),
    abort: vi.fn(), async *run() {},
    nativeEngineState: async () => ({ engines: ["codex" as const], signedOut: [], install: true,
      installable: [release],
      installs: [{ engine: "claude" as const, state: "downloading" as const, receivedBytes: 10, totalBytes: 174_663_115 }] }),
    nativeEngineInstall,
  };
  const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", agentRuntime });
  const client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
  const scoped = { ...context, botId: "test-bot" };
  try {
    await expect(client.nativeEngineInstall(scoped, { engine: "claude" })).rejects.toThrow();
    expect(nativeEngineInstall).not.toHaveBeenCalled();
    server.setEnabled(true);
    expect(await client.nativeEngineState(scoped)).toMatchObject({ engines: ["codex"], install: true, installable: [release],
      installs: [{ engine: "claude", state: "downloading", receivedBytes: 10, totalBytes: 174_663_115 }] });
    await expect(client.nativeEngineInstall(scoped, { engine: "claude" })).resolves.toEqual({ status: "installing" });
    expect(nativeEngineInstall).toHaveBeenCalledWith({ engine: "claude" });
    nativeEngineInstall.mockResolvedValueOnce({ status: "installed", path: "/private/store" });
    await expect(client.nativeEngineInstall(scoped, { engine: "claude" })).resolves.toEqual({ status: "installed" });
    nativeEngineInstall.mockResolvedValueOnce({ status: "copied" });
    await expect(client.nativeEngineInstall(scoped, { engine: "claude" })).rejects.toThrow("invalid install answer");
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});


it("sends the checkpoint hint only on an explicit run status probe", async () => {
  const requests: unknown[] = [];
  const client = new HostComputerSandbox("", "", async input => {
    requests.push(hostComputerRequest.parse(input));
    return new Response('{"value":{"nativeEngines":[]}}\n{"done":true}\n');
  });
  const scoped = { ...context, botId: "bot", runId: "saved" };
  await client.nativeEngineState(scoped);
  await client.nativeEngineState({ ...scoped, resumeQuotaCheckpoint: true });
  expect(requests[0]).not.toHaveProperty("resumeQuotaCheckpoint");
  expect(requests[1]).toMatchObject({ method: "environment", runId: "saved", resumeQuotaCheckpoint: true });
});
