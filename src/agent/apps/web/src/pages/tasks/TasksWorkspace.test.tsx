// @vitest-environment jsdom
import type { Bot, InboxTask } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatAttachmentProvider } from "../../lib/chat-attachments";
import { composerHoldsUnsavedWork } from "../../lib/composer-draft";
import * as pendingAttachments from "../../lib/pending-attachments";
import type { RpcClient } from "../../lib/rpc";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./TaskComposer", () => ({
  TaskComposer: ({
    onSubmit,
    onAgent,
    disabled,
    agentDisabled,
    onFiles,
    value,
  }: {
    onSubmit: (text: string) => void;
    onAgent: (id: string) => void;
    onFiles: (incoming: File[]) => void;
    disabled: boolean;
    agentDisabled?: boolean;
    value: string;
  }) => (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onSubmit("Plan the offsite\nwith the budget")}
      >
        Send task
      </button>
      <button
        type="button"
        data-agent
        disabled={agentDisabled ?? disabled}
        onClick={() => onAgent("fixture")}
      >
        Choose
      </button>
      <input value={value} readOnly disabled={disabled} data-draft />
      <input
        type="file"
        data-files
        onChange={(event) => onFiles(Array.from(event.target.files ?? []))}
      />
    </>
  ),
  TaskAgentSelect: () => <span>Mico picker</span>,
}));
vi.mock("./TaskDetail", () => ({
  TaskDetail: ({ item, width }: { item: InboxTask; width?: number }) => (
    <aside data-testid="task-detail" data-width={width}>
      {item.title}
    </aside>
  ),
}));

import { TasksWorkspace } from "./TasksWorkspace";

const now = Date.now();
const at = (offset: number) => new Date(now - offset).toISOString();
const base: InboxTask = {
  id: "",
  botId: "fixture",
  threadId: "",
  title: "",
  runId: "run",
  status: "completed",
  error: null,
  progress: null,
  unread: false,
  archivedAt: null,
  outcome: "completed",
  createdAt: at(60000),
  updatedAt: at(60000),
};
const row = (id: string, change: Partial<InboxTask>): InboxTask => ({
  ...base,
  id,
  threadId: `thread-${id}`,
  title: id,
  ...change,
});
const items = [
  row("Failed run", { status: "failed", outcome: "failed", lastError: "Synthetic failure" }),
  row("Stopped run", { status: "cancelled", outcome: "interrupted" }),
  row("Question", { status: "waiting_input", outcome: null }),
  row("Not started yet", { runId: null, status: null, outcome: null }),
  row("Mico report", { startedBy: "agent" }),
  row("Older archive", { archivedAt: at(5000), updatedAt: at(1000) }),
  row("Newer archive", { archivedAt: at(2000), updatedAt: at(9000) }),
];
const api = { available: vi.fn(), list: vi.fn(), start: vi.fn() };
const createFile = vi.fn();
const client = { taskInbox: api, artifacts: { create: createFile } } as unknown as RpcClient;
const bots = [{ id: "fixture", name: "Fixture", color: "#9B5CF6" }] as Bot[];
const select = vi.fn(),
  open = vi.fn();
