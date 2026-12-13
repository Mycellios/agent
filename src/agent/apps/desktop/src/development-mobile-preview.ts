import type { BrowserWindow, Rectangle } from "electron";

/** A common phone viewport in CSS pixels. */
export const MOBILE_PREVIEW_SIZE = { width: 390, height: 844 } as const;

type Saved = { bounds: Rectangle; minimum: number[]; maximized: boolean; attached: boolean };

/**
 * Mycellios Dev's phone view: the window shrinks to a phone's viewport and the page gets
 * touch input, a mobile viewport and no hover through the DevTools protocol, so responsive
 * layouts and touch-only paths run as on a real phone. Turning it off restores the window.
 */
export function createMobilePreview(window: () => BrowserWindow | null) {
  const saved = new WeakMap<BrowserWindow, Saved>();

  async function emulate(target: BrowserWindow, on: boolean) {
    const { debugger: protocol } = target.webContents;
    await protocol.sendCommand("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await protocol.sendCommand("Emulation.setEmitTouchEventsForMouse", on ? { enabled: true, configuration: "mobile" } : { enabled: false });
    await protocol.sendCommand("Emulation.setEmulatedMedia", {
      features: on ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [],
    });
    if (on) await protocol.sendCommand("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 0, mobile: true });
    else await protocol.sendCommand("Emulation.clearDeviceMetricsOverride");
  }

  /** Turns the phone view on or off; null only reports whether it is on. */
  return async function setMobilePreview(on: boolean | null): Promise<boolean> {
    const target = window();
    if (!target || target.isDestroyed()) return false;
    const previous = saved.get(target);
    if (on === null) return Boolean(previous);
    if (on === Boolean(previous)) return on;
    if (on) {
      const { debugger: protocol } = target.webContents;
      // DevTools may already hold the protocol; reuse it instead of failing.
      let attached = false;
      if (!protocol.isAttached()) { protocol.attach("1.3"); attached = true; }
      saved.set(target, { bounds: target.getBounds(), minimum: target.getMinimumSize(), maximized: target.isMaximized(), attached });
      if (target.isMaximized()) target.unmaximize();
      if (target.isFullScreen()) target.setFullScreen(false);
      target.setMinimumSize(MOBILE_PREVIEW_SIZE.width, 480);
      target.setContentSize(MOBILE_PREVIEW_SIZE.width, MOBILE_PREVIEW_SIZE.height);
      await emulate(target, true);
      return true;
    }
    saved.delete(target);
    try { await emulate(target, false); } catch { /* Closing DevTools may have detached it already. */ }
    if (previous!.attached && target.webContents.debugger.isAttached()) target.webContents.debugger.detach();
    const [minWidth = 0, minHeight = 0] = previous!.minimum;
    target.setMinimumSize(minWidth, minHeight);
    target.setBounds(previous!.bounds);
    if (previous!.maximized) target.maximize();
    return false;
  };
}
