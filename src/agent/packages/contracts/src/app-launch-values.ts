import type { AppLaunch, AppManifest } from "./app-manifest.js";

/** What the person has chosen for one input of the launch card; `{auto:true}` is the visible Automatic choice. */
export type LaunchValue = string | number | boolean | { auto: true };
export type LaunchValues = Record<string, LaunchValue | undefined>;
export type LaunchInput = AppManifest["inputs"][number];
export type LaunchLocale = "es" | "en";
type LocaleText = NonNullable<AppLaunch["locales"]>[LaunchLocale];

export const VIDEO_STUDIO_APP_ID = "io.mycellios.demo.video-studio";

export const isAuto = (value: LaunchValue | undefined): value is { auto: true } =>
  typeof value === "object" && value !== null && value.auto === true;

/** The card's fields in display order: the main field first, then each section's fields. */
export function launchFieldIds(launch: AppLaunch): string[] {
  return [launch.primary, ...launch.sections.flatMap((section) => section.fields)];
}

const own = <T>(table: Record<string, T> | undefined, key: string): T | undefined =>
  table && Object.hasOwn(table, key) ? table[key] : undefined;

/** Starting values: the manifest's defaults, with any suggestion from the conversation on top of valid ones. */
export function initialLaunchValues(
  launch: AppLaunch,
  inputs: readonly LaunchInput[],
  suggestions: LaunchValues = {},
  appId?: string,
): LaunchValues {
  const byId = new Map(inputs.map((field) => [field.id, field]));
  const values: LaunchValues = {};
  for (const id of launchFieldIds(launch)) {
    const field = byId.get(id);
    if (!field) continue;
    const hint = own(launch.presentation, id);
    const suggested = Object.hasOwn(suggestions, id) ? suggestions[id] : undefined;
    if (suggested !== undefined && isLaunchValueValid(field, suggested, hint?.auto === true, appId)) values[id] = suggested;
    else if (hint?.default !== undefined) values[id] = hint.default;
    else if (field.type === "boolean") values[id] = false;
  }
  return values;
}

export function isLaunchValueValid(field: LaunchInput, value: LaunchValue | undefined, autoAllowed: boolean, appId?: string): boolean {
  if (value === undefined) return false;
  if (isAuto(value)) return field.type === "choice" && autoAllowed;
  switch (field.type) {
    case "text":
      return typeof value === "string" && value.trim().length > 0 && value.length <= field.maxLength;
    case "number":
      // The local renderer accepts whole seconds. The five-second step is only a button increment.
      if (appId === VIDEO_STUDIO_APP_ID && field.id === "seconds" && !Number.isInteger(value)) return false;
      return typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max;
    case "boolean":
      return typeof value === "boolean";
    case "choice":
      return typeof value === "string" && field.options.includes(value);
    default:
      return false;
  }
}

/** Required card fields that still lack a valid value; the launch action stays off while any remain. */
export function missingRequired(launch: AppLaunch, inputs: readonly LaunchInput[], values: LaunchValues, appId?: string): string[] {
  const byId = new Map(inputs.map((field) => [field.id, field]));
  return launchFieldIds(launch).filter((id) => {
    const field = byId.get(id);
    if (!field) return false;
    const value = values[id];
    const autoAllowed = own(launch.presentation, id)?.auto === true;
    if (value === undefined) return field.required;
    return !isLaunchValueValid(field, value, autoAllowed, appId);
  });
}

/** Only the inputs that feed the price: a change elsewhere never needs a new quote. */
export function quoteInputs(launch: AppLaunch, values: LaunchValues): Record<string, LaunchValue | undefined> {
  return Object.fromEntries(launch.quote.inputs.map((id) => [id, values[id]]));
}

/** Manifest text in the person's language when the app provides it; otherwise the base text. */
export function localizer(launch: AppLaunch, locale: string) {
  const language: LaunchLocale = locale.toLowerCase().startsWith("es") ? "es" : "en";
  const text: LocaleText | undefined = launch.locales?.[language];
  return {
    summary: text?.summary ?? launch.summary,
    submit: text?.submit ?? launch.submit.label,
    section: (id: string, base: string) => own(text?.sections, id) ?? base,
    input: (id: string, base: string) => own(text?.inputs, id) ?? base,
    option: (id: string, option: string) => own(own(text?.options, id), option) ?? option,
    description: (id: string, option: string, base: string | undefined) =>
      own(own(text?.descriptions, id), option) ?? base,
  };
}
