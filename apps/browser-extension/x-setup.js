// X replies in the side panel (specs/composio-x-extension-parity, phase 2). x.com access is an optional
// host permission: until the person allows it here, with Chrome's own prompt and this click's user
// gesture, the extension has no access to X at all and no content script is registered. The service
// worker registers the script when Chrome reports the grant (x-bridge.js).
import { X_ORIGINS } from "./x-bridge.js";

const REASON_TEXT = {
  "signed-out": "xSetupSignedOut",
  "no-x-agent": "xSetupNoAgent",
  "no-model": "xSetupNoModel",
  "server-failed": "xSetupServer",
};

export function setUpXReplies({ strip, status, toggle, frame, agentOrigin, t }) {
  let state = { granted: false, status: null, waiting: 0 };

  async function load() {
    try {
      const answer = await chrome.runtime.sendMessage({ type: "mycellios-x:state" });
      if (answer && typeof answer.granted === "boolean") state = answer;
    } catch {
      // The worker is starting; the next change or click loads it again.
    }
    show();
  }

  function show() {
    const blocked = state.granted && state.status?.ready === false ? REASON_TEXT[state.status.reason] : null;
    const text = !state.granted ? t("xSetupOff") : blocked ? t(blocked) : t("xSetupOn");
    status.textContent = state.waiting > 0 ? `${text} · ${t("xSetupWaiting").replace("{count}", String(state.waiting))}` : text;
    toggle.textContent = t(state.granted ? "xSetupDisable" : "xSetupAllow");
    toggle.classList.toggle("secondary", state.granted);
    publish();
  }

  /** What the framed app may know: whether this browser is set up and whether replies can be sent. */
  function publish() {
    if (!frame.getAttribute("src")) return;
    frame.contentWindow?.postMessage(
      {
        type: "mycellios:browser-x-status",
        granted: state.granted,
        ready: state.status?.ready === true,
        reason: state.status?.ready === false ? state.status.reason : null,
      },
      agentOrigin,
    );
  }

  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      // Chrome's own prompt names the site and needs this click's user gesture. Notifications, optional
      // too, ask for the same moment so a late or dropped reply can tell the person.
      if (state.granted) await chrome.permissions.remove({ origins: X_ORIGINS }).catch(() => false);
      else await chrome.permissions.request({ origins: X_ORIGINS, permissions: ["notifications"] }).catch(() => false);
    } finally {
      toggle.disabled = false;
    }
    await load();
  });
  chrome.permissions.onAdded.addListener(() => load());
  chrome.permissions.onRemoved.addListener(() => load());
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== agentOrigin) return;
    if (event.data?.type === "mycellios:browser-x-status-request") load();
  });
  frame.addEventListener("load", publish);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !strip.hidden) load();
  });

  return {
    /** Shown with the app: asks the worker to try the outbox now that a panel is open. */
    open() {
      strip.hidden = false;
      chrome.runtime.sendMessage({ type: "mycellios-x:flush" }).catch(() => {});
      load();
    },
  };
}
