// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { setGeneralPreferences } from "./general-preferences";
import { qwenCallUrl } from "./qwen-call";

afterEach(() => localStorage.clear());

it("uses the selected Qwen voice on the next call and keeps older defaults compatible", () => {
  const first = qwenCallUrl("ada", "home");
  expect(first.searchParams.has("voice")).toBe(false);
  setGeneralPreferences({ qwenVoice: "brisa" });
  const next = qwenCallUrl("ada", "home");
  expect(Object.fromEntries(next.searchParams)).toEqual({ v: "1", bot: "ada", space: "home", voice: "brisa" });
  expect(first.searchParams.has("voice")).toBe(false);
  setGeneralPreferences({ qwenVoice: "default" });
  expect(qwenCallUrl("ada").searchParams.has("voice")).toBe(false);
});
