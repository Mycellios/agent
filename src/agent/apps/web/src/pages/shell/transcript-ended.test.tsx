// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { Run, ThreadMessage } from "@mycellios/contracts";
import { foldPeerReplies, runStalledError } from "@mycellios/core";
import { act, createRef, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t, i18n: { locale: "en" } }), Trans: ({ children }: { children: ReactNode }) => children };
});
import { Transcript } from "./transcript";

const noop = () => {};
const resolved = async () => {};
const message = (seq: number, role: "user" | "bot", runId?: string): ThreadMessage => ({
  id: `m${seq}`, threadId: "thread-1", seq, role, botId: "bot-1", ...(runId ? { runId } : {}),
  blocks: [{ kind: "text", text: `Message ${seq}` }], createdAt: "2026-12-06T10:00:00.000Z",
} as ThreadMessage);
const lastRun = (status: Run["status"], error: string | null = null, trigger: Run["trigger"] = "user"): Run => ({
  id: "run-2", botId: "bot-1", threadId: "thread-1", taskId: "task-1", status, trigger, routineId: null,
  modelProvider: null, modelId: null, error, startedAt: "2026-12-06T10:00:01.000Z",
  completedAt: "2026-12-06T10:16:00.000Z", createdAt: "2026-12-06T10:00:00.000Z",
});

let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  i18n.load("en", {}); i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  window.matchMedia ??= (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

function renderTranscript(props: Partial<ComponentProps<typeof Transcript>>) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  const all = {
    scrollRef: createRef<HTMLDivElement>(), scrollRequest: null, onScrollRequestHandled: noop, artifactTarget: { botId: "bot-1" },
    transcript: foldPeerReplies([message(0, "user"), message(1, "bot", "run-1"), message(2, "user")], { includePeerReceipts: true }),
    showToolActivity: false, olderCursor: null, unreadAfterSeq: null, loadingOlder: false, answerableAskIds: new Set<string>(),
    dismissableAskIds: new Set<string>(), running: false, workingBots: [], onLoadOlder: noop, onShowBot: noop, onAnswer: resolved,
    onReply: noop, onMarkUnread: noop, onQuote: noop, onReact: resolved, onJumpToMessage: noop, onOpenPeerMessages: noop,
    peerBot: () => undefined, onRefresh: resolved, onBotChanged: resolved, onAddRoutine: noop, voiceReady: false,
    speakingMessageId: null, onSpeak: noop, onOpenComputer: noop, ...props,
  } as ComponentProps<typeof Transcript>;
  act(() => root!.render(<Transcript {...all} />));
  return host;
}

const marker = (host: HTMLElement) => host.querySelector('[data-testid="ended-without-reply"]');

describe("a person's turn that ended without a reply", () => {
  it("says so under the person's message, with how it ended", () => {
    expect(marker(renderTranscript({ lastRun: lastRun("cancelled") }))?.textContent).toBe("Stopped before replying.");
    act(() => root?.unmount());
    expect(marker(renderTranscript({ lastRun: lastRun("failed", runStalledError(15)) }))?.textContent)
      .toBe("Ended without replying: no progress for too long.");
  });

  it("is absent while the turn runs, after a reply and for a quiet background turn", () => {
    expect(marker(renderTranscript({ lastRun: lastRun("running"), running: true }))).toBeNull();
    act(() => root?.unmount());
    expect(marker(renderTranscript({
      lastRun: lastRun("failed"),
      transcript: foldPeerReplies([message(0, "user"), message(1, "bot", "run-2")], { includePeerReceipts: true }),
    }))).toBeNull();
    act(() => root?.unmount());
    expect(marker(renderTranscript({ lastRun: lastRun("failed", null, "routine") }))).toBeNull();
  });
});
