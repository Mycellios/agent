import { I18nProvider } from "@lingui/react";
import type { MessageBlock, Run, ThreadMessage } from "@mycellios/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { queryClient } from "../../src/lib/query";
import {
  getToolActivityEnabled,
  subscribeToolActivity,
} from "../../src/lib/tool-activity-preference";
import { SettingsOverlay } from "../../src/pages/SettingsOverlay";
import "../../src/styles.css";
import { FixtureTranscript } from "./thread-fixture";

const params = new URLSearchParams(location.search);
const view = params.get("view") === "settings" ? "settings" : "thread";
const live = params.get("phase") === "live";
const intermediate = params.has("intermediate");
const withRun = live && params.has("run");

const USER_TEXT = "Find a free slot on Tuesday.";
const REPLY_TEXT = "Tuesday at 2 pm is free.";
const STEP_LABELS = [
  "Open calendar",
  "Read events",
  "Search inbox",
  "Read message",
  "Check time zones",
  "Compare calendars",
  "Draft invite",
  "Check conflicts",
];

const stepsBlock: MessageBlock = {
  kind: "steps",
  steps: STEP_LABELS.map((label) => ({ label, count: 1 })),
  ...(withRun ? { tools: [
    ...STEP_LABELS.map((detail, index) => ({ id: `calendar:${index}`, name: "calendar", detail, outcome: "succeeded" as const, durationMs: 234 })),
    { id: "shell:failure", name: "shell", command: "git status", cwd: "/fixture/project", outcome: "error" as const, error: "Fixture error", durationMs: 370 },
  ] } : {}),
  ...(live ? {} : { durationMs: 12_400 }),
};

const createdAt = "2026-08-16T00:00:01.000Z";
const observedAt = new Date().toISOString();
const activeRun: Run | undefined = withRun ? {
  id: "run-1", botId: "bot-1", threadId: "thread-1", taskId: "task-1",
  status: "running", trigger: "user", routineId: null,
  modelProvider: "fixture", modelId: "fixture-model", error: null,
  createdAt: observedAt, startedAt: observedAt, completedAt: null, updatedAt: observedAt,
  observedAt, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
} : undefined;

// A live run that has only called tools so far, or the finished reply with its tool card.
const messages: ThreadMessage[] = params.has("grouped") ? [
  ...["Find recent news.", "Include the sources."].map((text, i): ThreadMessage => ({id:`user-${i}`,threadId:"thread-1",seq:i+1,role:"user",blocks:[{kind:"text",text}],createdAt:observedAt})),
  ...[
    params.has("long-reply") ? "These are the sources I checked before writing the report. ".repeat(8) : "I will check the latest news and compare the sources.",
    "Here is what I found.\n\n- The first story includes the original source.\n- The second story provides more context.",
    "I am checking one more source.",
  ].map((text, i): ThreadMessage => ({id:`bot-${i}`,threadId:"thread-1",botId:"bot-1",runId:"run-1",seq:i+3,role:"bot",blocks:[{kind:"text",text}],createdAt:observedAt})),
] : [
  {
    id: "user-1",
    threadId: "thread-1",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: USER_TEXT }],
    createdAt: withRun ? observedAt : createdAt,
  },
  {
    id: live ? "progress:run-1" : "bot-reply",
    threadId: "thread-1",
    seq: 2,
    role: "bot",
    blocks: live ? [...(intermediate ? [{ kind: "text" as const, text: "I found a free slot. I am checking the remaining calendars." }] : []), stepsBlock] : [stepsBlock, { kind: "text", text: REPLY_TEXT }],
    botId: "bot-1",
    runId: "run-1",
    createdAt: withRun ? observedAt : createdAt,
  },
];

function ThreadFixture() {
  const showToolActivity = useSyncExternalStore(subscribeToolActivity, getToolActivityEnabled);
  return (
    <FixtureTranscript unreadAfterSeq={params.has("unread") ? 3 : null} messages={messages} running={live} showToolActivity={showToolActivity} activeRun={activeRun} />
  );
}

function SettingsFixture() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <SettingsOverlay
        email="owner@example.test"
        name="Owner"
        memoryConfig={null}
        onMemoryConfigChange={() => {}}
        onClose={() => {}}
        section="general"
        onSectionChange={() => {}}
      />
    </main>
  );
}

void bootstrapI18n(params.get("lang") === "es" ? "es" : "en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        {view === "settings" ? <SettingsFixture /> : <ThreadFixture />}
      </I18nProvider>
    </QueryClientProvider>,
  );
});
