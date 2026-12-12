import { expect, it } from "vitest";
import { type AppLaunchAsk, AppLaunchAsk as AppLaunchAskSchema, appLaunchQuote, resolveAppLaunchAnswer } from "./app-launch-ask.js";
import { MessageBlock } from "./events.js";
import { VIDEO_STUDIO_APP_ID, initialLaunchValues } from "./app-launch-values.js";

const ask = (): AppLaunchAsk => ({
  appId: "io.mycellios.demo.video", version: "1.0.0", digest: "a".repeat(64), name: "Video studio",
  inputs: [
    { id: "topic", label: "Topic", required: true, type: "text", maxLength: 100 },
    { id: "style", label: "Style", required: true, type: "choice", options: ["2D", "3D"] },
    { id: "seconds", label: "Length", required: true, type: "number", min: 10, max: 60 },
    { id: "note", label: "Note", required: false, type: "text", maxLength: 20 },
  ],
  launch: {
    version: "1", summary: "Make a video.", primary: "topic",
    sections: [{ id: "look", label: "Look", collapsed: false, fields: ["style", "seconds", "note"] }],
    presentation: { style: { auto: true, default: { auto: true } }, seconds: { default: 30 } },
    quote: { step: "render", inputs: ["style", "seconds"] }, submit: { label: "Create", step: "script" },
  },
  demo: { priceInput: "seconds", perUnitMicrounits: 5_200 },
});
const answer = (values: Record<string, unknown>, maximumMicrounits: number) => JSON.stringify({ appLaunch: { values, maximumMicrounits } });
const ok = { topic: "A lighthouse", style: { auto: true as const }, seconds: 30 };

it("prices by the declared number input and by nothing else", () => {
  expect(appLaunchQuote(ask(), ok)).toBe(156_000);
  expect(appLaunchQuote(ask(), { ...ok, seconds: undefined })).toBeUndefined();
  expect(appLaunchQuote({}, ok)).toBeUndefined();
  expect(appLaunchQuote(ask(), { ...ok, seconds: -1 })).toBeUndefined();
});

it("approves exactly the quoted ceiling for valid card values", () => {
  expect(resolveAppLaunchAnswer(ask(), answer(ok, 156_000))).toEqual({ values: ok, maximumMicrounits: 156_000 });
  expect(resolveAppLaunchAnswer(ask(), answer({ ...ok, note: "hi" }, 156_000))).not.toBeNull();
});

it("keeps fractional numbers for other apps and accepts only whole seconds in Video studio", () => {
  const studio = { ...ask(), appId: VIDEO_STUDIO_APP_ID };
  const fraction = answer({ ...ok, seconds: 30.5 }, 158_600);
  expect(resolveAppLaunchAnswer(ask(), fraction)).not.toBeNull();
  expect(resolveAppLaunchAnswer(studio, fraction)).toBeNull();
  expect(resolveAppLaunchAnswer(studio, answer({ ...ok, seconds: 32 }, 166_400))).not.toBeNull();
  expect(initialLaunchValues(studio.launch, studio.inputs, { seconds: 30.5 }, studio.appId).seconds).toBe(30);
});

it("rejects a local engine offer with a non-zero rate even with a matching ceiling", () => {
  const bad = { ...ask(), engine: "local-animation" as const };
  expect(appLaunchQuote(bad, ok)).toBeUndefined();
  expect(resolveAppLaunchAnswer(bad, answer(ok, 156_000))).toBeNull();
});

it.each<[string, string]>([
  ["a ceiling below the quote", answer(ok, 155_999)],
  ["a ceiling above the quote", answer(ok, 156_001)],
  ["a missing required value", answer({ style: { auto: true }, seconds: 30 }, 156_000)],
  ["a value out of range", answer({ ...ok, seconds: 90 }, 468_000)],
  ["a style that is not an option", answer({ ...ok, style: "Anime" }, 156_000)],
  ["Automatic on a field that does not enable it", answer({ ...ok, seconds: { auto: true } }, 0)],
  ["a field that is not on the card", answer({ ...ok, secret: "x" }, 156_000)],
  ["an empty optional text", answer({ ...ok, note: "" }, 156_000)],
  ["extra answer keys", JSON.stringify({ appLaunch: { values: ok, maximumMicrounits: 156_000, extra: 1 } })],
  ["a bare allow", "allow"],
  ["invalid JSON", "{nope"],
  ["a fractional ceiling", answer(ok, 156_000.5)],
])("refuses %s", (_name, text) => {
  expect(resolveAppLaunchAnswer(ask(), text)).toBeNull();
});

it("refuses every answer when the card has no price source", () => {
  const { demo: _demo, ...withoutPrice } = ask();
  expect(resolveAppLaunchAnswer(withoutPrice, answer(ok, 156_000))).toBeNull();
});

it("rides on an ask block and survives a round trip", () => {
  const block = { kind: "ask", text: "Make a video?", status: "pending", appLaunch: ask() };
  const parsed = MessageBlock.parse(block);
  expect(parsed.kind === "ask" && AppLaunchAskSchema.safeParse(parsed.appLaunch).success).toBe(true);
});
