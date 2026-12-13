// Where the side panel appears. "window" (the default) is one panel that follows every tab of the
// window and that the toolbar button opens and closes. "tab" keeps the panel with one tab: it hides
// when another tab is active and comes back with that tab; the toolbar button in another tab moves
// it there. Only Chrome's own panel options and numeric tab IDs are used, never a tab's address,
// title or contents, so this needs no permission beyond sidePanel.
//
// Chrome keeps the toolbar behavior across restarts, so that behavior is also the saved choice:
// in window scope Chrome opens the panel itself, in tab scope background.js places it.
export const WINDOW_PANEL = "sidepanel.html";
export const TAB_PANEL = "sidepanel.html#tab";

// Recent Chrome versions only (sidePanel.close arrived after open and getPanelBehavior). Older
// ones keep the window panel and show no choice.
export function supportsPanelScope() {
  const panel = globalThis.chrome?.sidePanel;
  return typeof panel?.close === "function" && typeof panel.getPanelBehavior === "function";
}

export function panelScopeOf(hash) {
  return hash === "#tab" ? "tab" : "window";
}

export async function savedPanelScope() {
  const { openPanelOnActionClick } = await chrome.sidePanel.getPanelBehavior();
  return openPanelOnActionClick === false ? "tab" : "window";
}

function scopeOptions(scope, tabId) {
  const tab = scope === "tab";
  const own = () =>
    chrome.sidePanel.setOptions({ tabId, path: tab ? TAB_PANEL : WINDOW_PANEL, enabled: true });
  const shared = () => chrome.sidePanel.setOptions({ enabled: !tab });
  // Chrome applies the calls in the order they are sent. Pin the tab before disabling the shared
  // panel, and enable the shared panel before giving the tab its path back, so the panel the
  // person is looking at never disappears in between. Chrome cannot remove a tab's own options:
  // the shared path makes that tab show the shared panel again.
  const calls = tab ? [own(), shared()] : [shared(), own()];
  calls.push(chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !tab }));
  return calls;
}

// Every call is sent before the first await: open() needs the person's click, which Chrome only
// sees while the click handler is still running.
export function movePanel(scope, tabId, windowId) {
  const calls = scopeOptions(scope, tabId);
  calls.push(chrome.sidePanel.open(scope === "tab" ? { tabId, windowId } : { windowId }));
  return Promise.all(calls);
}

// Puts the options back after a failed move, without opening anything.
export function restorePanel(scope, tabId) {
  return Promise.all(scopeOptions(scope, tabId));
}

// Run by each panel as it loads: in tab scope the panel stays only on its own tab, in window scope
// tabs pinned earlier show the shared panel again. A tab closed meanwhile is skipped.
export async function settleOtherTabs(scope, ownTabId) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async ({ id: tabId }) => {
      if (tabId === undefined || tabId === ownTabId) return;
      try {
        const { enabled, path } = await chrome.sidePanel.getOptions({ tabId });
        if (scope === "tab" && enabled) {
          await chrome.sidePanel.setOptions({ tabId, enabled: false });
        } else if (scope === "window" && (!enabled || path === TAB_PANEL)) {
          await chrome.sidePanel.setOptions({ tabId, path: WINDOW_PANEL, enabled: true });
        }
      } catch {
        // The tab closed while its options were read.
      }
    }),
  );
}

// On install the toolbar button opens the window panel. Updates and browser restarts keep the
// saved choice; Chrome may forget the shared panel's options, so they are set again from it.
export async function configurePanel(reason) {
  if (!supportsPanelScope()) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    return;
  }
  if (reason === "install") {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
  const scope = await savedPanelScope();
  await chrome.sidePanel.setOptions({ enabled: scope === "window" });
}
