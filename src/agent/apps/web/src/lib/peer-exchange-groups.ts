import type { ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { localDay } from "./message-bubble-group";

/** Consecutive messages between Micos and their surrounding recorded activity. */
export interface PeerExchange {
  /** The first member's id: stable while the run keeps its first message. */
  key: string;
  memberIds: string[];
  /** The other Micos in the run, in order of first appearance. */
  peers: { id: string; name: string }[];
  receiptCount: number;
  includesActivity: boolean;
}

export function peerRecipients(message: ThreadMessage): { id: string; name: string }[] {
  return message.blocks.flatMap(block => {
    if (block.kind === "bot_message_received") return [{ id: block.fromBotId, name: block.fromBotName }];
    if (block.kind !== "bot_message_sent") return [];
    return block.recipients?.length
      ? block.recipients.map(recipient => ({ id: recipient.botId, name: recipient.botName }))
      : [{ id: block.toBotId, name: block.toBotName }];
  });
}

/** Only an actual exchange can start a group. Other transcript content ends it. */
export function peerExchanges(
  items: readonly ThreadItem<ThreadMessage>[],
  isActivity?: (message: ThreadMessage) => boolean,
  unreadMessageId?: string | null,
  includeReceipt?: (message: ThreadMessage) => boolean,
): Map<string, PeerExchange> {
  const byMember = new Map<string, PeerExchange>();
  let run: ThreadMessage[] = [];
  let receiptCount = 0;
  const close = () => {
    if (run.length >= 2) {
      const peers = new Map<string, PeerExchange["peers"][number]>();
      for (const peer of run.flatMap(peerRecipients)) {
        if (peer.name.trim() && !peers.has(peer.id)) peers.set(peer.id, peer);
      }
      const exchange: PeerExchange = {
        key: run[0]!.id,
        memberIds: run.map(message => message.id),
        peers: [...peers.values()],
        receiptCount,
        includesActivity: receiptCount < run.length,
      };
      for (const message of run) byMember.set(message.id, exchange);
    }
    run = [];
    receiptCount = 0;
  };
  for (const item of items) {
    if (item.kind !== "message") {
      close();
      continue;
    }
    const { message } = item;
    const first = run[0];
    if (message.id === unreadMessageId || (first && localDay(first.createdAt) !== localDay(message.createdAt))) {
      close();
    }
    // A receipt next to an answer or an alert must never hide that content.
    if (message.blocks.length && (includeReceipt?.(message) ?? true) && message.blocks.every(block =>
      block.kind === "bot_message_sent" || block.kind === "bot_message_received")) {
      run.push(message);
      receiptCount++;
    } else if (run.length && isActivity?.(message)) {
      run.push(message);
    } else {
      close();
    }
  }
  close();
  return byMember;
}
