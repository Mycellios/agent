import type { ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { isPeerReceiptBlocks } from "@mycellios/core";
import { peerRecipients } from "./peer-exchange-groups";
import type { PeerExchange } from "./peer-exchange-groups";
import { routineReference, routineRunBlock } from "./routine-run-groups";

/** A run of consecutive background rows folded behind one line. */
export interface BackgroundActivityGroup {
  /** The first member's id: the line is drawn there. */
  key: string;
  memberIds: string[];
  sources?: string[];
}

const PEER_UPDATE_INTENTS = new Set(["fyi", "result", "status"]);

/**
 * Background is what needs nothing from the person: a routine run that ended
 * without failure, or a peer update that asks for nothing. Failures, paused
 * runs, peer requests and questions, and anything else, break a run.
 */
export function isBackgroundActivity(message: ThreadMessage): boolean {
  const routine = routineRunBlock(message);
  // Named issues keep their own summary even when successes precede a failure.
  if (routine) return !routineReference(routine.routineName) &&
    (routine.status === "reported" || routine.status === "quiet");
  if (!isPeerReceiptBlocks(message.blocks)) return false;
  return message.blocks.every(
    (block) =>
      (block.kind === "bot_message_sent" || block.kind === "bot_message_received") &&
      block.intent !== undefined &&
      PEER_UPDATE_INTENTS.has(block.intent),
  );
}

/**
 * Groups runs of two or more consecutive background messages. Unread and day
 * boundaries break a run so those markers stay where the reader expects them.
 */
export function backgroundActivityGroups(
  items: readonly ThreadItem<ThreadMessage>[],
  isBoundary?: (message: ThreadMessage) => boolean,
  exchanges?: ReadonlyMap<string, PeerExchange>,
  mobile?: { isActivity?: (message: ThreadMessage) => boolean },
): Map<string, BackgroundActivityGroup> {
  const byMember = new Map<string, BackgroundActivityGroup>();
  let run: ThreadMessage[] = [];
  const close = () => {
    // Keep a named Mico exchange if it already covers the whole run. On
    // phones, a mix of exchanges, standalone work and routines shares one row.
    const first = run[0];
    if (first && run.length >= 2 && exchanges?.get(first.id)?.memberIds.length !== run.length) {
      const group: BackgroundActivityGroup = { key: first.id, memberIds: run.map(message => message.id) };
      if (mobile) {
        group.sources = [...new Set(run.flatMap(message => {
          const routine = routineRunBlock(message);
          return routine ? [routine.routineName] : peerRecipients(message).map(peer => peer.name);
        }).filter(name => name.trim()))];
      }
      for (const id of group.memberIds) byMember.set(id, group);
    }
    run = [];
  };
  for (const item of items) {
    if (item.kind !== "message" || (!mobile && exchanges?.has(item.message.id))) {
      close();
      continue;
    }
    if (run.length && isBoundary?.(item.message)) close();
    if (isBackgroundActivity(item.message) || mobile?.isActivity?.(item.message)) {
      run.push(item.message);
    } else {
      close();
    }
  }
  close();
  return byMember;
}

/**
 * The items the other groupings see: a folded row ends their runs and never joins them, so a
 * routine or exchange line can't start inside the fold and take a failure or request with it.
 */
export function outsideBackground(
  items: readonly ThreadItem<ThreadMessage>[],
  folded: ReadonlyMap<string, BackgroundActivityGroup>,
): ThreadItem<ThreadMessage>[] {
  return items.map((item) => item.kind === "message" && folded.has(item.message.id)
    ? { kind: "message", message: { ...item.message, blocks: [] } }
    : item);
}
