import type { OpenWait, ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcClient } from "./rpc";

/** While a wait is open, how often the conversation checks whether it woke or was closed elsewhere. */
export const WAITS_POLL_MS = 30_000;

type WaitsClient = { tasks: Pick<RpcClient["tasks"], "waits" | "cancelWait"> };
/** "ended" is a wait that had already woken: its request goes on, so it is never called cancelled. */
export type CancelWaitOutcome = "cancelled" | "ended" | "failed";

/**
 * The next list, keeping the waits already shown. Servers that list only open waits drop one once
 * it ends; its row then says the wait is over instead of disappearing from the conversation.
 */
export function mergeWaits(shown: readonly OpenWait[], listed: readonly OpenWait[]): OpenWait[] {
  const ids = new Set(listed.map(wait => wait.waitId));
  return [...listed, ...shown.filter(wait => !ids.has(wait.waitId)).map(wait => wait.status === "closed" ? wait
    : { ...wait, status: "closed" as const, outcome: wait.outcome ?? "ready" as const })]
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.waitId.localeCompare(b.waitId));
}

const NO_WAITS: readonly OpenWait[] = [];

/** The waits (await_event) of one open conversation, and their cancellation. */
export function useConversationWaits({ rpc, botId, threadId, refreshKey }: {
  rpc: WaitsClient;
  /** Absent where the open chat has no waits, such as a group. */
  botId?: string;
  threadId?: string;
  /** Changes when the conversation's turn moves, so the waits are read again. */
  refreshKey?: string;
}): { waits: readonly OpenWait[]; cancel: (waitId: string) => Promise<CancelWaitOutcome> } {
  const key = botId && threadId ? `${botId}:${threadId}` : null;
  const [state, setState] = useState<{ key: string | null; waits: readonly OpenWait[] }>({ key: null, waits: NO_WAITS });
  const [reload, setReload] = useState(0);
  const current = useRef(key);
  current.current = key;
  const update = useCallback((forKey: string, next: (waits: readonly OpenWait[]) => readonly OpenWait[]) => {
    if (current.current !== forKey) return;
    setState(previous => {
      const before = previous.key === forKey ? previous.waits : NO_WAITS;
      const waits = next(before);
      // The transcript only renders again when a wait really changed.
      return previous.key === forKey && JSON.stringify(before) === JSON.stringify(waits) ? previous : { key: forKey, waits };
    });
  }, []);

  useEffect(() => {
    if (!key || !botId || !threadId) return;
    let live = true;
    let timer: number | undefined;
    // A hidden page reads nothing; it checks again when the next interval ends.
    const tick = () => {
      if (document.visibilityState === "visible") void load();
      else timer = window.setTimeout(tick, WAITS_POLL_MS);
    };
    const load = async () => {
      try {
        const listed = await rpc.tasks.waits({ botId, threadId, includeClosed: true });
        if (!live) return;
        update(key, waits => mergeWaits(waits, listed));
        if (listed.some(wait => wait.status !== "closed")) timer = window.setTimeout(tick, WAITS_POLL_MS);
      } catch {
        // The rows stay as they were; the next turn change reads them again.
      }
    };
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [rpc, key, botId, threadId, refreshKey, reload, update]);

  const cancel = useCallback(async (waitId: string): Promise<CancelWaitOutcome> => {
    try {
      const result = await rpc.tasks.cancelWait({ waitId });
      if (key && result.closed) update(key, waits => waits.map(wait => wait.waitId === waitId
        ? { ...wait, status: "closed" as const, outcome: undefined } : wait));
      return result.closed ? "cancelled" : "ended";
    } catch {
      return "failed";
    } finally {
      setReload(value => value + 1);
    }
  }, [rpc, key, update]);

  return { waits: state.key === key ? state.waits : NO_WAITS, cancel };
}

/**
 * Where each wait belongs in the conversation: after the turn that opened it, by item index.
 * One older than the loaded history waits for "Load earlier messages" (`hasOlder`).
 */
export function waitAnchors(items: readonly ThreadItem<ThreadMessage>[], waits: readonly OpenWait[], hasOlder: boolean): Map<number, OpenWait[]> {
  const anchors = new Map<number, OpenWait[]>();
  for (const wait of waits) {
    const opened = Date.parse(wait.openedAt);
    let index = items.findLastIndex(item => {
      const message = item.kind === "message" ? item.message : item.messages[0];
      return Boolean(message) && Date.parse(message!.createdAt) <= opened;
    });
    if (index < 0) {
      if (hasOlder || !items.length) continue;
      index = 0;
    }
    const at = items[index]!;
    const next = items[index + 1];
    // The turn may still write after it parked the request: its row closes that turn.
    const runId = at.kind === "message" && at.message.role === "bot" ? at.message.runId
      : next?.kind === "message" && next.message.role === "bot" ? next.message.runId : undefined;
    while (runId) {
      const following = items[index + 1];
      if (following?.kind !== "message" || following.message.role !== "bot" || following.message.runId !== runId) break;
      index++;
    }
    anchors.set(index, [...(anchors.get(index) ?? []), wait]);
  }
  return anchors;
}
