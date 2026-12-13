import { readConversationHistory } from "./query";
import { conversationWarmTargets, readConversationTabs } from "./thread-tabs";

/** Only use remembered identifiers as hints for a regular, authorized history read. */
export function warmRememberedConversation(
  userId: string,
  spaceId: string | null,
  botId: string,
  verifiedDefaultSpace?: string,
) {
  const remembered = (space: string | null) =>
    conversationWarmTargets(readConversationTabs(JSON.stringify([userId, space, botId])))[0];
  const taskThreadId = remembered(spaceId) ??
    (spaceId === null && verifiedDefaultSpace ? remembered(verifiedDefaultSpace) : undefined);
  if (taskThreadId) {
    void readConversationHistory(userId, spaceId, botId, { botId, taskThreadId }, Infinity).catch(() => undefined);
  }
}
