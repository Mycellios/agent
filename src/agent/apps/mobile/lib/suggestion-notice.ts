type Target = { id: string; spaceId: string };
const listeners = new Set<(target: Target | null, readId?: string) => void>();
export function onSuggestion(
  listener: (target: Target | null, readId?: string) => void,
) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function suggestionRead(id: string) {
  for (const listener of listeners) listener(null, id);
}
export function suggestionNotice(target: Target) {
  for (const listener of listeners) listener(target);
}
export function suggestionTarget(
  data: Record<string, unknown> | null | undefined,
) {
  const id = data?.suggestionId,
    spaceId = data?.spaceId;
  if (
    data?.kind !== "completion" ||
    data.groupId ||
    data.taskThreadId ||
    typeof id !== "string" ||
    typeof spaceId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(id) ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(spaceId)
  )
    return null;
  return { id, spaceId };
}
