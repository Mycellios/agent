import { I18nProvider } from "@lingui/react";
import type { Run, ThreadMessage } from "@mycellios/contracts";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { ResponseStyleContext } from "../../src/lib/response-style";
import "../../src/styles.css";
import { FixtureTranscript } from "./thread-fixture";

const params = new URLSearchParams(location.search);
const live = params.has("live");
const longPlan = params.has("long-plan");
const exchanges = params.has("exchanges");
const at = new Date().toISOString();
const message = (id: string, seq: number, role: ThreadMessage["role"], blocks: ThreadMessage["blocks"], runId?: string): ThreadMessage =>
  ({ id, threadId: "thread-1", botId: role === "bot" ? "chief" : undefined, seq, role, createdAt: at, blocks, runId });
const activeRun: Run | undefined = live ? {
  id: "run-1", botId: "chief", threadId: "thread-1", taskId: "task-1",
  status: "running", trigger: "user", routineId: null,
  modelProvider: null, modelId: null, error: null,
  createdAt: at, startedAt: at, completedAt: null, updatedAt: at,
  observedAt: at, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
} : undefined;

// A turn with durable progress, tool narration, a Mico result and a separate approval.
const messages: ThreadMessage[] = [
  message("user-1", 1, "user", [{ kind: "text", text: "Why is the deploy red?" }]),
  {
    ...message("bot-progress", 2, "bot", [{ kind: "text", text: "Checking the failing deploy job first." }], "run-1"),
    progress: true,
  },
  message("mico-result", 3, "bot", [
    { kind: "bot_message_received", fromBotId: "devops", fromBotName: "DevOps", intent: "result", text: "The registry is reachable." },
  ], "run-1"),
  message(live ? "progress:run-1" : "bot-1", 4, "bot", [
    { kind: "plan", explanation: "Check the deploy", steps: [
      { title: "Read the failing job", status: "done" },
      { title: "Compare with main", status: "done" },
      { title: "Report the cause", status: "running" },
    ] },
    { kind: "text", text: "Checking the failing deploy job first." },
    { kind: "steps", steps: [{ label: "Read the job log", count: 1 }], durationMs: 4_000 },
    { kind: "text", text: "Checking the failing deploy job first." },
    { kind: "text", text: "The image build fails, not the registry." },
    { kind: "steps", steps: [{ label: "Compared with main", count: 2 }], durationMs: 6_000 },
    { kind: "text", text: live ? "The image build fa" : "The web image build fails on this commit." },
    ...(!live ? [{ kind: "file" as const, artifactId: "report", name: "deploy-report.txt", size: 140, mimeType: "text/plain" }] : []),
  ], "run-1"),
  ...(!live ? [message("bot-5", 5, "bot", [{
    kind: "ask", text: "On it: rerunning the deploy on the fixed commit.", status: "pending",
    actions: [{ id: "start", label: "Start" }, { id: "alternative", label: "Only check the logs" }, { id: "cancel", label: "Cancel" }],
    plan: {
      steps: [
        { label: "First", text: "Rerun the image build" },
        { label: "Then", text: "Check the smoke test" },
        ...(longPlan ? [{ label: "Finally", text: "Record the build revision, worker readiness, and smoke test results before closing the task." }] : []),
      ],
      autoStartAt: new Date(Date.now() + 60_000).toISOString(),
    },
  }])] : []),
];

const exchangeMessages: ThreadMessage[] = [
  message("question", 1, "user", [{ kind: "text", text: "How did the checks go?" }]),
  message("devops", 2, "bot", [
    { kind: "bot_message_received", fromBotId: "devops", fromBotName: "DevOps", intent: "status", text: "The replica is ready." },
  ]),
  message("history", 3, "bot", [
    { kind: "steps", steps: [{ label: "Checked replica health", count: 2 }], durationMs: 2_000 },
  ]),
  message("analyst", 4, "bot", [
    { kind: "bot_message_received", fromBotId: "analyst", fromBotName: "Analyst", intent: "status", text: "The report is ready." },
  ]),
  message("routine-failed", 5, "bot", [
    { kind: "routine_run", fromBotId: "chief", taskId: "routine-thread", runId: "failed-run", routineId: "health", routineName: "Health check", status: "failed" },
  ]),
  message("routine-recovered", 6, "bot", [
    { kind: "routine_run", fromBotId: "chief", taskId: "routine-thread", runId: "recovered-run", routineId: "health", routineName: "Health check", status: "reported" },
  ]),
  message("answer", 7, "bot", [{ kind: "text", text: "Ready for the next step." }]),
];

void bootstrapI18n(params.has("es") ? "es" : "en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <ResponseStyleContext.Provider value="natural">
        <MemoryRouter>
          <FixtureTranscript messages={exchanges ? exchangeMessages : messages} running={live} showToolActivity activeRun={activeRun}
            answerableAskIds={longPlan ? new Set(["bot-5"]) : undefined}
            scrollRequest={exchanges && params.has("jump") ? { messageId: "analyst", nonce: 1 } : undefined} />
        </MemoryRouter>
      </ResponseStyleContext.Provider>
    </I18nProvider>,
  );
});
