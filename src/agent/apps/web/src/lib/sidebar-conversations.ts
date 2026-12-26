import { useEffect, useState, useSyncExternalStore } from "react";
import type { RpcClient } from "./rpc";
import {
  type ConversationRow, conversationStatus, isClosedConversation, pickerConversations,
  useConversationRows, writeConversationRows,
} from "./thread-tabs";

/** A settled tab this long unmoved folds behind "N more". */
const OLD_CONVERSATION_MS = 24 * 60 * 60_000;

/**
 * What a Mico lists in the sidebar: the conversations the person keeps open in a tab, and any
 * that waits for them. Messages from other Micos and automations never list by themselves.
 * The ones waiting come first, then the most recent; a day-old settled tab folds until `all`.
 */
export function openConversations(rows: readonly ConversationRow[], tabIds: readonly string[], input: {
  all?: boolean; activeThreadId?: string; now?: number;
} = {}) {
  const { all = false, activeThreadId, now = Date.now() } = input;
  const tabs = new Set(tabIds);
  const listed = pickerConversations(rows).open
    .filter(row => tabs.has(row.threadId) || conversationStatus(row) === "waiting")
    // A stable sort keeps the most recent first within each group.
    .sort((a, b) => Number(conversationStatus(b) === "waiting") - Number(conversationStatus(a) === "waiting"));
  const shown = all ? listed : listed.filter(row => {
    const status = conversationStatus(row);
    return status === "waiting" || status === "working" || status === "queued" || row.threadId === activeThreadId
      || now - Date.parse(row.updatedAt ?? row.createdAt ?? "") < OLD_CONVERSATION_MS;
  });
  return { shown, older: listed.length - shown.length };
}

/** The tabs' rows leave project sessions to their project; the sidebar does the same. */
export const sidebarListedRows = (rows: readonly { projectKey?: string }[]) =>
  rows.filter(row => !row.projectKey?.startsWith("project:"));

/** Only the implicit personal Space keeps the null key used by existing tabs. */
export const micoConversationScope = (
  userId: string | undefined, spaceId: string, botId: string, implicitPersonalSpaceId?: string | null,
) => JSON.stringify([userId, spaceId === implicitPersonalSpaceId ? null : spaceId, botId]);

/**
 * The conversation list of one Mico for a sidebar row that is expanded: read once and again
 * whenever the roster reports that its conversations moved (`revision`). It shares the query
 * cache with the Mico's tabs, so both always show the same rows. Never read on hover.
 */
export function useSidebarConversationRows(input: {
  enabled: boolean;
  rpc: Pick<RpcClient, "development">;
  scope: string;
  botId: string;
  revision?: string;
}): { rows: ConversationRow[]; loaded: boolean } {
  const { enabled, rpc, scope, botId, revision } = input;
  const rows = useConversationRows(scope);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void rpc.development.list({ botId }).then(listed => {
      if (!live) return;
      writeConversationRows(scope, () => sidebarListedRows(listed) as ConversationRow[]);
      setLoaded(true);
    }, () => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [enabled, rpc, scope, botId, revision]);
  return { rows, loaded: loaded || rows.length > 0 };
}

/** Open conversations with an unread reply, among the rows already loaded. */
export const unreadOpenConversations = (rows: readonly ConversationRow[]) =>
  rows.filter(row => !isClosedConversation(row) && !row.deleteAfter && row.unread);

// --- Which Mico rows are expanded on this device.

const OPEN_KEY = "mycellios:sidebar-open-micos:v1";
const openListeners = new Set<() => void>();
let openRaw: string | null | undefined;
let openIds: readonly string[] = [];
let unsavedOpen: string | null = null;

function readOpenMicos(): readonly string[] {
  let raw = unsavedOpen;
  if (raw === null) {
    try { raw = localStorage.getItem(OPEN_KEY); } catch { return openIds; }
  }
  if (raw === openRaw) return openIds;
  openRaw = raw;
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    openIds = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200))].slice(-200) : [];
  } catch { openIds = []; }
  return openIds;
}

export function setMicoConversationsOpen(botId: string, open: boolean) {
  const current = readOpenMicos();
  if (current.includes(botId) === open) return;
  const next = open ? [...current, botId] : current.filter(id => id !== botId);
  const raw = JSON.stringify(next.slice(-200));
  try { localStorage.setItem(OPEN_KEY, raw); unsavedOpen = null; } catch { unsavedOpen = raw; }
  for (const listener of openListeners) listener();
}

export function useOpenMicoConversations(): readonly string[] {
  return useSyncExternalStore(listener => {
    openListeners.add(listener);
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === OPEN_KEY) listener(); };
    window.addEventListener("storage", sync);
    return () => { openListeners.delete(listener); window.removeEventListener("storage", sync); };
  }, readOpenMicos, () => openIds);
}
