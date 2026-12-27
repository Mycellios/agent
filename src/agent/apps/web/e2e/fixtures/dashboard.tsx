import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import type { RpcClient } from "../../src/lib/rpc";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { DashboardWorkspace } from "../../src/pages/DashboardWorkspace";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
const lang = params.get("lang") === "en" ? "en" : "es";
const fixtures = window as unknown as {
  panelFiles: string[];
  syncFixture?: (key:string,write:unknown)=>Promise<unknown>;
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
let link: unknown = null;
const routine = { id: "weekly", name: "Resumen de lecturas", active: true, crons: ["0 9 * * 1"], timezone: "Europe/Madrid" };
let family: string | undefined;
const client = {
  artifacts: {
    getShare: async () => link,
    share: async ({ artifactId, password }: { artifactId: string; password?: string | null }) =>
      (link = {
        artifactId,
        version: 1,
        token: "a".repeat(43),
        updatedAt: new Date().toISOString(),
        protected: !!password,
      }),
    unshare: async () => {
      link = null;
      return { ok: true };
    },
    dashboardReadings: async () => [],
    dashboardRoutines: async ({ familyId }: { familyId: string }) => ({
      options: [routine, { ...routine, id: "paused", name: "Revisión de artículos", active: false }],
      linked: family === familyId ? { ...routine, linkId: "link" } : null,
      scheduled: false,
    }),
    linkDashboardRoutine: async (input: { familyId: string; routineId?: string; unlink?: string }) => {
      family = input.routineId ? input.familyId : undefined;
      Object.assign(window, { routineChange: input });
      return { ok: true };
    },
    dashboardSources: async () => [
      {
        install: "fixture",
        tool: "get_count",
        label: "Lecturas · get_count",
        signature: "a".repeat(64),
      },
    ],
    scheduleDashboard: async (input: unknown) => {
      Object.assign(window, { scheduled: input });
      return { ok: true };
    },
    syncDashboard: async ({
      kind,
      familyId,
      write,
    }: {
      kind: string;
      familyId?: string;
      write?: { revision: number; value: unknown };
    }) => {
      const key = "fixture-server:" + kind + familyId;
      if (document.body.dataset.offline) throw Error("Offline");
      if (fixtures.syncFixture) return fixtures.syncFixture(key,write);
      const row = JSON.parse(sessionStorage.getItem(key) ?? '{"revision":0,"value":null}');
      if (!write || write.revision !== row.revision) return { ...row, conflict: !!write };
      const next = { value: write.value, revision: row.revision + 1, conflict: false };
      sessionStorage.setItem(key, JSON.stringify(next));
      return next;
    },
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
        <SpaceRpcProvider client={client} spaceId="fixture">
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
        </SpaceRpcProvider>
      </QueryClientProvider>
    </I18nProvider>,
  ),
);
