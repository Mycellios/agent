import type { ReactNode } from "react";
import { memo, useEffect, useState } from "react";

/**
 * Keeps the last rendered children while a full-viewport overlay covers them.
 * Shell re-renders (settings writes, query refreshes) then skip the hidden roster
 * and transcript; the first render after uncovering catches up with current props.
 * State and effects inside the children keep running, so nothing is unmounted.
 */
export const FrozenWhileCovered = memo(
  function FrozenWhileCovered({ children }: { covered: boolean; children: ReactNode }) {
    return children;
  },
  (_previous, next) => next.covered,
);

/**
 * How many times the children have been covered. They never render while covered, so a
 * boolean looks unchanged to them; a new count tells them the overlay was open meanwhile.
 */
export function useCoverCount(covered: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (covered) setCount((current) => current + 1);
  }, [covered]);
  return count;
}