let root: Root, host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  createFile.mockReset();
  api.available.mockResolvedValue({ enabled: true });
  api.list.mockResolvedValue(items);
  api.start.mockResolvedValue(
    row("Plan the offsite", { id: "started", status: "queued", outcome: null }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(selectedId: string | null, scope = "owner/space") {
  await act(async () =>
    root.render(
      <ChatAttachmentProvider key={scope}>
        <TasksWorkspace
          client={client}
          scope={scope}
          bots={bots}
          initialBotId="fixture"
          selectedId={selectedId}
          onSelect={select}
          onExit={() => {}}
          onOpenConversation={open}
          agentsOpen={false}
          onToggleAgents={() => {}}
        />
      </ChatAttachmentProvider>,
    ),
  );
}
const section = (name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const rowOf = (title: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button.rk-task-row")].find((button) =>
    button.querySelector(".rk-task-row-title")?.textContent?.includes(title),
  )!;

it("lists conversations that have not started in Waiting, not in To continue", () => {
  expect(section("Waiting")?.textContent).toContain("Not started yet");
  expect(section("To continue")?.textContent).not.toContain("Not started yet");
  expect(rowOf("Not started yet").querySelector(".rk-task-status")?.textContent).toBe(
    "Not started",
  );
});

it("shows how each conversation ended, in words and in red or amber", () => {
  expect(rowOf("Failed run").dataset.tone).toBe("danger");
  expect(rowOf("Failed run").querySelector(".rk-task-status-danger")?.textContent).toBe("Failed");
  expect(rowOf("Stopped run").dataset.tone).toBe("danger");
  expect(rowOf("Stopped run").querySelector(".rk-task-status")?.textContent).toBe("Stopped");
  expect(section("To continue")?.textContent).toContain("Stopped run");
  expect(rowOf("Question").dataset.tone).toBe("attention");
  expect(rowOf("Question").querySelector(".rk-task-status-attention")?.textContent).toBe(
    "Needs your answer",
  );
  expect(rowOf("Mico report").querySelector(".rk-task-status")?.textContent).toBe("Answered");
  expect(rowOf("Mico report").dataset.tone).toBeUndefined();
});

it("marks the conversations a Mico opened by itself", () => {
  const report = rowOf("Mico report");
  expect(report.querySelector('[data-testid="task-row-by-mico"]')?.getAttribute("title")).toBe(
    "Fixture opened this conversation",
  );
  expect(report.getAttribute("aria-label")).toBe(
    "Mico report · Fixture opened this conversation · Answered",
  );
  expect(rowOf("Failed run").querySelector('[data-testid="task-row-by-mico"]')).toBeNull();
});

it("lists the most recently archived conversation first", () => {
  const titles = [...section("Archived")!.querySelectorAll(".rk-task-row-title")].map(
    (title) => title.textContent,
  );
  expect(titles).toEqual(["Newer archive", "Older archive"]);
});

it("names the Mico and the title of a new task, and Open starts it at once and shows it", async () => {
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent === "Send task")!
      .click(),
  );
  const line = host.querySelector('[data-testid="task-pending"]')!;
  expect(line.textContent).toContain("Waiting to send");
  expect(line.textContent).toContain("Fixture");
  expect(line.textContent).toContain("Plan the offsite");
  expect(line.textContent).not.toContain("took");
  expect(api.start).not.toHaveBeenCalled();
  await act(async () =>
    [...line.querySelectorAll("button")].find((button) => button.textContent === "Open")!.click(),
  );
  expect(api.start).toHaveBeenCalledTimes(1);
  expect(api.start.mock.calls[0]![0]).toMatchObject({
    botId: "fixture",
    text: "Plan the offsite\nwith the budget",
  });
  expect(select).toHaveBeenCalledWith("started");
  const receipt = host.querySelector('[data-testid="task-receipt"]')!;
  expect(receipt.textContent).toContain("Task sent");
  expect(receipt.textContent).toContain("Fixture");
  expect(receipt.textContent).toContain("Plan the offsite");
});

it("describes an unconfirmed task without reporting acceptance or sending twice", async () => {
  let fail!: () => void;
  api.start.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = () => reject(new TypeError("Failed to fetch"));
    }),
  );
  const action = (label: string) =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === label)!;
  const notice = () => host.querySelector('[data-testid="task-pending"]')!;
  await act(async () => action("Send task").click());
  await act(async () => action("Open").click());
  try {
    expect(notice().textContent).toContain("Sending…");
    expect(notice().textContent).not.toContain("took");
  } finally {
    await act(async () => fail());
  }
  expect(notice().textContent).toContain("Delivery unconfirmed");
  expect(notice().textContent).toContain("Plan the offsite");
  expect(notice().textContent).not.toContain("took");
  expect(notice().querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(select).not.toHaveBeenCalled();
  const retry = action("Retry sending");
  await act(async () => {
    retry.click();
    retry.click();
  });
  expect(api.start).toHaveBeenCalledTimes(2);
  expect(api.start.mock.calls[1]![0]).toEqual(api.start.mock.calls[0]![0]);
  expect(host.querySelector('[data-testid="task-receipt"]')?.textContent).toContain("Task sent");
});

