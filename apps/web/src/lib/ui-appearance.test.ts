// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { UI_APPEARANCE_STORAGE_KEY } from "@mycellios/ui-tokens";
import {
  applyResolvedAppearance,
  applyUiAppearance,
  readSystemAppearance,
  setUiAppearance,
  watchSystemAppearance,
} from "./ui-appearance";

afterEach(() => vi.restoreAllMocks());

describe("ui-appearance", () => {
  it("uses dark when the system requests it and light when the scheme is unavailable", () => {
    expect(readSystemAppearance({ matches: true })).toBe("dark");
    expect(readSystemAppearance({ matches: false })).toBe("light");
    expect(readSystemAppearance(null)).toBe("light");
  });

  it("follows changes to the system scheme until an explicit theme is saved", () => {
    const previousPreference = localStorage.getItem(UI_APPEARANCE_STORAGE_KEY);
    localStorage.removeItem(UI_APPEARANCE_STORAGE_KEY);
    const media = Object.assign(new EventTarget(), { matches: true });
    const matchMedia = vi.fn(() => media);
    vi.stubGlobal("matchMedia", matchMedia);
    const stopWatching = watchSystemAppearance();
    try {
      expect(applyUiAppearance()).toBe("dark");
      expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
      expect(localStorage.getItem(UI_APPEARANCE_STORAGE_KEY)).toBeNull();

      media.matches = false;
      media.dispatchEvent(new Event("change"));
      expect(document.documentElement.dataset.theme).toBe("light");

      setUiAppearance("light");
      media.matches = true;
      media.dispatchEvent(new Event("change"));
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(localStorage.getItem(UI_APPEARANCE_STORAGE_KEY)).toBe("light");

      setUiAppearance("system");
      expect(document.documentElement.dataset.theme).toBe("dark");
    } finally {
      stopWatching();
      if (previousPreference === null) localStorage.removeItem(UI_APPEARANCE_STORAGE_KEY);
      else localStorage.setItem(UI_APPEARANCE_STORAGE_KEY, previousPreference);
      vi.unstubAllGlobals();
    }
  });

  it("writes data-theme and color-scheme on the root", () => {
    const root = {
      dataset: {} as DOMStringMap,
      style: { colorScheme: "" },
    };
    applyResolvedAppearance("light", root as unknown as HTMLElement);
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
  });

  it("applies the theme immediately with reduced motion", () => {
    const start = vi.fn();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
    try {
      applyResolvedAppearance("light");
      setUiAppearance("dark");
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(start).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, "startViewTransition");
      vi.unstubAllGlobals();
    }
  });

  it("keeps the latest theme when a pending reveal is interrupted", async () => {
    let update: () => void = () => {};
    let finish: () => void = () => {};
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const skipTransition = vi.fn(finish);
    const start = vi.fn((callback: () => void) => {
      update = callback;
      return { finished, ready: Promise.resolve(), skipTransition };
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
    try {
      applyResolvedAppearance("light");
      setUiAppearance("dark");
      expect(document.documentElement.dataset.theme).toBe("light");
      setUiAppearance("light");
      update();
      await finished;
      expect(skipTransition).toHaveBeenCalledOnce();
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.themeSweep).toBeUndefined();
      expect(document.querySelector(".rk-theme-sweep-mark")).toBeNull();
    } finally {
      Reflect.deleteProperty(document, "startViewTransition");
      vi.unstubAllGlobals();
    }
  });
});
