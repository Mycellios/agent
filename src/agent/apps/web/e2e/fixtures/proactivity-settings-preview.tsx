import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useSearchParams } from "react-router-dom";
import { MarketplaceWorkspace } from "../../src/pages/marketplace/MarketplaceWorkspace";
import { proactivityPath } from "../../src/pages/settings/navigation";
import { createRoot } from "react-dom/client";
import { QueryUserProvider } from "../../src/lib/query";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import { messages } from "../../src/locales/es/messages.po";
import { SettingsOverlay } from "../../src/pages/SettingsOverlay";
import { proactivityFixture } from "./proactivity-fixture";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.has("dark") ? "dark" : "light";
document.documentElement.style.colorScheme = document.documentElement.dataset.theme;
i18n.load("es", messages as Parameters<typeof i18n.load>[1]);
i18n.activate("es");
const { bots, client, calls } = proactivityFixture(params.has("long"), params.has("fresh"));
const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const target = params.get("market");
function Market() {
  const [search] = useSearchParams();
  const noop = () => {};
  return (
    <div style={{ height: "100dvh", display: "flex" }}>
      <MarketplaceWorkspace
        tab={search.get("market") === "skills" ? "skills" : "apps"}
        initialIntegration={search.get("integration") ?? undefined}
        bots={bots}
        activeBotId="b1"
        spaceId="fixture"
        scope="fixture"
        onStartChat={() => calls.push("draft")}
        onExit={noop}
        onTab={noop}
        onMcp={noop}
        onBotsChanged={async () => {}}
        onShowBot={noop}
        onCreated={noop}
        onCreateBot={noop}
      />
    </div>
  );
}
Object.assign(client, {
  connections: { catalog: async () => [], list: async () => [] },
  capabilities: {
    list: async () => [],
    catalogSearch: async () => ({ enabled: false, results: [] }),
  },
  tailscale: { list: async () => ({ available: false, networks: [] }) },
});
Object.assign(window, { __proactivityCalls: calls });
createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <QueryClientProvider client={query}>
      <QueryUserProvider value="fixture-user">
        <SpaceRpcProvider spaceId="fixture" client={client}>
          {target === "mail" || target === "calendar" || target === "skills" ? (
            <MemoryRouter initialEntries={[proactivityPath("b1", target)]}>
              <Market />
            </MemoryRouter>
          ) : (
            <SettingsOverlay
              section="proactivity"
              currentSpaceId="fixture"
              bots={bots}
              name="Ejemplo"
              timezone="Europe/Madrid"
              onTimezoneChange={async () => {}}
              onUsageOpen={() => {}}
              onOpenWorkspace={(id, target) => {
                document.body.dataset.destination = id + "/" + target;
              }}
              memoryConfig={null}
              onMemoryConfigChange={() => {}}
              onClose={() => {}}
            />
          )}
        </SpaceRpcProvider>
      </QueryUserProvider>
    </QueryClientProvider>
  </I18nProvider>,
);
