// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { UI_LOCALES } from "./ui-locale";

const html = readFileSync(resolve("apps/web/index.html"), "utf8");
const bootstrap = readFileSync(resolve("apps/web/public/theme.js"), "utf8");

function boot(path = "/agent/sign-in", locale?: string, host?: string) {
  const document = new DOMParser().parseFromString(
    html.replaceAll("%BASE_URL%", "/agent/"),
    "text/html",
  );
  const location = { href: `https://example.test${path}`, reload: vi.fn() };
  const schedule = vi.fn<(callback: () => void, ms: number) => void>();
  const storage = {
    getItem: (key: string) => {
      if (locale === undefined) throw new Error("Storage unavailable");
      return key === "mycellios.uiLocale" ? locale : null;
    },
    setItem: vi.fn(),
  };
  runInNewContext(bootstrap, {
    document,
    URL,
    localStorage: storage,
    window: {
      location,
      setTimeout: schedule,
      ...(host && host !== "Electron" ? { [host]: {} } : {}),
    },
    navigator: {
      languages: ["da", "iw-IL", "es-ES"],
      language: "en",
      userAgent: host === "Electron" ? "Mozilla/5.0 Electron/42.0.0 Safari/537.36" : "Mozilla/5.0",
    },
  });
  const root = document.querySelector("#root")!;
  const panel = root.querySelector<HTMLElement>(".app-startup-retry")!;
  const button = panel.querySelector("button")!;
  return {
    root,
    panel,
    button,
    location,
    storage,
    schedule,
    expire: () => {
      for (const [callback] of schedule.mock.calls) callback();
    },
  };
}

it("offers a single manual reload after the deadline, preserving the deployment and route", () => {
  const { root, panel, button, storage, location, schedule, expire } = boot(
    "/agent/sign-up?next=%2Fapp",
    "es",
  );
  expect(root.querySelector(".app-startup-status")?.textContent).toBe("Loading…");
  expect(panel.hidden).toBe(true);
  expect(schedule).toHaveBeenCalledWith(expect.any(Function), 15_000);
  expire();
  expect(location.reload).not.toHaveBeenCalled();
  expect(panel.hidden).toBe(false);
  expect(button.textContent).toBe("Volver a cargar");
  expect(button.autofocus).toBe(false);
  button.click();
  button.click();
  expect(location.reload).toHaveBeenCalledOnce();
  expect(storage.setItem).not.toHaveBeenCalled();
});

it.each(UI_LOCALES)("covers the %s entry before the catalogs arrive", (locale) => {
  const { panel, button, expire } = boot("/agent/onboarding", locale);
  expire();
  expect(panel.lang).toBe(locale.split("-")[0]);
  expect(panel.dir).toBe(locale === "he" ? "rtl" : "ltr");
  expect(panel.querySelector('[role="status"]')?.textContent).toBeTruthy();
  expect(button.textContent).toBeTruthy();
});

it("uses the first supported browser locale with storage blocked", () => {
  const { expire, panel } = boot();
  expire();
  expect(panel.dir).toBe("rtl");
  expect(panel.lang).toBe("he");
});

it.each([
  "/agent/oauth/callback",
  "/agent/sign-in?code=fixture",
  "/agent/app#callback",
  "/app",
  "/agent/reset-password",
])("keeps the initial reload off %s", (path) => {
  const { expire, button, panel, location } = boot(path);
  expire();
  button.click();
  expect(panel.hidden).toBe(true);
  expect(location.reload).not.toHaveBeenCalled();
});

it.each(["MycelliosNative", "mycelliosDesktop", "Electron"])(
  "leaves %s recovery to its host",
  (host) => {
    const { expire, panel } = boot("/agent/", "de", host);
    expire();
    expect(panel.hidden).toBe(true);
  },
);

it.each([true, false])(
  "leaves React and its input untouched even if the old button was visible (%s)",
  (late) => {
    const { expire, root, button, location } = boot();
    if (late) expire();
    root.innerHTML = '<form><input value="draft"></form>';
    if (!late) expire();
    button.click();
    expect(root.querySelector("input")?.value).toBe("draft");
    expect(location.reload).not.toHaveBeenCalled();
  },
);

it("does not apply a stale reload to another route", () => {
  const { expire, button, location } = boot();
  expire();
  location.href = "https://example.test/agent/app";
  button.click();
  expect(location.reload).not.toHaveBeenCalled();
});
