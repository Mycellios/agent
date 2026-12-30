import type {
  GroupMember,
  ProductEvent,
  Run,
  ThreadMessage,
  ThreadSnapshot,
} from "@mycellios/contracts";
import {
  addressedGroupBotIds,
  groupLeadBotId,
  isRunTerminalEvent,
  isRunWorking,
  speechFromBlocks,
} from "@mycellios/core";

type ReplyMessage = Pick<
  ThreadMessage,
  "id" | "role" | "blocks" | "botId" | "runId" | "progress" | "interrupted"
>;
type RunRef = Pick<Run, "id" | "botId" | "status">;

/**
 * The group receipt can name a queue holder, even one that appeared during
 * send. Replay through our exact write and require each member's own start.
 * An existing run can resume only if its question names this answer.
 */
export async function followGroupVoiceRuns(
  subscribe: () => Promise<AsyncIterable<ProductEvent>>,
  scope: {
    before: ThreadSnapshot;
    read: () => Promise<ThreadSnapshot>;
    sent: { messageId?: string; runId: string; runIds?: string[]; seq: number };
    clientNonce: string;
    signal: AbortSignal;
  },
  confirm: (id: string, botId: string, cursor: number) => void,
) {
  const { before, sent, clientNonce, signal } = scope;
  if (!sent.messageId || signal.aborted) return;
  const pending = new Set([sent.runId, ...(sent.runIds ?? [])]);
  const earlier = new Set(before.messages.map((message) => message.runId));
  for (const run of [before.run, ...(before.activeRuns ?? [])]) if (run) earlier.add(run.id);
  const answers = new Map<string, string>();
  let receipt: ProductEvent | undefined;
  let cursor = before.cursor;
  let awaitingReplay = false;
  try {
    for await (const event of await subscribe()) {
      if (signal.aborted) return;
      if (event.threadId !== before.threadId) continue;
      if (event.type === "heartbeat") {
        // A superseded queue entry may disappear without ever starting. Only
        // retire it after a saved read, never on a heartbeat alone.
        if (!receipt) return;
        const snapshot = await scope.read().catch(() => null);
        if (signal.aborted || (snapshot && snapshot.threadId !== before.threadId)) return;
        if (!snapshot || snapshot.cursor < cursor) continue;
        const runs = [snapshot.run, ...(snapshot.activeRuns ?? [])];
        if (runs.some((run) => run && pending.has(run.id) && isRunWorking(run.status))) continue;
        // The read can overtake the live stream. Give an already saved reply
        // one replay interval to prove its start, without trusting it by ID.
        if (
          !awaitingReplay &&
          snapshot.cursor > cursor &&
          snapshot.messages.some(
            (message) =>
              message.runId &&
              pending.has(message.runId) &&
              message.seq > sent.seq &&
              isReply(message),
          )
        ) {
          awaitingReplay = true;
          continue;
        }
        return;
      }
      if (event.seq <= before.cursor) continue;
      cursor = Math.max(cursor, event.seq);
      if (event.type === "thread.cleared") return;
      const { payload, runId, botId } = event;
      if (!receipt) {
        if (event.type === "thread.message.created" && payload.messageId === sent.messageId) {
          if (
            payload.role !== "user" ||
            payload.clientNonce !== clientNonce ||
            payload.seq !== sent.seq ||
            runId !== sent.runId ||
            !Array.isArray(payload.runIds)
          )
            return;
          receipt = event;
          for (const id of pending) {
            if (!payload.runIds.includes(id) || (earlier.has(id) && !answers.has(id)))
              pending.delete(id);
          }
        } else {
          if (runId) earlier.add(runId);
          // Only the first recipient is in event.runId. A concurrent send can
          // have reserved any of the other members before they start working.
          if (Array.isArray(payload.runIds)) {
            for (const id of payload.runIds) if (typeof id === "string") earlier.add(id);
          }
          if (
            runId &&
            event.type === "thread.message.updated" &&
            payload.role === "bot" &&
            Array.isArray(payload.blocks) &&
            payload.blocks.some(
              (block) =>
                block?.kind === "ask" &&
                block.status === "answered" &&
                block.answerMessageId === sent.messageId,
            )
          )
            answers.set(runId, botId);
        }
      } else if (event.seq > receipt.seq && runId && pending.has(runId)) {
        awaitingReplay = false;
        if (event.type === "run.started") {
          pending.delete(runId);
          const owner = answers.get(runId);
          const matchesMember = runId !== sent.runId || botId === receipt.botId;
          if (matchesMember && (owner ? owner === botId : payload.trigger === "user"))
            confirm(runId, botId, event.seq);
        } else if (isRunTerminalEvent(event)) pending.delete(runId);
      }
      if (!pending.size) return;
    }
  } catch {
    // A missing receipt never authorizes guessing from the snapshot or resending.
  }
}

