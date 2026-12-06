import { t } from "@lingui/core/macro";
import type { AwaitingWork, AwaitingWorkReason, AwaitingWorkState } from "@mycellios/contracts";

/**
 * A delegated task's true state (specs/mico-progress). Older servers send only delegationState,
 * where queued work looked like working; they keep that reading, newer ones say whether it
 * actually started.
 */
export function delegatedWorkState(work: AwaitingWork): AwaitingWorkState {
  if (work.state) return work.state;
  if (work.paused) return "stopped";
  if (work.delegationState === "queued") return "queued";
  return work.delegationState === "waiting" ? "waiting" : "working";
}

export function workReasonLabel(reason: AwaitingWorkReason | undefined): string | undefined {
  switch (reason) {
    case "dependency": return t`Waiting for a required task`;
    case "resource": return t`Waiting for a shared resource`;
    case "capacity": return t`Waiting for a free slot`;
    case "scheduled": return t`Waiting to retry`;
    case "starting": return t`Preparing to start`;
    case "returning": return t`Returning the result`;
  }
}

function minutesSince(iso: string | undefined, now: number): number | null {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? Math.floor(Math.max(0, now - at) / 60_000) : null;
}

/** "just now", "5 min ago", "2 h ago": how long ago something happened, in whole units. */
export function workAgo(iso: string | undefined, now: number): string | null {
  const minutes = minutesSince(iso, now);
  if (minutes === null) return null;
  if (minutes < 1) return t`just now`;
  if (minutes < 60) return t`${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return t`${hours} h ago`;
}

/** How long a turn has run, in whole minutes: "<1 min", "4 min", "1 h 5 min". */
export function workElapsed(iso: string | undefined, now: number): string | null {
  const minutes = minutesSince(iso, now);
  if (minutes === null) return null;
  if (minutes < 1) return t`<1 min`;
  if (minutes < 60) return t`${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? t`${hours} h ${rest} min` : t`${hours} h`;
}

/**
 * What a step of a delegated turn was about, from the tool's name alone: never its arguments,
 * paths, commands, pages or the names of connected apps.
 */
export function workStepLabel(tool: string): string {
  const name = tool.toLowerCase();
  if (name.startsWith("mcp__") || name.startsWith("composio")) return t`Using a connected app`;
  if (name === "web_search" || name === "search_web") return t`Searching the web`;
  if (name === "web_fetch" || name === "read_video" || /^(browser|chrome)_/.test(name)) return t`Using the browser`;
  if (name === "shell" || name.includes("command")) return t`Running a command`;
  if (/^(write|edit|attach)_file$/.test(name)) return t`Editing files`;
  if (/^(read_file|list_files|open_path|search_files)$/.test(name)) return t`Reading files`;
  if (/^(computer|pc|screen)_/.test(name)) return t`Using the computer`;
  if (name === "message_bot" || name === "send_to_group") return t`Messaging a teammate`;
  if (name === "delegate_task" || name === "run_subagent") return t`Handing off part of the work`;
  if (name === "message_user" || name === "ask_user") return t`Writing to you`;
  if (name === "update_work_plan") return t`Updating its plan`;
  if (/memory|history|remember/.test(name)) return t`Checking its notes`;
  if (name.startsWith("generate_") || name === "render_plot") return t`Creating media`;
  return t`Working on a step`;
}
