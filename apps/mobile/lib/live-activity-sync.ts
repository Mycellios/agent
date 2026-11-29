import { useEffect, useState } from "react";
import { currentApiBase, rpc } from "./api";
import {
  liveActivitiesAvailable,
  onActivityAnswer,
  onLiveActivityToken,
  onPushToStartToken,
  pendingLiveActivityTokens,
  takeActivityAnswers,
} from "./live-activity";
import type { LiveActivityAnswer, LiveActivityToken } from "./live-activity";
import { currentSessionGeneration } from "./session";

/**
 * Sends Live Activity tokens to the server (specs/apple-live-activities/spec.md), so it can update
 * and end an activity while the app is suspended and start one for a turn begun elsewhere. Only in
 * builds made with MYCELLIOS_APPLE_COMPANIONS=1; a server without the feature refuses quietly and
 * the activity keeps following the open app.
 */
const registered = new Set<string>();

function sessionKey() {
  return `${currentApiBase()}\u0000${currentSessionGeneration()}`;
}

function register(body: { kind: "start"; token: string } | ({ kind: "activity" } & Omit<LiveActivityToken, "activityId">)) {
  const key = `${sessionKey()}\u0000${body.kind}\u0000${body.token}`;
  if (registered.has(key)) return;
  registered.add(key);
  if (registered.size > 100) registered.delete(registered.values().next().value!);
  void rpc("notifications/registerLiveActivity", body).catch(() => {
    // Retried with the next token report or app start.
    registered.delete(key);
  });
}

const answered = new Set<string>();

/**
 * An answer picked on the Lock Screen, the Dynamic Island or a paired watch goes through the same
 * threads/answer path as the chat, with this app's session: the server accepts it only while
 * that ordinary question still waits for that answer. One nonce per pick makes a retry harmless.
 */
export async function sendActivityAnswer(answer: LiveActivityAnswer) {
  if (answered.has(answer.requestId)) return;
  answered.add(answer.requestId);
  if (answered.size > 100) answered.delete(answered.values().next().value!);
  await rpc("threads/answer", {
    botId: answer.botId,
    ...(answer.taskThread ? { taskThreadId: answer.threadId } : {}),
    runId: answer.runId,
    messageId: answer.askId,
    answer: answer.answer,
    clientNonce: `activity:${answer.requestId}`,
  });
}

function sendActivityAnswers() {
  for (const answer of takeActivityAnswers())
    void sendActivityAnswer(answer).catch(() => {
      // A question answered elsewhere, or a lost connection: the chat shows the current state.
    });
}

export function startLiveActivitySync(): () => void {
  if (!liveActivitiesAvailable()) return () => undefined;
  const activity = (token: LiveActivityToken) =>
    register({ kind: "activity", token: token.token, botId: token.botId, threadId: token.threadId });
  const stopActivity = onLiveActivityToken(activity);
  const stopStart = onPushToStartToken((token) => register({ kind: "start", token }));
  const stopAnswers = onActivityAnswer(sendActivityAnswers);
  sendActivityAnswers();
  const pending = pendingLiveActivityTokens();
  if (pending.start) register({ kind: "start", token: pending.start });
  for (const token of pending.activities) activity(token);
  return () => {
    stopActivity();
    stopStart();
    stopAnswers();
  };
}

let cached: { key: string; previews: boolean; at: number } | undefined;

/** The owner's notification preview setting, refreshed at most once a minute. */
export async function loadNotificationPreviews(): Promise<boolean> {
  const key = sessionKey();
  if (cached?.key === key && Date.now() - cached.at < 60_000) return cached.previews;
  try {
    const settings = await rpc<{ previews?: unknown }>("notifications/settings");
    cached = { key, previews: settings?.previews === true, at: Date.now() };
    return cached.previews;
  } catch {
    // Unknown means private: the Lock Screen keeps the generic text.
    return false;
  }
}

/**
 * Whether the Lock Screen may show the real status line and the Mico's name. False until the
 * account's setting is read, and whenever it cannot be.
 */
export function useNotificationPreviews(enabled: boolean): boolean {
  const [previews, setPreviews] = useState(
    () => enabled && cached?.key === sessionKey() && cached.previews,
  );
  useEffect(() => {
    if (!enabled) {
      setPreviews(false);
      return;
    }
    let alive = true;
    void loadNotificationPreviews().then((value) => {
      if (alive) setPreviews(value);
    });
    return () => {
      alive = false;
    };
  }, [enabled]);
  return previews;
}