it("can repair a saved draft with a missing Mico without silently reassigning it", async () => {
  await act(async () => root.unmount());
  localStorage.setItem("mycellios:task-inbox:owner/space:agent", JSON.stringify("missing"));
  localStorage.setItem("mycellios:task-inbox:owner/space:draft", JSON.stringify("Keep this text"));
  root = createRoot(host);
  await render(null);
  const agent = host.querySelector<HTMLButtonElement>("[data-agent]")!;
  const draft = host.querySelector<HTMLInputElement>("[data-draft]")!;
  expect(host.textContent).toContain("This Mico is unavailable.");
  expect(draft.disabled).toBe(true);
  expect(agent.disabled).toBe(false);
  await act(async () => agent.click());
  expect(draft.disabled).toBe(false);
  expect(draft.value).toBe("Keep this text");
  expect(host.textContent).not.toContain("This Mico is unavailable.");
  expect(api.start).not.toHaveBeenCalled();
});

function pickTaskFiles(...names: string[]) {
  const input = host.querySelector<HTMLInputElement>("[data-files]")!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: names.map((name) => new File(["a"], name)),
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function leaveTasks() {
  await act(async () =>
    root.render(<ChatAttachmentProvider key="owner/space">Chat</ChatAttachmentProvider>),
  );
  expect(host.querySelector("[data-files]")).toBeNull();
}

it("keeps recovered attachments when a retry is refused while Tasks is closed", async () => {
  await act(async () => root.unmount());
  const pending = {
    clientNonce: "recover-retry",
    botId: "fixture",
    text: "Review the document",
    phase: "uncertain",
    artifactIds: ["uploaded"],
    deadline: Date.now() - 1,
  };
  localStorage.setItem("mycellios:task-inbox:owner/space:pending", JSON.stringify(pending));
  root = createRoot(host);
  await render(null);
  const file = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Remove Attachment 1"]');
  expect(file()?.disabled).toBe(true);
  let refuse!: () => void;
  api.start.mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = () => reject(Object.assign(new Error("Invalid input"), { code: "BAD_REQUEST" }));
    }),
  );
  const retry = [...host.querySelectorAll("button")].find(
    (el) => el.textContent === "Retry sending",
  )!;
  await act(async () => retry.click());
  expect(api.start).toHaveBeenCalledTimes(1);
  expect(api.start.mock.calls[0]![0]).toMatchObject({
    artifactIds: ["uploaded"],
    botId: "fixture",
  });
  await leaveTasks();
  await act(async () => refuse());
  await render(null);
  expect(host.querySelector<HTMLInputElement>("[data-draft]")?.value).toBe(pending.text);
  expect(file()?.disabled).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not send the task. You can edit the draft.",
  );
  await act(async () => file()!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector(".rk-task-files")).toBeNull();
  expect(api.start).toHaveBeenCalledTimes(1);
});

function deferUpload() {
  let resolve!: (value: { id: string }) => void;
  let reject!: (cause: Error) => void;
  const pending = new Promise<{ id: string }>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  createFile.mockReturnValueOnce(pending);
  return { resolve, reject };
}