/** A durable Mico reply; live step notes and subagent rows are not answers. */
function isReply(message: ReplyMessage): message is ReplyMessage & { botId: string } {
  return (
    message.role === "bot" &&
    Boolean(message.botId) &&
    !message.progress &&
    !message.interrupted &&
    !message.id.startsWith("progress:") &&
    !message.id.startsWith("subagent:")
  );
}

/** Ids of the runs that are still producing their reply. */
export function workingRunIds(runs: readonly (RunRef | null | undefined)[]): Set<string> {
  return new Set(
    runs
      .filter((run): run is RunRef => Boolean(run && isRunWorking(run.status)))
      .map((run) => run.id),
  );
}

/**
 * Replies of the voice turn whose own Mico has finished, oldest first. Each member's answer
 * can be read while the others still work.
 */
export function finishedGroupReplies<M extends ReplyMessage>(
  messages: readonly M[],
  runIds: ReadonlySet<string>,
  seen: ReadonlySet<string>,
  working: ReadonlySet<string>,
): Array<M & { botId: string }> {
  return messages.filter(
    (message): message is M & { botId: string } =>
      isReply(message) &&
      Boolean(message.runId) &&
      runIds.has(message.runId!) &&
      !seen.has(message.id) &&
      !working.has(message.runId!),
  );
}

/** Consecutive replies of one Mico become one utterance in that Mico's voice. */
export function groupRepliesBySpeaker(
  messages: readonly (ReplyMessage & { botId: string })[],
): Array<{ botId: string; text: string }> {
  const parts: Array<{ botId: string; text: string }> = [];
  for (const message of messages) {
    const text = speechFromBlocks(message.blocks);
    if (!text) continue;
    const last = parts.at(-1);
    if (last?.botId === message.botId) last.text += `\n\n${text}`;
    else parts.push({ botId: message.botId, text });
  }
  return parts;
}

/** The member the voice panel shows: the one still working on the turn, else the lead. */
export function groupVoiceMember(
  members: readonly GroupMember[],
  leadBotId: string | null | undefined,
  working: readonly RunRef[] = [],
): GroupMember | undefined {
  const busy = working.find(
    (run) => isRunWorking(run.status) && members.some((member) => member.botId === run.botId),
  );
  const id =
    busy?.botId ??
    groupLeadBotId(
      members.map((member) => ({ id: member.botId, name: member.name })),
      leadBotId,
    );
  return members.find((member) => member.botId === id);
}

/**
 * The reply to read aloud after the person's newest message in a group: the first answer, or
 * the first from a member the message named. Undefined until that answer's turn has finished.
 */
export function groupReplyToRead<M extends ReplyMessage>(
  messages: readonly M[],
  members: readonly GroupMember[],
  activeRuns: readonly RunRef[] = [],
): (M & { botId: string }) | undefined {
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.role === "user") {
      start = index;
      break;
    }
  }
  if (start < 0) return undefined;
  const working = workingRunIds(activeRuns);
  const replies = messages
    .slice(start + 1)
    .filter(
      (message): message is M & { botId: string } =>
        isReply(message) && Boolean(speechFromBlocks(message.blocks)),
    );
  const request = speechFromBlocks(messages[start]!.blocks);
  const named = new Set(
    addressedGroupBotIds({
      text: request,
      members: members.map((member) => ({ id: member.botId, name: member.name })),
    }),
  );
  const reply = named.size ? replies.find((message) => named.has(message.botId)) : replies[0];
  return reply && !(reply.runId && working.has(reply.runId)) ? reply : undefined;
}
