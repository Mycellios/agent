import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Bot, NotificationSettings } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { QueryUserProvider } from "../../src/lib/query";
import { SettingsOverlay } from "../../src/pages/SettingsOverlay";
import "../../src/styles.css";

// A loopback component fixture: synthetic notification RPCs, no account, backend or push service.
const params = new URLSearchParams(location.search);
const locale = params.get("lang") === "en" ? "en" : "es";
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
document.documentElement.style.colorScheme = document.documentElement.dataset.theme;
const { messages } = locale === "es"
  ? await import("../../src/locales/es/messages.po")
  : await import("../../src/locales/en/messages.po");
i18n.load(locale, messages); i18n.activate(locale);

const bots = [
  { id: "mico-1", name: "Mico", color: "#8b5cf6", notifyOnFinish: true, spaceId: "space-1" },
  { id: "mico-2", name: "Investigación de mercado", color: "#399e7b", notifyOnFinish: false, spaceId: "space-1" },
  { id: "mico-3", name: "Redes sociales", color: "#e1306c", notifyOnFinish: true, spaceId: "space-1" },
] as Bot[];
let settings: NotificationSettings = {
  level: "all", previews: false, mutedUntil: params.has("paused") ? new Date(Date.now() + 3_600_000).toISOString() : null,
  bots: { "mico-2": "needs_me" }, taskReplies: true,
};
const calls: unknown[] = [];
(window as unknown as { __notificationFixture: unknown }).__notificationFixture = { calls };
const answer = (json: unknown) => new Response(JSON.stringify({ json, meta: [] }), { headers: { "content-type": "application/json" } });
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const request = new Request(input, init);
  const procedure = new URL(request.url).pathname.split("/rpc/")[1];
  if (!procedure) return realFetch(input, init);
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  calls.push({ procedure, input: body?.json });
  if (procedure === "notifications/webStatus") return answer({ configured: true, publicKey: null, registered: false, settings,
    bots: bots.map(({ id, name, notifyOnFinish }) => ({ id, name, notifyOnFinish })) });
  if (procedure === "notifications/saveSettings") { settings = body.json; return answer(settings); }
  if (procedure === "notifications/androidStatus") return answer({ configured: true });
  return answer(null);
};
class FixtureNotification extends EventTarget {
  static permission: NotificationPermission = params.has("granted") ? "granted" : "default";
  static async requestPermission() { return "granted" as const; }
  close() {}
}
Object.defineProperty(window, "Notification", { value: FixtureNotification, configurable: true });

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(<I18nProvider i18n={i18n}>
  <QueryClientProvider client={client}>
    <QueryUserProvider value="fixture-user">
      <SettingsOverlay section={params.get("section") === "general" ? "general" : "notifications"} bots={bots} name="Fixture" email="fixture@example.test" timezone="Europe/Madrid"
        onTimezoneChange={async () => {}} onUsageOpen={() => {}} memoryConfig={null} onMemoryConfigChange={() => {}}
        onBotNotificationsChange={async () => {}} onClose={() => {}} />
    </QueryUserProvider>
  </QueryClientProvider>
</I18nProvider>);
