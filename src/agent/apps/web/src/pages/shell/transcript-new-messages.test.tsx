// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ThreadMessage } from "@mycellios/contracts";
import { foldPeerReplies } from "@mycellios/core";
import { act, createRef, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t, i18n: { locale: "en" } }),
    Trans: ({ children }: { children: ReactNode }) => children,
    Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
      (value === 1 ? one : other).replace("#", String(value)),
  };
});
import { ResponseStyleContext } from "../../lib/response-style";
import { Transcript } from "./transcript";

const noop = () => {};
const resolved = async () => {};
const message = (seq: number, role: "user" | "bot" = "bot"): ThreadMessage => ({
  id: `m${seq}`, threadId: "thread-1", seq, role, botId: "bot-1",
  blocks: [{ kind: "text", text: `Message ${seq}` }], createdAt: "2026-11-22T10:00:00.000Z",
} as ThreadMessage);

/** Lets the test say whether the New divider is on screen. */
let observed: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  i18n.load("en", {}); i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query !== "(width < 48rem)", addEventListener() {}, removeEventListener() {},
  }));
  observed = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observed.push(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

function renderTranscript(props: Partial<ComponentProps<typeof Transcript>>, style: "classic" | "natural" = "classic") {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  const all = {
    scrollRef: createRef<HTMLDivElement>(), scrollRequest: null, onScrollRequestHandled: noop, artifactTarget: { botId: "bot-1" },
    transcript: foldPeerReplies([message(0), message(1, "user"), message(2), message(3), message(4)], { includePeerReceipts: true }),
    showToolActivity: false, olderCursor: null, unreadAfterSeq: 1, loadingOlder: false, answerableAskIds: new Set<string>(),
    dismissableAskIds: new Set<string>(), running: false, workingBots: [], onLoadOlder: noop, onShowBot: noop, onAnswer: resolved,
    onReply: noop, onMarkUnread: noop, onQuote: noop, onReact: resolved, onJumpToMessage: noop, onOpenPeerMessages: noop,
    peerBot: () => undefined, onRefresh: resolved, onBotChanged: resolved, onAddRoutine: noop, voiceReady: false,
    speakingMessageId: null, onSpeak: noop, onOpenComputer: noop, ...props,
  } as ComponentProps<typeof Transcript>;
  act(() => root!.render(
    <MemoryRouter>
      <ResponseStyleContext.Provider value={style}><Transcript {...all} /></ResponseStyleContext.Provider>
    </MemoryRouter>,
  ));
  return host;
}

it("labels local days once, without an hour, even after hours of inactivity", () => {
  const at = (seq: number, day: number, hour: number) => ({
    ...message(seq), createdAt: new Date(2026, 10, day, hour, 30).toISOString(),
  });
  const host = renderTranscript({
    unreadAfterSeq: null,
    transcript: foldPeerReplies([at(1, 22, 8), at(2, 22, 23), at(3, 23, 0)]),
  });
  const days = [...host.querySelectorAll('[data-testid="time-separator"]')];
  expect(days.map(day => day.nextElementSibling?.getAttribute("data-message-id"))).toEqual(["m1", "m3"]);
  for (const day of days) expect(day.textContent).not.toMatch(/\d:\d/);
});

it("labels the next day before the first message after a call spanning midnight", () => {
  const host = renderTranscript({
    unreadAfterSeq: null,
    transcript: foldPeerReplies([
      { ...message(1, "user"), callId: "call", createdAt: new Date(2026, 10, 22, 23, 55).toISOString() },
      { ...message(2), callId: "call", createdAt: new Date(2026, 10, 23, 0, 5).toISOString() },
      { ...message(3), createdAt: new Date(2026, 10, 23, 9, 0).toISOString() },
    ]),
  });
  expect(host.querySelectorAll("[data-voice-chat-row]")).toHaveLength(1);
  const days = host.querySelectorAll('[data-testid="time-separator"]');
  expect(days).toHaveLength(2);
  expect(days[0]?.closest("[data-voice-chat-row]")).not.toBeNull();
  expect(days[1]?.nextElementSibling?.getAttribute("data-message-id")).toBe("m3");
});

it("prefers one named Mico exchange over generic activity and breaks at local midnight", () => {
  const peer = (seq: number, name: string, day: number): ThreadMessage => ({
    ...message(seq), createdAt: new Date(2026, 10, day, seq * 4).toISOString(),
    blocks: [{ kind: "bot_message_received", fromBotId: name, fromBotName: name, intent: "status", text: "Done" }],
  });
  const host = renderTranscript({
    unreadAfterSeq: null,
    transcript: foldPeerReplies([peer(1, "Ops", 22), peer(2, "QA", 22), peer(3, "Docs", 23)],
      { includePeerReceipts: true }),
  });
  const summary = host.querySelector<HTMLButtonElement>('[data-testid="peer-exchange"] button')!;
  expect(summary.textContent).toContain("2 messages with Ops and QA");
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector('[data-testid="background-activity"]')).toBeNull();
  expect(host.querySelector('[data-message-id="m3"]')?.textContent).toContain("Docs");
  act(() => summary.click());
  expect(host.querySelectorAll('[data-testid="peer-receipt-chip"]')).toHaveLength(3);
});

