import { describe, expect, it, vi } from "vitest";
import { assignmentReader } from "./centinela-pre-reader.js";

const g = { connection: "test", qaRunId: "run", challenge: "challenge" };
const query = { qaRunId: g.qaRunId, challenge: g.challenge };
const signal = new AbortController().signal;
describe("private PRE reader", () => {
  it("consumes the only read before awaiting a response", async () => {
    const request = vi.fn(async () => ({ content: [] }));
    const abort = vi.fn();
    const reader = assignmentReader(g, request, abort);
    const first = reader.call(g, "jarvis_qa_assignment", query, signal);
    await expect(reader.call(g, "jarvis_qa_assignment", query, signal)).rejects.toThrow();
    await first;
    expect(abort).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("accepts only the explicit denial on the original connection after revoke", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ connection: g.connection, revoked: true })
      .mockResolvedValueOnce({ connection: g.connection, status: 403, reason: "unknown" });
    const reader = assignmentReader(g, request, vi.fn());
    await reader.revoke(g, signal);
    await expect(reader.call(g, "jarvis_qa_assignment", query, signal)).rejects.toThrow();
    expect(request.mock.calls.map(([message]) => message.operation)).toEqual(["revoke", "read"]);
  });
});

it("denies capture, foreign scope, extra arguments and another tool before dispatch", async () => {
  for (const [tool, args] of [
    ["other", query],
    ["jarvis_qa_assignment", { ...query, captureIndex: 0 }],
    ["jarvis_qa_assignment", { ...query, challenge: "other" }],
    ["jarvis_qa_assignment", { ...query, qaRunId: "other" }],
  ] as const) {
    const request = vi.fn();
    const abort = vi.fn();
    const reader = assignmentReader(g, request, abort);
    await expect(reader.call(g, tool as "jarvis_qa_assignment", args, signal)).rejects.toThrow();
    expect(abort).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  }
});

it("never retries a failed read or an uncertain revocation", async () => {
  const request = vi.fn().mockRejectedValue(new Error());
  const reader = assignmentReader(g, request, vi.fn());
  for (let i = 0; i < 2; i++)
    await expect(reader.call(g, "jarvis_qa_assignment", query, signal)).rejects.toThrow();
  for (let i = 0; i < 2; i++) await expect(reader.revoke(g, signal)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
