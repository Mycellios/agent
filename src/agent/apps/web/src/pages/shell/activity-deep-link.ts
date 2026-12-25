import type { ThreadMessage } from "@mycellios/contracts";
import { isApprovalAskBlock, TAKEOVER_COMPUTER_PENDING_STATE } from "@mycellios/core";

/**
 * The intervention an Activity link asks a chat to show (`?respond=1` or `?respond=takeover`, with an
 * optional `&run=`). It only scrolls and focuses: nothing here answers, approves or takes control.
 */
export type ActivityIntent = { kind: "respond" | "takeover"; runId: string | null };

export type ActivityTarget =
  /** The chat has not caught up yet; keep the link. */
  | { type: "wait" }
  /** Nothing left to show. */
  | { type: "drop" }
  /** `answer`: the card takes a typed answer, so its input gets the focus. */
  | { type: "message"; messageId: string; answer: boolean };

type RunRef = { id: string; status: string };
type Snapshot = {
  messages: readonly Pick<ThreadMessage, "id" | "runId" | "blocks">[];
  run?: RunRef | null;
  activeRuns?: readonly RunRef[];
};

/** A finished run never waits again, so even a cached read is enough to give up on its link. */
const ENDED = new Set(["completed", "failed", "cancelled"]);

export function activityIntent(params: URLSearchParams): ActivityIntent | null {
  const respond = params.get("respond");
  if (respond !== "1" && respond !== "takeover") return null;
  return { kind: respond === "1" ? "respond" : "takeover", runId: params.get("run") || null };
}

export function activityTarget(
  snapshot: Snapshot,
  { kind, runId }: ActivityIntent,
  answerableIds: ReadonlySet<string>,
): ActivityTarget {
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const run = runId
    ? (runs.find((item) => item.id === runId) ?? (snapshot.run?.id === runId ? snapshot.run : undefined))
    : undefined;
  if (run && ENDED.has(run.status)) return { type: "drop" };
  const status = kind === "takeover" ? "waiting_takeover" : "waiting_input";
  const waiting = new Set(runs.filter((item) => item.status === status).map((item) => item.id));
  const message = snapshot.messages.findLast((item) => {
    if (runId && item.runId !== runId) return false;
    if (kind === "respond") return answerableIds.has(item.id);
    return Boolean(item.runId && waiting.has(item.runId)) && item.blocks.some(
      (block) => block.kind === "computer" && block.state === TAKEOVER_COMPUTER_PENDING_STATE,
    );
  });
  if (message) {
    const answer = kind === "respond" && message.blocks.some((block) => block.kind === "ask" &&
      block.status !== "answered" && !block.approvalEffectId && !block.plan && !block.media &&
      !block.appLaunch && !block.location && !isApprovalAskBlock(block));
    return { type: "message", messageId: message.id, answer };
  }
  // A named run that the chat does not show yet may still arrive; without one, only a waiting run can.
  return runId || waiting.size ? { type: "wait" } : { type: "drop" };
}

/**
 * Focuses the answer field of a message's card once it is on screen and enabled; a card without a
 * field uses `fallback` (the composer). Stops as soon as the person clicks or types, or after
 * `timeoutMs`. Returns a cancel function.
 */
export function focusAnswerWhenReady(
  messageId: string,
  fallback: string | null,
  timeoutMs = 5_000,
): () => void {
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("keydown", stop, true);
  };
  const attempt = () => {
    if (done) return;
    const row = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (!row) return;
    const field = row.querySelector<HTMLElement>("input, textarea") ??
      (fallback ? document.querySelector<HTMLElement>(fallback) : null);
    if (!field || field.matches(":disabled")) return;
    stop();
    // The transcript already scrolls to the row; focusing must not move it again.
    field.focus({ preventScroll: true });
  };
  const observer = new MutationObserver(attempt);
  const timer = window.setTimeout(stop, timeoutMs);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", stop, true);
  attempt();
  return stop;
}
