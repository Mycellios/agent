import type { ThreadSnapshot } from "@mycellios/contracts";
import { useEffect, useRef, useState } from "react";
import type { RpcClient } from "../../lib/rpc";

export type NextChatPrompt = { id: string; text: string };
export type NextPromptTarget = { botId: string } | { groupId: string };
export type NextPromptRequest = {
  id: string;
  botId?: string;
  groupId?: string;
  taskThreadId?: string;
  runId: string;
};

export function nextPromptRequest(
  snapshot: ThreadSnapshot | null, scope: string, target: NextPromptTarget | null, taskThreadId?: string,
): NextPromptRequest | null {
  if (!snapshot?.lastCompletedUserRunId || !target) return null;
  if ("botId" in target) {
    if (snapshot.botId !== target.botId || (taskThreadId && snapshot.threadId !== taskThreadId)) return null;
  } else if (snapshot.groupId !== target.groupId) return null;
  const reply = snapshot.messages.findLast(message => message.role === "user" || message.role === "bot");
  if (reply?.role !== "bot" || reply.runId !== snapshot.lastCompletedUserRunId || reply.progress || reply.callId ||
      !reply.blocks.some(block => block.kind === "text" && block.text.trim())) return null;
  return { id: JSON.stringify([scope, snapshot.threadId, reply.runId]), ...target, taskThreadId, runId: reply.runId };
}

export function useNextChatPrompt(rpc: RpcClient, target: NextPromptRequest | null): NextChatPrompt | null {
  const id = target?.id;
  const botId = target?.botId;
  const groupId = target?.groupId;
  const taskThreadId = target?.taskThreadId;
  const runId = target?.runId;
  const attempted = useRef<string | undefined>(undefined);
  const [suggestion, setSuggestion] = useState<NextChatPrompt | null>(null);
  useEffect(() => {
    if (!id || (!botId && !groupId) || !runId || attempted.current === id) return;
    const controller = new AbortController();
    const input = groupId
      ? { groupId, runId }
      : { botId: botId!, ...(taskThreadId ? { taskThreadId } : {}), runId };
    const timer = window.setTimeout(() => {
      attempted.current = id;
      void rpc.threads.suggestNextPrompt(input, { signal: controller.signal })
        .then(({ text }) => {
          if (text && !controller.signal.aborted) setSuggestion({ id, text });
        }).catch(() => undefined);
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [rpc, id, botId, groupId, taskThreadId, runId]);
  return id && suggestion?.id === id ? suggestion : null;
}
