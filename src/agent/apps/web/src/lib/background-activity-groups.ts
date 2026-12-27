import type { MessageBlock, ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { routineRunBlock } from "./routine-run-groups";

/** A run of consecutive background rows folded behind one line. */
export interface BackgroundActivityGroup {
  /** The first member's id: the line is drawn there. */
  key: string;
  memberIds: string[];
  /** What the line must not hide: files other Micos sent, and routine runs that failed. */
  files: number;
  failures: number;
}

const PEER_UPDATE_INTENTS = new Set(["fyi", "result", "status"]);
const isPeerUpdate = (block: MessageBlock) =>
  (block.kind === "bot_message_sent" || block.kind === "bot_message_received") &&
  block.intent !== undefined && PEER_UPDATE_INTENTS.has(block.intent);
const isAttachment = (block: MessageBlock) => block.kind === "file" || block.kind === "image";

/**
 * Background is what needs nothing from the person: a routine run that ended, also with a
 * failure (the line counts it), a peer update with its files, or a switch to a backup model at
 * no cost. Paused runs, peer requests and questions, and anything else, break a run.
 */
export function isBackgroundActivity(message: ThreadMessage): boolean {
  const routine = routineRunBlock(message);
  if (routine) return routine.status !== "paused";
  const { blocks } = message;
  if (blocks.length && blocks.every(block =>
    block.kind === "model_switch" && block.costClass === "included" && !block.pendingCharge)) return true;
  return blocks.some(isPeerUpdate) && blocks.every(block => isPeerUpdate(block) || isAttachment(block));
}

/**
 * Groups runs of two or more consecutive background messages, and a lone update that brings
 * files. Unread and day boundaries break a run so those markers stay where the reader expects them.
 */
export function backgroundActivityGroups(
  items: readonly ThreadItem<ThreadMessage>[],
  { isBoundary, isActivity, isHidden }: {
    isBoundary?: (message: ThreadMessage) => boolean;
    /** Work recorded outside any answer, which natural style also folds. */
    isActivity?: (message: ThreadMessage) => boolean;
    /** A message that draws nothing must not split a run. */
    isHidden?: (message: ThreadMessage) => boolean;
  } = {},
): Map<string, BackgroundActivityGroup> {
  const byMember = new Map<string, BackgroundActivityGroup>();
  let run: ThreadMessage[] = [];
  const close = () => {
    const files = run.reduce((total, message) => total + message.blocks.filter(isAttachment).length, 0);
    if (run.length >= 2 || files) {
      const group: BackgroundActivityGroup = {
        key: run[0]!.id,
        memberIds: run.map(message => message.id),
        files,
        failures: run.filter(message => routineRunBlock(message)?.status === "failed").length,
      };
      for (const id of group.memberIds) byMember.set(id, group);
    }
    run = [];
  };
  for (const item of items) {
    if (item.kind !== "message") {
      close();
      continue;
    }
    if (isHidden?.(item.message)) continue;
    if (run.length && isBoundary?.(item.message)) close();
    if (isBackgroundActivity(item.message) || isActivity?.(item.message)) run.push(item.message);
    else close();
  }
  close();
  return byMember;
}

/**
 * The items the other groupings see: a folded row ends their runs and never joins them, so a
 * routine or exchange line can't start inside the fold and take a paused run or request with it.
 */
export function outsideBackground(
  items: readonly ThreadItem<ThreadMessage>[],
  folded: ReadonlyMap<string, BackgroundActivityGroup>,
): ThreadItem<ThreadMessage>[] {
  return items.map((item) => item.kind === "message" && folded.has(item.message.id)
    ? { kind: "message", message: { ...item.message, blocks: [] } }
    : item);
}
