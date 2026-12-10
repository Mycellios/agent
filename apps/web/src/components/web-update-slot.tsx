import { useCallback, useSyncExternalStore } from "react";

type Placement = "sidebar" | "chat";
const targets: Record<Placement, HTMLDivElement | null> = { sidebar: null, chat: null };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => targets.sidebar ?? targets.chat;

/** One global update prompt moves here without duplicating update state/actions. */
export function WebUpdateSlot({ placement = "sidebar" }: { placement?: Placement }) {
  const ref = useCallback((node: HTMLDivElement | null) => {
    targets[placement] = node;
    for (const listener of listeners) listener();
  }, [placement]);
  return <div ref={ref} className="shrink-0" data-testid={`${placement}-web-update`} data-placement={placement} />;
}

export function useWebUpdateSlot() {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
