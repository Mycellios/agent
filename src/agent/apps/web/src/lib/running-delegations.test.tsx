// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { useRunningDelegations } from "./running-delegations";

describe("useRunningDelegations", () => {
  it("lists the work in progress and stops it at its current revision", async () => {
    const tasks = {
      overview: vi.fn(async () => [
        { taskId: "t1", botId: "b1", status: "running", updatedAt: "2026-12-25T10:00:00.000Z", taskThreadId: "th1" },
        { taskId: "t2", botId: "b1", status: "completed", updatedAt: "2026-12-25T10:00:00.000Z" },
      ]),
      work: vi.fn(async () => [{ id: "t1", parentTaskId: "root", expectedResult: "Check the mail\nDetails", delegationRevision: 3, paused: false }]),
      controlWork: vi.fn(async () => ({})),
    };
    const clientFor = () => ({ tasks }) as never;
    const spaces = ["s1", "s1"];
    let current!: ReturnType<typeof useRunningDelegations>;
    function Probe() {
      current = useRunningDelegations(clientFor, spaces);
      return null;
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe />));
    expect(current.rows).toHaveLength(1);
    expect(current.rows[0]).toMatchObject({ taskId: "t1", title: "Check the mail", threadId: "th1", revision: 3 });
    expect(tasks.overview).toHaveBeenCalledTimes(1);
    await act(() => current.control(current.rows[0]!, "pause"));
    expect(tasks.controlWork).toHaveBeenCalledWith({ taskId: "t1", expectedRevision: 3, action: "pause" });
    act(() => root.unmount());
  });
});
