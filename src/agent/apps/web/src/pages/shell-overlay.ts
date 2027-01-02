import { isStoreApp } from "../lib/store-app";
const SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "profile",
  "notifications",
  "app-behavior",
  "dynamic-island",
  "agent-dock",
  "agents",
  "proactivity",
  "mobile",
  "space-mcp",
  "archived-chats",
  "models",
  "memory",
  "voice",
  "confirmations",
  "usage",
  "logs",
  "computer",
  "billing",
  "api-keys",
  "api-plan",
  "api-usage",
  "transfer",
  "updates",
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Sections of the retired per-project settings, for links saved earlier. */
const retiredSections: Partial<Record<string, SettingsSection>> = {
  space: "profile",
  "space-providers": "models",
  "space-voice": "voice",
  "space-approvals": "confirmations",
};

/** The shell overlay a URL opens; the URL is its only source of truth so links and reloads keep it. */
export type ShellOverlay =
  | { kind: "settings"; section: SettingsSection; followUps?: true }
  | { kind: "integrations" }
  | { kind: "mcp"; serverId?: string }
  | { kind: "messaging" }
  | { kind: "apps" }
  /** Private Micos on this PC (specs/private-mico/spec.md). Their ids never enter the URL. */
  | { kind: "private" }
  | null;

// "space" named the project whose settings a link opened; it is only cleaned up now.
const OVERLAY_KEYS = ["settings", "space", "followUps", "integrations", "mcp", "messaging", "apps", "private"] as const;

function isSettingsSection(value: string): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

export function readShellOverlay(params: URLSearchParams): ShellOverlay {
  const section = params.get("settings");
  if (section === "api-plan" && isStoreApp()) return { kind: "settings", section: "api-usage" };
  if (section !== null) {
    return {
      kind: "settings",
      section: isSettingsSection(section) ? section : retiredSections[section] ?? "general",
      ...(section === "proactivity" && params.get("followUps") === "list" ? { followUps: true as const } : {}),
    };
  }
  if (params.has("integrations")) return { kind: "integrations" };
  if (params.has("mcp")) {
    const serverId = params.get("mcp");
    return serverId ? { kind: "mcp", serverId } : { kind: "mcp" };
  }
  if (params.has("messaging")) return { kind: "messaging" };
  if (params.has("apps")) return { kind: "apps" };
  if (params.has("private")) return { kind: "private" };
  return null;
}

/** `params` with only `overlay` open; every other param is kept. */
export function withShellOverlay(params: URLSearchParams, overlay: ShellOverlay): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of OVERLAY_KEYS) next.delete(key);
  if (overlay?.kind === "settings") {
    next.set("settings", overlay.section);
    if (overlay.section === "proactivity" && overlay.followUps) next.set("followUps", "list");
  } else if (overlay?.kind === "mcp") {
    next.set("mcp", overlay.serverId ?? "");
  } else if (overlay) {
    next.set(overlay.kind, "");
  }
  return next;
}

/** A `?search` string that writes flag params bare (`?integrations`, not `?integrations=`). */
export function searchString(params: URLSearchParams): string {
  const query = params.toString().replace(/=(?=&|$)/g, "");
  return query ? `?${query}` : "";
}

/** Only the overlay params, for redirects that change the route but should keep the overlay open. */
export function shellOverlaySearch(params: URLSearchParams): string {
  return searchString(withShellOverlay(new URLSearchParams(), readShellOverlay(params)));
}
