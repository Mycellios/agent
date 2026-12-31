// A production chunk can construct schemas before main.tsx runs z.config().
// Seed the same config object first so Zod never probes eval under our CSP.
if (typeof window !== "undefined") {
  window.__zod_globalConfig ??= {};
  window.__zod_globalConfig.jitless = true;
}

// Runs before first paint, as a file because the app's CSP blocks inline scripts.
(() => {
  const key = "mycellios.uiAppearance";
  const legacyKey = String.fromCharCode(114, 97, 107, 97, 122, 111) + ".uiAppearance";
  let preference = "system";
  try {
    const stored = localStorage.getItem(key) ?? localStorage.getItem(legacyKey);
    if (stored === "system" || stored === "light" || stored === "dark") preference = stored;
  } catch {}
  const systemDark =
    typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = preference === "system" ? (systemDark ? "dark" : "light") : preference;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "light" ? "#ffffff" : "#0a0a0a");
  // macOS draws regular text at 420 (see --font-weight-normal); iPads report a Mac platform too.
  const nav = typeof navigator === "object" ? navigator : undefined;
  if (nav && /^Mac/.test(nav.platform || "") && !(nav.maxTouchPoints > 1)) {
    document.documentElement.dataset.os = "mac";
  }
})();

// A failed entry module cannot load React's own recovery screen. Only the untouched
// document may offer a reload. Never refresh a mounted form, a callback or a native host.
(() => {
  if (typeof window === "undefined" || !window.location) return;
  const initial = window.location.href;
  const eligible = () =>
    window.location.href === initial &&
    !window.mycelliosDesktop &&
    !/\bElectron\//.test(navigator.userAgent) &&
    !window.MycelliosNative;
  if (!eligible()) return;
  window.setTimeout(() => {
    const screen = document.querySelector("#root > [data-startup-base]");
    if (!screen || !eligible()) return;
    const url = new URL(initial);
    const base = screen.dataset.startupBase.replace(/\/$/, "");
    if (!/^https?:$/.test(url.protocol) || !url.pathname.startsWith(base) || url.hash) return;
    const route = url.pathname.slice(base.length) || "/";
    if (!/^\/(?:sign-in|sign-up|onboarding|app)?\/?$/.test(route)) return;
    if (url.search && !(url.searchParams.size === 1 && url.searchParams.get("next") === "/app"))
      return;

    // The message catalogs also depend on the entry module. Keep this one prompt
    // aligned with ui-locale.ts, including device language order and saved choices.
    const labels = {
      en: ["Loading is taking longer than usual.", "Reload"],
      es: ["La carga está tardando más de lo habitual.", "Volver a cargar"],
      de: ["Das Laden dauert länger als üblich.", "Neu laden"],
      fr: ["Le chargement prend plus de temps que prévu.", "Recharger"],
      he: ["הטעינה נמשכת יותר מהרגיל.", "טעינה מחדש"],
      hi: ["लोड होने में सामान्य से ज़्यादा समय लग रहा है।", "फिर से लोड करें"],
      ja: ["読み込みに通常より時間がかかっています。", "再読み込み"],
      ko: ["불러오는 데 평소보다 오래 걸립니다.", "새로고침"],
      nl: ["Het laden duurt langer dan normaal.", "Opnieuw laden"],
      pt: ["O carregamento está demorando mais que o normal.", "Recarregar"],
      ru: ["Загрузка занимает больше времени, чем обычно.", "Перезагрузить"],
      tr: ["Yükleme normalden uzun sürüyor.", "Yeniden yükle"],
      zh: ["加载时间比平时长。", "重新加载"],
    };
    let stored;
    try {
      stored = localStorage.getItem("mycellios.uiLocale");
    } catch {}
    const languages =
      stored && stored !== "system"
        ? [stored]
        : [...(navigator.languages || []), navigator.language];
    let language = "en";
    for (const raw of languages) {
      const tag = (raw || "").trim().toLowerCase().replaceAll("_", "-");
      if (tag.startsWith("zh") && !/^zh(?:-(?:cn|hans)(?:-|$)|-sg$|$)/.test(tag)) continue;
      const primary = tag.split("-")[0];
      const key = primary === "iw" ? "he" : primary;
      if (Object.hasOwn(labels, key)) {
        language = key;
        break;
      }
    }
    const panel = screen.querySelector(".app-startup-retry");
    const button = panel.querySelector("button");
    panel.lang = language;
    panel.dir = language === "he" ? "rtl" : "ltr";
    panel.hidden = false;
    panel.querySelector("p").textContent = labels[language][0];
    button.textContent = labels[language][1];
    button.addEventListener("click", () => {
      if (!screen.isConnected || !eligible() || button.disabled) return;
      button.disabled = true;
      window.location.reload();
    });
  }, 15_000);
})();
