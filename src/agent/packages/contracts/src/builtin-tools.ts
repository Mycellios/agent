import * as z from "zod";

/** Fleet management tools. Only list_fleet is read-only. */
export const FLEET_TOOL_NAMES = [
  "list_fleet",
  "create_group",
  "update_group",
  "organize_bot",
  "set_child_instructions",
  "set_child_bot_model",
  "create_child_routine",
] as const;

export const FLEET_WRITE_TOOL_NAMES = FLEET_TOOL_NAMES.filter(
  (name): name is Exclude<(typeof FLEET_TOOL_NAMES)[number], "list_fleet"> => name !== "list_fleet",
);

/** Built-in tool names a bot may disable. Kept aligned with the adapter tool list. */
export const BUILTIN_TOOL_NAMES = [
  "app_read",
  "app_write",
  "app_db_read",
  "app_db_write",
  "computer_observe",
  "computer_act",
  "pc_windows",
  "pc_snapshot",
  "pc_act",
  "password_search",
  "password_use",
  "t3_threads",
  "t3_read",
  "t3_send",
  "t3_start",
  "chrome_tabs",
  "chrome_snapshot",
  "chrome_screenshot",
  "chrome_navigate",
  "chrome_act",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "list_files",
  "read_file",
  "write_file",
  "edit_file",
  "attach_file",
  "shell",
  "command_status",
  "open_path",
  "launch_app",
  "request_takeover",
  "ask_user",
  "ask_location",
  "offer_app",
  "render_animation",
  "await_event",
  "list_waits",
  "close_wait",
  "connect_app",
  "message_user",
  "react_to_user_message",
  "request_secret",
  "list_secrets",
  "secret_request",
  "forget_secret",
  "dashboard",
  "render_plot",
  "generate_image",
  "generate_video",
  "make_demo_video",
  "add_mcp_server",
  "remember",
  "save_shared_memory",
  "web_search",
  "web_fetch",
  "read_video",
  "cloud_agent_launch",
  "cloud_agent_status",
  "cloud_agent_reply",
  "cloud_agent_cancel",
  "search_history",
  "read_history",
  "pin_message",
  "save_memory",
  "recall_memory",
  "search_local_memory",
  "read_local_memory",
  "forget_memory",
  "task_catalog",
  "proactivity_items",
  "scratchpad_list",
  "scratchpad_add",
  "scratchpad_update",
  "scratchpad_complete",
  "scratchpad_remove",
  "board_tickets",
  "ticket_get",
  "ticket_create",
  "ticket_update",
  "ticket_comment",
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "schedule_cancel",
  "end_call",
  "call_user",
  "skill_read",
  "skill_create",
  "skill_update",
  "skill_delete",
  "run_subagent",
  "delegate_task",
  "work_status",
  "start_task",
  "message_task",
  "close_task",
  "routine_report_failure",
  "list_workflows",
  "read_workflow_run",
  "save_workflow",
  "run_workflow",
  "workflow_answer",
  "propose_instructions_update",
  "create_space",
  "spawn_bot",
  "update_bot",
  ...FLEET_TOOL_NAMES,
  "archive_bot",
  "message_bot",
  "list_agents",
  "interrupt_agent",
  "send_to_group",
  "handoff_to_bot",
  "connect_agent",
  "respond_agent_connection",
  "message_agent",
] as const;

export const BuiltinToolNameSchema = z.enum(BUILTIN_TOOL_NAMES);
export type BuiltinToolName = z.infer<typeof BuiltinToolNameSchema>;

const builtinToolNameSet: ReadonlySet<string> = new Set(BUILTIN_TOOL_NAMES);

export function isBuiltinToolName(name: string): name is BuiltinToolName {
  return builtinToolNameSet.has(name);
}

export function disabledBuiltinToolSet(names: readonly string[] | undefined): Set<string> {
  const disabled = new Set<string>();
  if (!names) return disabled;
  for (const raw of names) {
    const name = raw.trim();
    if (isBuiltinToolName(name)) disabled.add(name);
  }
  return disabled;
}

export const DisabledBuiltinToolsSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(BUILTIN_TOOL_NAMES.length)
  .superRefine((names, ctx) => {
    names.forEach((name, index) => {
      if (!isBuiltinToolName(name)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown built-in tool: ${name}`,
          path: [index],
        });
      }
    });
  })
  .transform((names) => [...new Set(names)]);
