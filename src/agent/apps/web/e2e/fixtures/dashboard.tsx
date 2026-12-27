import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import type { RpcClient } from "../../src/lib/rpc";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { DashboardWorkspace } from "../../src/pages/DashboardWorkspace";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
const lang = params.get("lang") === "en" ? "en" : "es";
const fixtures = window as unknown as {
  panelFiles: string[];
  newsletter: string[];
};
const data = params.has("newsletter") ? fixtures.newsletter : fixtures.panelFiles;
let items = data.map((_, i) => ({
  id: i === 5 && params.has("next") ? "v2" : String(i),
  familyId: String(i),
  version: i === 5 && params.has("next") ? 2 : 1,
  createdAt: "2026-12-24T13:34:00Z",
  botId: "mico",
  threadId: "original",
  task: true,
  liveValue: 18,
}));
const client = {
  artifacts: {
    dashboard: async () => {
      if (params.has("loading")) await new Promise<void>(() => {});
      if (params.has("error") || document.body.dataset.listFail) throw new Error("Fixture");
      return params.has("empty") ? [] : items;
    },
    dashboardCard: async ({ familyId }: { familyId: string }) => {
      if (document.body.dataset.fail) throw Error("Offline");
      return {
        ...items.find((item) => item.familyId === familyId),
        liveValue: 19,
      };
    },
    getById: async ({ artifactId }: { artifactId: string }) => ({
      id: artifactId,
      botId: "mico",
      contentBase64: data[artifactId === "v2" ? 5 : Number(artifactId)],
    }),
    remove: async ({ artifactId }: { artifactId: string }) => {
      items = items.filter((i) => i.id !== artifactId);
    },
  },
  threads: {
    send: async (input: unknown) => {
      Object.assign(window, { panelReply: input });
    },
  },
} as unknown as RpcClient;
applyResolvedAppearance(params.has("dark") ? "dark" : "light");
const cache = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
void bootstrapI18n(lang).then(() =>
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={cache}>
        <BrowserRouter>
          <main style={{ height: "100dvh" }}>
            <DashboardWorkspace
              client={client}
              scope="fixture"
              bots={[{ id: "mico", name: "Ada" }]}
              onCreateBot={() => {}}
              onOpenNavigation={() => {}}
            />
          </main>
        </BrowserRouter>
      </QueryClientProvider>
    </I18nProvider>,
  ),
);
