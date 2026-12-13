import { createHash } from "node:crypto";
import { animationEngineDir } from "./animation-launch.js";
import {
  type AppLaunch,
  type AppLaunchAsk,
  LaunchValueSchema,
  VIDEO_STUDIO_APP_ID,
  canonicalAppJson,
  isLaunchValueValid,
  launchFieldIds,
} from "@mycellios/contracts";

type AppInput = AppLaunchAsk["inputs"][number];

/** The model tool that offers an app as a launch card in the chat. */
export const OFFER_APP_TOOL = "offer_app";

/** Demo cards exist only behind this switch; they start and charge nothing. */
export function appLaunchCardsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MYCELLIOS_APP_LAUNCH_CARDS === "true";
}

/** Demo price: 0.0052 Credits per second, like the video recorder's fee-inclusive rate (a sample, not a quote). */
const DEMO_MICROUNITS_PER_SECOND = 5_200;

export const DEMO_VIDEO_APP_ID = VIDEO_STUDIO_APP_ID;

/** Exact chat command or an explicit request to open the named studio. Ordinary
 * video questions stay with the model. This shortcut only opens a review card. */
export function studioCommand(message: string): { topic?: string } | null {
  const text = message.trim();
  const match = /^(?:\/v[ií]deo(?:\s+([\s\S]+))?|(?:abre(?: el)? estudio de v[ií]deo|open (?:the )?video studio)[.!]?)$/iu.exec(text);
  if (!match || (match[1]?.length ?? 0) > 1000) return null;
  return match[1] ? { topic: match[1] } : {};
}

/** Style tile pictures, made by the engine itself; the web app ships the files by these ids. */
export const DEMO_VIDEO_STYLES = [
  { id: "2d", label: "2D", description: "Formas sencillas y tonos pastel", en: "Simple shapes and warm pastels" },
  { id: "3d", label: "3D", description: "Volumen y destellos de neón", en: "Depth and neon highlights" },
  { id: "cartoon", label: "Cartoon", description: "Trazo grueso y colores vivos", en: "Bold outlines and bright colors" },
  { id: "noir", label: "Noir", description: "Blanco y negro con un toque rojo", en: "Black and white with a touch of red" },
  { id: "synthwave", label: "Synthwave", description: "Neón retro y horizontes de rejilla", en: "Retro neon and grid horizons" },
  { id: "galaxy", label: "Galaxy", description: "Planetas, nebulosas y estrellas", en: "Planets, nebulae and stars" },
  { id: "glass", label: "Glass", description: "Cristal translúcido y luz suave", en: "Translucent glass and soft light" },
  { id: "paper", label: "Paper", description: "Capas de papel recortado", en: "Layers of cut paper" },
  { id: "popart", label: "Pop art", description: "Viñetas de cómic y colores primarios", en: "Comic panels and primary colors" },
  { id: "vhs", label: "VHS", description: "Atardeceres con aire de los 80", en: "Sunsets with an ’80s feel" },
  { id: "forest", label: "Forest", description: "Verdes, tonos tierra y luz de mañana", en: "Greens, earthy tones and morning light" },
  { id: "rednoir", label: "Red noir", description: "Siluetas negras sobre rojo intenso", en: "Black silhouettes against deep red" },
] as const;
export const DEMO_VIDEO_THUMBNAILS = DEMO_VIDEO_STYLES.map((style) => `style-${style.id}`);

export const DEMO_VIDEO_INPUTS: AppInput[] = [
  { id: "topic", label: "¿De qué trata el vídeo?", required: true, type: "text", maxLength: 1000 },
  { id: "style", label: "Estilo", required: true, type: "choice", options: DEMO_VIDEO_STYLES.map((style) => style.label) },
  { id: "seconds", label: "Duración máxima", required: true, type: "number", min: 10, max: 90 },
  { id: "format", label: "Formato", required: true, type: "choice", options: ["9:16", "1:1", "16:9"] },
  { id: "voice", label: "Voz", required: true, type: "choice", options: ["Natural", "Grave", "Suave"] },
  { id: "music", label: "Música de fondo", required: false, type: "boolean" },
  { id: "subtitles", label: "Subtítulos", required: false, type: "boolean" },
  { id: "finish", label: "Acabado de cine", required: false, type: "boolean" },
];

