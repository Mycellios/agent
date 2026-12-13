type ScrollGeometry = Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">;
const NEAR_END_PX = 80;

export function transcriptDistanceFromEnd(element: ScrollGeometry): number {
  return Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
}

export function transcriptIsNearEnd(element: ScrollGeometry): boolean {
  return transcriptDistanceFromEnd(element) < NEAR_END_PX;
}

export function transcriptFollowIntent(previousTop: number | null, element: ScrollGeometry): boolean | undefined {
  const distance = transcriptDistanceFromEnd(element);
  if (distance <= 1) return true;
  // A rendering or viewport change can move the end without moving the reader.
  if (previousTop === null || Math.abs(previousTop - element.scrollTop) <= 1) return;
  return distance < NEAR_END_PX && element.scrollTop > previousTop;
}
