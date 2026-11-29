import { afterEach, expect, it, vi } from "vitest";
import { HOST_ENVIRONMENT_GRACE_MS, HOST_ENVIRONMENT_REUSE_MS, HostComputerSandbox } from "./host-computer-sandbox.js";
import type { AdapterContext, ComputerRef } from "@mycellios/adapter-kit";

const computer = { id: "pc", botId: "mico-1", kind: "desktop", providerRef: "pc" } as ComputerRef;
const context = { signal: new AbortController().signal } as AdapterContext;

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function sandbox(answers: Array<() => Promise<unknown>>) {
  const host = new HostComputerSandbox("", "");
  const one = vi.spyOn(host as unknown as { one: () => Promise<unknown> }, "one")
    .mockImplementation(() => answers.shift()!());
  return { host, one };
}

it("answers a late PC from its last environment and keeps the fresh one for next time", async () => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  const { host, one } = sandbox([
    async () => ({ shell: "bash", home: "/a" }),
    () => new Promise((resolve) => { release = resolve; }),
    async () => ({ shell: "zsh", home: "/b" }),
  ]);
  expect(await host.environment(computer, context)).toMatchObject({ shell: "bash" });
  const late = host.environment(computer, context);
  await vi.advanceTimersByTimeAsync(HOST_ENVIRONMENT_GRACE_MS);
  // The turn goes on with the saved answer instead of waiting for the relay.
  expect(await late).toMatchObject({ shell: "bash" });
  release({ shell: "fish", home: "/c" });
  await vi.advanceTimersByTimeAsync(0);
  // The late answer replaced the saved one; a quick answer is always used as is.
  expect(await host.environment(computer, context)).toMatchObject({ shell: "zsh" });
  expect(one).toHaveBeenCalledTimes(3);
});

it("waits for the PC when nothing recent is saved, and forgets the saved answer after a failure", async () => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  const { host } = sandbox([
    async () => ({ shell: "bash" }),
    async () => { throw new Error("offline"); },
    () => new Promise((resolve) => { release = resolve; }),
  ]);
  await host.environment(computer, context);
  await expect(host.environment(computer, context)).rejects.toThrow("offline");
  // After the failure nothing stands in: the next turn waits for the real answer.
  let settled = false;
  const waiting = host.environment(computer, context).then((value) => { settled = true; return value; });
  await vi.advanceTimersByTimeAsync(HOST_ENVIRONMENT_GRACE_MS * 3);
  expect(settled).toBe(false);
  release({ shell: "pwsh" });
  expect(await waiting).toMatchObject({ shell: "pwsh" });
});

it("does not reuse an answer older than the reuse window", async () => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  const { host } = sandbox([
    async () => ({ shell: "bash" }),
    () => new Promise((resolve) => { release = resolve; }),
  ]);
  await host.environment(computer, context);
  vi.advanceTimersByTime(HOST_ENVIRONMENT_REUSE_MS + 1);
  let settled = false;
  const waiting = host.environment(computer, context).then((value) => { settled = true; return value; });
  await vi.advanceTimersByTimeAsync(HOST_ENVIRONMENT_GRACE_MS * 3);
  expect(settled).toBe(false);
  release({ shell: "zsh" });
  expect(await waiting).toMatchObject({ shell: "zsh" });
});

it("warms only a PC whose last answer offered agentWarm, without the run id", async () => {
  const { host, one } = sandbox([
    async () => ({ shell: "bash" }),
    async () => ({ shell: "bash", agentWarm: 1 }),
    async () => ({ ok: true }),
  ]);
  // Nothing known about this PC yet, then a PC that did not offer it: no request either time.
  await host.warmAgent(computer, { ...context, runId: "run-1" }, { agentEngine: "codex" });
  await host.environment(computer, context);
  await host.warmAgent(computer, { ...context, runId: "run-1" }, { agentEngine: "codex" });
  expect(one).toHaveBeenCalledTimes(1);
  await host.environment(computer, context);
  await host.warmAgent(computer, { ...context, runId: "run-1" }, { agentEngine: "not-an-engine" });
  expect(one).toHaveBeenCalledTimes(3);
  const [request, warmContext] = one.mock.calls[2] as unknown as [Record<string, unknown>, AdapterContext];
  expect(request).toEqual({ method: "agentWarm", botId: "mico-1" });
  expect(warmContext.runId).toBeUndefined();
});
