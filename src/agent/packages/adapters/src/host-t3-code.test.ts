import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ComputerRef } from "@mycellios/adapter-kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";

const context = {
  operationId: "test",
  traceId: "test",
  spaceId: "test",
  userId: "test",
  signal: new AbortController().signal,
};
const token = "ef".repeat(32);
const THREAD = "2c299fd5-aa34-4c74-b108-930c393d4963";
let root: string;
let server: Awaited<ReturnType<typeof startHostComputerServer>>;
let client: HostComputerSandbox;
let computer: ComputerRef;
const handle = vi.fn(async () => ({ ok: true as const, threads: [] }));

beforeEach(async () => {
  handle.mockClear();
  root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-t3-code-")));
  server = await startHostComputerServer({
    root,
    token,
    hostname: "127.0.0.1",
    t3Code: { handle },
  });
  client = new HostComputerSandbox(`http://127.0.0.1:${server.port}`, token);
  server.setEnabled(true);
  computer = await client.provision({ botId: "test-bot", homePath: "/unused" }, context);
});
afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

it("advertises and answers T3 Code only while the owner's opt-in on this PC is on", async () => {
  expect(server.t3CodeAvailable()).toBe(true);
  expect((await client.environment(computer, context))?.t3Code).toBeUndefined();
  expect(await client.t3Code(computer, { op: "threads" }, context)).toMatchObject({
    ok: false,
    code: "T3_CODE_OFF",
  });
  expect(handle).not.toHaveBeenCalled();
  server.setT3CodeAllowed(true);
  expect((await client.environment(computer, context))?.t3Code).toBe(1);
  expect(await client.t3Code(computer, { op: "read", threadId: THREAD }, context)).toEqual({
    ok: true,
    threads: [],
  });
  expect(handle).toHaveBeenCalledWith({ op: "read", threadId: THREAD }, expect.any(AbortSignal));
  server.setT3CodeAllowed(false);
  expect((await client.environment(computer, context))?.t3Code).toBeUndefined();
});

it("refuses requests that are not one of the four thread operations", async () => {
  server.setT3CodeAllowed(true);
  await expect(client.t3Code(computer, { op: "exec", command: "id" }, context)).rejects.toThrow();
  await expect(
    client.t3Code(computer, { op: "send", threadId: "../x", message: "hi" }, context),
  ).rejects.toThrow();
  expect(handle).not.toHaveBeenCalled();
});
