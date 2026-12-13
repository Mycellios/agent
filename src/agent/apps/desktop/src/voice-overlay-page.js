"use strict";
(() => {
  const svg = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const MIC = svg('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/>');
  const MIC_OFF = svg('<path d="m2 2 20 20"/><path d="M18.9 13.9A7 7 0 0 0 19 11v-1"/><path d="M15 9.3V5a3 3 0 0 0-5.7-1.3"/><path d="M9 9v2a3 3 0 0 0 5.1 2.1"/><path d="M5 10v1a7 7 0 0 0 11.7 5.2"/><path d="M12 18v4"/>');
  const HANG_UP = svg('<path d="M10.7 13.3a16 16 0 0 0 3.4 2.6l1.3-1.3a2 2 0 0 1 2.1-.4c.8.3 1.7.5 2.6.6a2 2 0 0 1 1.7 2v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 4.2 2 2 0 0 1 5 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.6a2 2 0 0 1-.4 2.1L8.8 9.7"/><path d="m22 2-20 20"/>');
  const $ = (id) => document.getElementById(id);
  const mute = $("mute"), end = $("end"), open = $("open");
  end.innerHTML = HANG_UP;
  mute.addEventListener("click", () => window.voiceOverlay.action("mute"));
  end.addEventListener("click", () => window.voiceOverlay.action("end"));
  // A press that moves drags the pill; a press that stays put opens the app.
  let press = null;
  open.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    open.setPointerCapture(event.pointerId);
    press = { x: event.screenX, y: event.screenY, dragging: false, frame: 0 };
  });
  open.addEventListener("pointermove", (event) => {
    if (!press) return;
    if (!press.dragging) {
      if (Math.hypot(event.screenX - press.x, event.screenY - press.y) < 4) return;
      press.dragging = true;
      open.classList.add("dragging");
      window.voiceOverlay.drag("start");
    }
    if (!press.frame) press.frame = requestAnimationFrame(() => { if (press) { press.frame = 0; window.voiceOverlay.drag("move"); } });
  });
  const release = (event, cancelled) => {
    if (!press) return;
    const ended = press;
    press = null;
    if (ended.frame) cancelAnimationFrame(ended.frame);
    open.classList.remove("dragging");
    if (open.hasPointerCapture(event.pointerId)) open.releasePointerCapture(event.pointerId);
    if (ended.dragging) window.voiceOverlay.drag("end");
    else if (!cancelled) window.voiceOverlay.action("open");
  };
  open.addEventListener("pointerup", (event) => release(event, false));
  open.addEventListener("pointercancel", (event) => release(event, true));
  open.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); window.voiceOverlay.action("open"); } });
  window.voiceOverlay.onState((state) => {
    if (!state || typeof state !== "object") return;
    document.body.dataset.phase = state.phase;
    document.body.dataset.muted = String(state.muted === true);
    document.body.style.setProperty("--level", String(state.muted ? 0 : state.level || 0));
    $("dot").style.setProperty("--mico", state.color);
    $("name").textContent = state.name;
    $("status").textContent = state.status;
    const caption = $("caption");
    caption.textContent = state.caption || "";
    caption.hidden = !state.caption;
    open.title = open.ariaLabel = state.labels.open;
    mute.innerHTML = state.muted ? MIC_OFF : MIC;
    mute.setAttribute("aria-pressed", String(state.muted === true));
    mute.title = mute.ariaLabel = state.muted ? state.labels.unmute : state.labels.mute;
    end.title = end.ariaLabel = state.labels.end;
    document.body.dataset.ready = "true";
  });
})();
