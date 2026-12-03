import { resolveAppearance, resolveAppearancePreference, type ResolvedAppearance } from "@mycellios/ui-tokens";
import { resolveUiLocale } from "../lib/ui-locale";

function readSystemAppearance(): ResolvedAppearance {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function applyHostedChrome(
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null,
  storage: Pick<Storage, "getItem"> | null = typeof localStorage !== "undefined" ? localStorage : null,
  system = readSystemAppearance(),
): ResolvedAppearance {
  const locale = resolveUiLocale({ storage });
  const theme = resolveAppearance(resolveAppearancePreference({ storage }), system);
  if (!root) return theme;
  root.lang = locale;
  root.dir = locale === "he" ? "rtl" : "ltr";
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  return theme;
}
