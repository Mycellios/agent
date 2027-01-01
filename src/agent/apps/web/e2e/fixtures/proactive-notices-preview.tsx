import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Bot } from "@mycellios/contracts";
import { createRoot } from "react-dom/client";
import { DecisionPanel, useActivityFeed } from "../../src/components/NeedsYouOverview";
import type { RpcClient } from "../../src/lib/rpc";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import { messages } from "../../src/locales/es/messages.po";
import { ProactiveLooksSettings } from "../../src/pages/settings/ProactiveLooksSettings";
import "../../src/styles.css";

i18n.load("es", messages as Parameters<typeof i18n.load>[1]);
i18n.activate("es");
const bot = { id: "b1", name: "Luna", color: "green", spaceId: "fixture" } as Bot;
const roster = { spaceId: "fixture", bots: [bot], groups: [], tasks: [] };
const since = new Date(Date.now() - 15 * 60_000).toISOString();
const base = {
  since,
  count: 1,
  botId: bot.id,
  botName: bot.name,
  botColor: bot.color,
  threadId: null,
  detail: null,
};
const params = new URLSearchParams(location.search);
const items = params.has("empty")
  ? []
  : [
      { ...base, key: "look:urgent", kind: "raised_look", source: "jmail", level: "now" },
      { ...base, key: "look:later", kind: "raised_look", source: "jchat", level: "today" },
      { ...base, key: "look:combined", kind: "raised_look", source: "multiple", level: "today" },
      {
        ...base,
        key: "look:outlook",
        kind: "raised_look",
        source: "outlook_calendar",
        level: "today",
      },
      { ...base, key: "look:gmail", kind: "raised_look", source: "gmail", level: "today" },
    ];
let prefs = {
  available: true,
  enabled: true,
  focus: "",
  every: "daily",
  pausedReason: null,
  unreadable: false,
  routineId: "fixture",
  nextRunAt: null,
  dailyLimit: 24,
  looksToday: 3,
  eventSources: ["gmail"],
  jarvisName: "Jarvis",
  jarvisSources: ["jchat"],
  jarvisAvailable: params.has("revoked") ? ["jmail"] : ["jmail", "jchat"],
  recentEvents: [
    { at: since, source: "gmail", outcome: "changed" },
    { at: since, source: "jmail", outcome: "changed" },
    { at: since, source: "jchat", outcome: "unavailable" },
  ],
};
const rpc = {
  proactive: {
    status: async () => prefs,
    update: async (patch: object) => {
      document.body.dataset.lookUpdate = JSON.stringify(patch);
      prefs = { ...prefs, ...patch };
      return prefs;
    },
    runNow: async () => ({ runId: "test" }),
  },
  needsYou: {
    list: async () => ({
      available: true,
      actions: true,
      held: [],
      items,
      counts: {
        now: items.filter((row) => row.level === "now").length,
        today: items.filter((row) => row.level === "today").length,
      },
      truncated: false,
      nextCursor: null,
    }),
    update: async ({ key, action }: { key: string; action: string }) => {
      document.body.dataset.action = action;
      if (action === "done")
        items.splice(
          items.findIndex((row) => row.key === key),
          1,
        );
      return { changed: true };
    },
  },
} as unknown as RpcClient;
function Preview() {
  const state = useActivityFeed(rpc, roster, true);
  return (
    <main className="flex h-dvh justify-center overflow-auto bg-background text-foreground">
      {params.has("settings") ? (
        <div className="w-full max-w-xl p-3">
          <ProactiveLooksSettings bots={roster.bots} />
        </div>
      ) : (
        <DecisionPanel
          state={state}
          spaceId="fixture"
          mobile={innerWidth < 768}
          onClose={() => {}}
          openChat={(path) => {
            document.body.dataset.chat = path;
          }}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <SpaceRpcProvider spaceId="fixture" client={rpc}>
      <Preview />
    </SpaceRpcProvider>
  </I18nProvider>,
);
