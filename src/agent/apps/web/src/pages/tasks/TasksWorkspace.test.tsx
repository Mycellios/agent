// @vitest-environment jsdom
import type { Bot, InboxTask } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatAttachmentProvider } from "../../lib/chat-attachments";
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
  expect(line.textContent).toContain("Fixture took “Plan the offsite”");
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
  expect(host.querySelector('[data-testid="task-receipt"]')?.textContent).toContain(
    "Fixture took “Plan the offsite”",
  );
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

  // Leave Tasks, keeping the account and Space mounted, as the shell does.
  await act(async () =>
    root.render(<ChatAttachmentProvider key="owner/space">Chat</ChatAttachmentProvider>),
  );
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
