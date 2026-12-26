export const PARALLEL_EVENT = "mycellios:parallel-chat";
export type ParallelTarget = { botId: string; threadId?: string } | { directId: string };
export function parallelKey(target: ParallelTarget) {
  return JSON.stringify("directId" in target ? ["direct", target.directId] : [target.botId, target.threadId ?? null]);
}

export function openParallelChat(botId: string, conversationId?: string) {
  window.dispatchEvent(new CustomEvent(PARALLEL_EVENT, { detail: { botId, threadId: conversationId } }));
}

export function toggleParallelChats() {
  window.dispatchEvent(new CustomEvent(PARALLEL_EVENT));
}

export type SplitState = { tabs: string[]; visible: string[]; focus: string | null; picker: boolean; expanded: boolean };
export const emptySplit: SplitState = { tabs: [], visible: [], focus: null, picker: false, expanded: false };

export function showChat(state: SplitState, key: string): SplitState {
  const tabs = state.tabs.includes(key) ? state.tabs : [...state.tabs, key];
  // Opening a third chat replaces the focused pane, keeping both histories available.
  const visible = state.visible.includes(key) ? state.visible : state.visible.length < 2
    ? [...state.visible, key] : state.visible.map(id => id === (state.focus ?? state.visible[1]) ? key : id);
  return { tabs, visible, focus: key, picker: false, expanded: false };
}

export function removeChat(state: SplitState, key: string): SplitState {
  const tabs = state.tabs.filter(id => id !== key);
  const visible = state.visible.filter(id => id !== key);
  if (visible.length < state.visible.length) {
    const next = tabs.find(id => !visible.includes(id));
    if (next) visible.push(next);
  }
  const focus = visible.find(id => id === state.focus) ?? visible[0] ?? null;
  return { tabs, visible, focus, expanded: false, picker: state.picker };
}
