import { useSyncExternalStore } from "react";

const prefix = "mycellios.nextPrompt:";
const listeners = new Set<() => void>();
const temporary = new Map<string, boolean>();

function notify() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(prefix)) notify();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export function useNextPromptPreference(accountId?: string | null): boolean {
  return useSyncExternalStore(subscribe, () => {
    if (!accountId) return false;
    try { return temporary.get(accountId) ?? localStorage.getItem(prefix + accountId) !== "off"; }
    catch { return temporary.get(accountId) ?? true; }
  }, () => false);
}

export function setNextPromptPreference(accountId: string, enabled: boolean) {
  try {
    localStorage.setItem(prefix + accountId, enabled ? "on" : "off");
    temporary.delete(accountId);
  } catch {
    temporary.set(accountId, enabled);
  }
  notify();
}
