import { useCallback, useEffect, useRef, useState } from "react";

/** A short-lived flag that drives the Earn credits pill's press animation (CSS owns the motion). */
export function useWalletBurst(duration = 1100) {
  const [burst, setBurst] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const play = useCallback(() => {
    setBurst(false);
    clearTimeout(timer.current);
    // Next frame, so a second press restarts the animation instead of continuing it.
    requestAnimationFrame(() => {
      setBurst(true);
      timer.current = setTimeout(() => setBurst(false), duration);
    });
  }, [duration]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [burst, play] as const;
}