it("keeps a pending upload locked across a real Tasks remount until the user can submit it once", async () => {
  vi.spyOn(pendingAttachments, "readFileAsBase64").mockResolvedValue("YQ==");
  const first = deferUpload();
  createFile.mockResolvedValueOnce({ id: "second" });
  await act(async () => pickTaskFiles("first.txt", "second.txt"));
  expect(createFile).toHaveBeenCalledOnce();
  await leaveTasks();
  await render(null);

  const send = [...host.querySelectorAll("button")].find((b) => b.textContent === "Send task")!;
  expect(send.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>("[data-agent]")!.disabled).toBe(true);
  expect(host.textContent).toContain("Uploading…");
  expect(composerHoldsUnsavedWork()).toBe(true);
  await act(async () => {
    send.click();
    pickTaskFiles("duplicate.txt");
  });
  expect(host.querySelector('[data-testid="task-pending"]')).toBeNull();
  expect(createFile).toHaveBeenCalledOnce();

  await act(async () => first.resolve({ id: "first" }));
  expect(createFile.mock.calls.map(([input]) => input.name)).toEqual(["first.txt", "second.txt"]);
  expect(host.querySelector(".rk-task-files")?.textContent).toBe("first.txtsecond.txt");
  expect(send.disabled).toBe(false);
  expect(api.start).not.toHaveBeenCalled();
  await act(async () => send.click());
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-testid="task-pending"] button')]
      .find((button) => button.textContent === "Open")!
      .click(),
  );
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.start.mock.calls[0]![0]).toMatchObject({
    botId: "fixture",
    artifactIds: ["first", "second"],
  });
  expect(host.querySelector(".rk-task-files")).toBeNull();
  expect(composerHoldsUnsavedWork()).toBe(false);
});

it("keeps the last free task slot for a readable file and reports failed reads without retrying", async () => {
  const read = vi
    .spyOn(pendingAttachments, "readFileAsBase64")
    .mockRejectedValueOnce(new DOMException("private path", "NotReadableError"))
    .mockResolvedValue("YQ==");
  createFile.mockImplementation(async ({ name }) => ({ id: name }));
  const valid = Array.from({ length: 10 }, (_, index) => `kept-${index}.txt`);
  await act(async () => pickTaskFiles("unreadable.txt", ...valid, "extra.txt"));

  expect(read).toHaveBeenCalledTimes(11);
  expect(createFile.mock.calls.map(([input]) => input.name)).toEqual(valid);
  expect(host.textContent).toContain("Added 10 of 12.");
  expect(host.textContent).toContain("unreadable.txt (not uploaded)");
  expect(host.textContent).toContain("extra.txt (max 10 attachments)");
  expect(host.textContent).not.toContain("private path");
  expect(host.querySelectorAll(".rk-task-files bdi")).toHaveLength(10);
  expect(api.start).not.toHaveBeenCalled();
});

it("restores saved files and all omissions when transport fails while Tasks is closed", async () => {
  const read = vi
    .spyOn(pendingAttachments, "readFileAsBase64")
    .mockResolvedValueOnce("YQ==")
    .mockRejectedValueOnce(new DOMException("not readable"))
    .mockResolvedValue("YQ==");
  createFile.mockResolvedValueOnce({ id: "saved" });
  const upload = deferUpload();
  await act(async () => pickTaskFiles("saved.txt", "gone.txt", "lost.txt", "later.txt"));
  expect(createFile).toHaveBeenCalledTimes(2);
  await leaveTasks();
  await act(async () => upload.reject(new TypeError("offline")));
  await render(null);

  expect(read).toHaveBeenCalledTimes(3);
  expect(createFile).toHaveBeenCalledTimes(2);
  expect(host.querySelector(".rk-task-files")?.textContent).toBe("saved.txt");
  expect(host.textContent).toContain("Added 1 of 4.");
  for (const name of ["gone.txt", "lost.txt", "later.txt"]) {
    expect(host.textContent).toContain(`${name} (not uploaded)`);
  }
  expect(host.textContent).toContain("Could not upload the file. Try again.");
  expect(host.textContent).not.toContain("offline");
  expect(host.textContent).not.toContain("Uploading…");
  expect(api.start).not.toHaveBeenCalled();
});

