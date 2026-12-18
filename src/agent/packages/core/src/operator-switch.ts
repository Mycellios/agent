/**
 * How the operator's product switches read an environment value (specs/proactive-micos). One place,
 * so every switch of one kind agrees on what "on" and "off" mean.
 */

/** Explicit values that turn an on-by-default switch off (case and surrounding spaces ignored). */
const OFF_VALUES: ReadonlySet<string> = new Set(["0", "false", "off"]);
/** Explicit values that turn an off-by-default switch on (case and surrounding spaces ignored). */
const ON_VALUES: ReadonlySet<string> = new Set(["1", "true"]);

/**
 * A kill switch: on when unset, empty or any value other than 0, false or off. The operator turns
 * the feature off for everyone with one of those three; anything else keeps it on.
 */
export function killSwitchOn(value: string | undefined): boolean {
  return !OFF_VALUES.has(value?.trim().toLowerCase() ?? "");
}

/** An opt-in switch: on only for 1 or true; unset, empty or anything else is off. */
export function optInSwitchOn(value: string | undefined): boolean {
  return ON_VALUES.has(value?.trim().toLowerCase() ?? "");
}
