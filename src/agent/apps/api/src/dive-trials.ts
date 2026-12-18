// Only the hosted pilot counts attempts. Dev keeps the per-session cost,
// time and concurrency limits, regardless of its old on-disk trial markers.
export function diveAttempts(previewDir?: string) {
  let remaining = 10;
  return {
    available: () => !!previewDir || remaining > 0,
    reserve() {
      if (previewDir) return true;
      if (!remaining) return false;
      remaining--;
      return true;
    },
  };
}
