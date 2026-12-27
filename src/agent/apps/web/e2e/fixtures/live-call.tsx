import { I18nProvider } from "@lingui/react";
import { Button } from "@mycellios/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { VoiceSession, type VoiceSessionControls } from "../../src/components/call/VoiceSession";
import { setGeneralPreferences } from "../../src/lib/general-preferences";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import type { RpcClient } from "../../src/lib/rpc";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { UI_LOCALES } from "../../src/lib/ui-locale";
import "../../src/styles.css";

// Only the isolated Playwright runner sets this flag and supplies fake devices.
if (!Reflect.get(window, "offlineCallTest") || location.hostname !== "127.0.0.1") {
  throw new Error("Run the offline live call check with a synthetic microphone.");
}
const params = new URLSearchParams(location.search);
const botId = "mico-oliva";
const taskThreadId = "planning";
const name = params.has("long") ? "Olivia · Coordinación de proyectos y entregas" : "Olivia";
const writes: string[] = [];
const streams: MediaStream[] = [];
const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async (input) => {
  const stream = await getMedia(input);
  streams.push(stream);
  return stream;
};
const events = new EventTarget();
let pending: string | undefined;
let followUp: string | undefined;
let claim: { id: string; runId: string; seq: number; minSeq: number } | undefined;
let completed: string | undefined;
let cursor = 1;
const messages: object[] = [];
function verifyScope(input: { taskThreadId: string; botId: string }) {
  if (input.taskThreadId !== taskThreadId || input.botId !== botId) {
    throw new Error("The call used the wrong conversation");
  }
}
const client = {
  threads: {
    get: async (input: { taskThreadId: string; botId: string }) => {
      verifyScope(input);
      return {
        threadId: taskThreadId,
        cursor,
        messages: [...messages],
        lastCompletedUserRunId: completed,
        run: pending ? { id: pending, status: "running" } : null,
        activeRuns: followUp ? [{ id: followUp, status: "running" }] : [],
      };
    },
    send: async (input: { taskThreadId: string; botId: string; clientNonce: string }) => {
      verifyScope(input);
      writes.push(input.clientNonce);
      pending = "job-" + ++cursor;
      return { runId: pending };
    },
    followUp: async (input: { taskThreadId: string; botId: string; clientNonce: string }) => {
      verifyScope(input);
      if (!pending || followUp) throw new Error("Unexpected follow-up");
      writes.push(input.clientNonce);
      followUp = "next-" + ++cursor;
      // A separate worker picked up the second request before the RPC
      // returned. Its older text must never leak into the spoken result.
      messages.push({
        id: "prior",
        seq: ++cursor,
        runId: followUp,
        role: "bot",
        blocks: [{ kind: "text", text: "Texto anterior" }],
      });
      claim = { id: "binding", runId: followUp, seq: ++cursor, minSeq: cursor + 1 };
      return { ok: true, steeringId: claim.id };
    },
    subscribe: async function* (
      input: { taskThreadId: string; botId: string; cursor: number },
      { signal }: { signal: AbortSignal },
    ) {
      verifyScope(input);
      if (claim && claim.seq > input.cursor)
        yield {
          type: "run.steering.claimed",
          threadId: taskThreadId,
          botId,
          runId: claim.runId,
          seq: claim.seq,
          payload: { steeringIds: [claim.id], nextMessageSeq: claim.minSeq },
        };
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const wake = () => {
            signal.removeEventListener("abort", wake);
            events.removeEventListener("done", wake);
            resolve();
          };
          events.addEventListener("done", wake);
          signal.addEventListener("abort", wake);
        });
        if (!signal.aborted)
          yield {
            botId,
            threadId: taskThreadId,
            seq: cursor,
            type: "run.completed",
            runId: completed,
          };
      }
    },
  },
} as unknown as RpcClient;
Object.assign(window, {
  callTest: {
    writes,
    tracks: () => streams.flatMap((stream) => stream.getTracks().map((track) => track.readyState)),
    finish(second = false) {
      completed = second ? followUp : pending;
      if (!completed) throw new Error("No outstanding work");
      if (second) followUp = undefined;
      else pending = undefined;
      messages.push({
        id: "reply-" + ++cursor,
        seq: cursor,
        runId: completed,
        role: "bot",
        blocks: [
          {
            kind: "text",
            text: second ? "La reunión es mañana." : "Quedan dos tareas pendientes.",
          },
        ],
      });
      events.dispatchEvent(new Event("done"));
    },
  },
});

function Shell({ session }: { session: VoiceSessionControls }) {
  const [chat, setChat] = useState(taskThreadId);
  useLayoutEffect(() => {
    session.navigation.current = {
      chat: (target) => setChat(target.taskThreadId ?? target.id),
      settings: () => setChat("settings"),
    };
  });
  return (
    <main data-shell-main key={chat} data-testid="chat" data-chat={chat}>
      <header className="flex h-[50px] items-center gap-2">
        <span className="min-w-0 truncate">{name}</span>
        <Button
          data-testid="place-call"
          onClick={() =>
            session.open({
              id: botId,
              name,
              color: "#327552",
              rpc: client,
              spaceId: "home",
              taskThreadId,
            })
          }
        >
          Call
        </Button>
        <Button data-testid="other-chat" onClick={() => setChat("other")}>
          Other conversation
        </Button>
      </header>
    </main>
  );
}

applyResolvedAppearance(params.has("dark") ? "dark" : "light");
setGeneralPreferences({ realtimeCalls: true });
void bootstrapI18n(UI_LOCALES.find((locale) => locale === params.get("lang")) ?? "es").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <VoiceSession accountId="owner">{(session) => <Shell session={session} />}</VoiceSession>
      </QueryClientProvider>
    </I18nProvider>,
  );
});
