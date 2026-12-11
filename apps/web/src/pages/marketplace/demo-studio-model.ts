/**
 * Demo Studio's form model. It mirrors the make_demo_video tool input (the API proxy validates the
 * same shape with the Agent's schema before anything is forwarded); the checks here only keep an
 * obviously wrong request from leaving the browser and name the first thing to fix.
 */
export const DEMO_FORMATS = ["16x9", "9x16", "1x1"] as const;
export type DemoFormat = (typeof DEMO_FORMATS)[number];
export const MAX_SCENES = 16;
const SCENE_PATH = /^\/(?!\/)[^\s\\]*$/;

export type SceneForm = {
  path: string; caption: string; voiceover: string;
  /** CSS selector of an element to highlight. */
  focus: string;
  /** CSS selector of an element to click; only set when it is the scene's single action. */
  click: string;
  /** Actions the form cannot show (set through the JSON editor); kept as they are. */
  actions: unknown[];
  /** Other scene fields (motion, zoom) set through the JSON editor; kept as they are. */
  extra: Record<string, unknown>;
};
export type DemoForm = { url: string; title: string; format: DemoFormat; voice: boolean; scenes: SceneForm[] };
export type DemoInput = Record<string, unknown>;

export const emptyScene = (): SceneForm => ({ path: "", caption: "", voiceover: "", focus: "", click: "", actions: [], extra: {} });
export const emptyForm = (): DemoForm => ({ url: "", title: "", format: "16x9", voice: false, scenes: [emptyScene()] });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const soleClick = (actions: unknown[]) =>
  actions.length === 1 && isRecord(actions[0]) && Object.keys(actions[0]).length === 1 && typeof actions[0].click === "string"
    ? (actions[0].click as string) : null;

/** The scene's actions as the service expects them: the form's click first, then any it cannot show. */
export const sceneActions = (scene: SceneForm): unknown[] =>
  scene.click.trim() ? [{ click: scene.click.trim() }, ...scene.actions] : scene.actions;

/** Editing is limited to a lone click; any richer action list stays untouched and read-only. */
export const hasAdvancedActions = (scene: SceneForm) => scene.actions.length > 0;

export function toInput(form: DemoForm): DemoInput {
  return {
    url: form.url.trim(),
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    format: form.format,
    voice: form.voice,
    scenes: form.scenes.map(scene => {
      const actions = sceneActions(scene);
      return {
        ...scene.extra,
        ...(scene.path.trim() ? { url: scene.path.trim() } : {}),
        ...(scene.caption.trim() ? { caption: scene.caption.trim() } : {}),
        ...(scene.voiceover.trim() ? { voiceover: scene.voiceover.trim() } : {}),
        ...(scene.focus.trim() ? { focus: scene.focus.trim() } : {}),
        ...(actions.length ? { actions } : {}),
      };
    }),
  };
}

const KNOWN_SCENE = new Set(["url", "caption", "voiceover", "focus", "actions"]);
const EXTRA_SCENE = new Set(["motion", "zoom"]);

// The action shapes the service schema accepts (see demoVideoToolInputSchema); checked here so the JSON
// editor cannot hold something the server would refuse.
const isString = (value: unknown, max: number, min = 1): value is string => typeof value === "string" && value.length >= min && value.length <= max;
const inRange = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const isTarget = (value: unknown) => isString(value, 500) || (isRecord(value) && Object.keys(value).length === 2 && inRange(value.x, -10_000, 10_000) && inRange(value.y, -10_000, 10_000));
const TIMING = new Set(["ms", "after", "focus"]);
const timingOk = (action: Record<string, unknown>) =>
  (action.ms === undefined || (inRange(action.ms, 0, 15_000) && (action.ms as number) > 0))
  && (action.after === undefined || inRange(action.after, 0, 15_000)) && (action.focus === undefined || isTarget(action.focus));
export function actionOk(action: unknown): boolean {
  if (!isRecord(action)) return false;
  if ("wait" in action) return Object.keys(action).length === 1 && inRange(action.wait, 0, 15_000);
  // The verb decides the shape, whatever the key order: `selector` is only ever press's companion.
  const keys = Object.keys(action).filter(name => !TIMING.has(name));
  const primary = "press" in action ? "press" : keys[0], rest = keys.filter(name => name !== primary);
  if (!primary || !timingOk(action)) return false;
  const value = action[primary];
  switch (primary) {
    case "click": case "hover": return rest.length === 0 && isString(value, 500);
    case "move": return rest.length === 0 && isTarget(value);
    case "scroll": return rest.length === 0 && (inRange(value, -10_000, 10_000) || isString(value, 500));
    case "press": return rest.every(name => name === "selector") && isString(value, 40) && (action.selector === undefined || isString(action.selector, 500));
    case "type": return rest.length === 0 && isRecord(value) && Object.keys(value).every(name => ["selector", "text", "submit", "replace"].includes(name))
      && isString(value.selector, 500) && isString(value.text, 2000, 0)
      && (value.submit === undefined || typeof value.submit === "boolean") && (value.replace === undefined || typeof value.replace === "boolean");
    default: return false;
  }
}
const KNOWN_TOP = new Set(["url", "title", "format", "voice", "scenes"]);

