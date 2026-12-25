// @vitest-environment jsdom
import type { AwaitingReplies as AwaitingRepliesData } from "@mycellios/contracts";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));
const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@mycellios/ui-web/hooks/use-mobile", () => ({ useIsMobile: () => viewport.mobile }));
vi.mock("@mycellios/ui-web", () => ({
  DEFAULT_BOT_AVATAR_COLOR: "#000000",
  BotAvatar: () => null,
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
}));

import { AwaitingReplies } from "./AwaitingReplies";

const roots: ReturnType<typeof createRoot>[] = [];
beforeEach(() => {
  viewport.mobile = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const open: AwaitingRepliesData = {
  requests: [
    {
      requestId: "request-1",
      createdAt: "2026-11-22T10:00:00.000Z",
      settled: false,
      recipients: [
        { botId: "analyst", name: "Analyst", state: "replied" },
        { botId: "writer", name: "Writer", state: "working" },
        { botId: "scout", name: "Scout", state: "asked" },
        { botId: "lawyer", name: "Lawyer", state: "needs_you" },
      ],
    },
  ],
  work: [],
};
const settled: AwaitingRepliesData = {
  requests: [
    {
      requestId: "request-1",
      groupId: "group-1",
      groupName: "Launch",
      createdAt: "2026-11-22T10:00:00.000Z",
      settled: true,
      recipients: [
        { botId: "analyst", name: "Analyst", state: "replied" },
        { botId: "writer", name: "Writer", state: "stopped" },
      ],
    },
  ],
  work: [],
};

function render(lists: AwaitingRepliesData[], mobileQueue?: { preview: string; messages: ReactNode }, conversations?: ComponentProps<typeof AwaitingReplies>["conversations"]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const awaitingReplies = vi.fn();
  for (const list of lists) awaitingReplies.mockResolvedValueOnce(list);
  awaitingReplies.mockResolvedValue(lists.at(-1) ?? { requests: [], work: [] });
  const tasks = {
    awaitingReplies,
    stopAwaitingReply: vi.fn().mockResolvedValue({ ok: true }),
    hideAwaitingReplies: vi.fn().mockResolvedValue({ ok: true }),
    controlWork: vi
      .fn()
      .mockResolvedValue({ taskId: "task-1", revision: 4, paused: false, stopping: false }),
  };
  const bots = [
    { id: "mico", name: "Mico" },
    { id: "analyst", name: "Analyst" },
    { id: "writer", name: "Writer" },
  ];
  const draw = (refreshKey = "run-1:completed") =>
    act(() =>
      root.render(
        <MemoryRouter>
          <AwaitingReplies
            rpc={{ tasks } as never}
            botId="mico"
            bots={bots}
            refreshKey={refreshKey}
            mobileQueue={mobileQueue}
            conversations={conversations}
          />
        </MemoryRouter>,
      ),
    );
  return { host, tasks, draw };
}
const button = (host: ParentNode, label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  );

describe("Waiting for replies", () => {
  it("recovers the list after a transient read failure without a new turn", async () => {
    vi.useFakeTimers();
    const view = render([open]);
    view.tasks.awaitingReplies.mockReset().mockRejectedValueOnce(new Error("temporary failure")).mockResolvedValue(open);
    await view.draw();
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(view.tasks.awaitingReplies).toHaveBeenCalledTimes(2);
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).not.toBeNull();
  });

  it("shows nothing while no teammate owes an answer", async () => {
    const view = render([{ requests: [], work: [] }]);
    await view.draw();
    await flush();
    expect(view.tasks.awaitingReplies).toHaveBeenCalledWith({ botId: "mico" });
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).toBeNull();
  });

  it("counts the answers in and gives every teammate a hint, with Stop only where work goes on", async () => {
    const view = render([open]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    expect(list.getAttribute("aria-label")).toBe("Waiting for replies");
    const trigger = button(list, "Waiting for replies")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    const popup = list;
    expect(popup.textContent).toContain("1 of 4 replies in");
    const rows = [...popup.querySelectorAll("[data-recipient]")];
    expect(rows.map((row) => row.textContent)).toEqual([
      "LawyerNeeds you",
      "WriterWorking",
      "ScoutQueued",
      "AnalystAnswered",
    ]);
    expect(rows.map((row) => Boolean(row.querySelector("button")))).toEqual([false, true, true, false]);
    expect(button(popup, "Hide this list")).toBeUndefined();
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("Lawyer needs you");
  });

  it("keeps the mobile replies and queued messages together in a bottom sheet", async () => {
    viewport.mobile = true;
    const view = render([open], {
      preview: "Next message",
      messages: <div data-testid="queue-content">Queued payload</div>,
    });
    await view.draw();
    await flush();
    const trigger = button(view.host, "Messages waiting to send")!;
    expect(trigger.textContent).toBe("Next message");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-recipient]")).toBeNull();
    expect(document.querySelector("[data-testid=queue-content]")).toBeNull();

    await act(async () => trigger.click());
    const sheet = document.querySelector("[data-slot=sheet-content]")!;
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(sheet.textContent).toContain("Waiting for replies");
    expect(sheet.querySelector("[data-recipient=writer]")).toBeTruthy();
    expect(sheet.querySelector("[data-testid=queue-content]")?.textContent).toBe("Queued payload");

    await act(async () => button(sheet, "Close")!.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the mobile reply button without opening a list when the queue is empty", async () => {
    viewport.mobile = true;
    const view = render([open]);
    await view.draw();
    await flush();
    const trigger = button(view.host, "Waiting for replies")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(view.host.querySelector("[data-recipient]")).toBeNull();

    await act(async () => trigger.click());
    expect(document.querySelector("[data-slot=sheet-content] [data-recipient=writer]")).toBeTruthy();
  });

  it("stops one teammate through the server and reads the list again", async () => {
    const view = render([open, open]);
    await view.draw();
    await flush();
    const popup = view.host;
    await act(async () => button(popup, "Waiting for replies")!.click());
    await act(async () =>
      button(popup.querySelector("[data-recipient=writer]")!, "Stop Writer")!.click(),
    );
    await flush();
    expect(view.tasks.stopAwaitingReply).toHaveBeenCalledWith({
      requestId: "request-1",
      botId: "writer",
    });
    expect(view.tasks.awaitingReplies).toHaveBeenCalledTimes(2);
  });

  it("folds successful replies and leaves them available on demand", async () => {
    const view = render([{
      ...settled,
      requests: settled.requests.map((request) => ({
        ...request,
        recipients: request.recipients.map((recipient) => ({ ...recipient, state: "replied" })),
      })),
    }]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Replies in")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(list.querySelector("[data-recipient=writer]")?.textContent).toBe("WriterAnswered");
  });

  it.each([false, true])("shows all replies received before the server settles the request (mobile: %s)", async (mobile) => {
    viewport.mobile = mobile;
    const view = render([{
      ...open,
      requests: open.requests.map((request) => ({
        ...request,
        recipients: request.recipients.slice(0, 3).map((recipient) => ({ ...recipient, state: "replied" })),
      })),
    }]);
    await view.draw();
    await flush();
    const trigger = button(view.host, "Replies in")!;
    expect(trigger.textContent).toContain("Replies in");
    expect(trigger.querySelector("[data-mark=replied]")).not.toBeNull();
    expect(trigger.textContent).not.toContain("Waiting for replies");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(button(document, "Hide this list")).toBeUndefined();
  });

  it("keeps stopped replies visible until they are dismissed, and hides them at once", async () => {
    const view = render([settled]);
    let finish: (value: unknown) => void = () => {};
    view.tasks.hideAwaitingReplies.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    expect(list.getAttribute("aria-label")).toBe("Requests finished");
    await act(async () => button(list, "Requests finished")!.click());
    expect(list.querySelector("[data-recipient=analyst]")?.textContent).toBe("AnalystAnswered");
    expect(list.querySelector("[data-recipient=writer]")?.textContent).toBe("WriterStopped");
    expect(list.textContent).not.toContain("Waiting for replies");
    await act(async () => button(list, "Hide this list")!.click());
    expect(view.tasks.hideAwaitingReplies).toHaveBeenCalledWith({ requestIds: ["request-1"] });
    // Gone before the server answers.
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).toBeNull();
    await act(async () => finish({ ok: true }));
  });

  it("counts failed teammates apart from answers and keeps the finished list open", async () => {
    const failed: AwaitingRepliesData = {
      ...settled,
      requests: settled.requests.map((request) => ({
        ...request,
        recipients: request.recipients.map((recipient) =>
          recipient.botId === "writer" ? { ...recipient, state: "failed" as const } : recipient),
      })),
    };
    const view = render([open, failed]);
    await view.draw("run-1:running");
    await flush();
    await act(async () => button(view.host, "Waiting for replies")!.click());
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    expect(list.getAttribute("aria-label")).toBe("Requests finished");
    const trigger = button(list, "Requests finished")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(list.querySelector("[data-recipient=analyst]")?.textContent).toBe("AnalystAnswered");
    expect(list.querySelector("[data-recipient=writer]")?.textContent).toBe("WriterFailed");
    expect(list.textContent).toContain("1 answered · 1 failed");
    expect(list.textContent).toContain("1 of 2 replies in");
    expect(list.textContent).not.toContain("Waiting for replies");
    expect(button(list, "Hide this list")).toBeDefined();
  });

  it("brings the results back and says so when hiding fails", async () => {
    const view = render([settled]);
    view.tasks.hideAwaitingReplies.mockRejectedValueOnce(new Error("offline"));
    await view.draw();
    await flush();
    await act(async () =>
      button(view.host.querySelector("[data-testid=awaiting-replies]")!, "Hide this list")!.click(),
    );
    await flush();
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).not.toBeNull();
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe(
      "The list could not be updated. Try again.",
    );
  });

  it("skips the count for a single teammate", async () => {
    const view = render([
      {
        requests: [
          {
            requestId: "request-2",
            createdAt: "2026-11-22T10:00:00.000Z",
            settled: false,
            recipients: [{ botId: "writer", name: "Writer", state: "working" }],
          },
        ],
        work: [],
      },
    ]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Waiting for replies")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    const popup = list;
    expect(popup.textContent).not.toContain("replies in");
    expect(popup.querySelector("[data-recipient=writer]")?.textContent).toBe("WriterWorking");
  });

  it("stops a delegated task with the revisioned controls and offers Continue, Reassign and Cancel once stopped", async () => {
    const running: AwaitingRepliesData = {
      requests: [],
      work: [
        {
          taskId: "task-1",
          botId: "writer",
          name: "Writer",
          delegationState: "running",
          revision: 3,
          paused: false,
          stopping: false,
        },
      ],
    };
    const stopped: AwaitingRepliesData = {
      requests: [],
      work: [
        {
          taskId: "task-1",
          botId: "writer",
          name: "Writer",
          delegationState: "running",
          revision: 4,
          paused: true,
          stopping: false,
        },
      ],
    };
    const view = render([running, stopped]);
    await view.draw();
    await flush();
    const popup = view.host;
    await act(async () => button(popup, "Delegated work")!.click());
    expect(popup.textContent).toContain("Writer is working on a delegated task");
    await act(async () => button(popup, "Stop Writer")!.click());
    await flush();
    expect(view.tasks.controlWork).toHaveBeenCalledWith({
      taskId: "task-1",
      expectedRevision: 3,
      action: "pause",
    });
    const card = popup.querySelector("[data-awaiting-work=task-1]")!;
    expect(card.getAttribute("data-state")).toBe("stopped");
    expect(card.textContent).toContain("The task for Writer is stopped");
    await act(async () => button(card, "Continue")!.click());
    await flush();
    expect(view.tasks.controlWork).toHaveBeenLastCalledWith({
      taskId: "task-1",
      expectedRevision: 4,
      action: "resume",
    });
    const select = popup.querySelector("select")!;
    expect([...select.options].map((option) => option.value)).toEqual(["", "mico", "analyst"]);
    await act(async () => {
      select.value = "analyst";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(view.tasks.controlWork).toHaveBeenLastCalledWith({
      taskId: "task-1",
      expectedRevision: 4,
      action: "reassign",
      botId: "analyst",
    });
    expect(
      button(popup.querySelector("[data-awaiting-work=task-1]")!, "Cancel task"),
    ).toBeTruthy();
  });

  it("keeps the list and says so when an action fails", async () => {
    const view = render([open]);
    view.tasks.stopAwaitingReply.mockRejectedValueOnce(new Error("offline"));
    await view.draw();
    await flush();
    const popup = view.host;
    await act(async () => button(popup, "Waiting for replies")!.click());
    await act(async () =>
      button(popup.querySelector("[data-recipient=scout]")!, "Stop Scout")!.click(),
    );
    await flush();
    expect(popup.querySelector("[role=alert]")?.textContent).toBe(
      "The list could not be updated. Try again.",
    );
    expect(view.host.querySelector("[data-testid=awaiting-replies]")).not.toBeNull();
  });

  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const delegated = (extra: Partial<AwaitingRepliesData["work"][number]>): AwaitingRepliesData["work"][number] => ({
    taskId: "task-mac",
    botId: "mac",
    name: "MAC",
    delegationState: "running",
    revision: 2,
    paused: false,
    stopping: false,
    threadId: "thread-mac",
    title: "Resolve the pending invoices",
    delegatedAt: minutesAgo(4),
    ...extra,
  });
  const answered: AwaitingRepliesData["requests"] = [
    {
      requestId: "request-3",
      createdAt: "2026-11-22T10:00:00.000Z",
      settled: true,
      recipients: [
        { botId: "analyst", name: "Analyst", state: "replied" },
        { botId: "writer", name: "Writer", state: "replied" },
      ],
    },
  ];

  it("keeps recent results reachable when there are no outstanding requests", async () => {
    const view = render([], undefined, [
      { threadId: "done", title: "Report", kind: "delegation", state: "idle", outcome: "completed" },
    ]);
    await view.draw();
    await flush();
    const trigger = button(view.host, "Tasks")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(button(view.host, "Hide this list")).toBeUndefined();
    await act(async () => trigger.click());
    expect(view.host.textContent).toContain("ReportCompleted");
  });

  it("folds completed and delegated work together without repeating a linked conversation", async () => {
    const view = render([{ requests: [], work: [delegated({ botId: "mico", state: "needs_you" })] }], undefined, [
      { threadId: "thread-mac", title: "Duplicate", kind: "delegation", state: "waiting" },
      { threadId: "done", title: "Report", kind: "delegation", state: "idle", outcome: "completed" },
    ]);
    await view.draw();
    await flush();
    const trigger = button(view.host, "Tasks")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(view.host.querySelectorAll("button")).toHaveLength(1);
    await act(async () => trigger.click());
    expect(view.host.textContent).not.toContain("Duplicate");
    expect(view.host.textContent).toContain("ReportCompleted");
    expect(button(view.host, "Stop MAC")).toBeDefined();
    expect(view.host.querySelector("[data-testid=awaiting-work-open]")).not.toBeNull();
  });

  it("never calls queued delegated work working, and keeps the reply count away from it", async () => {
    const view = render([{ requests: answered, work: [delegated({ state: "queued" })] }]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Delegated work")!;
    expect(trigger.textContent).toContain("MAC hasn't started yet");
    expect(trigger.textContent).not.toContain("working");
    expect(trigger.textContent).not.toContain("2/2");
    expect(trigger.hasAttribute("aria-describedby")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    const row = list.querySelector("[data-awaiting-work=task-mac]")!;
    expect(row.getAttribute("data-state")).toBe("queued");
    expect(row.querySelector("[data-testid=awaiting-work-state]")?.textContent).toBe(
      "MAC · Not started yet · 4 min ago",
    );
    const link = row.querySelector<HTMLAnchorElement>("[data-testid=awaiting-work-open]")!;
    expect(link.textContent).toBe("Resolve the pending invoices");
    expect(link.getAttribute("href")).toBe("/app/mac?task=thread-mac");
  });

  it("names a shared resource wait instead of inviting cancellation for a stalled start", async () => {
    const view = render([{ requests: [], work: [delegated({ state: "waiting", reason: "resource", delegatedAt: minutesAgo(30) })] }]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Delegated work")!;
    expect(trigger.textContent).toContain("Waiting for a shared resource");
    await act(async () => trigger.click());
    const row = view.host.querySelector("[data-awaiting-work]")!;
    expect(row.textContent).toContain("Waiting for a shared resource");
    expect(row.hasAttribute("data-attention")).toBe(false);
    expect(button(row, "Cancel task")).toBeUndefined();
  });

  it("says when delegated work waits for its away PC", async () => {
    const view = render([{ requests: [], work: [delegated({ state: "waiting_for_pc", pcName: "Studio" })] }]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Delegated work")!;
    expect(trigger.textContent).toContain("MAC is waiting for Studio");
    await act(async () => trigger.click());
    expect(list.querySelector("[data-testid=awaiting-work-state]")?.textContent).toBe("MAC · Waiting for Studio");
  });

  it("shows a working task as a live card with its time and its last steps by kind only", async () => {
    const view = render([{
      requests: answered,
      work: [delegated({
        state: "working",
        startedAt: minutesAgo(6),
        lastActivityAt: minutesAgo(2),
        steps: [
          { tool: "web_search", at: minutesAgo(5) },
          { tool: "mcp__billing__list_invoices", at: minutesAgo(3) },
          { tool: "shell", at: minutesAgo(2) },
        ],
      })],
    }]);
    await view.draw();
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Delegated work")!;
    expect(trigger.textContent).toContain("MAC is working on it · 2 min ago");
    expect(trigger.textContent).not.toContain("2/2");
    await act(async () => trigger.click());
    const card = list.querySelector("[data-awaiting-work=task-mac]")!;
    expect(card.getAttribute("data-state")).toBe("working");
    expect(card.textContent).toContain("Elapsed 6 min");
    expect(card.querySelector("[data-testid=awaiting-work-state]")?.textContent).toBe("MAC · Working · 2 min ago");
    expect([...card.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Searching the web",
      "Using a connected app",
      "Running a command",
    ]);
    expect(card.textContent).not.toContain("billing");
    expect(card.textContent).not.toContain("shell");
  });

  it("keeps stalled work folded until opened and allows cancellation", async () => {
    const queued = { requests: [], work: [delegated({ state: "queued", delegatedAt: minutesAgo(8) })] };
    const stalled = {
      requests: [],
      work: [delegated({ state: "queued", delegatedAt: minutesAgo(11), notStarted: true })],
    };
    const view = render([queued, stalled]);
    await view.draw("run-1:queued");
    await flush();
    const list = view.host.querySelector("[data-testid=awaiting-replies]")!;
    const trigger = button(list, "Delegated work")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await view.draw("run-1:waiting");
    await flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(trigger.textContent).toContain("MAC hasn't started after 10 minutes");
    const row = list.querySelector("[data-awaiting-work=task-mac]")!;
    expect(row.getAttribute("data-attention")).toBe("true");
    expect(row.querySelector("[data-testid=awaiting-work-state]")?.textContent).toBe(
      "MAC · Hasn't started after 10 minutes · 11 min ago",
    );
    await act(async () => button(row, "Cancel task")!.click());
    await flush();
    expect(view.tasks.controlWork).toHaveBeenLastCalledWith({
      taskId: "task-mac",
      expectedRevision: 2,
      action: "cancel",
    });
  });

  it("folds delegated work into one line on mobile", async () => {
    viewport.mobile = true;
    const view = render([{ requests: [], work: [delegated({ state: "working", startedAt: minutesAgo(3), lastActivityAt: minutesAgo(1) })] }]);
    await view.draw();
    await flush();
    const trigger = button(view.host, "Delegated work")!;
    expect(trigger.textContent).toBe("MAC is working on it · 1 min ago");
    expect(view.host.querySelector("[data-awaiting-work]")).toBeNull();
  });
});
