import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppManifest, appLaunchQuote, resolveAppLaunchAnswer, validateAppManifest } from "@mycellios/contracts";
import {
  DEMO_VIDEO_APP_ID,
  DEMO_VIDEO_INPUTS,
  DEMO_VIDEO_STYLES,
  DEMO_VIDEO_THUMBNAILS,
  DEMO_VIDEO_LAUNCH,
  appLaunchCardsEnabled,
  studioCommand,
  resolveAppLaunchOffer,
} from "./app-launch-offers.js";
import { isPausingAskTool, pausingQuestionnaire, studioTurnHint } from "./ask-user-questionnaire.js";
import { builtinAgentTools } from "./builtin-tools.js";
import { selectBuiltinToolsForRun } from "./executor.js";

const on = { MYCELLIOS_APP_LAUNCH_CARDS: "true" };
const template = JSON.parse(
  readFileSync(new URL("../../../skills/create-mycellios-app/assets/template/app.json", import.meta.url), "utf8"),
);

afterEach(() => vi.unstubAllEnvs());

describe("sample app declaration", () => {
  it("pairs each built-in look with localized text and bounded host-only WebM samples", () => {
    const format = DEMO_VIDEO_INPUTS.find((field) => field.id === "format");
    if (format?.type !== "choice") throw new Error("The studio needs a format picker");
    for (const { id, label, description, en } of DEMO_VIDEO_STYLES) {
      const details = DEMO_VIDEO_LAUNCH.presentation.style!.options![label]!;
      expect(details).toEqual({ thumbnail: `style-${id}`, description });
      expect(DEMO_VIDEO_LAUNCH.locales!.en!.descriptions!.style![label]).toBe(en);
      for (const ratio of format.options) {
        const name = `${details.thumbnail}-${ratio.replace(":", "x")}.webm`;
        const file = new URL(`../../../apps/web/public/app-launch/video-studio/${name}`, import.meta.url);
        const bytes = readFileSync(file);
        expect(bytes.length).toBeLessThanOrEqual(200 * 1024);
        expect(bytes.readUInt32BE(0)).toBe(0x1a45dfa3);
        expect(bytes.subarray(0, 64).includes("webm")).toBe(true);
      }
    }
  });

  it("bounds each Spanish voice sample and ships a transcript", () => {
    const voice = DEMO_VIDEO_INPUTS.find((field) => field.id === "voice");
    if (voice?.type !== "choice") throw new Error("The studio needs a voice picker");
    const dir = new URL("../../../apps/web/public/app-launch/video-studio/", import.meta.url);
    for (const option of voice.options) {
      const bytes = statSync(new URL(`voice-${option.toLowerCase()}.mp3`, dir)).size;
      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(64 * 1024);
    }
    expect(readFileSync(new URL("voice.vtt", dir), "utf8")).toMatch(/^WEBVTT\n\n.+ --> .+\n.+/);
  });

  it("is a valid Apps v1 manifest, so the card only draws what the standard admits", () => {
    const app: AppManifest = structuredClone(template);
    app.inputs = structuredClone(DEMO_VIDEO_INPUTS);
    app.screens[0]!.blocks = DEMO_VIDEO_INPUTS.map((input) => ({ id: `${input.id}-field`, component: "field", field: input.id })) as never;
    (app as { launch?: unknown }).launch = structuredClone(DEMO_VIDEO_LAUNCH);
    app.assets = [...app.assets, ...DEMO_VIDEO_THUMBNAILS.map((id) => {
      const file = new URL(`../../../apps/web/public/app-launch/video-studio/${id}.webp`, import.meta.url);
      const bytes = readFileSync(file);
      // The same limits the bundle check applies: at most 200 KB, real WebP bytes.
      expect(statSync(file).size).toBeLessThanOrEqual(200 * 1024);
      expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
      expect(bytes.subarray(8, 12).toString()).toBe("WEBP");
      return { id, path: `assets/${id}.webp`, sha256: createHash("sha256").update(bytes).digest("hex") };
    })];
    const result = validateAppManifest(app);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  });
});

