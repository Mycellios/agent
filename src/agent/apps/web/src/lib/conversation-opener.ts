import { createContext, useContext } from "react";
import { useNavigate } from "react-router-dom";

/**
 * Opens one of the open Mico's conversations the way its tabs do: the chat primes the
 * destination's cached history and switches in place, without the whole-page loading
 * frame a bare navigation shows. Returns false when it cannot (another Mico, no chat).
 */
export type ConversationOpener = (botId: string, threadId: string) => boolean;

export const ConversationOpenerContext = createContext<ConversationOpener | null>(null);

/** A conversation link inside the chat; outside it (or for another Mico) it navigates. */
export function useOpenConversation() {
  const opener = useContext(ConversationOpenerContext);
  const navigate = useNavigate();
  return (botId: string, threadId: string) => {
    if (opener?.(botId, threadId)) return;
    navigate({ pathname: `/app/${encodeURIComponent(botId)}`, search: `task=${encodeURIComponent(threadId)}` },
      { state: { conversationSwitch: true } });
  };
}
