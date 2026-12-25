import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcClient } from "./rpc";

/** A delegated task a Mico is doing right now, or one the person stopped. */
export type Delegation = {
  taskId: string;
  botId: string;
  spaceId: string;
  /** Its own conversation, when it has one. */
  threadId?: string;
  status: string;
  title: string;
  revision: number;
  /** Stopped by the person, so it can be resumed. */
  paused: boolean;
};

const WAITS_FOR_PERSON = new Set(["waiting_input", "waiting_takeover"]);
const ACTIVE = new Set(["queued", "leased", "running", "waiting", "waiting_input", "waiting_takeover", "paused"]);
/** While something runs the list follows it closely; with nothing running it only looks for new work. */
const BUSY_POLL_MS = 10_000;
const IDLE_POLL_MS = 30_000;

type Client = Pick<RpcClient, "tasks">;

/**
 * The delegated work in progress in the sidebar's spaces, by the Mico doing it. One summary read
 * per space; the title and revision are read only for a task that is new or has moved.
 */
export function useRunningDelegations(
  clientFor: (spaceId: string) => Client,
  spaceIds: readonly string[],
  refreshKey = "",
) {
  const [rows, setRows] = useState<readonly Delegation[]>([]);
  const [reload, setReload] = useState(0);
  const details = useRef(new Map<string, Pick<Delegation, "title" | "revision" | "paused"> | null>());
  const spaces = [...new Set(spaceIds)].sort().join("\n");

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let delay = IDLE_POLL_MS;
    const readSpace = async (spaceId: string) => {
      const client = clientFor(spaceId);
      const listed = (await client.tasks.overview()).filter(row => ACTIVE.has(row.status));
      return Promise.all(listed.map(async (row): Promise<Delegation | null> => {
        const key = `${row.taskId}:${row.updatedAt}`;
        let detail = details.current.get(key);
        if (detail === undefined) {
          const own = (await client.tasks.work({ taskId: row.taskId })).find(item => item.id === row.taskId);
          // Only work handed to someone: the parent of a delegation is the Mico's own conversation.
          detail = own?.parentTaskId
            ? { title: own.expectedResult?.trim().split("\n")[0] ?? "", revision: own.delegationRevision, paused: own.paused }
            : null;
          details.current.set(key, detail);
        }
        // One that waits for the person in its own conversation is already listed as that conversation.
        if (!detail || (WAITS_FOR_PERSON.has(row.status) && row.taskThreadId)) return null;
        return { taskId: row.taskId, botId: row.botId, spaceId, status: row.status, threadId: row.taskThreadId, ...detail };
      }));
    };
    const load = async () => {
      if (document.visibilityState === "visible") {
        try {
          const read = await Promise.all(spaces.split("\n").filter(Boolean).map(readSpace));
          if (!live) return;
          const next = read.flat().filter(row => row !== null);
          setRows(next);
          delay = next.some(row => row.status !== "paused") ? BUSY_POLL_MS : IDLE_POLL_MS;
        } catch {
          // Keep what was last confirmed and try again.
        }
      }
      if (live) timer = window.setTimeout(load, delay);
    };
    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [clientFor, spaces, refreshKey, reload]);

  const control = useCallback(async (row: Delegation, action: "pause" | "resume" | "cancel") => {
    try {
      await clientFor(row.spaceId).tasks.controlWork({ taskId: row.taskId, expectedRevision: row.revision, action });
    } finally {
      details.current.clear();
      setReload(value => value + 1);
    }
  }, [clientFor]);

  return { rows, control };
}
