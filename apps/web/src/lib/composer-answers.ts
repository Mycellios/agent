import type { ThreadMessage } from "@mycellios/contracts";

/** Find answered cards whose reply already has its own visible message. */
export function composerAnswers(messages: readonly ThreadMessage[]): ReadonlyMap<string, ReadonlySet<number>> {
  const userMessages = new Set(messages.filter(message => message.role === "user").map(message => message.id));
  const answers = new Map<string, Set<number>>();
  messages.forEach((message, index) => {
    if (message.role !== "bot") return;
    const following = messages[index + 1];
    // Older composer replies resumed the same run and followed the question immediately.
    const legacyReply = following?.role === "user" && message.runId && following.runId === message.runId &&
      message.seq !== undefined && following.seq === message.seq + 1 && following.blocks.length === 1 &&
      following.blocks[0]?.kind === "text" ? following.blocks[0].text.trim() : undefined;
    const linked = new Set<number>();
    message.blocks.forEach((block, blockIndex) => {
      if (block.kind !== "ask" || block.status !== "answered") return;
      if (block.answerMessageId ? userMessages.has(block.answerMessageId) :
        Boolean(legacyReply && block.answer?.trim() === legacyReply)) linked.add(blockIndex);
    });
    if (linked.size) answers.set(message.id, linked);
  });
  return answers;
}
