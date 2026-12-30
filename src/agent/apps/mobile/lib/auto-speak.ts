import type { MessageBlock } from "@mycellios/contracts";
import { speechFromBlocks } from "@mycellios/core";

const IN_PROGRESS_RUN_STATUSES = new Set(["running", "queued", "leased"]);

export type AutoSpeakMessage = {
  id: string;
  role: string;
  callId?: string;
  runId?: string;
  progress?: boolean;
  interrupted?: boolean;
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
  activeCallBotId?: string;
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
  if (!input.autoSpeak || input.activeCallBotId) {
    return { action: "seed", messageId: lastBotId };
  }
  if (!input.focused) return { action: "wait" };
  if (input.runStatus && IN_PROGRESS_RUN_STATUSES.has(input.runStatus)) {
    return { action: "wait" };
  }
  if (!lastBot || lastBot.id === input.lastSpokenMessageId) return { action: "wait" };
  if (lastBot.interrupted || lastBot.progress) return { action: "seed", messageId: lastBot.id };
  // The server can append a reply or a follow-up after the voice_call marker.
  // Leave narration off until a typed turn, including for a paged-out caller.
  const preceding = input.messages.slice(0, input.messages.lastIndexOf(lastBot));
  const origin = preceding.findLast(message =>
    message.role === "user" || message.blocks[0]?.kind === "voice_call",
  );
  const callRun = lastBot.runId && preceding.some(message =>
    message.role === "user" && message.callId && message.runId === lastBot.runId,
  );
  if (lastBot.callId || origin?.callId || origin?.blocks[0]?.kind === "voice_call" || callRun) {
    return { action: "seed", messageId: lastBot.id };
  }
  const text = speechFromBlocks(lastBot.blocks).trim();
  if (!text) return { action: "seed", messageId: lastBot.id };
  return { action: "speak", messageId: lastBot.id, text };
}
