// The toolbar button and its shortcut open Mycellios Agent in Chrome's side panel. In window scope
// (the default) Chrome opens and closes the panel itself; in tab scope Chrome sends the click here
// and the panel is pinned to the clicked tab (panel-scope.js).
import { configurePanel, movePanel, supportsPanelScope } from "./panel-scope.js";
import { installXBridge } from "./x-bridge.js";

// X replies: the outbox, the status answer and the content script registration (x-bridge.js).
installXBridge();

chrome.runtime.onInstalled.addListener(({ reason }) => {
  configurePanel(reason).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  configurePanel("startup").catch(() => {});
});

// Chrome only sends this event while the button does not open the panel itself, that is, in tab
// scope. movePanel sends open() before any await, inside the click's user gesture.
if (supportsPanelScope()) {
  chrome.action.onClicked.addListener(({ id: tabId, windowId }) => {
    if (tabId === undefined || windowId === undefined) return;
    movePanel("tab", tabId, windowId).catch((error) => {
      console.warn("Could not open the Mycellios panel", error);
    });
  });
}
