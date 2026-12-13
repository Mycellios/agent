import { useLingui } from "@lingui/react/macro";
import type { RunActivity } from "../lib/run-activity-label";

/** How many teammates the status names before it counts the rest. */
const NAMED_PEERS = 3;

/** The running status's words for one step: concrete, short and free of tool input. */
export function useRunActivityText(): (activity: RunActivity) => string {
  const { t, i18n } = useLingui();
  const list = (names: readonly string[]) => {
    const shown = names.length > NAMED_PEERS ? names.slice(0, NAMED_PEERS - 1) : names;
    const rest = names.length - shown.length;
    return new Intl.ListFormat(i18n.locale || "en", { style: "long", type: "conjunction" })
      .format(rest ? [...shown, `+${rest}`] : shown);
  };
  return (activity) => {
    switch (activity.kind) {
      case "command": return t`Running a command`;
      case "read_files": return t`Reading files`;
      case "edit_files": return t`Editing files`;
      case "web_search": return t`Searching the web`;
      case "web_page": return t`Reading a web page`;
      case "video": return t`Watching a video`;
      case "browser": return t`Using the browser`;
      case "computer": return t`Using the computer`;
      case "pc_app": return t`Using an app on your PC`;
      case "password": return t`Looking up a saved password`;
      case "delegate": return t`Assigning a task to another Mico`;
      case "message": {
        if (!activity.peers?.length) return t`Sending a message to another Mico`;
        const peers = list(activity.peers);
        return t`Sending a message to ${peers}`;
      }
      case "group": return t`Sending a message to the group`;
      case "external_agent": return t`Talking with another agent`;
      case "work_status": return t`Checking the delegated work`;
      case "teammates": return t`Checking what your Micos are doing`;
      case "interrupt": return t`Stopping a teammate's work`;
      case "handoff": return t`Handing the conversation to another Mico`;
      case "wait": return t`Pausing until an update arrives`;
      case "waits": return t`Checking its open waits`;
      case "side_task": return t`Working on a separate task`;
      case "board_read": return t`Checking the task board`;
      case "board_write": return t`Updating the task board`;
      case "schedule_read": return t`Checking schedules`;
      case "schedule_write": return t`Updating a schedule`;
      case "notes": return t`Updating its notes`;
      case "memory_read": return t`Searching its memory`;
      case "memory_write": return t`Saving to memory`;
      case "history": return t`Looking through the conversation`;
      case "skill": return t`Using a skill`;
      case "helper": return t`Working with a helper`;
      case "chart": return t`Making a chart`;
      case "image": return t`Creating an image`;
      case "video_create": return t`Creating a video`;
      case "question": return t`Preparing a question for you`;
      case "update_user": return t`Sending you an update`;
      case "connect": return t`Connecting an app`;
      case "cloud_agent": return t`Working with a cloud agent`;
      case "workflow": return t`Working on a workflow`;
      case "plan": return t`Updating the plan`;
      case "app": return t`Working on an app`;
      case "micos": return t`Organizing your Micos`;
      case "connector": {
        const app = activity.name;
        return t`Using ${app}`;
      }
      case "tool": return t`Using a tool`;
    }
  };
}