/** Reads the JSON editor's text back into the form. Returns an error code instead of throwing. */
export function fromJson(text: string): { form: DemoForm } | { error: "syntax" | "shape" | "unknown_field" | "format" | "scene_field" | "actions" | "voice" } {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { error: "syntax" }; }
  if (!isRecord(value) || !Array.isArray(value.scenes)) return { error: "shape" };
  if (Object.keys(value).some(key => !KNOWN_TOP.has(key))) return { error: "unknown_field" };
  if (value.format !== undefined && !(DEMO_FORMATS as readonly unknown[]).includes(value.format)) return { error: "format" };
  if (value.voice !== undefined && typeof value.voice !== "boolean") return { error: "voice" };
  const scenes: SceneForm[] = [];
  for (const raw of value.scenes) {
    if (!isRecord(raw)) return { error: "shape" };
    const text = (key: string) => (raw[key] === undefined ? "" : typeof raw[key] === "string" ? (raw[key] as string) : null);
    const [path, caption, voiceover, focus] = [text("url"), text("caption"), text("voiceover"), text("focus")];
    if (path === null || caption === null || voiceover === null || focus === null) return { error: "shape" };
    if (Object.keys(raw).some(name => !KNOWN_SCENE.has(name) && !EXTRA_SCENE.has(name))) return { error: "scene_field" };
    if (raw.motion !== undefined && typeof raw.motion !== "boolean") return { error: "scene_field" };
    if (raw.zoom !== undefined && !inRange(raw.zoom, 1, 4)) return { error: "scene_field" };
    if (raw.actions !== undefined && !Array.isArray(raw.actions)) return { error: "shape" };
    const actions = (raw.actions as unknown[] | undefined) ?? [];
    if (actions.length > 24 || !actions.every(actionOk)) return { error: "actions" };
    const click = soleClick(actions);
    scenes.push({
      path, caption, voiceover, focus,
      click: click ?? "", actions: click === null ? actions : [],
      extra: Object.fromEntries(Object.entries(raw).filter(([key]) => !KNOWN_SCENE.has(key))),
    });
  }
  if (typeof value.url !== "string" && value.url !== undefined) return { error: "shape" };
  if (typeof value.title !== "string" && value.title !== undefined) return { error: "shape" };
  return { form: {
    url: (value.url as string | undefined) ?? "", title: (value.title as string | undefined) ?? "",
    format: (value.format as DemoFormat | undefined) ?? "16x9", voice: value.voice === true, scenes,
  } };
}

export type Issue =
  | { code: "url_missing" | "url_invalid" | "url_private" | "title_long" | "scenes_none" | "scenes_many" }
  | { code: "path" | "caption" | "voiceover" | "selector" | "empty_scene"; scene: number };

/** IPv4 ranges the service never records (mirrors NON_PUBLIC_IPV4_RANGES in the adapters' network-address.ts). */
const NON_PUBLIC_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const v4 = (address: string) => address.split(".").reduce((total, part) => total * 256 + Number(part), 0);
const BLOCKED_NAMES = new Set(["localhost", "metadata.google.internal", "metadata.goog"]);
/** Mirrors isPublicSiteHost (adapters/demo-video-tool.ts); a test compares both on the same hosts. */
export function isPublicSiteHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (BLOCKED_NAMES.has(host) || /\.(localhost|local|internal)$/.test(host)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const value = v4(host);
    return !NON_PUBLIC_V4.some(([network, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(v4(network) / 2 ** (32 - bits)));
  }
  if (host.includes(":")) {
    const [first = 0, second = 0] = host.split(":").map(part => parseInt(part || "0", 16));
    if (first < 0x2000 || first > 0x3fff || first === 0x2002) return false;
    if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false;
    if (first === 0x3fff && second < 0x1000) return false;
  }
  return true;
}
/** Mirrors the service's rule that a recorded site is public, https, on the default port, without credentials. */
export function siteIssue(value: string): Issue["code"] | null {
  const raw = value.trim();
  if (!raw) return "url_missing";
  let url: URL;
  try { url = new URL(raw); } catch { return "url_invalid"; }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port || raw.length > 2000) return "url_invalid";
  return isPublicSiteHost(url.hostname) ? null : "url_private";
}

export function validate(form: DemoForm): Issue[] {
  const issues: Issue[] = [];
  const site = siteIssue(form.url);
  if (site) issues.push({ code: site as "url_missing" });
  if (form.title.trim().length > 120) issues.push({ code: "title_long" });
  if (form.scenes.length < 1) issues.push({ code: "scenes_none" });
  if (form.scenes.length > MAX_SCENES) issues.push({ code: "scenes_many" });
  form.scenes.forEach((scene, sceneIndex) => {
    const sceneNumber = sceneIndex + 1;
    if (scene.path.trim() && (!SCENE_PATH.test(scene.path.trim()) || scene.path.trim().length > 500)) issues.push({ code: "path", scene: sceneNumber });
    if (scene.caption.trim().length > 300) issues.push({ code: "caption", scene: sceneNumber });
    if (scene.voiceover.trim().length > 600) issues.push({ code: "voiceover", scene: sceneNumber });
    if (scene.focus.trim().length > 500 || scene.click.trim().length > 500) issues.push({ code: "selector", scene: sceneNumber });
    if (!scene.path.trim() && !scene.caption.trim() && !scene.voiceover.trim() && !scene.focus.trim() && !scene.click.trim() && !scene.actions.length)
      issues.push({ code: "empty_scene", scene: sceneNumber });
  });
  return issues;
}

/** True once the person has typed anything worth keeping. */
export const hasContent = (form: DemoForm) => JSON.stringify(form) !== JSON.stringify(emptyForm());
