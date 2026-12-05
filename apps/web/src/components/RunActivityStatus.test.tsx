// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Run } from "@mycellios/contracts";
vi.mock("@mycellios/ui-web/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("../lib/space-rpc", () => ({
  useSpaceRpc: () => ({ computer: { commands: async () => [] } }),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (s: TemplateStringsArray, ...values: unknown[]) => s.reduce((text, part, index) => text + part + (values[index] ?? ""), ""), i18n: { locale: "en" } }),
}));
vi.mock("@mycellios/ui-web", () => ({
  GroupAvatar: () => <span aria-hidden="true" />,
  Button: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));
import { RunActivityStatus } from "./RunActivityStatus";
import { resetLiveThreadConnection, setLiveThreadConnection } from "../lib/live-thread-connection";
import { setToolActivityPreference } from "../lib/tool-activity-preference";

/** A thinking turn shows a changing phrase; screen readers keep the steady "Thinking it through…". */
const PHRASES = "(Thinking it through|On it|Looking at it closely|Weighing the options|Going over the details|Piecing it together|Getting the answer ready|The spores are busy|Growing an idea|Asking the mycelium)…";
const THINKING = new RegExp(`^(?:${PHRASES})?Thinking it through…$`);
const THINKING_ANYWHERE = new RegExp(PHRASES);
const now = Date.parse("2026-01-01T12:00:00Z");
const at = (minutes: number) => new Date(now + minutes * 60000).toISOString();
const run = {
  id: "run",
  botId: "bot",
  threadId: "thread",
  taskId: "task",
  status: "running",
  trigger: "user",
  routineId: null,
  modelProvider: null,
  modelId: null,
  error: null,
  createdAt: at(-600),
  startedAt: at(-600),
  completedAt: null,
  updatedAt: at(-1),
  leaseExpiresAt: at(4),
  observedAt: at(0),
} as Run;
const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
let root: ReturnType<typeof createRoot> | undefined;
let node: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  node?.remove();
  vi.useRealTimers();
  resetLiveThreadConnection();
  if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
  else Reflect.deleteProperty(document, "hidden");
});
function mount(
  value: Run,
  missingComputer = false,
  messages: import("@mycellios/contracts").ThreadMessage[] = [],
  queuedBehind?: import("@mycellios/contracts").ThreadSnapshot["queuedBehind"],
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(now);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  const refresh = vi.fn(async () => undefined);
  const open = vi.fn();
  act(() =>
    root!.render(
      <RunActivityStatus
        run={value}
        messages={messages}
        bots={[]}
        missingComputer={missingComputer}
        queuedBehind={queuedBehind}
        onRefresh={refresh}
        onOpenComputer={open}
      />,
    ),
  );
  return { refresh, open };
}
it.each([
  [{ threadId: "other", title: "Forocoches", main: false }, "Waiting for “Forocoches” to finish"],
  [{ threadId: "main", title: null, main: true }, "Waiting for the main chat to finish"],
  [{ threadId: "hidden", title: null, main: false }, "Waiting for another conversation to finish"],
  [undefined, "Queued"],
] as const)("names what a queued turn waits for (%o)", (queuedBehind, label) => {
  mount({ ...run, status: "queued", startedAt: null } as Run, false, [], queuedBehind);
  expect(node.querySelector("[role=status]")?.textContent).toContain(label);
});

it.each([
  ["MAC", "Waiting for MAC; continues when it is back"],
  [null, "Waiting for its PC; continues when it is back"],
] as const)("says a turn waits for its away PC (%s), still and with the time it waited", (name, label) => {
  mount({ ...run, status: "queued", startedAt: at(-1), waitingForPc: { name, since: at(-90) } } as Run);
  expect(node.querySelector("[role=status]")?.textContent).toBe(label);
  expect(node.textContent).not.toContain("Thinking");
  expect(node.querySelector("[aria-label=Waiting]")?.textContent).toContain("1");
});

it("explains a preflight block instead of a working animation", () => {
  const { open } = mount({ ...run, startedAt: null }, true);
  expect(node.textContent).toContain("Cannot start: virtual computer unavailable");
  expect(node.textContent).toContain("No model has started");
  expect(node.querySelector("[role=status]")?.textContent).not.toContain("Working");
  act(() => node.querySelector("button")!.click());
  expect(open).toHaveBeenCalledOnce();
});

