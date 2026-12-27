// @vitest-environment jsdom
import type { OpenWait } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const text = (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values);
vi.mock("@lingui/core/macro", () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ i18n: { locale: "en" }, t: text }),
}));
import { useConversationWaits } from "../lib/conversation-waits";
import { ConversationWaitRow } from "./ConversationWaitRow";

const roots: ReturnType<typeof createRoot>[] = [];
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  for (const root of roots.splice(0)) await act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));
const base = { threadId: "main", openedAt: "2026-11-22T10:00:00.000Z", expiresAt: "2026-11-23T10:00:00.000Z", timeoutMinutes: 1440 };
const routineWait: OpenWait = { ...base, waitId: "wait-routine", note: "Read the nightly report and send the summary.",
  request: "Summarise tonight's report when it lands.", routineId: "routine-1", routineName: "Nightly report", status: "waiting" };

type Client = Parameters<typeof useConversationWaits>[0]["rpc"];
function Waits({ rpc, threadId, refreshKey }: { rpc: Client; threadId?: string; refreshKey: string }) {
  const { waits, cancel } = useConversationWaits({ rpc, botId: "mico", threadId, refreshKey });
  return waits.map(wait => <ConversationWaitRow key={wait.waitId} wait={wait} botId="mico" botName="Bruno" onCancel={cancel} />);
}
function render(lists: OpenWait[][], cancel = vi.fn()) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const waits = vi.fn();
  for (const list of lists) waits.mockResolvedValueOnce(list);
  waits.mockResolvedValue(lists.at(-1) ?? []);
  const rpc = { tasks: { waits, cancelWait: cancel } } as unknown as Client;
  const draw = async (threadId: string | undefined = "main", refreshKey = "run-1") => {
    await act(() => root.render(<MemoryRouter><Waits rpc={rpc} threadId={threadId} refreshKey={refreshKey} /></MemoryRouter>));
    await flush();
  };
  const row = (id = "wait-routine") => host.querySelector(`[data-wait-id=${id}]`)!;
  const click = async (label: string) => {
    await act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === label)!.click());
    await flush();
  };
  const toggle = async (id?: string) => act(() => row(id).querySelector<HTMLButtonElement>("[aria-expanded]")!.click());
  return { host, waits, cancel, draw, row, click, toggle };
}

describe("a wait in its conversation", () => {
  it("is one closed line that opens to the note, the request and its limit", async () => {
    const view = render([[routineWait]]);
    await view.draw();
    expect(view.waits).toHaveBeenCalledWith({ botId: "mico", threadId: "main", includeClosed: true });
    expect(view.row().textContent).toBe("Bruno will continue after the next run of “Nightly report”");
    await view.toggle();
    expect(view.row().textContent).toContain("Note from Bruno");
    expect(view.row().textContent).toContain(routineWait.note);
    expect(view.row().textContent).toContain(routineWait.request);
    expect(view.row().textContent).toContain("If it doesn’t happen first");
  });

  it("clamps only a long text until the person asks for the rest", async () => {
    const view = render([[{ ...routineWait, request: "Summarise the report. ".repeat(30) }]]);
    await view.draw();
    await view.toggle();
    expect(view.row().querySelectorAll(".line-clamp-4")).toHaveLength(1);
    await view.click("Show more");
    expect(view.row().querySelector(".line-clamp-4")).toBeNull();
    await view.click("Show less");
    expect(view.row().querySelectorAll(".line-clamp-4")).toHaveLength(1);
  });

  it("never shows a limit for a wait with a time", async () => {
    const view = render([[{ ...routineWait, routineId: undefined, routineName: undefined, resumeAt: "2026-11-22T12:00:00.000Z" }]]);
    await view.draw();
    await view.toggle();
    expect(view.row().textContent).not.toContain("If it doesn’t happen first");
  });

  it("links a workflow wait to its execution", async () => {
    const view = render([[{ ...routineWait, routineId: undefined, routineName: undefined,
      workflowId: "workflow-1", workflowExecutionId: "execution-3" }]]);
    await view.draw();
    await view.toggle();
    expect(view.host.querySelector("a")?.getAttribute("href")).toBe("/app/mico?view=workflows&workflow=workflow-1&execution=execution-3");
  });

  it("stays in place as cancelled, also when the server lists only open waits", async () => {
    const cancel = vi.fn().mockResolvedValue({ waitId: "wait-routine", closed: true, alreadyClosed: false, status: "closed" });
    const view = render([[routineWait], []], cancel);
    await view.draw();
    await view.toggle();
    await view.click("Cancel the wait");
    expect(cancel).toHaveBeenCalledWith({ waitId: "wait-routine" });
    expect(view.waits).toHaveBeenCalledTimes(2);
    expect(view.row().textContent).toContain("Wait cancelled");
    expect(view.row().textContent).not.toContain("Cancel the wait");
  });

  it("keeps saying it was not cancelled after a woken wait leaves the list", async () => {
    const cancel = vi.fn().mockResolvedValue({ waitId: "wait-routine", closed: false, alreadyClosed: false, status: "woke" });
    const view = render([[routineWait], []], cancel);
    await view.draw();
    await view.toggle();
    await view.click("Cancel the wait");
    expect(view.row().textContent).toContain("Wait over");
    expect(view.row().textContent).not.toContain("Wait cancelled");
    expect(view.host.querySelector("[role=alert]")?.textContent).toContain("it was not cancelled");
  });

  it("offers another try when the cancellation fails", async () => {
    const view = render([[routineWait]], vi.fn().mockRejectedValue(new Error("offline")));
    await view.draw();
    await view.toggle();
    await view.click("Cancel the wait");
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("The wait could not be cancelled. Try again.");
    expect(view.row().getAttribute("data-wait-status")).toBe("waiting");
  });

  it("never carries a wait into another conversation", async () => {
    const view = render([[routineWait], []]);
    await view.draw();
    await view.draw("side");
    expect(view.host.textContent).toBe("");
  });
});
