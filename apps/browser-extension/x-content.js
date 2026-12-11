// X replies content script. It marks the reply button when the text mentions the configured handle and
// Mycellios is ready, and on the person's own click or Cmd/Ctrl+Enter it reads the page and hands what
// it read to the service worker. It never prevents, clicks, types or posts anything: posting stays the
// person's own action on X. Registered only after the person grants x.com access in the side panel.
(() => {
  const ns = (globalThis.__mycelliosX ??= {});
  const READY_POLL_MS = 30_000;
  const BLOCKED_POLL_MS = 5_000;
  const HINT_KEY = {
    "signed-out": "xBlockedSignedOut",
    "no-x-agent": "xBlockedNoAgent",
    "no-model": "xBlockedNoModel",
    "server-failed": "xBlockedServer",
  };

  /** A copy stops when its extension is gone (reloaded or updated): the extension id disappears. */
  const alive = (api) => {
    try {
      return Boolean(api?.runtime?.id);
    } catch {
      return false;
    }
  };

  /**
   * Starts one copy on this page. `env` supplies the page and the extension API so tests can drive it;
   * the live copy uses the real ones. Returns a handle with `stop()` and `refresh()`.
   */
  ns.start = (env) => {
    const { document: doc, location: where, chrome: api } = env;
    const win = env.window ?? globalThis;
    const attribute = ns.attribute;
    const dedupe = ns.createDedupe(env.now);
    const text = (key) => {
      try {
        return api.i18n?.getMessage(key) || "";
      } catch {
        return "";
      }
    };
    let status = { ready: false, reason: "server-failed", hint: "" };
    let stopped = false;
    let timer = null;
    let pending = null;
    const marked = new Set();

    const composerText = (composer) => (composer.textContent ?? "").replace(/ /g, " ");
    /** The post button that belongs to a composer: in its dialog, else the one on the page. */
    const buttonFor = (composer) => {
      const scope = composer.closest(ns.selectors.dialog) ?? doc;
      const buttons = [...scope.querySelectorAll(ns.selectors.replyButton)];
      return buttons.find((button) => button.closest(ns.selectors.dialog) === composer.closest(ns.selectors.dialog)) ?? null;
    };

    function mark(button, state, tooltip) {
      if (button.getAttribute(attribute) !== state) button.setAttribute(attribute, state);
      if (!marked.has(button)) {
        marked.add(button);
        button.dataset.mycelliosXTitle = button.getAttribute("title") ?? "";
      }
      if (tooltip && button.getAttribute("title") !== tooltip) button.setAttribute("title", tooltip);
    }
    function unmark(button) {
      if (!button.hasAttribute(attribute)) return;
      button.removeAttribute(attribute);
      const title = button.dataset.mycelliosXTitle;
      if (title) button.setAttribute("title", title);
      else button.removeAttribute("title");
      delete button.dataset.mycelliosXTitle;
      marked.delete(button);
    }
    const hintFor = () => text(HINT_KEY[status.reason] ?? "") || status.hint || text("xBlockedServer");

    function refresh() {
      if (stopped) return;
      if (!alive(api)) return stop();
      const seen = new Set();
      for (const composer of doc.querySelectorAll(ns.selectors.composer)) {
        const button = buttonFor(composer);
        if (!button) continue;
        seen.add(button);
        if (!ns.mentionsHandle(composerText(composer))) {
          unmark(button);
        } else if (status.ready === true) {
          mark(button, "armed", text("xArmedTooltip"));
        } else {
          mark(button, "blocked", hintFor());
        }
      }
      for (const button of [...marked]) if (!seen.has(button) || !button.isConnected) unmark(button);
    }

    /** What to send for a reply written in this composer, or null when it must send nothing. */
    function capture(composer) {
      if (status.ready !== true || !ns.mentionsHandle(composerText(composer))) return null;
      const payload = ns.readPayload({ composer, document: doc, location: where, text: composerText(composer) });
      if (!payload) return null;
      if (dedupe.repeated(ns.dedupeKey(payload))) return null;
      return payload;
    }
    function send(payload) {
      const id = (typeof win.crypto?.randomUUID === "function" ? win.crypto : globalThis.crypto).randomUUID();
      try {
        const sent = api.runtime.sendMessage({ type: "mycellios-x:send", id, payload });
        sent?.catch?.(() => {});
      } catch {
        // The extension went away; the next refresh stops this copy.
      }
    }

    // Capture phase, so the page's own handlers (which clear the composer) run after the read. Nothing
    // here calls preventDefault or stopPropagation: the click or key reaches X unchanged.
    function onClick(event) {
      if (!alive(api)) return stop();
      const button = event.target instanceof win.Element ? event.target.closest(ns.selectors.replyButton) : null;
      if (!button || button.getAttribute(attribute) !== "armed") return;
      const composer = [...doc.querySelectorAll(ns.selectors.composer)].find((item) => buttonFor(item) === button);
      const payload = composer && capture(composer);
      if (payload) send(payload);
    }
    function onKey(event) {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
      if (!alive(api)) return stop();
      const composer = event.target instanceof win.Element ? event.target.closest(ns.selectors.composer) : null;
      const payload = composer && capture(composer);
      if (payload) send(payload);
    }
    const onInput = () => refresh();

    async function poll() {
      if (stopped) return;
      if (!alive(api)) return stop();
      if (doc.visibilityState === "visible" || doc.visibilityState === undefined) {
        try {
          const answer = await api.runtime.sendMessage({ type: "mycellios-x:status" });
          status = answer?.ready === true
            ? { ready: true }
            : { ready: false, reason: answer?.reason ?? "server-failed", hint: String(answer?.hint ?? "") };
        } catch {
          status = { ready: false, reason: "server-failed", hint: "" };
        }
        refresh();
      }
      if (stopped) return;
      timer = setTimeout(poll, status.ready === true ? READY_POLL_MS : BLOCKED_POLL_MS);
    }

    const observer = new win.MutationObserver(() => {
      if (pending !== null) return;
      pending = setTimeout(() => {
        pending = null;
        refresh();
      }, 150);
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("input", onInput, true);
    function onVisible() {
      if (doc.visibilityState === "visible") {
        clearTimeout(timer);
        poll();
      }
    }
    doc.addEventListener("visibilitychange", onVisible);

    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      clearTimeout(pending);
      observer.disconnect();
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("input", onInput, true);
      doc.removeEventListener("visibilitychange", onVisible);
      for (const button of [...marked]) unmark(button);
      if (env.registry?.current === handle) env.registry.current = null;
    }

    const handle = { stop, refresh, poll, alive: () => alive(api), state: () => status };
    poll();
    return handle;
  };

  /** One live copy per page: a second injection leaves the live one alone; a dead one is replaced. */
  ns.boot = (env = { document, location, chrome: globalThis.chrome, window: globalThis }) => {
    const registry = (globalThis.__mycelliosXLive ??= { current: null });
    const live = registry.current;
    if (live?.alive()) return live;
    live?.stop();
    registry.current = ns.start({ ...env, registry });
    return registry.current;
  };

  if (!globalThis.__mycelliosXNoBoot && alive(globalThis.chrome)) ns.boot();
})();