it("drops a deferred local read on a Space change, even after returning to the original Mico", async () => {
  let finish!: (data: string) => void;
  const reading = new Promise<string>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(pendingAttachments, "readFileAsBase64")
    .mockReturnValueOnce(reading)
    .mockResolvedValue("YQ==");
  await act(async () => pickTaskFiles("previous.txt"));
  await render(null, "owner/other");
  await render(null);
  const fresh = deferUpload();
  await act(async () => pickTaskFiles("current.txt"));
  await act(async () => finish("Yg=="));

  expect(createFile).toHaveBeenCalledOnce();
  expect(createFile.mock.calls[0]![0].name).toBe("current.txt");
  expect(host.textContent).toContain("Uploading…");
  await act(async () => fresh.resolve({ id: "current" }));
  expect(host.querySelector(".rk-task-files")?.textContent).toBe("current.txt");
  expect(api.start).not.toHaveBeenCalled();
});

it.each(["other/space", "owner/other"])(
  "drops the previous batch and stops further uploads after switching to %s",
  async (scope) => {
    const read = vi.spyOn(pendingAttachments, "readFileAsBase64").mockResolvedValue("YQ==");
    const first = deferUpload();
    await act(async () => pickTaskFiles("old.txt", "later.txt"));
    await render(null, scope);
    expect(host.textContent).not.toContain("Uploading…");
    expect(composerHoldsUnsavedWork()).toBe(false);
    await act(async () => first.resolve({ id: "old" }));
    expect(read).toHaveBeenCalledOnce();
    expect(createFile).toHaveBeenCalledOnce();
    expect(host.querySelector(".rk-task-files")).toBeNull();
    await render(null);
    expect(host.querySelector(".rk-task-files")).toBeNull();
    expect(api.start).not.toHaveBeenCalled();
  },
);

it("uploads valid task files around a rejected one and keeps them with their original Mico", async () => {
  createFile.mockImplementation(async ({ name }) => ({ id: name }));
  const input = host.querySelector<HTMLInputElement>("[data-files]")!;
  Object.defineProperty(input, "files", {
    value: [
      new File(["a"], "first.txt"),
      new File([], "empty.txt"),
      new File(["b"], "last.custom"),
    ],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(createFile).toHaveBeenCalledTimes(2));
  });
  expect(createFile.mock.calls.map(([args]) => [args.botId, args.name])).toEqual([
    ["fixture", "first.txt"],
    ["fixture", "last.custom"],
  ]);
  expect(host.textContent).toContain("Added 2 of 3. Skipped empty.txt (empty file)");
  expect(host.textContent).toContain("first.txt");
  expect(host.textContent).toContain("last.custom");
  expect(api.start).not.toHaveBeenCalled();

  await leaveTasks();
  await render(null);
  expect(host.textContent).toContain("first.txt");
  expect(host.textContent).toContain("last.custom");
  expect(createFile).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem("mycellios:task-inbox:owner/space:draft")).not.toContain("first.txt");
  await render(null, "owner/other");
  expect(host.textContent).not.toContain("first.txt");
  expect(host.textContent).not.toContain("last.custom");
});

it("reports unattempted files as well as local rejections after a failed task upload", async () => {
  createFile.mockResolvedValueOnce({ id: "kept" }).mockRejectedValueOnce(new TypeError("offline"));
  const input = host.querySelector<HTMLInputElement>("[data-files]")!;
  Object.defineProperty(input, "files", {
    value: [
      new File(["a"], "ok.txt"),
      new File([], "empty.txt"),
      new File(["b"], "lost.txt"),
      new File(["c"], "later.txt"),
    ],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(createFile).toHaveBeenCalledTimes(2));
  });
  expect(createFile).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Added 1 of 4.");
  expect(host.textContent).toContain("empty.txt (empty file)");
  expect(host.textContent).toContain("lost.txt (not uploaded)");
  expect(host.textContent).toContain("later.txt (not uploaded)");
  expect(host.textContent).toContain("Could not upload the file. Try again.");
  expect(host.textContent).not.toContain("offline");
  expect(host.querySelector(".rk-task-files")?.textContent).toBe("ok.txt");
  expect(api.start).not.toHaveBeenCalled();
});

it("gives the detail panel the width kept for this device", async () => {
  localStorage.setItem("mycellios:tasks:panel-width", "500");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render("Failed run");
  expect(host.querySelector('[data-testid="task-detail"]')?.getAttribute("data-width")).toBe("500");
});