it("applies a changed steps default even after native toggle events during a live run", () => {
  setToolActivityPreference("on");mount(run);
  act(()=>root!.render(<RunActivityStatus run={run} messages={[]} bots={[]} activity="Reading files" onRefresh={async()=>undefined} />));
  const details=node.querySelector("details")!;
  expect(details.open).toBe(false);
  act(()=>setToolActivityPreference("expanded"));
  expect(details.open).toBe(true);
  act(()=>details.dispatchEvent(new Event("toggle")));
  act(()=>setToolActivityPreference("on"));
  expect(details.open).toBe(false);
});
it("keeps a long, silent run active and distinguishes worker contact from output", () => {
  mount(run);
  expect(node.querySelector("details")).toBeNull();
  expect(node.querySelector("[role=status]")?.textContent).toBe("Waiting for an activity update…");
  expect(node.textContent).not.toContain("No new activity");
  expect(node.textContent).not.toContain("Last worker signal");
  expect(node.textContent).not.toContain("Cannot start");
});
it("leaves Working when live updates stay disconnected", async () => {
  mount({ ...run, startedAt: new Date(now - 6000).toISOString() });
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
  act(() => setLiveThreadConnection("reconnecting"));
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(node.querySelector("[role=alert]")?.textContent).toBe("Live updates stopped. The task was not cancelled.");
  expect(node.textContent).not.toContain("Working");
  act(() => setLiveThreadConnection("live"));
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
});
it("does not offer an empty disclosure before the first recorded step", () => {
  mount({ ...run, startedAt: new Date(now - 6000).toISOString(), modelId: "known-model" });
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
  expect(node.querySelector("details")).toBeNull();
  expect(node.textContent).not.toContain("known-model");
});
it("shows the active run's thinking status without a details panel", () => {
  mount(run, false, [{
    id: "progress:run", runId: "run", threadId: "thread", seq: 1,
    role: "bot", botId: "bot", createdAt: at(0),
    blocks: [{ kind: "progress", text: "Thinking…", activity: true }],
  }]);
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
  expect(node.querySelector("details")).toBeNull();
});
it.each([
  ["quiet", run],
  ["unknown", { ...run, leaseExpiresAt: undefined }],
  ["recovering", { ...run, leaseExpiresAt: at(-1) }],
])("refreshes %s status automatically without a manual recovery action", async (_state, value) => {
  const { refresh } = mount(value as Run);
  expect(node.textContent).not.toContain("Refresh status");
  expect(node.textContent).not.toContain("Checking the saved task status");
  expect(node.querySelector("[role=status]")).not.toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(31000); });
  expect(refresh).toHaveBeenCalledTimes(2);
});
it("polls without overlap, pauses while hidden and disposes on unmount", async () => {
  const { refresh } = mount(run);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(45000);
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(90000);
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  act(() => root!.unmount());
  root = undefined;
  await vi.advanceTimersByTimeAsync(90000);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("does not overlap refreshes while a snapshot request is pending", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  let resolve!: () => void;
  const refresh = vi.fn(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  act(() =>
    root!.render(<RunActivityStatus run={run} messages={[]} bots={[]} onRefresh={refresh} />),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(refresh).toHaveBeenCalledTimes(2);
});
it("shows a turn without lease details as working, like any running turn", () => {
  mount({ ...run, updatedAt: undefined, observedAt: undefined, leaseExpiresAt: undefined });
  expect(node.querySelector("[role=status]")?.textContent).toMatch(THINKING);
});

it("shows real tool activity without claiming the worker is connected or opening diagnostics", () => {
  const message = { id: "progress:run", runId: "run", threadId: "thread", seq: 1,
    role: "bot", createdAt: at(-1), blocks: [{ kind: "steps", steps: [{ label: "List files", count: 1 }] }],
  } as import("@mycellios/contracts").ThreadMessage;
  mount({ ...run, leaseExpiresAt: undefined, observedAt: undefined }, false, [message]);
  expect(node.querySelector('ol[aria-label="Task activity"]')?.textContent).toContain("List files");
  expect(node.querySelector("[role=status]")?.textContent).toBe("Reading files…");
  expect(node.querySelector("details")?.open).toBe(false);
  expect(node.querySelector("details")?.contains(node.querySelector('ol[aria-label="Task activity"]'))).toBe(true);
  expect(node.textContent).not.toContain("Technical details");
});
it("does not show activity from another run or completed history", () => {
  const message = { id: "progress:other", runId: "other", threadId: "thread", seq: 1,
    role: "bot", createdAt: at(-1), blocks: [{ kind: "steps", steps: [{ label: "Shell", count: 1 }] }],
  } as import("@mycellios/contracts").ThreadMessage;
  mount(run, false, [message]);
  expect(node.querySelector("[data-testid=latest-run-activity]")).toBeNull();
});

it("keeps commands and paths inside details and preserves the disclosure choice on updates", () => {
  mount(run);
  const activity = 'Running: ssh -n example-live "cd /srv/private/project && git status"';
  const render = () => root!.render(<RunActivityStatus run={run} messages={[]} bots={[]} activity={activity} onRefresh={async () => undefined} />);
  act(render);
  const details = node.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain(activity);
  act(() => { details.open = true; details.dispatchEvent(new Event("toggle")); });
  const summary = details.querySelector("summary");
  expect(summary?.textContent).toContain("Waiting for an activity update");
  expect(summary?.textContent).not.toContain("ssh");
  expect(summary?.textContent).not.toContain("/srv/");
  const technical = details.querySelector("details")!;
  act(() => {
    technical.open = true;
    technical.dispatchEvent(new Event("toggle"));
  });
  expect(technical.querySelector('[data-testid="latest-run-activity"]')?.textContent).toBe(activity);
  act(render);
  expect(node.querySelector("details")!.open).toBe(true);
});
it("shows the command, its output and elapsed time while the run is active", () => {
  const message = {
    id: "progress:run",
    runId: "run",
    threadId: "thread",
    seq: 2,
    role: "bot",
    createdAt: at(0),
    blocks: [
      { kind: "text", text: "I'll check the working tree." },
      {
        kind: "steps",
        steps: [
          { label: "Reading a.ts", count: 1 },
          { label: "Reading b.ts", count: 1 },
        ],
        tools: [
          {
            id: "exec-1",
            name: "read_file",
            outcome: "running",
            updatedAt: at(0),
            command: "git status --short",
            detail: "Running: git status --short",
            output: " M README.md",
            commandStartedAt: new Date(now - 3000).toISOString(),
          },
        ],
      },
    ],
  } as import("@mycellios/contracts").ThreadMessage;
  mount({ ...run, startedAt: new Date(now - 8000).toISOString() }, false, [message]);
  const status = node.querySelector("[role=status]")?.textContent ?? "";
  const timeline = node.querySelector('ol[aria-label="Task activity"]')?.textContent ?? "";
  expect(status).toContain("Reading files");
  expect(status).not.toContain("Running a command");
  expect(timeline).toContain("git status --short");
  expect(timeline).toContain("M README.md");
  expect(timeline).not.toContain("×2");
  expect(node.querySelector("pre")?.textContent).toContain("M README.md");
  expect(node.querySelector("details")?.open).toBe(false);
});
it("keeps different file steps separate", () => {
  const message = {
    id: "progress:run",
    runId: "run",
    threadId: "thread",
    seq: 2,
    role: "bot",
    createdAt: at(0),
    blocks: [{
      kind: "steps",
      steps: [
        { label: "Reading src/a.ts", count: 1 },
        { label: "Reading src/b.ts", count: 1 },
      ],
    }],
  } as import("@mycellios/contracts").ThreadMessage;
  mount({ ...run, startedAt: new Date(now - 8000).toISOString() }, false, [message]);
  const timeline = node.querySelector('ol[aria-label="Task activity"]')?.textContent ?? "";
  expect(timeline).toContain("Reading src/a.ts");
  expect(timeline).toContain("Reading src/b.ts");
  expect(timeline).not.toContain("×");
  expect(node.querySelector("[role=status]")?.textContent).toContain("Reading files");
});
it("shows seconds instead of zero minutes and omits the initial timer noise", () => {
  mount({...run, startedAt: new Date(now - 1000).toISOString()});
  expect(node.querySelector('[aria-label="Elapsed"]')).toBeNull();
  act(() => root!.render(<RunActivityStatus run={{...run, startedAt: new Date(now - 12000).toISOString()}} messages={[]} bots={[]} onRefresh={async () => undefined} />));
  expect(node.querySelector('[aria-label="Elapsed"]')).toBeNull();
});

it("summarizes a write tool without exposing its path or input", () => {
  const message = { id: "progress:run", runId: "run", threadId: "thread", seq: 2,
    role: "bot", createdAt: at(0), blocks: [{ kind: "steps", steps: [{ label: "write_file /private/a.ts", count: 1 }],
      tools: [{ id: "write-1", name: "write_file", outcome: "running", updatedAt: at(0), detail: "/private/a.ts" }] }],
  } as import("@mycellios/contracts").ThreadMessage;
  mount({ ...run, startedAt: new Date(now - 8000).toISOString() }, false, [message]);
  expect(node.querySelector("[role=status]")?.textContent).toContain("Updating files");
  expect(node.querySelector("summary")?.textContent).not.toContain("/private");
  expect(node.querySelector("details")?.open).toBe(false);
});
it("shows a timed row while the turn waits for its own background work", () => {
  const started = { ...run, startedAt: at(-1) };
  mount(started, false, [{
    id: "progress:run", threadId: "thread", seq: 4, role: "bot", runId: "run", botId: "bot", createdAt: at(-1),
    blocks: [{ kind: "progress", text: "Waiting for background work…", activity: true, waiting: "background", since: new Date(now - 75_000).toISOString() }],
  }]);
  expect(node.querySelector("[role=status]")?.textContent).toBe("Waiting for background work…");
  expect(node.querySelector("[data-testid=background-wait-elapsed]")?.textContent).toMatch(/1/);
});

it("says a new turn is thinking while it starts, and shows a start that takes longer as queued", () => {
  const queued = { ...run, status: "queued", startedAt: null, leaseExpiresAt: null, createdAt: new Date(now - 2000).toISOString(), observedAt: new Date(now).toISOString() } as Run;
  mount(queued);
  expect(node.textContent).toMatch(THINKING_ANYWHERE);
  expect(node.textContent).not.toContain("Queued");
  act(() => { vi.advanceTimersByTime(9_000); });
  expect(node.textContent).toContain("Queued");
});
