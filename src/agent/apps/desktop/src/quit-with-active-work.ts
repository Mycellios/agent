/** Intercept an interactive quit before Electron emits any shutdown hooks. */
export function createDesktopQuitGuard({
  busy,
  confirm,
  quit,
}: {
  busy: () => boolean;
  confirm: (offerBackground: boolean) => Promise<boolean | "background">;
  quit: () => void;
}) {
  let confirming = false;
  return function deferQuitIfBusy(hideInBackground?: () => void) {
    if (confirming) return true;
    if (!busy()) return false;
    confirming = true;
    void confirm(Boolean(hideInBackground))
      .then((choice) => {
        if (choice === "background") hideInBackground?.();
        else if (choice) quit();
      })
      .catch(() => { /* If the prompt fails, keep the session alive. */ })
      .finally(() => { confirming = false; });
    return true;
  };
}
