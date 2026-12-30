// @vitest-environment jsdom
import type { InboxTask } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { useTaskInbox } from "./use-task-inbox";

const api = { available: vi.fn(), list: vi.fn(), start: vi.fn() },
  client = { taskInbox: api } as unknown as RpcClient;
const item: InboxTask = {
  id: "item",
  botId: "a",
  threadId: "private",
  title: "Do this",
  runId: "run",
  status: "queued",
  error: null,
  progress: null,
  unread: false,
  archivedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
let root: ReturnType<typeof createRoot>, state: ReturnType<typeof useTaskInbox>;
function Probe({ scope }: { scope: string }) {
  state = useTaskInbox(client, scope, "a");
  return null;
}
async function mount(scope = "owner/space") {
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe scope={scope} />));
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
  api.available.mockResolvedValue({ enabled: true });
  api.list.mockResolvedValue([]);
  api.start.mockResolvedValue(item);
  await mount();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("keeps the six-second undo window without sending and restores text and attachments", async () => {
  await act(async () => {
    state.setDraft("Do this");
  });
  await act(async () => state.start(undefined, ["file"]));
  await act(async () => state.reassignPending("b"));
  expect(state.pending?.botId).toBe("a");
  await act(async () => vi.advanceTimersByTimeAsync(5999));
  expect(api.start).not.toHaveBeenCalled();
  let restored: ReturnType<typeof state.undo>;
  await act(async () => {
    restored = state.undo();
  });
  expect(restored!.artifactIds).toEqual(["file"]);
  expect(state.draft).toBe("Do this");
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.start).not.toHaveBeenCalled();
});
it("starts once after the undo deadline and uses the selected Mico", async () => {
  await act(async () => state.start("Do this"));
  await act(async () => state.reassignPending("b"));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(api.start).toHaveBeenCalledTimes(1);
  expect(api.start.mock.calls[0]![0]).toMatchObject({
    botId: "b",
    text: "Do this",
    clientNonce: expect.any(String),
  });
  expect(state.receipt?.id).toBe(item.id);
});
it("retains an ambiguous nonce across reopening and does not automatically retry", async () => {
  api.start.mockRejectedValueOnce(new Error("Connection lost"));
  await act(async () => state.start("Do this"));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  const first = api.start.mock.calls[0]![0];
  expect(state.pending?.phase).toBe("uncertain");
  await act(async () => root.unmount());
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(20000));
  expect(api.start).toHaveBeenCalledTimes(1);
  await act(async () => state.retry());
  expect(api.start.mock.calls[1]![0]).toEqual(first);
  expect(state.pending).toBeNull();
});
it("restores a definitively refused request as a draft instead of reporting a task", async () => {
  api.start.mockRejectedValueOnce(
    Object.assign(new Error("Model required"), { code: "BAD_REQUEST" }),
  );
  await act(async () => state.start("Do this"));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(state.pending).toBeNull();
  expect(state.draft).toBe("Do this");
  expect(state.receipt).toBeNull();
  expect(state.error).toContain("Model required");
  await act(async () => state.setDraft("Updated task"));
  expect(state.error).toBe("");
});
it("commits an authorized pending start when leaving the page", async () => {
  await act(async () => state.start("Do this"));
  await act(async () => root.unmount());
  expect(api.start).toHaveBeenCalledTimes(1);
  await mount();
});
it("recovers a refused pending send after leaving the page", async () => {
  api.start.mockRejectedValueOnce(
    Object.assign(new Error("Model required"), { code: "BAD_REQUEST" }),
  );
  await act(async () => state.start("Keep this task"));
  await act(async () => root.unmount());
  await mount();
  expect(state.pending).toBeNull();
  expect(state.draft).toBe("Keep this task");
  expect(api.start).toHaveBeenCalledTimes(1);
});
it("starts a task at once when it is opened during its undo window, and only once", async () => {
  await act(async () => state.start("Do this"));
  let opened: Promise<InboxTask | null>;
  await act(async () => {
    opened = state.startNow();
  });
  expect(api.start).toHaveBeenCalledTimes(1);
  expect(await opened!).toEqual(item);
  expect(state.pending).toBeNull();
  expect(state.receipt?.id).toBe(item.id);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.start).toHaveBeenCalledTimes(1);
});
it("waits for a start already on its way instead of sending it again", async () => {
  let finish: (task: InboxTask) => void = () => {};
  api.start.mockReturnValueOnce(new Promise<InboxTask>((resolve) => {
    finish = resolve;
  }));
  await act(async () => state.start("Do this"));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(state.pending?.phase).toBe("sending");
  let opened: Promise<InboxTask | null>;
  await act(async () => {
    opened = state.startNow();
  });
  await act(async () => finish(item));
  expect(await opened!).toEqual(item);
  expect(api.start).toHaveBeenCalledTimes(1);
});
it.each(["accepted", "refused", "disconnected"] as const)(
  "rejoins the same sending task on return and reflects a late %s result",
  async (outcome) => {
    let finish!: () => void;
    api.start.mockReturnValueOnce(
      new Promise<InboxTask>((resolve, reject) => {
        finish = () => {
          if (outcome === "accepted") resolve(item);
          else if (outcome === "refused")
            reject(Object.assign(new Error("Refused"), { code: "BAD_REQUEST" }));
          else reject(new TypeError("Failed to fetch"));
        };
      }),
    );
    await act(async () => state.start("Do this", ["agenda"]));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    const original = api.start.mock.calls[0]![0];
    await act(async () => root.unmount());
    await mount();
    try {
      expect(state.pending?.phase).toBe("sending");
      expect(state.busy).toBe(true);
      expect(state.files.map((file) => file.id)).toEqual(["agenda"]);
      await act(async () => state.retry());
      expect(api.start).toHaveBeenCalledOnce();
    } finally {
      await act(async () => finish());
    }
    expect(state.busy).toBe(false);
    if (outcome === "accepted") {
      expect(state.receipt).toEqual(item);
      expect(state.pending).toBeNull();
      expect(state.files).toEqual([]);
    } else if (outcome === "refused") {
      expect(state.pending).toBeNull();
      expect(state.draft).toBe("Do this");
      expect(state.files.map((file) => file.id)).toEqual(["agenda"]);
      expect(state.error).toBeTruthy();
    } else {
      expect(state.pending?.phase).toBe("uncertain");
      expect(state.pending?.artifactIds).toEqual(["agenda"]);
      expect(api.start).toHaveBeenCalledOnce();
      await act(async () => {
        state.retry();
        state.retry();
      });
      expect(api.start).toHaveBeenCalledTimes(2);
      expect(api.start.mock.calls[1]![0]).toEqual(original);
      expect(state.receipt).toEqual(item);
    }
  },
);

