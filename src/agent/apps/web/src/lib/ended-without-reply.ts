import type { Run, ThreadMessage } from "@mycellios/contracts";
import { isStalledRunError } from "@mycellios/core";

/** Turns a person asked for. Background and Mico-to-Mico turns may end without a reply on purpose. */
const PERSON_TRIGGERS: ReadonlySet<Run["trigger"]> = new Set(["user", "follow_up", "resume"]);

/** How the person's last turn ended when it left no reply. */
export type EndedWithoutReply = "stopped" | "stalled" | "failed";

/**
 * The newest turn of the conversation, when a person asked for it and it ended (stopped, cut for
 * no progress, or failed) before writing anything: the person's own message is still the last
 * one shown. A reply, a progress note or a status line after it hides the marker.
 */
export function endedWithoutReply(
  run: Pick<Run, "id" | "status" | "trigger" | "error"> | null | undefined,
  shown: readonly Pick<ThreadMessage, "role" | "runId">[],
): EndedWithoutReply | undefined {
  if (!run || !PERSON_TRIGGERS.has(run.trigger)) return undefined;
  if (run.status !== "failed" && run.status !== "cancelled") return undefined;
  if (shown.at(-1)?.role !== "user" || shown.some((message) => message.runId === run.id && message.role !== "user"))
    return undefined;
  if (isStalledRunError(run.error)) return "stalled";
  return run.status === "cancelled" ? "stopped" : "failed";
}
