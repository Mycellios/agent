import type { ConnectorTool } from "@mycellios/adapter-kit";
import { lazyCatalogTools, loadCatalogEntry, searchCatalog } from "./lazy-tool-catalog.js";
import { QUICK_CHAT_REACTION_TOOL } from "./quick-chat-reaction.js";

export const RUNTIME_TOOL_SEARCH = "__agent_search_tools";
export const RUNTIME_TOOL_LOAD = "__agent_load_tool";
export const RUNTIME_TOOL_GUIDANCE =
  "All authorized tools remain available. If a tool is not currently listed, find it with __agent_search_tools, then activate it with __agent_load_tool before calling it. Loading a tool does not grant permission or execute it.";

/** Everyday tools stay visible without a discovery round trip, like the reference app's core set. */
const CHAT_TOOL_NAMES = new Set([
  "acknowledge_request",
  "ask_user",
  QUICK_CHAT_REACTION_TOOL,
  "remember",
  "proactivity_items",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  // Offered only while the person's own Chrome shares its tabs with this turn.
  "chrome_tabs",
  "chrome_snapshot",
  "chrome_screenshot",
  "chrome_navigate",
  "chrome_act",
  "request_takeover",
]);

const CORE_TOOL_NAMES = new Set([
  ...CHAT_TOOL_NAMES,
  "ask_location",
  "offer_app",
  "render_animation",
  "list_fleet",
  "read_file",
  "write_file",
  "edit_file",
  "list_files",
  "attach_file",
  "open_path",
  "shell",
  "apply_project_patch",
  "app_read",
  "app_write",
  "command_status",
  "work_status",
  "computer_observe",
  "computer_act",
  "web_search",
  "web_fetch",
  "read_video",
]);

// The search/load controls cost two schemas themselves. Avoid adding them
// to tiny catalogs or to chats where every available tool is already eager.
export function benefitsFromPaging(tools: readonly ConnectorTool[], eager?: readonly string[]) {
  return tools.filter(tool => !CHAT_TOOL_NAMES.has(tool.name) && !eager?.includes(tool.name)).length > 2;
}

/** Page schemas, never permissions. Actual calls retain their original executor. */
export class RuntimeToolCatalog {
  private readonly entries;
  private readonly originals = new Map<string, ConnectorTool>();
  readonly controls: ConnectorTool[];
  private active?: ConnectorTool[];
  private readonly common: ConnectorTool[];

  constructor(
    private readonly definitions: ConnectorTool[],
    private readonly options: {
      wireName: (tool: ConnectorTool) => string;
      pendingTools: () => Set<ConnectorTool>;
      fits?: (definitions: ConnectorTool[]) => boolean;
      accept: (definitions: ConnectorTool[]) => void;
      onDemand?: boolean;
      eagerToolNames?: readonly string[];
    },
  ) {
    for (const tool of definitions) {
      const name = options.wireName(tool);
      if ([RUNTIME_TOOL_SEARCH, RUNTIME_TOOL_LOAD].includes(name) || this.originals.has(name))
        throw new Error("Tool name conflicts with the runtime catalog.");
      this.originals.set(name, tool);
    }
    this.entries = [...this.originals].map(([name, tool]) => ({
      id: name,
      group: "agent",
      tool: { ...tool, name },
    }));
    this.controls = lazyCatalogTools("__agent", "runtime-catalog", "agent", this.entries)
      .slice(0, 2)
      .map((tool) => ({ ...tool, route: undefined }));
    this.controls[0] = {
      ...this.controls[0]!,
      description: `${RUNTIME_TOOL_GUIDANCE}\n${this.controls[0]!.description}`,
    };
    this.controls[1] = {
      ...this.controls[1]!,
      description:
        "Make one authorized tool available for the next call. Use the id from search. This does not execute it.",
    };
    this.common = definitions.filter((tool) =>
      CORE_TOOL_NAMES.has(tool.name) || options.eagerToolNames?.includes(tool.name),
    );
  }

  // On Muse retain a small working set, most recently loaded first. Only
  // accepted pages advance it, so a rejected schema cannot poison the next call.
  private recent: ConnectorTool[] = [];

  definitionsForModel(): ConnectorTool[] {
    this.active ??= [...this.page([]), ...this.controls];
    return [...this.active];
  }
  search(args: Record<string, unknown>) {
    return searchCatalog(this.entries, args);
  }

  load(args: Record<string, unknown>) {
    const entry = loadCatalogEntry(this.entries, args);
    const original = this.originals.get(entry.id);
    if (!original) throw new Error("Tool is not authorized for this agent.");
    const page = [...this.page([original]), ...this.controls];
    // Append new schemas after the reusable prefix, including the discovery
    // controls. The current page is authoritative for evictions and permissions.
    const retained = this.options.onDemand ? (this.active ?? []).filter(tool => page.includes(tool)) : [];
    const next = [...retained, ...page.filter(tool => !retained.includes(tool))];
    this.options.accept([...next]);
    if (this.options.onDemand)
      this.recent = [original, ...this.recent.filter(t => t !== original && next.includes(t))].slice(0, 4);
    this.active = next;
    return { name: entry.id, ready: true };
  }

  private page(required: ConnectorTool[]): ConnectorTool[] {
    const { fits } = this.options;
    const common = this.options.onDemand
      ? [
          ...this.common.filter(tool => CHAT_TOOL_NAMES.has(tool.name) || this.options.eagerToolNames?.includes(tool.name)),
          ...this.recent.filter(tool => !required.includes(tool)).slice(0, 3),
        ]
      : this.common;
    const full = this.withPending([...common, ...required]);
    if (!fits || fits([...full, ...this.controls])) return full;

    const selected = this.withPending(required);
    for (const tool of common) {
      if (!selected.includes(tool) && fits([...selected, tool, ...this.controls])) selected.push(tool);
    }
    return this.withPending(selected);
  }

  private withPending(selected: ConnectorTool[]): ConnectorTool[] {
    const retained = new Set([...selected, ...this.options.pendingTools()]);
    return this.definitions.filter((tool) => retained.has(tool));
  }
}
