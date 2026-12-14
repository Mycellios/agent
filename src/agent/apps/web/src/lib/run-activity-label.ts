import type { MessageBlock } from "@mycellios/contracts";

/**
 * What a working Mico is doing right now, in words the running status can say: the kind of
 * step and, at most, a display name the owner already knows (a teammate Mico or a connected
 * app). Never a command, path, query, URL, message text or other tool input.
 */
export type RunActivity =
  | { kind: "command" }
  | { kind: "read_files" }
  | { kind: "edit_files" }
  | { kind: "web_search" }
  | { kind: "web_page" }
  | { kind: "video" }
  | { kind: "browser" }
  | { kind: "computer" }
  | { kind: "pc_app" }
  | { kind: "password" }
  | { kind: "delegate" }
  | { kind: "message"; peers?: readonly string[] }
  | { kind: "group" }
  | { kind: "external_agent" }
  | { kind: "work_status" }
  | { kind: "teammates" }
  | { kind: "interrupt" }
  | { kind: "handoff" }
  | { kind: "wait" }
  | { kind: "waits" }
  | { kind: "side_task" }
  | { kind: "board_read" }
  | { kind: "board_write" }
  | { kind: "schedule_read" }
  | { kind: "schedule_write" }
  | { kind: "notes" }
  | { kind: "memory_read" }
  | { kind: "memory_write" }
  | { kind: "history" }
  | { kind: "skill" }
  | { kind: "helper" }
  | { kind: "chart" }
  | { kind: "image" }
  | { kind: "video_create" }
  | { kind: "question" }
  | { kind: "update_user" }
  | { kind: "connect" }
  | { kind: "cloud_agent" }
  | { kind: "workflow" }
  | { kind: "plan" }
  | { kind: "app" }
  | { kind: "micos" }
  | { kind: "connector"; name: string }
  | { kind: "tool" };

type SimpleKind = Exclude<RunActivity["kind"], "delegate" | "message" | "connector">;

const SIMPLE_TOOLS = new Map<string, SimpleKind>(Object.entries({
  shell: "command",
  command_status: "command",
  read_file: "read_files",
  list_files: "read_files",
  open_path: "read_files",
  attach_file: "read_files",
  write_file: "edit_files",
  edit_file: "edit_files",
  web_search: "web_search",
  web_fetch: "web_page",
  read_video: "video",
  browser_navigate: "browser",
  browser_snapshot: "browser",
  browser_act: "browser",
  chrome_tabs: "browser",
  chrome_snapshot: "browser",
  chrome_screenshot: "browser",
  chrome_navigate: "browser",
  chrome_act: "browser",
  computer_observe: "computer",
  computer_act: "computer",
  pc_windows: "pc_app",
  pc_snapshot: "pc_app",
  pc_act: "pc_app",
  launch_app: "pc_app",
  password_search: "password",
  password_use: "password",
  t3_threads: "external_agent",
  t3_read: "external_agent",
  t3_send: "external_agent",
  t3_start: "external_agent",
  send_to_group: "group",
  connect_agent: "external_agent",
  respond_agent_connection: "external_agent",
  message_agent: "external_agent",
  work_status: "work_status",
  list_agents: "teammates",
  interrupt_agent: "interrupt",
  handoff_to_bot: "handoff",
  await_event: "wait",
  list_waits: "waits",
  close_wait: "waits",
  start_task: "side_task",
  message_task: "side_task",
  close_task: "side_task",
  board_tickets: "board_read",
  ticket_get: "board_read",
  ticket_create: "board_write",
  ticket_update: "board_write",
  ticket_comment: "board_write",
  schedule_list: "schedule_read",
  schedule_create: "schedule_write",
  schedule_update: "schedule_write",
  schedule_cancel: "schedule_write",
  create_child_routine: "schedule_write",
  scratchpad_list: "notes",
  scratchpad_add: "notes",
  scratchpad_update: "notes",
  scratchpad_complete: "notes",
  scratchpad_remove: "notes",
  recall_memory: "memory_read",
  search_local_memory: "memory_read",
  read_local_memory: "memory_read",
  remember: "memory_write",
  save_memory: "memory_write",
  save_shared_memory: "memory_write",
  forget_memory: "memory_write",
  search_history: "history",
  read_history: "history",
  skill_read: "skill",
  skill_create: "skill",
  skill_update: "skill",
  skill_delete: "skill",
  run_subagent: "helper",
  render_plot: "chart",
  generate_image: "image",
  generate_video: "video_create",
  make_demo_video: "video_create",
  ask_user: "question",
  ask_location: "question",
  offer_app: "question",
  render_animation: "video_create",
  request_secret: "question",
  secret_request: "question",
  message_user: "update_user",
  connect_app: "connect",
  add_mcp_server: "connect",
  cloud_agent_launch: "cloud_agent",
  cloud_agent_status: "cloud_agent",
  cloud_agent_reply: "cloud_agent",
  cloud_agent_cancel: "cloud_agent",
  list_workflows: "workflow",
  read_workflow_run: "workflow",
  save_workflow: "workflow",
  run_workflow: "workflow",
  workflow_answer: "workflow",
  update_work_plan: "plan",
  app_read: "app",
  app_write: "app",
  app_db_read: "app",
  app_db_write: "app",
  create_space: "micos",
  spawn_bot: "micos",
  update_bot: "micos",
  archive_bot: "micos",
  list_fleet: "micos",
  create_group: "micos",
  update_group: "micos",
  organize_bot: "micos",
  set_child_instructions: "micos",
  set_child_bot_model: "micos",
  assign_child_connector: "micos",
  propose_instructions_update: "micos",
} satisfies Record<string, SimpleKind>));

