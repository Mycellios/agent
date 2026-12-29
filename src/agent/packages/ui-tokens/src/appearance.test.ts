import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ColorTokens } from "./index.js";
import {
  botColors,
  cssVariableName,
  darkTokens,
  lightTokens,
  normalizeAppearancePreference,
  persistAppearancePreference,
  renderTokensCss,
  resolveAppearance,
  resolveAppearancePreference,
  tokensForAppearance,
  UI_APPEARANCE_STORAGE_KEY,
  webDarkOverrides,
  webDarkTokens,
  webLightOverrides,
  webLightTokens,
  webTokensForAppearance,
} from "./index.js";

describe("appearance preference", () => {
  it("defaults missing or invalid values to system", () => {
    expect(normalizeAppearancePreference(null)).toBe("system");
    expect(normalizeAppearancePreference("nope")).toBe("system");
    expect(normalizeAppearancePreference("light")).toBe("light");
  });

  it("resolves system from the platform scheme", () => {
    expect(resolveAppearance("system", "light")).toBe("light");
    expect(resolveAppearance("system", "dark")).toBe("dark");
    expect(resolveAppearance("system")).toBe("light");
    expect(resolveAppearance("dark", "light")).toBe("dark");
  });

  it("reads and writes storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    expect(resolveAppearancePreference({ storage })).toBe("system");
    persistAppearancePreference("light", storage);
    expect(store.get(UI_APPEARANCE_STORAGE_KEY)).toBe("light");
    expect(resolveAppearancePreference({ storage })).toBe("light");
  });

  it("matches dark window backgrounds to the WebView and Desktop canvas", () => {
    const appSource = (path: string) => readFileSync(new URL('../../../apps/' + path, import.meta.url), 'utf8');
    expect(appSource("android/app/src/main/res/values-night/themes.xml"))
      .toContain(`name="mycellios_window_background">${webDarkTokens.background}</color>`);
    expect(appSource("desktop/src/window-options.ts")).toContain(`backgroundColor: "${webDarkTokens.background}"`);
  });

  it("returns distinct light and dark token sets", () => {
    expect(tokensForAppearance("dark")).toBe(darkTokens);
    expect(tokensForAppearance("light")).toBe(lightTokens);
    for (const key of Object.keys(darkTokens) as (keyof ColorTokens)[]) {
      if (
        key === "chatUserForeground" ||
        key === "destructiveForeground" ||
        key === "destructiveFill" ||
        key === "faviconPlate" ||
        key === "unread" ||
        key === "workingDot" ||
        key === "ring"
      )
        continue;
      expect(darkTokens[key], key).not.toBe(lightTokens[key]);
    }
    // Link icons keep a white plate in both themes; the light user bubble is near-black.
    expect(lightTokens.faviconPlate).toBe("#FFFFFF");
    expect(darkTokens.faviconPlate).toBe("#FFFFFF");
  });

  it("keeps the working dot the same green in both themes", () => {
    expect(lightTokens.workingDot).toBe("#3FA266");
    expect(darkTokens.workingDot).toBe(lightTokens.workingDot);
  });

  it("keeps working-state blue in its own semantic token across themes", () => {
    expect(darkTokens.statusWorking).toBeTruthy();
    expect(lightTokens.statusWorking).toBeTruthy();
    expect(darkTokens.statusWorking).not.toBe(darkTokens.link);
    expect(lightTokens.statusWorking).not.toBe(lightTokens.link);
    expect(darkTokens.statusWorking).not.toBe(darkTokens.primary);
    expect(lightTokens.statusWorking).not.toBe(lightTokens.primary);
  });

  it("keeps user message surfaces muted, not cream invert", () => {
    const dark = tokensForAppearance("dark");
    const light = tokensForAppearance("light");
    expect(dark.secondary).not.toBe(dark.primary);
    expect(light.secondary).not.toBe(light.primary);
    expect(dark.secondaryForeground).not.toBe(dark.primaryForeground);
  });

  it("separates user bubbles from bot bubbles and the sidebar from the app", () => {
    const dark = tokensForAppearance("dark");
    const light = tokensForAppearance("light");
    expect(dark.chatUser).not.toBe(dark.muted);
    expect(light.chatUser).not.toBe(light.muted);
    expect(dark.sidebar).not.toBe(dark.background);
    expect(light.sidebar).not.toBe(light.background);
  });

  it("tolerates a throwing localStorage getter", () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    try {
      expect(resolveAppearancePreference()).toBe("system");
      persistAppearancePreference("light");
      expect(resolveAppearancePreference()).toBe("system");
    } finally {
      if (desc) Object.defineProperty(globalThis, "localStorage", desc);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});

// Composite translucent foregrounds before measuring WCAG 2.x contrast.
function contrastRatio(a: string, b: string): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const alpha = a.length === 9 ? Number.parseInt(a.slice(7, 9), 16) / 255 : 1;
  const backdrop = rgb(b);
  const foreground = rgb(a).map((c, i) => c * alpha + backdrop[i]! * (1 - alpha));
  const luminance = (channels: number[]) =>
    channels.reduce((sum, value, i) => {
      const c = value / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][i]! * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  const la = luminance(foreground);
  const lb = luminance(backdrop);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("light palette readability", () => {
  it.each(["background", "card", "muted"] as const)(
    "keeps faint text readable and lighter than secondary text on %s",
    (surface) => {
      const faint = contrastRatio(lightTokens.faintForeground, lightTokens[surface]);
      const secondary = contrastRatio(lightTokens.mutedForeground, lightTokens[surface]);
      expect(faint).toBeGreaterThanOrEqual(3);
      expect(secondary - faint).toBeGreaterThanOrEqual(1);
    },
  );

  it("separates grouped cells at least as much as the iOS grouped palette", () => {
    expect(contrastRatio(lightTokens.card, lightTokens.background)).toBeGreaterThanOrEqual(
      contrastRatio("#FFFFFF", "#F2F2F7"),
    );
  });

  it("keeps enabled password actions readable", () => {
    expect(
      contrastRatio(lightTokens.primaryForeground, lightTokens.primary),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("dark palette readability", () => {
  // The destructive fill follows the system palette; ordinary body text meets AA.
  it.each(["background", "card", "muted"] as const)(
    "keeps faint text readable on %s",
    (surface) => {
      expect(contrastRatio(darkTokens.faintForeground, darkTokens[surface])).toBeGreaterThanOrEqual(
        3,
      );
    },
  );

  it.each(botColors)("keeps bot identity %s readable on dark messages", (color) => {
    for (const surface of [darkTokens.background, darkTokens.muted]) {
      expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe.each([
  ["dark", darkTokens],
  ["light", lightTokens],
] as const)("%s palette contrast", (_name, palette: ColorTokens) => {
  // Opaque text tokens on the surfaces they are drawn on. Secondary and faint text are
  // translucent system label colours and white on the solid red fill is 3.9:1, so the
  // palette matches the iOS design there instead of 4.5:1; they are not listed.
  const pairs: [keyof ColorTokens, keyof ColorTokens][] = [
    ["foreground", "background"],
    ["foreground", "dialog"],
    ["cardForeground", "card"],
    ["popoverForeground", "popover"],
    ["foreground", "muted"],
    ["chatUserForeground", "chatUser"],
    ["chatUserForeground", "unread"],
    ["primaryForeground", "primary"],
    ["sidebarForeground", "sidebar"],
    ["sidebarAccentForeground", "sidebarAccent"],
    ["link", "background"],
    ["link", "card"],
    ["destructive", "background"],
    ["destructive", "card"],
    ["success", "background"],
    ["success", "card"],
  ];

  it.each(pairs)("%s on %s meets WCAG AA (4.5:1)", (text, surface) => {
    expect(contrastRatio(palette[text], palette[surface])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("tokens.css", () => {
  it("derives kebab-case variable names", () => {
    expect(cssVariableName("background")).toBe("--background");
    expect(cssVariableName("mutedForeground")).toBe("--muted-foreground");
    expect(cssVariableName("sidebarAccentForeground")).toBe("--sidebar-accent-foreground");
  });

  it("is generated from the TS palette", () => {
    const onDisk = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");
    expect(onDisk).toBe(renderTokensCss());
  });

  it("scopes light and dark under data-theme", () => {
    const css = renderTokensCss();
    expect(css).toContain('[data-theme="dark"] {\n  color-scheme: dark;');
    expect(css).toContain('[data-theme="light"] {\n  color-scheme: light;');
    expect(css).toContain(`--background: ${webLightTokens.background.toLowerCase()};`);
    expect(css).toContain(`--background: ${webDarkTokens.background.toLowerCase()};`);
  });
});

describe("web palette", () => {
  // Pin the native palette independently of the Web and Electron overrides.
  const mobileDark = {
  background: "#202023",
  dialog: "#2A2A2E",
  foreground: "#EEEEEF",
  card: "#2A2A2E",
  cardForeground: "#EEEEEF",
  popover: "#2A2A2E",
  popoverForeground: "#EEEEEF",
  glassFill: "#2C2C2E",
  glassStroke: "#FCFCFC26",
  primary: "#F0F0F2",
  primaryForeground: "#18181B",
  secondary: "#7676803D",
  secondaryForeground: "#FFFFFF",
  chatUser: "#343439",
  chatUserForeground: "#EEEEEF",
  muted: "#2A2A2E",
  mutedForeground: "#A7A7AF",
  faintForeground: "#96969E",
  accent: "#343439",
  accentForeground: "#EEEEF0",
  destructive: "#FF9592",
  destructiveFill: "#E5484D",
  destructiveForeground: "#FFFFFF",
  border: "#38383D",
  input: "#A7A7AF66",
  ring: "#A7A7AF",
  sidebar: "#18181B",
  sidebarForeground: "#EEEEEF",
  sidebarBorder: "#38383D",
  sidebarAccent: "#303035",
  sidebarAccentForeground: "#EEEEEF",
  link: "#D4AD80",
  faviconPlate: "#FFFFFF",
  success: "#44A66A",
  warning: "#DB941E",
  statusWorking: "#459FFE",
  unread: "#005BC7",
  workingDot: "#3FA266",
  overlay: "rgba(0, 0, 0, 0.28)",
  scrollbar: "#232327",
  scrollbarHover: "#38383D",
};
  const mobileLight = {
  background: "#F8F5F0",
  dialog: "#F8F5F0",
  foreground: "#1E2A22",
  card: "#EDE8E1",
  cardForeground: "#1E2A22",
  popover: "#F8F5F0",
  popoverForeground: "#1E2A22",
  glassFill: "#FFFFFF",
  glassStroke: "#14141416",
  primary: "#1E2A22",
  primaryForeground: "#F8F5F0",
  secondary: "#7676801F",
  secondaryForeground: "#000000",
  chatUser: "#1E2A22",
  chatUserForeground: "#F8F5F0",
  muted: "#EEE9E2",
  mutedForeground: "#596653",
  faintForeground: "#70806D",
  accent: "#E4E9DF",
  accentForeground: "#1E2A22",
  destructive: "#C12429",
  destructiveFill: "#E5484D",
  destructiveForeground: "#FFFFFF",
  border: "#1E2A2229",
  input: "#70806D80",
  ring: "#596653",
  sidebar: "#EEE9E2",
  sidebarForeground: "#1E2A22",
  sidebarBorder: "#1E2A2229",
  sidebarAccent: "#F8F5F0",
  sidebarAccentForeground: "#1E2A22",
  link: "#80552E",
  faviconPlate: "#FFFFFF",
  success: "#007041",
  warning: "#885A07",
  statusWorking: "#0C64C1",
  unread: "#005BC7",
  workingDot: "#3FA266",
  overlay: "rgba(0, 0, 0, 0.19)",
  scrollbar: "#C8C8C4",
  scrollbarHover: "#A8A8A4",
};

  it("leaves the mobile palettes unchanged", () => {
    expect(darkTokens).toEqual(mobileDark);
    expect(lightTokens).toEqual(mobileLight);
    expect(tokensForAppearance("dark")).toBe(darkTokens);
    expect(tokensForAppearance("light")).toBe(lightTokens);
  });

  it.each([
    ["dark", darkTokens, webDarkOverrides, webDarkTokens],
    ["light", lightTokens, webLightOverrides, webLightTokens],
  ] as const)(
    "differs from the %s mobile palette only in its overrides",
    (theme, mobile, overrides, web) => {
      expect(webTokensForAppearance(theme)).toBe(web);
      for (const key of Object.keys(mobile) as (keyof ColorTokens)[]) {
        expect(web[key], key).toBe(
          key in overrides ? overrides[key as keyof typeof overrides] : mobile[key],
        );
      }
    },
  );

  it("renders tokens.css from the web palettes", () => {
    const css = renderTokensCss();
    expect(css).toContain(`--muted-foreground: ${webDarkTokens.mutedForeground.toLowerCase()};`);
    expect(css).toContain(`--muted-foreground: ${webLightTokens.mutedForeground.toLowerCase()};`);
    expect(webLightTokens.background).toBe("#ffffff");
    expect(webLightTokens.chatCanvas).toBe(webLightTokens.background);
    expect(webDarkTokens.background).toBe("#0a0a0a");
    expect(webDarkTokens.chatCanvas).toBe("#0a0a0a");
    expect(css).toContain(`--chat-canvas: ${webDarkTokens.chatCanvas};`);
  });

  it.each([
    ["dark", webDarkTokens, { primaryHover: "#d4d4d4", primaryDisabled: "#fafafa21" }],
    ["light", webLightTokens, { primaryHover: "#3f3f46", primaryDisabled: "#0a0a0c26" }],
  ] as const)("gives the %s primary fill web-only hover and disabled states", (_, web, states) => {
    expect(web).toMatchObject(states);
    const css = renderTokensCss();
    expect(css).toContain(`--primary-hover: ${states.primaryHover.toLowerCase()};`);
    expect(css).toContain(`--primary-disabled: ${states.primaryDisabled.toLowerCase()};`);
    expect("primaryHover" in darkTokens || "primaryHover" in lightTokens).toBe(false);
  });
});

describe("web light chat and settings", () => {
  it("uses white surfaces, distinct navigation states and neutral controls", () => {
    expect(webLightTokens).toMatchObject({
      background: "#ffffff",
      dialog: "#ffffff",
      card: "#ffffff",
      popover: "#ffffff",
      chatCanvas: "#ffffff",
      chatComposer: "#ffffff",
      chatComposerBorder: "#eaeaea",
      chatTray: "#f9f9f9",
      chatUser: "#f1f1f1",
      chatUserForeground: "#0a0a0c",
      foreground: "#0a0a0c",
      primary: "#0a0a0c",
      sidebar: "#fafafa",
      sidebarForeground: "#424249",
      sidebarAccent: "#ffffff",
      sidebarSearch: "#efeff0",
      settingsSelection: "#e8e8e8",
      sidebarBorder: "#f1f1f1",
      border: "#f1f1f1",
      input: "#eaeaea",
      muted: "#f1f1f1",
      secondary: "#f1f1f1",
      accent: "#f1f1f1",
    });
  });

  it.each([
    "sidebar",
    "sidebarSearch",
    "settingsSelection",
    "secondary",
    "muted",
    "chatUser",
  ] as const)("keeps secondary text readable on %s", (surface) => {
    expect(
      contrastRatio(webLightTokens.mutedForeground, webLightTokens[surface]),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("web dark chat contrast", () => {
  it.each(["chatCanvas", "chatComposer", "accent"] as const)(
    "keeps secondary and tertiary text readable on %s",
    (surface) => {
      expect(contrastRatio(webDarkTokens.mutedForeground, webDarkTokens[surface])).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(webDarkTokens.faintForeground, webDarkTokens[surface])).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("keeps the input border and primary hover readable", () => {
    expect(contrastRatio(webDarkTokens.input, webDarkTokens.chatComposer)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(webDarkTokens.primaryForeground, webDarkTokens.primaryHover)).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ["dark", webDarkTokens],
  ["light", webLightTokens],
] as const)("web %s palette contrast", (theme, palette: ColorTokens) => {
  // White on the light theme’s destructive fill is below 4.5:1.
  const pairs: [keyof ColorTokens, keyof ColorTokens][] = [
    ["foreground", "background"],
    ["foreground", "dialog"],
    ["cardForeground", "card"],
    ["popoverForeground", "popover"],
    ["foreground", "muted"],
    ["mutedForeground", "background"],
    ["mutedForeground", "card"],
    ["chatUserForeground", "chatUser"],
    ["primaryForeground", "primary"],
    ["sidebarForeground", "sidebar"],
    ["link", "background"],
    ["link", "card"],
    ["destructive", "background"],
    ["destructive", "card"],
    ["success", "background"],
    ["warning", "background"],
    ["success", "card"],
    ["warning", "card"],
  ];
  if (theme === "dark") pairs.push(["destructiveForeground", "destructiveFill"]);

  it.each(pairs)("%s on %s meets WCAG AA (4.5:1)", (text, surface) => {
    expect(contrastRatio(palette[text], palette[surface])).toBeGreaterThanOrEqual(4.5);
  });
});
