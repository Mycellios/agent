import type { MessageBlock } from "@mycellios/contracts";
import { groupVoiceChats, speechFromBlocks } from "@mycellios/core";

const IN_PROGRESS_RUN_STATUSES = new Set(["running", "queued", "leased"]);

export type AutoSpeakMessage = {
  id: string;
  role: string;
  callId?: string;
  runId?: string;
  blocks: MessageBlock[];
};

export type AutoSpeakDecision =
  | { action: "seed"; messageId: string | null }
  | { action: "wait" }
  | { action: "speak"; messageId: string; text: string };

/** Same speak-on-finish gate as web Shell: skip history, wait out in-flight runs. */
export function nextAutoSpeakAction(input: {
  botId: string;
  autoSpeak: boolean;
  onCall?: boolean;
  focused: boolean;
  snapshotReady: boolean;
  lastSpokenBotId: string | null;
  lastSpokenMessageId: string | null;
  runStatus?: string | null;
  messages: ReadonlyArray<AutoSpeakMessage>;
}): AutoSpeakDecision {
  if (!input.snapshotReady) return { action: "wait" };
  const lastBot = [...input.messages].reverse().find((message) => message.role === "bot");
  const lastBotId = lastBot?.id ?? null;
  if (input.lastSpokenBotId !== input.botId) {
    return { action: "seed", messageId: lastBotId };
  }
  if (!input.autoSpeak || input.onCall) {
    return { action: "seed", messageId: lastBotId };
  }
  if (!input.focused) return { action: "wait" };
  if (input.runStatus && IN_PROGRESS_RUN_STATUSES.has(input.runStatus)) {
    return { action: "wait" };
  }
  if (!lastBot || lastBot.id === input.lastSpokenMessageId) return { action: "wait" };
  // A delayed snapshot can arrive after hang-up. A bot message can belong
  // to the call by run alone, so use the same grouping as the thread.
  if (groupVoiceChats([...input.messages]).some(
    item => item.kind === "voiceChat" && item.messages.includes(lastBot),
  )) return { action: "seed", messageId: lastBot.id };
  const text = speechFromBlocks(lastBot.blocks).trim();
  if (!text) return { action: "seed", messageId: lastBot.id };
  return { action: "speak", messageId: lastBot.id, text };
}
