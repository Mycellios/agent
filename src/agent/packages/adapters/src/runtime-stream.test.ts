import type { AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { isStalledRunError, normalizeRunError } from "@mycellios/core";
import { CODEX_PERSISTENT_STALL_MS, RUN_STALL_IN_TOOL_MS, RUN_STALL_MS, RunStalledError, withRuntimeCleanup } from "./runtime-stream.js";

describe("executor runtime cleanup", () => {
  it.each(["cancelled", "lease lost", "pause", "consumer error"])(
    "settles runtime and tool work before ownership cleanup on %s",
    async (reason) => {
      const controller = new AbortController();
      const order: string[] = [];
      let finishTool!: () => void;
      const tool = new Promise<void>((resolve) => {
        finishTool = resolve;
      });
      controller.signal.addEventListener("abort", () => {
        order.push("abort");
      });
      async function* runtime(): AsyncIterable<AgentRuntimeEvent> {
        try {
          yield { type: "text", text: "started" };
        } finally {
          order.push("closing");
          await tool;
          order.push("settled");
        }
      }
      const consume = async () => {
        try {
          for await (const _event of withRuntimeCleanup(runtime(), controller)) {
            if (reason === "consumer error") throw new Error("consumer failed");
            if (reason === "lease lost") controller.abort();
            return;
          }
        } finally {
          order.push("release ownership");
        }
      };
      const consuming = consume().catch((error: Error) => error.message);
      await vi.waitFor(() => expect(order).toEqual(["abort", "closing"]));
      finishTool();
      expect(await consuming).toBe(reason === "consumer error" ? "consumer failed" : undefined);
      expect(order).toEqual(["abort", "closing", "settled", "release ownership"]);
    },
  );

  it("keeps the context usable for checkpoints after normal completion", async () => {
    const controller = new AbortController();
    async function* runtime(): AsyncIterable<AgentRuntimeEvent> {
      yield { type: "done" };
    }
    for await (const _event of withRuntimeCleanup(runtime(), controller)) {
      // Consume the runtime normally.
    }
    expect(controller.signal.aborted).toBe(false);
  });

  it("cancels tool work and closes the iterator after a runtime failure", async () => {
    const controller = new AbortController();
    const close = vi.fn(async () => {
      expect(controller.signal.aborted).toBe(true);
      return { done: true as const, value: undefined };
    });
    const events = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          throw new Error("runtime failed");
        },
        return: close,
      }),
    };
    const consume = async () => {
      for await (const _event of withRuntimeCleanup(events, controller)) {
      }
    };
    await expect(consume()).rejects.toThrow("runtime failed");
    expect(close).toHaveBeenCalledOnce();
  });

  it("ends a silent runtime as stalled, aborts its tools and never waits for a stuck return", async () => {
    const controller = new AbortController();
    const close = vi.fn(() => new Promise<IteratorResult<AgentRuntimeEvent>>(() => undefined));
    let sent = 0;
    const events = {
      [Symbol.asyncIterator]: () => ({
        next: () => sent++ === 0
          ? Promise.resolve({ done: false as const, value: { type: "text", text: "Looking." } as AgentRuntimeEvent })
          : new Promise<IteratorResult<AgentRuntimeEvent>>(() => undefined),
        return: close,
      }),
    };
    const seen: AgentRuntimeEvent[] = [];
    const limitMs = vi.fn((last: AgentRuntimeEvent | undefined) => (last ? 20 : 1_000));
    const consume = async () => {
      for await (const event of withRuntimeCleanup(events, controller, { limitMs, recheckMs: 5 })) seen.push(event);
    };
    const error = await consume().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RunStalledError);
    expect((error as RunStalledError).limitMs).toBe(20);
    expect(seen).toEqual([{ type: "text", text: "Looking." }]);
    expect(controller.signal.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps waiting while the limit is lifted and measures from the last event", async () => {
    const controller = new AbortController();
    let paused = true;
    let release!: () => void;
    async function* runtime(): AsyncIterable<AgentRuntimeEvent> {
      yield { type: "tool", name: "shell", args: {}, executionId: "call-1" };
      await new Promise<void>((resolve) => { release = resolve; });
      yield { type: "done" };
    }
    const watch = { limitMs: () => (paused ? null : 10_000), recheckMs: 5 };
    const consume = async () => {
      const seen: string[] = [];
      for await (const event of withRuntimeCleanup(runtime(), controller, watch)) seen.push(event.type);
      return seen;
    };
    const consuming = consume();
    await new Promise((resolve) => setTimeout(resolve, 40));
    paused = false;
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect(await consuming).toEqual(["tool", "done"]);
    expect(controller.signal.aborted).toBe(false);
  });

  it("keeps persistent Codex alive for a full day and aborts after 25 hours of silence", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const hour = 60 * 60_000;
    async function* runtime(): AsyncIterable<AgentRuntimeEvent> {
      yield { type: "text", text: "Working." };
      await new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve()));
    }
    try {
      const watch = { limitMs: () => CODEX_PERSISTENT_STALL_MS, recheckMs: hour };
      const consume = async () => {
        for await (const _event of withRuntimeCleanup(runtime(), controller, watch)) { /* consume */ }
      };
      const result = consume().catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(25 * hour - 1);
      expect(controller.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toMatchObject({ name: "RunStalledError", limitMs: 25 * hour });
      expect(controller.signal.aborted).toBe(true);
      expect(isStalledRunError(new RunStalledError(CODEX_PERSISTENT_STALL_MS).message)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a stall as its own kind, with the minutes it waited", () => {
    const short = new RunStalledError(RUN_STALL_MS).message;
    const long = new RunStalledError(RUN_STALL_IN_TOOL_MS).message;
    expect(short).toMatch(/^Mycellios stopped this turn after 15 minutes without progress\./);
    expect(long).toContain("after 60 minutes");
    expect(isStalledRunError(short)).toBe(true);
    expect(isStalledRunError("The model provider returned an error.")).toBe(false);
    expect(normalizeRunError(short)).toMatchObject({
      kind: "stalled",
      summary: "Mycellios stopped this turn after 15 minutes without progress. Check what it already did before continuing.",
    });
  });
});
