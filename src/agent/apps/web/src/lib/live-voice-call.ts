import { useSyncExternalStore } from "react";

/**
 * The voice conversation that is open now, once it has heard sound. The transcript shows
 * its call card at once from this, before the first spoken turn is transcribed and sent.
 */
export type LiveVoiceCall = { threadId: string; callId: string; startedAt: string };

let current: LiveVoiceCall | null = null;
const watchers = new Set<() => void>();

function notify() {
  for (const watcher of [...watchers]) watcher();
}

export function setLiveVoiceCall(next: LiveVoiceCall) {
  if (current?.callId === next.callId && current.threadId === next.threadId) return;
  current = next;
  notify();
}

/** Ends only this call's card; a newer conversation keeps its own. */
export function clearLiveVoiceCall(callId: string) {
  if (current?.callId !== callId) return;
  current = null;
  notify();
}

function subscribe(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

const read = () => current;

export function useLiveVoiceCall(threadId: string | undefined): LiveVoiceCall | null {
  const call = useSyncExternalStore(subscribe, read, read);
  return call && threadId && call.threadId === threadId ? call : null;
}
