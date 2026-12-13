// Plan of one animated video: the story (scenes) comes from the Mico, the settings from the
// approved launch card. Everything is validated here before any process starts, and no value
// ever becomes shell code, a path or a URL.
import {ART_LIMITS, validateArt} from './art.mjs';
import {LOOK_IDS} from './looks.mjs';
export const STYLES = LOOK_IDS;
export const FORMATS = {
  '9:16': {width: 1080, height: 1920},
  '1:1': {width: 1080, height: 1080},
  '16:9': {width: 1920, height: 1080},
};
// Measured, not guessed: median pitch of each Supertonic speaker on the same Spanish sentence
// was 184 Hz (0), 91 Hz (6) and 177 Hz (2). "grave" is the deepest, "suave" a softer, slower one.
export const VOICES = {
  natural: {sid: 0, speed: 1.0},
  grave: {sid: 6, speed: 0.97},
  suave: {sid: 2, speed: 0.95},
};
export const LIMITS = {
  seconds: {min: 10, max: 90},
  scenes: {min: 1, max: 12},
  title: 80,
  narration: 260,
  fps: 30,
  /** Fastest the voice may be pushed to fit the requested length. */
  maxSpeedUp: 1.3,
};

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

/** Returns {ok:true, plan} with normalised values, or {ok:false, issues}. */
export function validatePlan(raw) {
  const issues = [];
  const plan = {};
  const object = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  if (!object) return {ok: false, issues: ['The plan must be an object.']};
  const allowed = new Set(['style', 'format', 'seconds', 'voice', 'music', 'subtitles', 'finish', 'scenes']);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) issues.push(`Unknown field "${key}".`);

  const style = typeof raw.style === 'string' ? raw.style.toLowerCase() : '';
  if (!STYLES.includes(style)) issues.push(`style must be one of ${STYLES.join(', ')}.`);
  plan.style = style;

  const format = typeof raw.format === 'string' ? raw.format : '';
  if (!Object.hasOwn(FORMATS, format)) issues.push(`format must be one of ${Object.keys(FORMATS).join(', ')}.`);
  plan.format = format;

  const seconds = raw.seconds;
  if (!Number.isInteger(seconds) || seconds < LIMITS.seconds.min || seconds > LIMITS.seconds.max)
    issues.push(`seconds must be a whole number between ${LIMITS.seconds.min} and ${LIMITS.seconds.max}.`);
  plan.seconds = seconds;

  const voice = typeof raw.voice === 'string' ? raw.voice.toLowerCase() : 'natural';
  if (!Object.hasOwn(VOICES, voice)) issues.push(`voice must be one of ${Object.keys(VOICES).join(', ')}.`);
  plan.voice = voice;

  if (raw.music !== undefined && typeof raw.music !== 'boolean') issues.push('music must be true or false.');
  plan.music = raw.music !== false;

  // Optional looks, on unless the person turned them off: word-by-word subtitles and the film finish.
  for (const key of ['subtitles', 'finish']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') issues.push(`${key} must be true or false.`);
    plan[key] = raw[key] !== false;
  }

  if (!Array.isArray(raw.scenes) || raw.scenes.length < LIMITS.scenes.min || raw.scenes.length > LIMITS.scenes.max) {
    issues.push(`scenes must hold ${LIMITS.scenes.min} to ${LIMITS.scenes.max} entries.`);
    plan.scenes = [];
  } else {
    plan.scenes = raw.scenes.map((scene, index) => {
      const at = `scenes[${index}]`;
      const exact = scene !== null && typeof scene === 'object' && !Array.isArray(scene) &&
        Object.keys(scene).every((key) => key === 'title' || key === 'narration' || key === 'art');
      if (!exact) issues.push(`${at} must hold only title, narration and art.`);
      if (!isText(scene?.title, LIMITS.title)) issues.push(`${at}.title must be 1-${LIMITS.title} characters.`);
      if (!isText(scene?.narration, LIMITS.narration)) issues.push(`${at}.narration must be 1-${LIMITS.narration} characters.`);
      const entry = {title: String(scene?.title ?? '').trim(), narration: String(scene?.narration ?? '').trim()};
      if (scene?.art !== undefined && scene.art !== null) {
        const art = validateArt(scene.art, `${at}.art`);
        if (art.ok) { entry.art = art.svg; entry.layers = art.layers; } else issues.push(...art.issues);
      }
      return entry;
    });
    const artSize = raw.scenes.reduce((sum, scene) => sum + (typeof scene?.art === 'string' ? scene.art.length : 0), 0);
    if (artSize > ART_LIMITS.total) issues.push(`The pictures together are too large (limit ${ART_LIMITS.total} characters).`);
  }
  return issues.length ? {ok: false, issues} : {ok: true, plan};
}

/** Spoken Spanish runs near 2.6 words a second; a story that cannot fit is refused up front. */
export function speechBudget(plan) {
  const words = plan.scenes.reduce((sum, scene) => sum + scene.narration.split(/\s+/).length, 0);
  const estimated = words / 2.6;
  return {words, estimated, fits: estimated <= plan.seconds * LIMITS.maxSpeedUp};
}
