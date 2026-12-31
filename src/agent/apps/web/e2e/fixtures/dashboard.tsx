import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import type { RpcClient } from "../../src/lib/rpc";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { ChatAttachmentProvider } from "../../src/lib/chat-attachments";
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
  botId: params.has("missing") && i === 0 ? "removed" : "mico",
  threadId: i === 1 ? "primary" : "original",
  task: i !== 1,
  liveValue: 18,
}));
let boardCreated = false;
let link: unknown = null;
const routine = { id: "weekly", name: "Resumen de lecturas", active: true, crons: ["0 9 * * 1"], timezone: "Europe/Madrid" };
let family: string | undefined;
function bindChat(botId: string, taskThreadId?: string) {
  const threadId = taskThreadId ?? "primary";
  let cursor = 1;
  let terminalRefreshFailed = false;
  const stops: { botId: string; taskThreadId?: string }[] = [];
  let finished = false;
  const newMessages: { id: string; role: string; blocks: { kind: string; text: string }[] }[] = [];
  return {
    ...client,
    artifacts: {
      ...client.artifacts,
      create: async () => ({ id: "fixture-attachment" }),
    },
    connections: {
      begin: async () => ({ connectionId: "fixture" }),
      complete: async () => ({ status: "connected" }),
    },
    onboarding: {
      appConnected: async (input: unknown) => {
        Object.assign(window, { panelAppConnection: { input, taskThreadId } });
      },
    },
    mcp: {
      assignments: {
        approve: async (input: unknown) => {
          Object.assign(window, { panelApproval: { input, taskThreadId } });
        },
      },
    },
    threads: {
      queueState: async () => ({ messages: [] }),
      stop: async ({ botId }: { botId: string }) => {
        stops.push({ botId, taskThreadId });
        await new Promise<void>((resolve) => {
          Object.assign(window, { panelStops: stops, releasePanelStop: resolve });
        });
        if (stops.length === 1) throw new TypeError("Fixture connection lost");
      },
      head: async () => ({ threadId, cursor: 1 }),
      get: async () => {
        if (document.body.dataset.failChatRefresh && finished && !terminalRefreshFailed) {
          terminalRefreshFailed = true;
          throw new TypeError("Fixture connection lost");
        }
        return {
          botId, threadId: document.body.dataset.mismatch ? "other" : threadId, cursor,
          messages: [
            ...(!taskThreadId ? Array.from({ length: 30 }, (_, index) => ({
              id: "earlier-" + index, role: "bot", blocks: [{ kind: "text", text: "Resumen de la edición " + (index + 1) }],
            })) : []),
            { id: "a", role: "user", blocks: [{ kind: "text", text: "¿Cómo va el boletín esta semana?" }] },
            { id: "b", role: "bot", blocks: [{ kind: "text", text: "El domingo fue el día con más lecturas. He dejado el desglose en el panel." }] },
            ...(taskThreadId === "original" ? [{
              id: "actions", threadId, role: "bot", blocks: [
                { kind: "app_connect", connectorId: "fixture", provider: "fixture", name: "Fixture app", description: "Connect the fixture app.", logo: null, status: "pending" },
                { kind: "mcp_approval", serverId: "fixture", name: "Fixture server", transport: "http", endpoint: null, needsOAuth: false, status: "pending" },
                { kind: "import_setup", items: [] },
              ],
            }] : []),
            ...(finished ? [{ id: "finished", role: "bot", blocks: [{ kind: "text", text: "Boletín actualizado." }] }] : []),
            ...newMessages,
          ],
          activeRuns: [], run: null,
        };
      },
      markRead: async () => {
        document.body.dataset.chatReads = String(Number(document.body.dataset.chatReads ?? 0) + 1);
        return {};
      },
      subscribe: async function* (_: unknown, { signal }: { signal: AbortSignal }) {
        await new Promise<void>(resolve => {
          signal.addEventListener("abort", () => resolve(), { once: true });
          Object.assign(window, { streamTurn: resolve });
        });
        if (signal.aborted) return;
        yield {
          type: "run.started",
          seq: 2,
          threadId,
          botId,
          payload: { trigger: "user" },
          runId: "turn",
        };
        yield {
          type: "thread.progress",
          seq: 3,
          threadId,
          payload: { text: "Revisando el boletín…" },
          runId: "turn",
        };
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
          Object.assign(window, { finishTurn: () => {
            if (params.has("createBoard")) {
              boardCreated = true;
              items = items.map(item => ({ ...item, threadId, task: false }));
            } else {
              items = items.map(item => item.familyId === "1" ? { ...item, id: "changed", version: 2 } : item);
            }
            resolve();
          } });
        });
        if (signal.aborted) return;
        yield {
          type: "agent.tool.completed",
          seq: 4,
          threadId,
          payload: { name: "dashboard", outcome: "succeeded" },
          runId: "turn",
        };
        cursor = 5;
        finished = true;
        yield { type: "run.completed", seq: cursor, threadId, payload: {}, runId: "turn" };
        for (const text of ["Nuevo mensaje visible.", "Nuevo mensaje al volver."]) {
          await new Promise<void>(resolve => {
            signal.addEventListener("abort", () => resolve(), { once: true });
            Object.assign(window, { pushChatMessage: resolve });
          });
          if (signal.aborted) return;
          cursor++;
          const message = { id: String(cursor), role: "bot", blocks: [{ kind: "text", text }] };
          newMessages.push(message);
          yield { type: "thread.message.created", seq: cursor, threadId, payload: {
            messageId: message.id, role: message.role, blocks: message.blocks,
          } };
        }
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
      send: async (input: object) => {
        Object.assign(window, { panelReply: { ...input, taskThreadId } });
        return { runId: "turn" };
      },
    },
  } as unknown as RpcClient;
}
// A lost open response must deduplicate by the actual request, like the API.
const opened = new Map<string, string>();
const client = {
  development: {
    list: async () => [{ threadId: "original", title: "Boletín semanal" }],
    open: async ({ taskKey }: { taskKey: string }) => {
      if (!taskKey) throw new Error("Missing conversation request");
      if (!opened.has(taskKey))
        opened.set(taskKey, opened.size ? `created-${opened.size + 1}` : "created");
      return { threadId: opened.get(taskKey)! };
    },
  },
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
      if (!boardCreated && params.has("empty")) return [];
      return !boardCreated && params.has("createBoard") ? items.slice(0, 2) : items;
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
      runId: boardCreated && artifactId === "2" ? "turn" : "unrelated",
      botId: params.has("missing") && artifactId === "0" ? "removed" : "mico",
      contentBase64: data[artifactId === "changed" ? 2 : artifactId === "v2" ? 5 : Number(artifactId)],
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
        {/* A personal account opens with no explicitly selected Space. */}
        <SpaceRpcProvider client={client} spaceId={null}>
          <BrowserRouter>
            <ChatAttachmentProvider>
            <main style={{ height: "100dvh" }}>
              <DashboardWorkspace
                spaceId="fixture"
                client={client}
                scope="fixture"
                owner="fixture-user"
                implicitPersonalSpaceId="fixture"
                maxUploadSizeBytes={params.has("smallUploads") ? 1024 ** 2 : undefined}
                bots={[{ id: "mico", name: "Ada" }, { id: "other", name: "Leo" }]}
                bindChat={bindChat}
                onCreateBot={() => {}}
                onOpenNavigation={() => {}}
              />
            </main>
            </ChatAttachmentProvider>
          </BrowserRouter>
        </SpaceRpcProvider>
      </QueryClientProvider>
    </I18nProvider>,
  ),
);
