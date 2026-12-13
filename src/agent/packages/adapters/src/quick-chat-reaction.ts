import type { MessageBlock, MessageReaction } from "@mycellios/contracts";
import { isExactNoResponse } from "./silent-reply.js";

export const QUICK_CHAT_REACTION_TOOL = "react_to_user_message";
export const QUICK_CHAT_REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "😮"] as const;
const SOCIAL_ACKS = [
  /^(?:(?:muchas|mil) )?gracias(?: (?:de verdad|por todo|por la ayuda))?$/iu,
  /^thank(?:s| you)(?: (?:so much|a lot|for your help))?$/iu,
  /^(?:genial|estupendo|excelente(?: trabajo)?|me encanta|qué bien|bien hecho|nice|great(?: job)?|love it|well done)$/iu,
  /^(?:(?:ja){2,}|(?:ha){2,}|🎉|😂|❤️)$/iu,
];

/** History is newest first. Only offer a reaction to a short, self-contained social message. */
export function quickChatReactionTarget(
  sourceMessageId: string | null | undefined,
  history: readonly { id: string; role: string; blocks: readonly MessageBlock[]; replyToMessageId?: string | null }[],
): string | undefined {
  const sourceIndex = history.findIndex(message => message.id === sourceMessageId);
  const source = history[sourceIndex];
  const block = source?.blocks[0];
  if (source?.role !== "user" || source.replyToMessageId || source.blocks.length !== 1 || block?.kind !== "text") return;
  const text = block.text.trim().replace(/^¡/, "").replace(/[!.]+$/, "").trimEnd();
  if (text.length > 80 || !SOCIAL_ACKS.some(pattern => pattern.test(text))) return;

  // The next two human turns after a reaction use ordinary replies.
  let earlierUserTurns = 0;
  for (const message of history.slice(sourceIndex + 1)) {
    if (message.role === "bot" && message.blocks.some(block => block.kind === "text" && block.reaction)) return;
    if (message.role === "user" && ++earlierUserTurns === 2) break;
  }
  return source.id;
}

export function quickChatReactionReply(
  emoji: MessageReaction | undefined,
  assembled: string,
  blocks: readonly MessageBlock[],
): MessageBlock[] | undefined {
  if (!emoji || blocks.some(block => block.kind !== "text")) return;
  const blockText = blocks.map(block => block.kind === "text" ? block.text : "").join("").trim();
  if ([assembled.trim(), blockText].some(text => text && !isExactNoResponse(text))) return;
  return [{ kind: "text", text: emoji, reaction: true }];
}
