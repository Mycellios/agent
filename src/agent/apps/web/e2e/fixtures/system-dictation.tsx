import { I18nProvider } from "@lingui/react";
import type { SystemDictationState } from "@mycellios/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { queryClient } from "../../src/lib/query";
import { DeviceVoiceSettings } from "../../src/pages/settings/DeviceVoiceSettings";
import "../../src/styles.css";

// Settings → Voice with a Desktop bridge in the state named by the query string.
const query = new URLSearchParams(location.search);
let state: SystemDictationState = {
  enabled: !query.has("off"),
  shortcut: query.get("shortcut") ?? "Control+Alt+D",
  hold: true,
  inserts: !query.has("permission"),
  status: query.has("off")
    ? "off"
    : query.has("taken")
      ? "taken"
      : query.has("permission")
        ? "permission"
        : "ready",
};
const model = { ready: !query.has("model"), preparing: false, downloaded: 0, total: 670_478_772 };
window.mycelliosDesktop = {
  platform: query.has("permission") ? "darwin" : "win32",
  localVoice: {
    status: async () => ({ ...model, models: { asr: model, tts: model } }),
    prepare: async () => {},
    prepareModel: async () => {},
    removeModel: async () => {},
  },
  systemDictation: {
    state: async () => state,
    capture: async () => {},
    update: async (patch: object) =>
      (state = {
        ...state,
        ...patch,
        status: "enabled" in patch && !patch.enabled ? "off" : "ready",
      } as SystemDictationState),
  },
} as never;
if (query.has("dark")) document.documentElement.classList.add("dark");
await bootstrapI18n();
createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <QueryClientProvider client={queryClient}>
      <main className="mx-auto max-w-2xl bg-background p-4 text-foreground">
        <DeviceVoiceSettings />
      </main>
    </QueryClientProvider>
  </I18nProvider>,
);
