import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

/**
 * iOS Live Activity for a running turn (specs/apple-live-activities/spec.md). Off unless the
 * build was made with MYCELLIOS_APPLE_COMPANIONS=1, which adds the widget extension and sets
 * `extra.appleCompanions`. Every native failure is swallowed: the activity is a convenience and
 * must never break the chat.
 */
export type TurnActivityPhase = "working" | "waiting" | "done" | "failed" | "stopped";
export type TurnActivityState = {
  phase: TurnActivityPhase;
  line: string;
  startedAt: number;
  /** An ordinary waiting question's message, its run, answers (previews only) and task flag. */
  askId?: string;
  runId?: string;
  actions?: TurnActivityAction[];
  taskThread?: boolean;
};
export type TurnActivityAction = { id: string; label: string };

type Native = {
  isSupported(): boolean;
  start(
    botId: string,
    threadId: string,
    botName: string,
    state: TurnActivityState,
  ): Promise<string | null>;
  update(activityId: string, state: TurnActivityState, end: boolean): Promise<void>;
  endAll(): Promise<void>;
  /** Tokens reported before JavaScript listened (push-to-start and activity tokens). */
  pendingTokens?(): { start?: unknown; activities?: unknown };
  /** Answers picked on a Live Activity, each returned once. */
  takeAnswers?(): unknown;
  addListener?(
    event: string,
    listener: (payload: Record<string, unknown>) => void,
  ): { remove(): void };
};

const native =
  Platform.OS === "ios" && Constants.expoConfig?.extra?.appleCompanions === true
    ? requireOptionalNativeModule<Native>("MycelliosLiveActivity")
    : null;

export function liveActivitiesAvailable(): boolean {
  try {
    return Boolean(native?.isSupported());
  } catch {
    return false;
  }
}

const LINE_MAX = 120;
const GENERIC: Record<TurnActivityPhase, string> = {
  working: "Working…",
  waiting: "Needs your answer",
  done: "Done",
  failed: "Could not finish",
  stopped: "Stopped",
};

/** Same mapping as the server's push payloads (packages/adapters/src/live-activity-push.ts). */
export function turnActivityPhase(status: string | null | undefined): TurnActivityPhase | null {
  switch (status) {
    case "queued":
    case "leased":
    case "running":
      return "working";
    case "waiting_input":
    case "waiting_takeover":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
    default:
      return null;
  }
}

export function turnActivityState(input: {
  status: string | null | undefined;
  line?: string;
  startedAt: number;
  askId?: string;
  runId?: string;
  actions?: readonly TurnActivityAction[];
  taskThread?: boolean;
  privatePreview: boolean;
}): TurnActivityState | null {
  const phase = turnActivityPhase(input.status);
  if (!phase) return null;
  const clean = input.line?.replace(/\s+/g, " ").trim();
  const characters = clean ? Array.from(clean) : [];
  const line =
    !input.privatePreview && characters.length
      ? characters.length <= LINE_MAX
        ? clean!
        : `${characters.slice(0, LINE_MAX - 1).join("")}…`
      : GENERIC[phase];
  return {
    phase,
    line,
    startedAt: Math.floor(input.startedAt / 1000),
    ...(phase === "waiting" && input.askId ? turnActivityAnswer(input) : {}),
  };
}

const shorten = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, " ").trim();
  const characters = Array.from(clean);
  return characters.length <= max ? clean : `${characters.slice(0, max - 1).join("")}…`;
};

/** Same rule as the server: hidden previews keep the ids but never the answers' labels. */
function turnActivityAnswer(input: {
  askId?: string;
  runId?: string;
  actions?: readonly TurnActivityAction[];
  taskThread?: boolean;
  privatePreview: boolean;
}): Pick<TurnActivityState, "askId" | "runId" | "actions" | "taskThread"> {
  const actions = (input.actions ?? [])
    .filter((action) => action.id && action.id.length <= 64 && action.label.trim())
    .slice(0, 4)
    .map((action) => ({ id: action.id, label: shorten(action.label, 40) }));
  return {
    askId: input.askId!.slice(0, 128),
    ...(input.runId ? { runId: input.runId.slice(0, 128) } : {}),
    ...(input.runId && !input.privatePreview && actions.length ? { actions } : {}),
    ...(input.taskThread ? { taskThread: true } : {}),
  };
}

const terminal = (phase: TurnActivityPhase) =>
  phase === "done" || phase === "failed" || phase === "stopped";

/**
 * Starts an activity when a turn in this conversation begins, updates it as the status line
 * changes and ends it with the turn. Starts only while the app is open (an iOS rule).
 */
