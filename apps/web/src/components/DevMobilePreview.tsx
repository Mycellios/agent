import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Smartphone } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { desktopBridge } from "../lib/desktop";
import { IconTooltip } from "./IconTooltip";

// Mycellios Dev only: one switch for the phone view, shared by the rail button and the
// floating exit that stays reachable once the phone layout hides the rail.
let on = false;
let read = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const snapshot = () => on;

function preview() {
  return desktopBridge()?.development?.mobilePreview;
}

async function setPhoneView(next: boolean) {
  const toggle = preview();
  if (!toggle) return;
  try { on = await toggle(next); } catch { /* The window keeps its current size. */ }
  emit();
}

/** Reads the window's state once, so a reload in the phone view keeps its exit. */
function usePhoneView() {
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    const toggle = preview();
    if (read || !toggle) return;
    read = true;
    void toggle(null).then(state => { on = state; emit(); }, () => undefined);
  }, []);
  return value;
}

/** The rail button. Only Mycellios Dev offers it. */
export function DevMobilePreviewButton() {
  const { t } = useLingui();
  const active = usePhoneView();
  if (!preview()) return null;
  const label = active ? t`Leave phone view` : t`Phone view`;
  return <IconTooltip label={`${label} · Ctrl+Shift+M`}>
    <Button variant="ghost" size="icon" className="app-no-drag rk-rail-button" aria-label={label} aria-pressed={active}
      onClick={() => void setPhoneView(!active)}>
      <Smartphone size={20} strokeWidth={1.6} aria-hidden="true" />
    </Button>
  </IconTooltip>;
}

/** Ctrl/Cmd+Shift+M and a small exit button while the phone view is on. Mount once. */
export function DevMobilePreviewControls() {
  const { t } = useLingui();
  const active = usePhoneView();
  const available = Boolean(preview());
  useEffect(() => {
    if (!available) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        void setPhoneView(!on);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available]);
  if (!available || !active) return null;
  return <button type="button" aria-label={t`Leave phone view`} title={`${t`Leave phone view`} · Ctrl+Shift+M`}
    data-dev-phone-exit
    className="fixed right-1 top-1/2 z-[2147483000] grid size-8 -translate-y-1/2 place-items-center rounded-full bg-foreground/70 text-background opacity-40 transition-opacity hover:opacity-100"
    onClick={() => void setPhoneView(false)}>
    <Smartphone size={15} aria-hidden="true" />
  </button>;
}
