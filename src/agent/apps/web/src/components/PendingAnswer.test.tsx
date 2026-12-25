// @vitest-environment jsdom
import type { NeedsYouItem } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PendingAnswer } from "./PendingAnswer";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...args: unknown[]) => String.raw(parts, ...args) }),
}));
vi.mock("@lingui/core/macro", () => ({ t: (parts: TemplateStringsArray) => parts[0] }));
vi.mock("@mycellios/chat-ui/web", () => ({ ChatMarkdown: ({ children }: { children: ReactNode }) => children }));
vi.mock("../lib/rpc", () => ({ rpc: {} }));

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const item: NeedsYouItem = {
  key: "run:chosen", botId: "bruno", botName: "Bruno", threadId: "side", botColor: "green",
  kind: "question", level: "now", detail: null, count: 1, since: "2026-12-01T00:00:00Z",
};
const run = { id: "chosen", botId: "bruno", threadId: "side", status: "waiting_input" };
const question = { kind: "ask", text: "Which day?", status: "pending" };
const message = { id: "ask", threadId: "side", runId: run.id, blocks: [question] };
const snapshot = {
  botId: "bruno", threadId: "side", activeRuns: [run, { ...run, id: "other" }],
  messages: [message, { ...message, id: "later", runId: "other", blocks: [{ ...question, text: "Other question" }] }],
};

async function render(selection: Partial<NeedsYouItem> = {}, data: unknown = snapshot) {
  const threads = { get: vi.fn().mockResolvedValue(data), answer: vi.fn(), send: vi.fn(), markRead: vi.fn() };
  const onResolved = vi.fn(), onOpenInChat = vi.fn();
  await act(async () => root.render(<PendingAnswer item={{ ...item, ...selection }} client={{ threads } as never}
    onResolved={onResolved} onOpenInChat={onOpenInChat} />));
  expect(threads.answer).not.toHaveBeenCalled();
  expect(threads.markRead).not.toHaveBeenCalled();
  expect(onOpenInChat).not.toHaveBeenCalled();
  return { threads, onResolved, onOpenInChat };
}

it("answers only the selected run, retaining a failed draft for retry", async () => {
  const { threads, onResolved } = await render();
  expect(threads.get).toHaveBeenCalledExactlyOnceWith({ botId: "bruno" });
  expect(host.textContent).toContain("Which day?");
  expect(host.textContent).not.toContain("Other question");
  const field = host.querySelector("textarea")!;
  const button = host.querySelector("button")!;
  expect(button.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, " Friday ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  threads.answer.mockRejectedValueOnce(new Error("offline"));
  await act(async () => button.click());
  expect(onResolved).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  expect(field.value).toBe(" Friday ");
  await act(async () => button.click());
  expect(threads.answer).toHaveBeenLastCalledWith({ botId: "bruno", runId: "chosen", messageId: "ask", answer: "Friday" });
  expect(onResolved).toHaveBeenCalledOnce();
  expect(threads.send).not.toHaveBeenCalled();
  expect(threads.markRead).not.toHaveBeenCalled();
});

it("keeps explicit approval buttons and never offers a typed approval", async () => {
  const approval = { ...question, approvalEffectId: "effect", actions: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }] };
  const { threads, onResolved } = await render({ kind: "approval", threadId: null },
    { ...snapshot, messages: [{ ...message, blocks: [approval] }] });
  expect(host.querySelector("textarea,input")).toBeNull();
  const deny = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Deny");
  await act(async () => deny!.click());
  expect(threads.answer).toHaveBeenCalledExactlyOnceWith({ botId: "bruno", runId: "chosen", messageId: "ask", answer: "deny" });
  expect(onResolved).toHaveBeenCalledOnce();
});

it.each([
  { botId: "jarvis" }, { threadId: "different" }, { activeRuns: [{ ...run, status: "completed" }] },
  { messages: [snapshot.messages[1]] }, { messages: [{ ...message, blocks: [{ ...question, status: "answered" }] }] },
  { messages: [{ ...message, blocks: [{ ...question, input: "secret" }] }] },
  { messages: [{ ...message, blocks: [{ ...question, site: "example.com" }] }] },
  { messages: [{ ...message, blocks: [{ ...question, purpose: "login" }] }] },
  { messages: [{ ...message, blocks: [{ ...question, approvalEffectId: "effect" }] }] },
])("falls back without exposing a mismatched or protected ask %#", async patch => {
  const { onOpenInChat, threads } = await render({}, { ...snapshot, ...patch });
  expect(host.textContent).not.toContain("Which day?");
  expect(host.querySelector("button")?.textContent).toBe("Open in the chat");
  await act(async () => host.querySelector("button")!.click());
  expect(onOpenInChat).toHaveBeenCalledOnce();
  expect(threads.answer).not.toHaveBeenCalled();
});

it.each([{ kind: "takeover" as const }, { key: "roster:bruno" }])("requires an explicit chat visit without reading a run %#", async patch => {
  const { threads } = await render(patch);
  expect(threads.get).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Open in the chat");
});
