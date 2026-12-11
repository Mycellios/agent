import type { DesktopConversationScope, DesktopConversationText, ThreadSnapshot } from "@mycellios/contracts";
import { useSyncExternalStore } from "react";

/** How many recent messages Desktop keeps per conversation, and how long one may stand in. */
const RECENT_MESSAGES = 3;
const RECENT_TEXT_CHARACTERS = 2_500;
const SHOWN_AT_MOST_MS = 30_000;

let shown: { key: string; recent: readonly DesktopConversationText[]; expiry: number } | undefined;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function scopeKey(scope: DesktopConversationScope) {
  return JSON.stringify([scope.userId, scope.spaceId, scope.botId, scope.threadId]);
}

/** Lets the exact destination paint its saved text while its authorized history read is pending. */
export function showLocalConversationText(scope: DesktopConversationScope, recent: readonly DesktopConversationText[]) {
  clearLocalConversationText();
  if (!recent.length) return;
  shown = { key: scopeKey(scope), recent, expiry: window.setTimeout(() => clearLocalConversationText(), SHOWN_AT_MOST_MS) };
  notify();
}

/** Without a scope, clears whatever is shown; with one, only that conversation's text. */
export function clearLocalConversationText(scope?: DesktopConversationScope) {
  if (!shown || (scope && shown.key !== scopeKey(scope))) return;
  window.clearTimeout(shown.expiry);
  shown = undefined;
  notify();
}

export function useLocalConversationText(scope: DesktopConversationScope | null) {
  const key = scope ? scopeKey(scope) : null;
  return useSyncExternalStore(subscribe, () => (key && shown?.key === key ? shown.recent : undefined));
}

/** The last few plain-text replies and requests after the latest context reset, without progress notes. */
export function recentConversationText(messages: ThreadSnapshot["messages"]): DesktopConversationText[] {
  const recent: DesktopConversationText[] = [];
  for (let index = messages.length - 1; index >= 0 && recent.length < RECENT_MESSAGES; index -= 1) {
    const message = messages[index]!;
    if (message.blocks.some(block => block.kind === "context_reset")) break;
    if ((message.role !== "user" && message.role !== "bot") || message.progress ||
      message.id.startsWith("progress:") || message.id.startsWith("subagent:")) continue;
    const text = message.blocks.flatMap(block => block.kind === "text" ? [block.text] : []).join("\n").trim();
    if (text) recent.unshift({ id: message.id, role: message.role, text: text.slice(-RECENT_TEXT_CHARACTERS) });
  }
  return recent;
}

/** Saved text only, never actions: the loading state of a conversation whose history is on its way. */
export function LocalConversationText({ threadId, recent }: {
  threadId: string;
  recent: readonly DesktopConversationText[];
}) {
  return (
    <div data-local-conversation-text={threadId} aria-busy="true"
      className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden px-3 pb-8 md:px-[max(1.75rem,calc((100%_-_48rem)/2))] md:pb-13">
      {recent.map(message => (
        <div key={message.id} dir="auto" className={"max-h-56 shrink-0 overflow-hidden whitespace-pre-wrap wrap-anywhere rounded-[20px] px-3.5 py-2.5 text-body1 " +
          (message.role === "user"
            ? "self-end max-w-[min(84%,39rem)] bg-chat-user text-chat-user-foreground"
            : "self-start max-w-[min(92%,42rem)] bg-muted text-foreground")}>
          {message.text}
        </div>
      ))}
    </div>
  );
}
