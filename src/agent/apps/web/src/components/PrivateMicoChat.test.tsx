// @vitest-environment jsdom
import type { PrivateMessage, PrivateMico, PrivateMicoEvent, PrivateMicosBridge } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrivateMicoChat } from "./PrivateMicoChat";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((text, part, index) => text + part + (values[index] ?? ""), "") }),
}));

const CONVERSATION = `pconv_${"2".repeat(32)}`;
const mico = { id: `pmico_${"1".repeat(32)}`, name: "Diary" } as PrivateMico;
const message = (seq: number, role: "user" | "assistant", text: string): PrivateMessage =>
  ({ id: `pmsg_${String(seq).repeat(32).slice(0, 32)}`, conversationId: CONVERSATION, seq, role, text, createdAt: "2026-11-28T10:00:00.000Z" });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let emit: (event: PrivateMicoEvent) => void;
let bridge: PrivateMicosBridge;
const fetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetch);
  fetch.mockReset();
  bridge = {
    messages: vi.fn(async () => [message(1, "user", "hello"), message(2, "assistant", "Hi there")]),
    send: vi.fn(async (input: { text: string }) => message(3, "user", input.text)),
    stop: vi.fn(async () => undefined),
    onEvent: vi.fn((listener: (event: PrivateMicoEvent) => void) => { emit = listener; return () => undefined; }),
  } as unknown as PrivateMicosBridge;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });

it("reads, streams and sends only through Desktop's private bridge", async () => {
  await act(() => root.render(<PrivateMicoChat bridge={bridge} mico={mico} conversationId={CONVERSATION} />));
  await flush();
  expect(bridge.messages).toHaveBeenCalledWith({ conversationId: CONVERSATION });
  expect(host.textContent).toContain("hello");
  expect(host.textContent).toContain("Hi there");

  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, "Plan my week");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  await flush();
  expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: CONVERSATION, text: "Plan my week", clientId: expect.any(String) }));

  await act(async () => {
    emit({ type: "message", message: message(3, "user", "Plan my week") });
    emit({ type: "state", conversationId: CONVERSATION, state: "running", waiting: 0 });
    emit({ type: "draft", conversationId: CONVERSATION, text: "Monday: rest" });
    emit({ type: "draft", conversationId: `pconv_${"9".repeat(32)}`, text: "another chat" });
  });
  expect(host.textContent).toContain("Monday: rest");
  expect(host.textContent).not.toContain("another chat");
  await act(async () => { (host.querySelector("button[aria-label=Stop]") as HTMLButtonElement).click(); });
  expect(bridge.stop).toHaveBeenCalledWith(CONVERSATION);

  await act(async () => {
    emit({ type: "message", message: { ...message(4, "assistant", "Monday: rest"), incomplete: true } });
    emit({ type: "state", conversationId: CONVERSATION, state: "idle", waiting: 0 });
  });
  expect(host.textContent).toContain("Stopped before it finished.");
  expect(fetch).not.toHaveBeenCalled();
});

it("attaches files through Desktop's dialog and sends them as references to the Mico's folder", async () => {
  const file = { path: "attachments/budget.csv", name: "budget.csv", mimeType: "text/csv" as const, bytes: 120 };
  (bridge as unknown as { attach: unknown }).attach = vi.fn(async () => [file]);
  await act(() => root.render(<PrivateMicoChat bridge={bridge} mico={mico} conversationId={CONVERSATION} />));
  await flush();
  const submit = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
  expect(submit.disabled).toBe(true);
  await act(async () => { host.querySelector<HTMLButtonElement>("button[aria-label='Attach files from this PC']")!.click(); });
  await flush();
  expect(bridge.attach).toHaveBeenCalledWith(CONVERSATION);
  expect(host.querySelector("[data-attachment='attachments/budget.csv']")?.textContent).toContain("budget.csv");
  expect(submit.disabled).toBe(false);
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  await flush();
  expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: CONVERSATION, text: "", attachments: ["attachments/budget.csv"] }));
  expect(host.querySelector("form [data-attachment]")).toBeNull();

  await act(async () => { emit({ type: "message", message: { ...message(3, "user", ""), attachments: [file] } }); });
  expect(host.querySelector("[data-role=user] [data-attachment]")?.textContent).toContain("budget.csv");
  await act(async () => {
    emit({ type: "state", conversationId: CONVERSATION, state: "running", waiting: 0 });
    emit({ type: "activity", conversationId: CONVERSATION, text: "Did not start: Notes" });
  });
  expect(host.textContent).toContain("Did not start: Notes");
  expect(fetch).not.toHaveBeenCalled();
});

it("shows a turn's failure in the person's language and keeps the draft when sending fails", async () => {
  (bridge.send as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
    new Error("Error invoking remote method 'desktop.privateMicos.send': Error: Sign in on this PC to use Private Micos."),
  );
  await act(() => root.render(<PrivateMicoChat bridge={bridge} mico={mico} conversationId={CONVERSATION} />));
  await flush();
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, "keep me");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  await flush();
  expect(host.querySelector("[role=alert]")?.textContent).toBe("Sign in on this PC to use Private Micos.");
  expect(textarea.value).toBe("keep me");
});
