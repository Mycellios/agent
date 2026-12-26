import type { MessageBlock, ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { localDay } from "./message-bubble-group";

export type RoutineRunBlock = Extract<MessageBlock, { kind: "routine_run" }>;

/** Consecutive runs of one routine or one explicitly named issue, shown in the main chat as one line. */
export interface RoutineRunGroup {
  /** The first member's id: the line is drawn there and keeps its place as runs are added. */
  key: string;
  memberIds: string[];
  reference?: string;
  runs: Array<{ id: string; createdAt: string; block: RoutineRunBlock }>;
}

export function routineRunBlock(message: Pick<ThreadMessage, "blocks">): RoutineRunBlock | null {
  const [block] = message.blocks;
  return message.blocks.length === 1 && block?.kind === "routine_run" ? block : null;
}

/** Only an explicit issue prefix and title can join different routine ids. */
export function routineReference(name: string): string | undefined {
  return /^([A-Z][A-Z0-9]+-[0-9]+)\s*·\s*\S/u.exec(name.trim())?.[1];
}

/** Map each member to its line, retaining individual runs for links and search. */
export function routineRunGroups(
  items: readonly ThreadItem<ThreadMessage>[],
  unreadMessageId?: string | null,
): Map<string, RoutineRunGroup> {
  const byMember = new Map<string, RoutineRunGroup>();
  let current: RoutineRunGroup | null = null;
  const close = () => {
    if (current) for (const id of current.memberIds) byMember.set(id, current);
    current = null;
  };
  for (const item of items) {
    const block = item.kind === "message" ? routineRunBlock(item.message) : null;
    if (!block || item.kind !== "message") {
      close();
      continue;
    }
    const run = { id: item.message.id, createdAt: item.message.createdAt, block };
    const reference = routineReference(block.routineName);
    const first = current?.runs[0];
    if (current && first && run.id !== unreadMessageId &&
        first.block.fromBotId === block.fromBotId &&
        localDay(first.createdAt) === localDay(run.createdAt) &&
        current.reference === reference && (reference || first.block.routineId === block.routineId)) {
      current.memberIds.push(run.id);
      current.runs.push(run);
      continue;
    }
    close();
    current = { key: run.id, reference, memberIds: [run.id], runs: [run] };
  }
  close();
  return byMember;
}
