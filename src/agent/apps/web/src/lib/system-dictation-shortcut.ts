import { validSystemDictationShortcut } from "@mycellios/contracts";

type Press = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** The accelerator of a key press, or null while it is only modifiers or a key people type with. */
export function pressedShortcut(event: Press, platform: string): string | null {
  const key =
    /^Key([A-Z])$/.exec(event.code)?.[1] ??
    /^Digit([0-9])$/.exec(event.code)?.[1] ??
    (/^(F\d{1,2}|Space)$/.test(event.code) ? event.code : null);
  if (!key) return null;
  const shortcut = [
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && (platform === "darwin" ? "Command" : "Super"),
    key,
  ]
    .filter(Boolean)
    .join("+");
  return validSystemDictationShortcut(shortcut) ? shortcut : null;
}

/** The names printed on this computer's keys. */
export function shortcutKeys(shortcut: string, platform: string): string[] {
  const names: Record<string, string> =
    platform === "darwin"
      ? { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘", Super: "⌘" }
      : { Control: "Ctrl", Command: "Win", Super: platform === "win32" ? "Win" : "Super" };
  return shortcut.split("+").map((name) => names[name] ?? name);
}
