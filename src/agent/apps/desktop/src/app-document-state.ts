/**
 * Empty `#root` shells and session-pending skeletons count as loaded HTML but are
 * not a usable app. After session resolves, wait for a bootstrapped shell
 * (`data-ready` / shell-ready mark) or an auth/welcome/onboarding surface so a
 * bare Suspense fallback or pre-bootstrap ShellPage cannot pass. Plain e2e
 * fixtures omit the Mycellios app-state marker. Runs in the renderer.
 */
export const APP_DOCUMENT_STATE_SCRIPT = `(() => {
  const appState =
    document.querySelector("[data-rakazo-app-state]")?.getAttribute("data-rakazo-app-state") ??
    null;
  if (appState === "session-pending") return "pending";
  // The web app's last-resort error screen: keep it so its Refresh can recover.
  if (appState === "failed") return "failed";

  const shell = document.querySelector('[data-testid="shell-root"]');
  const shellBootstrapped = Boolean(
    (shell && shell.getAttribute("data-ready") === "true") ||
      performance.getEntriesByName("rk:renderer:shell-ready").length > 0,
  );
  const authOrWelcomeSurface = Boolean(
    document.querySelector('[data-mycellios-surface="auth"], [data-rakazo-surface="welcome"]') ||
      document.querySelector(
        'form input[type="email"], form input[name="email"], form input#email',
      ) ||
      Array.from(document.querySelectorAll("button")).some((button) =>
        /sign\\s*in/i.test((button.textContent || "").trim()),
      ) ||
      document.querySelector(
        '[aria-label="Model"], [aria-label="Model id"], [aria-label="Models from server"]',
      ),
  );
  const quickAsk = Boolean(document.querySelector("[data-quick-ask]"));
  const surfaceReady = shellBootstrapped || authOrWelcomeSurface || quickAsk;
  const sessionReady =
    appState === "ready" ||
    performance.getEntriesByName("rk:renderer:session-committed").length > 0;
  if (sessionReady && surfaceReady) return "ready";

  // Desktop e2e fixtures mount a plain page without Mycellios app-state markers.
  if (appState === null) {
    const bodyText = (document.body?.innerText || "").trim();
    if (bodyText.includes("Opening your Space")) return "pending";
    if (bodyText === "Loading…" || bodyText === "Loading...") return "pending";
    const mainText = (document.querySelector("main")?.textContent || "").trim();
    const rootChildren = document.getElementById("root")?.childElementCount ?? 0;
    return mainText.length > 0 || rootChildren > 0 ? "ready" : "pending";
  }
  return "pending";
})()`;

export type AppDocumentState = "ready" | "failed";

export class AppDocumentReadyTimeout extends Error {}

/** Give a stalled bundled cloud page one attempt through the original HTTPS protocol. */
export async function loadWithCloudRendererRecovery(
  load: () => Promise<AppDocumentState>,
  restoreCloudRenderer?: () => void,
): Promise<AppDocumentState> {
  if (!restoreCloudRenderer) return load();
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AppDocumentReadyTimeout)) throw error;
    restoreCloudRenderer();
    return load();
  }
}
