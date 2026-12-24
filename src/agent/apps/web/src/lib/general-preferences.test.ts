// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { applyGeneralPreferences, CHAT_COLORS, colorForeground, getGeneralPreferences, parseGeneralPreferences, setGeneralPreferences, subscribeGeneralPreferences } from "./general-preferences";
beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("style"); });
it("rejects corrupt data, arbitrary CSS and unsafe fonts", () => {
  expect(parseGeneralPreferences("{").restoreLastWorkspace).toBe(true);
  expect(parseGeneralPreferences('{"chatColor":"url(evil)","interfaceFont":"bad; color:red","compactMessageActions":"no"}'))
    .toMatchObject({ chatColor: "default", interfaceFont: "Geist", compactMessageActions: true });
});
it("adds messages to the running turn by default and keeps an explicit queue choice", () => {
  expect(parseGeneralPreferences('{"busyMessageMode":"invalid"}').busyMessageMode).toBe("steer");
  // Earlier saves wrote the old "queue" default with every other preference.
  expect(parseGeneralPreferences('{"busyMessageMode":"queue"}').busyMessageMode).toBe("steer");
  setGeneralPreferences({ chatColor: CHAT_COLORS[0] }); expect(getGeneralPreferences().busyMessageMode).toBe("steer");
  setGeneralPreferences({ busyMessageMode: "queue" }); expect(getGeneralPreferences().busyMessageMode).toBe("queue");
  setGeneralPreferences({ chatColor: "default" }); expect(getGeneralPreferences().busyMessageMode).toBe("queue");
  setGeneralPreferences({ busyMessageMode: "steer" }); expect(getGeneralPreferences().busyMessageMode).toBe("steer");
});
it("persists and applies theme-specific color choices, reset and fonts", () => {
  setGeneralPreferences({ chatColor: CHAT_COLORS[0], chatBackgroundDark: CHAT_COLORS[3], codeFont: "Consolas" });
  expect(getGeneralPreferences().chatBackgroundLight).toBe("default");
  expect(document.documentElement.style.getPropertyValue("--custom-chat-user")).toBe(CHAT_COLORS[0]);
  expect(document.documentElement.style.getPropertyValue("--font-mono")).toContain("Consolas");
  setGeneralPreferences({ chatColor: "default" });
  expect(document.documentElement.style.getPropertyValue("--custom-chat-user")).toBe("");
  expect(colorForeground("#ffffff")).toBe("#111111"); expect(colorForeground("#111111")).toBe("#ffffff");
});
it("keeps snapshots stable, notifies local and cross-tab changes", () => {
  const listener = vi.fn(); const off = subscribeGeneralPreferences(listener);
  expect(getGeneralPreferences()).toBe(getGeneralPreferences());
  setGeneralPreferences({ compactMessageActions: false, restoreLastWorkspace: false });
  expect(listener).toHaveBeenCalledOnce();
  window.dispatchEvent(new StorageEvent("storage", { key: "mycellios.general.v1" }));
  expect(listener).toHaveBeenCalledTimes(2); off();
});
it("restores the bundled interface font and uses unquoted generic font families", () => {
  const { style } = document.documentElement;
  setGeneralPreferences({ interfaceFont: "system-ui", codeFont: "monospace" });
  expect(style.getPropertyValue("--mycellios-font-family")).toBe("system-ui, sans-serif");
  expect(style.getPropertyValue("--font-mono")).toBe("monospace");
  setGeneralPreferences({ interfaceFont: "Geist" });
  expect(style.getPropertyValue("--mycellios-font-family")).toBe("");
});
it("leaves persisted choices unchanged on a storage failure", () => {
  applyGeneralPreferences(); const before = getGeneralPreferences();
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("denied"); });
  expect(() => setGeneralPreferences({ restoreLastWorkspace: false })).toThrow("denied");
  expect(getGeneralPreferences()).toBe(before); spy.mockRestore();
});

it("persists explicit device speech and dictation models while keeping automatic safe defaults", () => {
  expect(parseGeneralPreferences(null).dictationEngine).toBe("auto");
  setGeneralPreferences({ speechEngine: "device", dictationEngine: "provider" });
  expect(getGeneralPreferences()).toMatchObject({ speechEngine: "device", dictationEngine: "provider" });
  expect(parseGeneralPreferences('{"dictationEngine":"invalid"}').dictationEngine).toBe("auto");
});
it("defaults to conversations and preserves an explicit order", () => {
  expect(parseGeneralPreferences(null).sidebarChatOrder).toBe("inbox");
  expect(parseGeneralPreferences('{"sidebarChatOrder":"manual"}').sidebarChatOrder).toBe("manual");
  expect(parseGeneralPreferences('{"sidebarChatOrder":"recent"}').sidebarChatOrder).toBe("recent");
  expect(parseGeneralPreferences('{"sidebarChatOrder":"newest"}').sidebarChatOrder).toBe("inbox");
});

it("defaults to managed live voice only when offered and retains explicit choices", async () => {
  const { liveVoiceSelected } = await import("./realtime-status");
  const status = { enabled: true, payer: "credits" as const, qwen: true };
  const old = parseGeneralPreferences('{"realtimeCalls":false}');
  expect(liveVoiceSelected(old, status)).toBe(true);
  expect(liveVoiceSelected(old, null)).toBe(false);
  expect(liveVoiceSelected({ ...old, speechEngine: "device" }, status)).toBe(false);
  setGeneralPreferences({ realtimeCalls: false });
  setGeneralPreferences({ readReplies: true });
  expect(liveVoiceSelected(getGeneralPreferences(), status)).toBe(false);
});

it("keeps the Qwen voice independent from device speech and rejects unknown choices", () => {
  expect(parseGeneralPreferences("{}").qwenVoice).toBe("default");
  expect(parseGeneralPreferences('{"qwenVoice":"custom"}').qwenVoice).toBe("default");
  setGeneralPreferences({ qwenVoice: "albor", deviceVoice: "local-1" });
  setGeneralPreferences({ realtimeCalls: false });
  expect(getGeneralPreferences()).toMatchObject({ qwenVoice: "albor", deviceVoice: "local-1" });
});