describe("background activity in the transcript", () => {
  const routine = (seq: number, status: "reported" | "failed"): ThreadMessage => ({
    ...message(seq), role: "system",
    blocks: [{ kind: "routine_run", fromBotId: "bot-1", routineId: "check", routineName: "Check",
      taskId: "task", runId: `run-${seq}`, status }],
  });
  const transcript = foldPeerReplies([routine(1, "reported"), routine(2, "reported"), routine(3, "failed")]);

  const update = (seq: number, intent: "status" | "question" | "request" = "status"): ThreadMessage => ({
    ...message(seq),
    blocks: [{ kind: "bot_message_received", fromBotId: "ops", fromBotName: "Ops", intent, text: "Check" }],
  });
  const mixed = foldPeerReplies<ThreadMessage>([
    update(1), update(2), routine(3, "reported"), update(4), routine(5, "failed"),
    update(6, "question"), update(7, "request"),
    { ...message(8), blocks: [{ kind: "file", artifactId: "report", name: "report.txt", size: 140, mimeType: "text/plain" }] },
    message(9),
  ], { includePeerReceipts: true });

  it.each(["natural", "classic"] as const)("keeps one reversible mobile summary for mixed %s activity, without hiding actions", style => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const host = renderTranscript({ transcript: mixed, unreadAfterSeq: null }, style);
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="background-activity"] button')!;
    expect(toggle.textContent).toBe("Activity · 4 · Ops, Check");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-testid="peer-exchange"]')).toBeNull();
    expect(host.querySelector('[data-outcome="failed"] a')?.getAttribute("href")).toBe("/app/bot-1?task=task");
    expect(host.querySelectorAll('[data-testid="peer-receipt-chip"]')).toHaveLength(2);
    expect(host.textContent).toContain("report.txt");
    expect(host.textContent).toContain("Message 9");
    toggle.focus();
    act(() => toggle.click());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll('[data-testid="peer-receipt-chip"]')).toHaveLength(5);
    expect(host.querySelector('[data-message-id="m3"] [data-outcome="reported"]')).toBeTruthy();
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-outcome="reported"]')).toBeNull();
  });

  it("separates mobile activity at unread markers and keeps blocked steps visible", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const work = (seq: number, outcome: "succeeded" | "error"): ThreadMessage => ({
      ...message(seq), blocks: [{ kind: "steps", steps: [{ label: "Checked", count: 1 }],
        tools: [{ id: `tool-${seq}`, name: "Read", outcome }] }],
    });
    const host = renderTranscript({
      transcript: foldPeerReplies([
        work(1, "succeeded"), update(2), work(3, "succeeded"), routine(4, "reported"),
        work(5, "error"), update(6),
      ], { includePeerReceipts: true }),
      unreadAfterSeq: 2, showToolActivity: true,
    }, "natural");
    const summaries = host.querySelectorAll('[data-testid="background-activity"]');
    expect(summaries).toHaveLength(2);
    expect(host.querySelector('[data-testid="unread-divider"]')?.nextElementSibling?.getAttribute("data-message-id")).toBe("m3");
    expect(host.querySelector('[data-message-id="m5"] [data-testid="turn-activity"]')).toBeTruthy();
    expect(host.querySelector('[data-message-id="m6"] [data-testid="peer-receipt-chip"]')).toBeTruthy();
  });

  it("keeps desktop named exchanges separate from routines", () => {
    const host = renderTranscript({ transcript: mixed, unreadAfterSeq: null }, "natural");
    expect(host.querySelector('[data-testid="peer-exchange"]')?.textContent).toContain("2 messages with Ops");
    expect(host.querySelector('[data-testid="background-activity"]')?.textContent).toBe("Background activity · 2");
  });

  it("preserves every status and destination in a single named issue, including consecutive successes", () => {
    const issue = (seq: number, status: "reported" | "failed" | "paused"): ThreadMessage => ({
      ...message(seq), role: "system", createdAt: new Date(2026, 10, 22, seq * 3).toISOString(),
      blocks: [{ kind: "routine_run", fromBotId: "bot-1", routineId: `check-${seq}`,
        routineName: `AD-5472 · Check ${seq}`, taskId: `task-${seq}`, runId: `run-${seq}`, status }],
    });
    const host = renderTranscript({
      unreadAfterSeq: null,
      transcript: foldPeerReplies([issue(1, "reported"), issue(2, "reported"), issue(3, "failed"),
        issue(4, "failed"), issue(5, "paused")]),
    });
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="routine-run-group-toggle"]')!;
    expect(toggle.textContent).toBe("AD-5472 · 2 failures · 1 paused · 2 completed");
    expect(host.querySelector('[data-testid="background-activity"]')).toBeNull();
    expect(host.querySelector('[data-testid="routine-run-open"]')).toBeNull();
    act(() => toggle.click());
    const rows = [...host.querySelectorAll('[data-testid="routine-run-group-list"] li')];
    expect(rows.map(row => row.getAttribute("data-outcome"))).toEqual(["reported", "reported", "failed", "failed", "paused"]);
    for (const [index, row] of rows.entries()) {
      expect(row.getAttribute("data-message-id")).toBe(`m${index + 1}`);
      expect(row.querySelector("a")?.getAttribute("href")).toBe(`/app/bot-1?task=task-${index + 1}`);
    }
  });

  it("keeps a failed run visible while the successful runs are folded", () => {
    const host = renderTranscript({ transcript, unreadAfterSeq: null });
    expect(host.querySelector('[data-testid="background-activity"] button')?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-outcome="reported"]')).toBeNull();
    expect(host.querySelector('[data-message-id="m3"] [data-outcome="failed"]')?.textContent).toContain("Check failed");
  });

  it.each(["m1", "m2"])("highlights the mounted run for a jump to %s, never its summary", (messageId) => {
    vi.stubGlobal("CSS", { escape: (id: string) => id });
    const handled = vi.fn();
    const animate = vi.fn();
    const { scrollTo: originalScroll, animate: originalAnimate } = Element.prototype;
    Object.assign(Element.prototype, { scrollTo: noop, animate });
    try {
      const host = renderTranscript({
        transcript, unreadAfterSeq: null, scrollRequest: { messageId, nonce: 1 }, onScrollRequestHandled: handled,
      });
      const row = host.querySelector(`[data-message-id="${messageId}"]`);
      expect(row?.querySelector('[data-outcome="reported"]')).toBeTruthy();
      expect(handled).toHaveBeenCalledOnce();
      expect(animate).toHaveBeenCalledOnce();
      expect(animate.mock.contexts[0]).toBe(row);
    } finally {
      Object.assign(Element.prototype, { scrollTo: originalScroll, animate: originalAnimate });
    }
  });
});