it("does not leave the task locked when its start never answers or accept the late reply as a second task", async () => {
  let finish!: (value: InboxTask) => void;
  api.start.mockReturnValueOnce(
    new Promise<InboxTask>((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => state.start("Do this", ["agenda"]));
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  const [first, options] = api.start.mock.calls[0]!;
  expect(state.busy).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(state.pending?.phase).toBe("uncertain");
  expect(state.busy).toBe(false);
  expect(options?.signal.aborted).toBe(true);
  expect(api.start).toHaveBeenCalledOnce();
  await act(async () => state.retry());
  expect(api.start.mock.calls[1]![0]).toEqual(first);
  expect(state.receipt?.id).toBe(item.id);
  await act(async () => finish({ ...item, id: "stale" }));
  expect(state.receipt?.id).toBe(item.id);
  expect(state.items).toEqual([item]);
});

it("keeps another Space independent while the first task is in flight", async () => {
  let finish!: (value: InboxTask) => void;
  api.start.mockReturnValueOnce(
    new Promise<InboxTask>((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => state.start("Only here"));
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  await act(async () => root.unmount());
  await mount("owner/other-space");
  expect(state.pending).toBeNull();
  expect(state.busy).toBe(false);
  await act(async () => state.setDraft("Another task"));
  await act(async () => finish(item));
  expect(state.receipt).toBeNull();
  expect(state.draft).toBe("Another task");
  expect(api.start).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "keeps the selected recipient when the server refuses a reassigned task (leave: %s)",
  async (leave) => {
    api.start.mockRejectedValueOnce(Object.assign(new Error("Refused"), { code: "FORBIDDEN" }));
    await act(async () => state.start("Keep the destination"));
    await act(async () => state.reassignPending("b"));
    if (leave) {
      await act(async () => root.unmount());
      await mount();
    } else await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(api.start.mock.calls[0]![0].botId).toBe("b");
    expect(state.draft).toBe("Keep the destination");
    expect(state.botId).toBe("b");
    expect(state.pending).toBeNull();
    expect(api.start).toHaveBeenCalledOnce();
  },
);

it("shows the files still attached to a recovered request without storing their names", async () => {
  api.start.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () =>
    state.setFiles([
      { id: "one", name: "sensitive.txt" },
      { id: "two", name: "second.txt" },
    ]),
  );
  await act(async () => state.start("Review", ["one", "two"]));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(JSON.stringify(localStorage)).not.toContain("sensitive.txt");
  await act(async () => root.unmount());
  await mount();
  expect(state.pending?.phase).toBe("uncertain");
  expect(state.files.map((file) => file.id)).toEqual(["one", "two"]);
  expect(new Set(state.files.map((file) => file.name)).size).toBe(2);
  api.start.mockRejectedValueOnce(Object.assign(new Error("Refused"), { code: "BAD_REQUEST" }));
  await act(async () => state.retry());
  expect(state.draft).toBe("Review");
  expect(state.files.map((file) => file.id)).toEqual(["one", "two"]);
  expect(api.start.mock.calls[1]![0]).toEqual(api.start.mock.calls[0]![0]);
});

it("opens nothing when no task is waiting to start", async () => {
  await expect(state.startNow()).resolves.toBeNull();
  expect(api.start).not.toHaveBeenCalled();
});