describe("resolveAppLaunchOffer", () => {
  it("is off unless the switch is exactly true", () => {
    expect(appLaunchCardsEnabled({})).toBe(false);
    expect(appLaunchCardsEnabled({ MYCELLIOS_APP_LAUNCH_CARDS: "1" })).toBe(false);
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, {}, {})).toBeNull();
  });

  it("refuses unknown apps", () => {
    expect(resolveAppLaunchOffer("io.example.other", {}, on)).toBeNull();
  });

  it("builds a bound, priced card whose own defaults can be approved", () => {
    const offer = resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { topic: "A lighthouse" }, on)!;
    expect(offer.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, {}, on)!.digest).toBe(offer.digest);
    const values = { topic: "A lighthouse", style: { auto: true as const }, seconds: 30, format: "9:16", voice: "Natural", music: true };
    const price = appLaunchQuote(offer, values);
    expect(price).toBe(156_000);
    const answer = JSON.stringify({ appLaunch: { values, maximumMicrounits: price } });
    expect(resolveAppLaunchAnswer(offer, answer)).not.toBeNull();
  });

  it("keeps only valid suggestions for fields on the card", () => {
    const offer = resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { topic: "x", other: "y", seconds: 45 }, on)!;
    expect(offer.suggestions).toEqual({ topic: "x", seconds: 45 });
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, {
      seconds: 10.5, topic: "   ", format: "vertical", style: "Galaxy", voice: false, subtitles: "no", finish: false,
    }, on)!.suggestions).toEqual({ style: "Galaxy", finish: false });
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { seconds: 91, style: "invalid" }, on)!.suggestions).toBeUndefined();
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { seconds: 32, style: { auto: true } }, on)!.suggestions)
      .toEqual({ seconds: 32, style: { auto: true } });
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { topic: { nested: 1 } }, on)!.suggestions).toBeUndefined();
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, { topic: "A lighthouse", style: { nested: 1 } }, on)!.suggestions)
      .toEqual({ topic: "A lighthouse" });
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, "text", on)!.suggestions).toBeUndefined();
  });
});

describe("offer_app tool", () => {
  const offered = (overrides: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]> = {}) =>
    selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      groupId: null,
      trigger: "user",
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
      ...overrides,
    }).some((tool) => tool.name === "offer_app");

  it("exists, takes an app id and pauses the turn", () => {
    expect(builtinAgentTools.find((tool) => tool.name === "offer_app")?.inputSchema).toMatchObject({ required: ["appId"], additionalProperties: false });
    expect(isPausingAskTool("offer_app")).toBe(true);
  });

  it("opens an explicitly requested studio and leaves ordinary video questions to the Mico", () => {
    expect(studioCommand(" /video La luz del faro ")).toEqual({ topic: "La luz del faro" });
    expect(studioCommand("Abre el estudio de vídeo.")).toEqual({});
    expect(studioCommand("Open video studio")).toEqual({});
    expect(studioCommand("How do I open video studio?")).toBeNull();
    expect(studioCommand("Do not open video studio")).toBeNull();
    expect(studioCommand("/videos")).toBeNull();
    expect(studioCommand("/video " + "a".repeat(1001))).toBeNull();
    expect(studioTurnHint("Crea un vídeo", [])).toBeNull();
    expect(studioTurnHint("Crea un vídeo", [{ name: "offer_app" }])).toContain("offer_app");
    expect(studioTurnHint("Resume el artículo", [{ name: "offer_app" }])).toBeNull();
  });

  it("is hidden without the switch and offered only to the person's own chat turns with it", () => {
    expect(offered()).toBe(false);
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "true");
    expect(offered()).toBe(true);
    for (const trigger of ["routine", "webhook", "bot_message", "agent_task", "call_end", "messaging"]) expect(offered({ trigger }), trigger).toBe(false);
    expect(offered({ messagingChannelRun: true })).toBe(false);
    expect(offered({ voiceCall: true })).toBe(false);
    expect(offered({ disabledBuiltinTools: ["offer_app"] })).toBe(false);
  });

  it("opens automatically only on supported Desktops for a direct owner chat", () => {
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "");
    expect(offered({ desktopAnimation: true })).toBe(true);
    for (const denied of [{ memberRun: true }, { groupId: "g" }, { voiceCall: true }, { trigger: "webhook" }, { messagingChannelRun: true }, { disabledBuiltinTools: ["render_animation"] }])
      expect(offered({ desktopAnimation: true, ...denied })).toBe(false);
    expect(pausingQuestionnaire("offer_app", { appId: DEMO_VIDEO_APP_ID }, true)).toMatchObject({ appLaunch: { engine: "local-animation" } });
  });

  it("pauses on the resolved card and never on the model's own declaration", () => {
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "true");
    const ask = pausingQuestionnaire("offer_app", { appId: DEMO_VIDEO_APP_ID, suggestions: { topic: "x" }, launch: { html: "<b>" } });
    expect(ask).toMatchObject({ text: DEMO_VIDEO_LAUNCH.summary, appLaunch: { appId: DEMO_VIDEO_APP_ID, suggestions: { topic: "x" } } });
    expect(JSON.stringify(ask)).not.toContain("<b>");
    expect(() => pausingQuestionnaire("offer_app", { appId: "io.example.other" })).toThrow();
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "");
    expect(() => pausingQuestionnaire("offer_app", { appId: DEMO_VIDEO_APP_ID })).toThrow();
  });
});