it.each(["m2", "m4"])("highlights the mounted message for a jump to %s inside a Mico exchange, never its summary", (messageId) => {
  const peer = (seq: number, name: string): ThreadMessage => ({
    ...message(seq),
    blocks: [{ kind: "bot_message_received", fromBotId: name.toLowerCase(), fromBotName: name, intent: "status", text: `${name} is done` }],
  });
  const work: ThreadMessage = { ...message(3), blocks: [{ kind: "steps", steps: [{ label: "Checked", count: 1 }], durationMs: 1000 }] };
  const transcript = foldPeerReplies([message(1, "user"), peer(2, "DevOps"), work, peer(4, "Analyst"), message(5)], { includePeerReceipts: true });
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  const animate = vi.fn();
  const { scrollTo: originalScroll, animate: originalAnimate } = Element.prototype;
  Object.assign(Element.prototype, { scrollTo: noop, animate });
  try {
    const host = renderTranscript({ transcript, unreadAfterSeq: null, showToolActivity: true, scrollRequest: { messageId, nonce: 1 } });
    const row = host.querySelector(`[data-message-id="${messageId}"]`);
    expect(row?.textContent).toContain(messageId === "m2" ? "DevOps" : "Analyst");
    expect(animate).toHaveBeenCalledOnce();
    expect(animate.mock.contexts[0]).toBe(row);
    expect(row?.querySelector('[data-testid="peer-exchange"]')).toBeNull();
  } finally {
    Object.assign(Element.prototype, { scrollTo: originalScroll, animate: originalAnimate });
  }
});