/** Toolkits whose single-word slug reads badly as a name. */
const KNOWN_APPS = new Map<string, string>(Object.entries({
  github: "GitHub",
  gitlab: "GitLab",
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  googledrive: "Google Drive",
  googledocs: "Google Docs",
  googlesheets: "Google Sheets",
  googleslides: "Google Slides",
  hubspot: "HubSpot",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  whatsapp: "WhatsApp",
  clickup: "ClickUp",
  onedrive: "OneDrive",
}));

const NAME_LIMIT = 40;

/** A connector slug as a short name: "capflux" → "Capflux", "google-drive" → "Google Drive". */
export function connectorDisplayName(slug: string): string | undefined {
  const key = slug.trim().toLowerCase();
  if (!key) return undefined;
  const known = KNOWN_APPS.get(key.replace(/[-_\s]+/g, ""));
  if (known) return known;
  const words = key.split(/[-_\s]+/).filter(Boolean);
  if (!words.length) return undefined;
  const name = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return name.length > NAME_LIMIT ? undefined : name;
}

/** The connected app a tool name belongs to: an MCP server or a Composio toolkit. */
function connectorFromToolName(name: string): string | undefined {
  const mcp = name.match(/^mcp__(.+?)__.+$/);
  if (mcp) return connectorDisplayName(mcp[1]!);
  // Composio actions are TOOLKIT_ACTION in capitals, e.g. GMAIL_SEND_EMAIL.
  const composio = name.match(/^([A-Z][A-Z0-9]*)_[A-Z0-9_]+$/);
  if (composio && composio[1] !== "MCP") return connectorDisplayName(composio[1]!);
  return undefined;
}

/** A tool's kind of work from its exact name, or undefined for a name we do not know. */
function activityFromToolName(name: string, peers?: readonly string[]): RunActivity | undefined {
  // Only a message has a delivered receipt that names its teammates; a delegation stays generic.
  if (name === "message_bot") return peers?.length ? { kind: "message", peers } : { kind: "message" };
  if (name === "delegate_task") return { kind: "delegate" };
  const simple = SIMPLE_TOOLS.get(name);
  if (simple) return { kind: simple } as RunActivity;
  const connector = connectorFromToolName(name);
  return connector ? { kind: "connector", name: connector } : undefined;
}

/**
 * The runtime's own step labels (describeToolActivity), most specific first. Only the kind of
 * work comes out of a label; the path, query or command after it stays in the folded steps.
 */
