import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentHomeStore, ComputerRef, JobPublisher } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkpointDesktopComputerIfIdle } from "./computer-idle.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";

/**
 * The background copy of a PC's workspace against the real PC-side server, not a stub: the
 * job has no run of its own, so it must satisfy the server's isolated-task guard the same way
 * the copy inside the turn did (by naming the turn that changed the PC).
 */
const token = "cd".repeat(32);
const context = {
  operationId: "test",
  traceId: "test",
  spaceId: "space",
  userId: "user",
  signal: new AbortController().signal,
};

async function filesIn(dir: string, base = dir): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(found, await filesIn(full, base));
    else found[path.relative(base, full).split(path.sep).join("/")] = await readFile(full, "utf8");
  }
  return found;
}

describe("background PC workspace copy against the real PC server", () => {
  let root: string;
  let projectFolder: string;
  let server: Awaited<ReturnType<typeof startHostComputerServer>>;
  let client: HostComputerSandbox;
  let computer: ComputerRef;
  let saved: Array<Record<string, string>>;
  let enqueue: ReturnType<typeof vi.fn>;
  const sink = createTestSink();

  beforeEach(async () => {
    sink.events.length = 0;
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-checkpoint-test-")));
    projectFolder = path.join(root, "task-project");
    await mkdir(projectFolder);
    server = await startHostComputerServer({ root, token, hostname: "127.0.0.1" });
    server.setEnabled(true);
    client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
    computer = await client.provision({ botId: "bot-1", homePath: "/unused" }, context);
    // What a turn's shell and file tools left on the PC.
    await client.writeFile(computer, { path: "notes/result.txt", content: Buffer.from("made on the PC") }, context);
    await client.writeFile(computer, { path: "video/frames.txt", content: Buffer.from("many frames") }, context);
    saved = [];
    enqueue = vi.fn(async () => undefined);
  });

  afterEach(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  function deps() {
    const row: Record<string, unknown> = {
      id: "computer-1",
      homeKey: computer.botId,
      homeRevision: "rev-before",
      providerRef: computer.providerRef,
      kind: "desktop",
      scope: "dedicated",
      state: "running",
      spaceId: "space",
      userId: "user",
      controlHolder: "none",
      controlLeaseId: null,
      controlLeaseExpiresAt: null,
      updatedAt: new Date(),
    };
    const prisma = {
      computer: {
        findUnique: vi.fn(async () => ({ ...row })),
        updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      run: { findFirst: vi.fn(async () => null) },
    };
    const home = {
      exportHome: vi.fn(async function* () {}),
      commit: vi.fn(async (_key: string, staging: string) => {
        saved.push(await filesIn(staging));
        return "rev-saved";
      }),
    };
    return {
      row,
      deps: {
        prisma: prisma as unknown as PrismaClient,
        sandbox: client,
        home: home as unknown as AgentHomeStore,
        jobs: { enqueue } as unknown as JobPublisher,
      },
    };
  }

  const bindIsolatedTask = (primaryRuns: string[]) =>
    server.bindTaskProject(
      "task-session-1",
      computer.botId,
      projectFolder,
      async () => undefined,
      undefined,
      async (runId) => primaryRuns.includes(runId),
    );

  it("saves what the turn left on the PC, through the real server", async () => {
    const { deps: d, row } = deps();

    await checkpointDesktopComputerIfIdle(d, { computerId: "computer-1", botId: "bot-1", runId: "run-1" });

    expect(saved).toEqual([{ "notes/result.txt": "made on the PC", "video/frames.txt": "many frames" }]);
    expect(row.homeRevision).toBe("rev-saved");
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("is admitted while the Mico has an isolated task, because it names the turn's run", async () => {
    await bindIsolatedTask(["run-1"]);
    const { deps: d, row } = deps();

    await checkpointDesktopComputerIfIdle(d, { computerId: "computer-1", botId: "bot-1", runId: "run-1" });

    expect(saved).toHaveLength(1);
    expect(row.homeRevision).toBe("rev-saved");
  });

  it("is refused by the server's isolated-task guard without the turn's run (why the job carries it)", async () => {
    await bindIsolatedTask(["run-1"]);
    const { deps: d, row } = deps();

    await checkpointDesktopComputerIfIdle(d, { computerId: "computer-1", botId: "bot-1" });

    expect(saved).toEqual([]);
    expect(row.homeRevision).toBe("rev-before");
    expect(sink.events).toContainEqual(
      expect.objectContaining({ level: "warn", message: "computer.checkpoint_deferred" }),
    );
  });

  it("is refused for a run that is not the Mico's primary run", async () => {
    await bindIsolatedTask(["another-run"]);
    const { deps: d, row } = deps();

    await checkpointDesktopComputerIfIdle(d, { computerId: "computer-1", botId: "bot-1", runId: "run-1" });

    expect(saved).toEqual([]);
    expect(row.homeRevision).toBe("rev-before");
  });
});