describe("new messages in a long conversation", () => {
  it("paints recent rows first and mounts the older rows in batches", async () => {
    vi.useFakeTimers();
    try {
      const host = renderTranscript({
        deferEarlierMessages: true, unreadAfterSeq: null,
        transcript: foldPeerReplies(Array.from({ length: 24 }, (_, seq) => message(seq))),
      });
      const rows = () => host.querySelectorAll("[data-message-id]").length;
      expect(rows()).toBe(8);
      expect(host.querySelector('[data-message-id="m23"]')).not.toBeNull();
      for (const count of [8, 13, 18, 23, 24]) {
        await act(async () => { vi.advanceTimersToNextFrame(); });
        expect(rows()).toBe(count);
      }
      expect(host.querySelector('[data-message-id="m0"]')).not.toBeNull();
      expect(host.querySelector('[data-message-id="m23"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says how many are new while the New divider is out of sight, with jump and Mark as read", () => {
    const onMarkRead = vi.fn();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const host = renderTranscript({ onMarkRead });
    expect(host.querySelector('[data-testid="unread-divider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="new-messages-banner"]')).toBeNull();
    act(() => observed.at(-1)!([{ isIntersecting: false }]));
    const banner = host.querySelector('[data-testid="new-messages-banner"]')!;
    expect(banner.textContent).toContain("3 new messages");
    const buttons = Array.from(banner.querySelectorAll("button"));
    act(() => buttons.find(button => button.textContent === "Jump")!.click());
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "start" }));
    act(() => buttons.find(button => button.textContent === "Mark as read")!.click());
    expect(onMarkRead).toHaveBeenCalledOnce();
    act(() => observed.at(-1)!([{ isIntersecting: true }]));
    expect(host.querySelector('[data-testid="new-messages-banner"]')).toBeNull();
  });

  it("shows nothing without a divider", () => {
    const host = renderTranscript({ unreadAfterSeq: null });
    expect(observed).toHaveLength(0);
    expect(host.querySelector('[data-testid="new-messages-banner"]')).toBeNull();
  });
});