export function useTurnLiveActivity(input: {
  botId: string | undefined;
  threadId: string | undefined;
  botName: string;
  status: string | null | undefined;
  line: string | undefined;
  askId?: string;
  privatePreview: boolean;
}) {
  const current = useRef<{ id: string; threadId: string; startedAt: number; last: string } | null>(
    null,
  );
  const { botId, threadId, botName, status, line, askId, privatePreview } = input;
  useEffect(() => {
    if (!native || !botId || !threadId) return;
    const phase = turnActivityPhase(status);
    const active = current.current?.threadId === threadId ? current.current : null;
    if (!phase || (!active && terminal(phase))) return;
    const startedAt = active?.startedAt ?? Date.now();
    const state = turnActivityState({ status, line, startedAt, askId, privatePreview });
    if (!state) return;
    const key = JSON.stringify(state);
    if (active?.last === key) return;
    void (async () => {
      try {
        if (!active) {
          if (!liveActivitiesAvailable()) return;
          const id = await native.start(botId, threadId, botName.slice(0, 60), state);
          current.current = id ? { id, threadId, startedAt, last: key } : null;
          return;
        }
        active.last = key;
        await native.update(active.id, state, terminal(phase));
        if (terminal(phase)) current.current = null;
      } catch {
        current.current = null;
      }
    })();
  }, [botId, threadId, botName, status, line, askId, privatePreview]);
}

export type LiveActivityToken = { activityId: string; botId: string; threadId: string; token: string };

const TOKEN = /^[0-9a-f]{16,200}$/;

export function parseActivityToken(payload: unknown): LiveActivityToken | null {
  if (!payload || typeof payload !== "object") return null;
  const { activityId, botId, threadId, token } = payload as Record<string, unknown>;
  return typeof activityId === "string" &&
    typeof botId === "string" &&
    botId.length > 0 &&
    botId.length <= 160 &&
    typeof threadId === "string" &&
    threadId.length > 0 &&
    threadId.length <= 160 &&
    typeof token === "string" &&
    TOKEN.test(token)
    ? { activityId, botId, threadId, token }
    : null;
}

/**
 * Activity push tokens, for activities this app started and ones the server started
 * (push-to-start). lib/live-activity-sync.ts registers them so the server can update and end
 * the activity while the app is suspended.
 */
export function onLiveActivityToken(listener: (token: LiveActivityToken) => void) {
  const subscription = native?.addListener?.("onActivityToken", (payload) => {
    const parsed = parseActivityToken(payload);
    if (parsed) listener(parsed);
  });
  return () => subscription?.remove();
}

/** The device's push-to-start token (iOS 17.2+), so turns begun elsewhere can show here too. */
export function onPushToStartToken(listener: (token: string) => void) {
  const subscription = native?.addListener?.("onPushToStartToken", (payload) => {
    if (typeof payload.token === "string" && TOKEN.test(payload.token)) listener(payload.token);
  });
  return () => subscription?.remove();
}

/** Tokens the native module saw before these listeners existed. */
export function pendingLiveActivityTokens(): { start?: string; activities: LiveActivityToken[] } {
  try {
    const pending = native?.pendingTokens?.();
    const start = typeof pending?.start === "string" && TOKEN.test(pending.start) ? pending.start : undefined;
    const activities = Array.isArray(pending?.activities)
      ? pending.activities.flatMap((item) => parseActivityToken(item) ?? [])
      : [];
    return { ...(start ? { start } : {}), activities };
  } catch {
    return { activities: [] };
  }
}

export type LiveActivityAnswer = {
  requestId: string;
  botId: string;
  threadId: string;
  runId: string;
  askId: string;
  answer: string;
  taskThread: boolean;
};

const ID = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 160 && !/\s/.test(value);

export function parseActivityAnswer(value: unknown): LiveActivityAnswer | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const { requestId, botId, threadId, runId, askId, answer } = item;
  if (!ID(requestId) || requestId.length > 64 || !ID(botId) || !ID(threadId) || !ID(runId) || !ID(askId))
    return null;
  if (typeof answer !== "string" || !answer || answer.length > 64) return null;
  return { requestId, botId, threadId, runId, askId, answer, taskThread: item.taskThread === true };
}

/** Called when an answer was picked on a Live Activity; read it with takeActivityAnswers. */
export function onActivityAnswer(listener: () => void) {
  const subscription = native?.addListener?.("onActivityAnswer", () => listener());
  return () => subscription?.remove();
}

export function takeActivityAnswers(): LiveActivityAnswer[] {
  try {
    const taken = native?.takeAnswers?.();
    return Array.isArray(taken) ? taken.flatMap((item) => parseActivityAnswer(item) ?? []) : [];
  } catch {
    return [];
  }
}

/** The name the Lock Screen shows: the Mico's only when notification previews are allowed. */
export function turnActivityName(name: string, privatePreview: boolean): string {
  return privatePreview ? "Mycellios" : name.slice(0, 60);
}
