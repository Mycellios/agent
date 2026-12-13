// @vitest-environment jsdom
import type { ThreadSnapshot } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { clearLocalConversationText, LocalConversationText, recentConversationText, showLocalConversationText,
  useLocalConversationText } from "./local-conversation-text";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const scope = { userId: "owner", spaceId: "personal", botId: "mico", threadId: "conversation" };
const recent = [{ id: "saved", role: "bot" as const, text: "<b>Saved message</b>" }];

afterEach(() => {
  clearLocalConversationText();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function message(id: string, role: "user" | "bot" | "system", text: string, extra: object = {}) {
  return { id, threadId: scope.threadId, seq: 1, role, createdAt: "2026-12-01T10:00:00Z",
    blocks: [{ kind: "text", text }], ...extra } as ThreadSnapshot["messages"][number];
}

it("keeps the last three settled texts after the latest context reset, without progress notes", () => {
  const messages = [
    message("old", "user", "Before reset"),
    { ...message("reset", "system", ""), blocks: [{ kind: "context_reset" }] } as ThreadSnapshot["messages"][number],
    message("a", "user", "First"),
    message("b", "bot", "Second"),
    message("progress:run", "bot", "Working"),
    message("note", "bot", "Note", { progress: true }),
    message("c", "user", "Third"),
    message("d", "bot", "x".repeat(3_000)),
  ];
  const result = recentConversationText(messages);
  expect(result.map(row => row.id)).toEqual(["b", "c", "d"]);
  expect(result[2]!.text).toHaveLength(2_500);
  expect(recentConversationText(messages.slice(0, 2))).toEqual([]);
});

it("shows saved text only for the exact conversation until it is cleared or expires", async () => {
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function View({ target }: { target: typeof scope | null }) {
    const shown = useLocalConversationText(target);
    return shown ? <LocalConversationText threadId={scope.threadId} recent={shown} /> : null;
  }
  await act(() => root.render(<View target={scope} />));
  expect(host.textContent).toBe("");
  await act(() => showLocalConversationText(scope, recent));
  // Plain text, never markup.
  expect(host.textContent).toBe("<b>Saved message</b>");
  expect(host.querySelector("b")).toBeNull();
  await act(() => root.render(<View target={{ ...scope, spaceId: "other" }} />));
  expect(host.textContent).toBe("");
  await act(() => root.render(<View target={scope} />));
  await act(() => clearLocalConversationText({ ...scope, threadId: "other" }));
  expect(host.textContent).toBe("<b>Saved message</b>");
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(host.textContent).toBe("");
  await act(() => showLocalConversationText(scope, recent));
  await act(() => clearLocalConversationText(scope));
  expect(host.textContent).toBe("");
  act(() => root.unmount());
});