const LABELS: ReadonlyArray<readonly [RegExp, SimpleKind]> = [
  [/^Running:/, "command"],
  [/^Searching the web\b/, "web_search"],
  [/^Reading page:/, "web_page"],
  [/^Watching video:/, "video"],
  [/^(Opening page:|Reading the page$|Using the page$)/, "browser"],
  [/\bin your Chrome$|^Looking at your Chrome tabs$/, "browser"],
  [/^(Looking at the screen|Operating the computer)$/, "computer"],
  [/^(Reading apps on your PC|Using an app on your PC)$/, "pc_app"],
  [/password on your PC$/, "password"],
  [/T3 Code threads?$/, "external_agent"],
  [/^Delegating to helper:/, "helper"],
  [/^(Searching saved memories|Reading a saved memory)$/, "memory_read"],
  [/^(Saving a note to memory$|Saving shared memory:)/, "memory_write"],
  [/^(Reading|Creating|Updating|Deleting) skill:/, "skill"],
  [/^Scheduling routine:/, "schedule_write"],
  [/^Rendering a chart$/, "chart"],
  [/^Connecting MCP server:/, "connect"],
  [/^(Checking your bots|Organizing the sidebar|Rewriting a bot's instructions|Setting a bot's model)$|^(Creating space|Creating group|Updating group):/, "micos"],
  [/^(Writing|Editing) /, "edit_files"],
  [/^(Reading|Listing|Attaching|Opening) /, "read_files"],
];

/**
 * Reads a step label ("Running: …", "Using delegate_task", or after a reload a tool name spelled
 * out, "List files"). Unknown wording gives nothing rather than a guess.
 */
function activityFromLabel(label: string, peers?: readonly string[]): RunActivity | undefined {
  const text = label.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const using = text.match(/^Using ([^\s:]+)(:|$)/);
  if (using) {
    const named = activityFromToolName(using[1]!, peers);
    if (named) return named;
    // describeToolActivity names an MCP server as "Using <server>: <tool>".
    const connector = using[2] ? connectorDisplayName(using[1]!) : undefined;
    return connector ? { kind: "connector", name: connector } : { kind: "tool" };
  }
  for (const [pattern, kind] of LABELS) if (pattern.test(text)) return { kind } as RunActivity;
  // humanizeToolName keeps one space per underscore ("Mcp  capflux  search").
  return activityFromToolName(label.trim().replace(/ /g, "_").toLowerCase(), peers);
}

/**
 * What the status says for one step: its exact tool name first, then its label. A known tool
 * that has no specific wording yet is still "using a tool", never a guess at its input.
 */
export function describeRunActivity(
  step: { name?: string; label?: string },
  peers?: readonly string[],
): RunActivity | undefined {
  const named = step.name ? activityFromToolName(step.name, peers) : undefined;
  if (named) return named;
  const labelled = step.label ? activityFromLabel(step.label, peers) : undefined;
  if (labelled) return labelled;
  return step.name ? { kind: "tool" } : undefined;
}

type ThreadLike = {
  id: string;
  role: string;
  runId?: string;
  createdAt: string;
  blocks: readonly MessageBlock[];
};

/**
 * The teammates this run's latest message to other Micos went to, when it was sent at or after
 * `since` (the running step's start). Names come from the delivered receipt, never the tool input.
 */
export function runMessageRecipients(
  messages: readonly ThreadLike[],
  runId: string,
  since?: string,
): string[] | undefined {
  const from = since ? Date.parse(since) : NaN;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "bot" || message.runId !== runId) continue;
    const sent = message.blocks.findLast((block) => block.kind === "bot_message_sent");
    if (!sent || sent.kind !== "bot_message_sent") continue;
    if (Number.isFinite(from) && Date.parse(message.createdAt) < from) return undefined;
    const names = (sent.recipients?.map((recipient) => recipient.botName) ?? [sent.toBotName])
      .map((name) => name.replace(/\s+/g, " ").trim())
      .filter((name) => name && name.length <= NAME_LIMIT);
    return names.length ? [...new Set(names)] : undefined;
  }
  return undefined;
}
