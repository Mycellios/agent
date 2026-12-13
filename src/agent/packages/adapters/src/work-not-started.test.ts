import { beforeEach, describe, expect, it, vi } from "vitest";

const claim = vi.hoisted(() => vi.fn());
const noticeOpen = vi.hoisted(() => vi.fn());
vi.mock("@mycellios/db", () => ({ claimNotStartedWork: claim, notStartedNoticeOpen: noticeOpen }));

import { notStartedNoticeText, sweepNotStartedWork } from "./work-not-started.js";

const notice = {
  spaceId: "space",
  userId: "owner",
  taskId: "child",
  parentBotId: "mico",
  parentThreadId: "main",
  workerName: "MAC",
  title: "Resolve the invoices",
  woke: true,
};

function deps(deliver = vi.fn(async () => "delivered" as const)) {
  return {
    prisma: {} as never,
    jobs: { enqueue: vi.fn(async () => undefined) },
    notifications: { deliver, send: vi.fn(), describe: vi.fn() },
    now: new Date("2026-12-06T12:00:00Z"),
  };
}

describe("delegated work that has not started", () => {
  beforeEach(() => {
    claim.mockReset();
    noticeOpen.mockReset().mockResolvedValue(true);
  });

  it("starts the wake and sends one not_started notice that opens the request's chat", async () => {
    claim.mockResolvedValue({ runIds: ["wake-run"], notices: [notice] });
    const sweep = deps();
    expect(await sweepNotStartedWork(sweep)).toEqual({ woke: 1, notified: 1 });
    expect(sweep.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ keepExisting: true }));
    expect(JSON.stringify(vi.mocked(sweep.jobs.enqueue).mock.calls[0])).toContain("wake-run");
    expect(sweep.notifications.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "not_started",
        workNotStarted: { taskId: "child" },
        requestId: "child",
        botId: "mico",
        threadId: "main",
        title: "MAC has not started",
      }),
      expect.objectContaining({ userId: "owner", spaceId: "space", botId: "mico" }),
    );
  });

  it("keeps the claim when every channel is unreachable", async () => {
    claim.mockResolvedValue({ runIds: [], notices: [notice] });
    const sweep = deps(vi.fn(async () => {
      throw new Error("offline");
    }));
    expect(await sweepNotStartedWork(sweep)).toEqual({ woke: 0, notified: 0 });
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it("drops a notice when work starts or enters a known hold before delivery", async () => {
    claim.mockResolvedValue({ runIds: [], notices: [notice] });
    noticeOpen.mockResolvedValue(false);
    const sweep = deps();
    expect(await sweepNotStartedWork(sweep)).toEqual({ woke: 0, notified: 0 });
    expect(sweep.notifications.deliver).not.toHaveBeenCalled();
  });

  it("opens a task conversation of the Mico as one", async () => {
    claim.mockResolvedValue({ runIds: [], notices: [{ ...notice, taskConversation: true }] });
    const sweep = deps();
    await sweepNotStartedWork(sweep);
    expect(sweep.notifications.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ taskThreadId: "main", taskConversation: true }),
      expect.anything(),
    );
  });

  it("names the task only in the preview text", () => {
    expect(notStartedNoticeText(notice).body).toContain("Resolve the invoices");
    expect(notStartedNoticeText({ workerName: " ", title: undefined })).toEqual({
      title: "A Mico has not started",
      body: "A delegated task has waited 10 minutes. Open the chat to stop, reassign or cancel it.",
    });
  });
});