export const DEMO_VIDEO_LAUNCH: AppLaunch = {
  version: "1",
  summary: "Convierte tu idea en una animación con voz.",
  primary: "topic",
  sections: [
    { id: "look", label: "Estilo", collapsed: false, fields: ["style"] },
    { id: "format", label: "Formato y duración", collapsed: false, fields: ["format", "seconds"] },
    { id: "more", label: "Más ajustes", collapsed: true, fields: ["voice", "music", "subtitles", "finish"] },
  ],
  presentation: {
    style: {
      auto: true,
      default: { auto: true },
      options: Object.fromEntries(
        DEMO_VIDEO_STYLES.map((style) => [style.label, { description: style.description, thumbnail: `style-${style.id}` }]),
      ),
    },
    seconds: { default: 30, unit: "s", step: 5 },
    format: { default: "9:16" },
    voice: { default: "Natural" },
    music: { default: true },
    subtitles: { default: true },
    finish: { default: true },
  },
  quote: { step: "render", inputs: ["style", "seconds", "format", "voice", "music", "subtitles", "finish"] },
  submit: { label: "Crear vídeo", step: "script" },
  locales: {
    es: {
      options: { format: { "9:16": "Vertical", "1:1": "Cuadrado", "16:9": "Horizontal" } },
    },
    en: {
      summary: "Turn your idea into a narrated animation.",
      submit: "Create video",
      sections: { look: "Style", format: "Format and length", more: "More settings" },
      inputs: { topic: "What is the video about?", style: "Style", seconds: "Max duration", format: "Format", voice: "Voice", music: "Background music", subtitles: "Subtitles", finish: "Film finish" },
      options: {
        format: { "9:16": "Portrait", "1:1": "Square", "16:9": "Landscape" },
        voice: { Natural: "Natural", Grave: "Deep", Suave: "Soft" },
      },
      descriptions: { style: Object.fromEntries(DEMO_VIDEO_STYLES.map((style) => [style.label, style.en])) },
    },
  },
};

/** Stable fingerprint of what the card draws and prices, so an answer is bound to this exact offer. */
function digestOf(parts: { id: string; version: string; inputs: AppInput[]; launch: AppLaunch; perUnit: number; engine?: string }): string {
  return createHash("sha256").update(canonicalAppJson(parts)).digest("hex");
}

const VERSION = "0.1.0";

/**
 * The card for an app id, or null when cards are off or the id is unknown. Suggestions are kept only
 * when they name card fields and valid values; anything else is dropped, never trusted.
 */
export function resolveAppLaunchOffer(
  appId: string,
  suggestions: unknown,
  env: Record<string, string | undefined> = process.env,
  host?: { id: string; creditVideo?: boolean },
): AppLaunchAsk | null {
  if (appId !== DEMO_VIDEO_APP_ID || env.MYCELLIOS_APP_LAUNCH_CARDS === "false") return null;
  if (!host && !appLaunchCardsEnabled(env)) return null;
  const onCard = new Set(launchFieldIds(DEMO_VIDEO_LAUNCH));
  const kept: NonNullable<AppLaunchAsk["suggestions"]> = {};
  // One malformed suggestion should not erase an otherwise valid topic or choice.
  if (suggestions && typeof suggestions === "object" && !Array.isArray(suggestions)) {
    for (const field of DEMO_VIDEO_INPUTS) {
      const { id } = field;
      if (!onCard.has(id) || !Object.hasOwn(suggestions, id)) continue;
      const value = LaunchValueSchema.safeParse((suggestions as Record<string, unknown>)[id]);
      const auto = DEMO_VIDEO_LAUNCH.presentation[id]?.auto === true;
      if (value.success && isLaunchValueValid(field, value.data, auto, appId)) kept[id] = value.data;
    }
  }
  // With the local engine the video is made on this computer, so the price is exactly zero.
  const local = Boolean(host) || animationEngineDir(env) !== null;
  const perUnit = local ? 0 : DEMO_MICROUNITS_PER_SECOND;
  return {
    appId: DEMO_VIDEO_APP_ID,
    version: VERSION,
    digest: digestOf({ id: DEMO_VIDEO_APP_ID, version: VERSION, inputs: DEMO_VIDEO_INPUTS, launch: DEMO_VIDEO_LAUNCH, perUnit, ...(local ? { engine: host ? "desktop-animation:" + host.id : "local-animation" } : {}) }),
    name: "Estudio de vídeo",
    launch: DEMO_VIDEO_LAUNCH,
    inputs: DEMO_VIDEO_INPUTS,
    ...(Object.keys(kept).length ? { suggestions: kept } : {}),
    demo: { priceInput: "seconds", perUnitMicrounits: perUnit },
    ...(local ? { engine: "local-animation" as const } : {}),
    ...(host?.creditVideo ? { creditVideo: true as const } : {}),
  };
}
