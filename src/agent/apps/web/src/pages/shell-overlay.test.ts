import { describe, expect, it, vi } from "vitest";
import {
  readShellOverlay,
  searchString,
  shellOverlaySearch,
  withShellOverlay,
} from "./shell-overlay";

const read = (search: string) => readShellOverlay(new URLSearchParams(search));

describe("readShellOverlay", () => {
  it("keeps Apps URL state across redirects and closes without touching chat state", () => {
    expect(read("?apps")).toEqual({ kind: "apps" });
    expect(shellOverlaySearch(new URLSearchParams("?apps&m=message"))).toBe("?apps");
    expect(withShellOverlay(new URLSearchParams("?apps&m=message"), null).toString()).toBe("m=message");
  });
  it("retains the follow-up tab only for Proactivity", () => {
    const params = new URLSearchParams("settings=proactivity&followUps=list");
    expect(readShellOverlay(params)).toEqual({ kind:"settings", section:"proactivity", followUps:true });
    expect(shellOverlaySearch(params)).toBe("?" + params);
    expect(withShellOverlay(params, null).toString()).toBe("");
  });
  it("opens nothing without overlay params", () => {
    expect(read("")).toBeNull();
    expect(read("?m=msg_1&routine=r_1")).toBeNull();
  });

  it("opens a settings section, falling back to general for bare or unknown values", () => {
    expect(read("?settings=appearance")).toEqual({ kind: "settings", section: "appearance" });
    expect(read("?settings=logs")).toEqual({ kind: "settings", section: "logs" });
    expect(read("?settings=voice")).toEqual({ kind: "settings", section: "voice" });
    expect(read("?settings=archived-chats")).toEqual({ kind: "settings", section: "archived-chats" });
    expect(read("?settings")).toEqual({ kind: "settings", section: "general" });
    expect(read("?settings=nope")).toEqual({ kind: "settings", section: "general" });
  });

  it("opens the account's version of a link to a project's settings", () => {
    const section = (value: string) => read(`?settings=${value}&space=sp_1`);
    for (const [retired, current] of [
      ["space", "profile"],
      ["space-providers", "models"],
      ["space-voice", "voice"],
      ["space-approvals", "confirmations"],
      ["space-members", "general"],
      ["space-channels", "general"],
      ["models", "models"],
    ])
      expect(section(retired!)).toEqual({ kind: "settings", section: current });
    expect(read("?space=sp_1")).toBeNull();
  });

  it("reads flag overlays with or without a value", () => {
    expect(read("?integrations")).toEqual({ kind: "integrations" });
    expect(read("?mcp=")).toEqual({ kind: "mcp" });
    expect(read("?mcp=srv_1")).toEqual({ kind: "mcp", serverId: "srv_1" });
    expect(read("?messaging=1")).toEqual({ kind: "messaging" });
  });
});

describe("withShellOverlay", () => {
  const write = (search: string, overlay: Parameters<typeof withShellOverlay>[1]) =>
    searchString(withShellOverlay(new URLSearchParams(search), overlay));

  it("keeps unrelated params and writes flags bare", () => {
    expect(write("?m=msg_1", { kind: "integrations" })).toBe("?m=msg_1&integrations");
  });

  it("replaces the open overlay instead of stacking another", () => {
    expect(write("?integrations&routine=r_1", { kind: "mcp" })).toBe("?routine=r_1&mcp");
    expect(write("", { kind: "mcp", serverId: "srv_1" })).toBe("?mcp=srv_1");
    expect(write("?settings=models&space=sp_1", { kind: "messaging" })).toBe("?messaging");
  });

  it("writes the settings section and drops the project of an old link", () => {
    const mcp = { kind: "settings", section: "space-mcp" } as const;
    expect(read(write("?m=msg_1", mcp))).toEqual(mcp);
    expect(write("?space=sp_1", { kind: "settings", section: "usage" })).toBe("?settings=usage");
  });

  it("closing removes only overlay params", () => {
    expect(write("?m=msg_1&settings=voice&space=sp_1", null)).toBe("?m=msg_1");
    expect(write("?mcp", null)).toBe("");
  });

  it("round-trips through readShellOverlay", () => {
    const overlay = { kind: "settings", section: "billing" } as const;
    expect(readShellOverlay(withShellOverlay(new URLSearchParams(), overlay))).toEqual(overlay);
  });
});

describe("shellOverlaySearch", () => {
  it("carries only the overlay into a redirect", () => {
    expect(shellOverlaySearch(new URLSearchParams("?m=msg_1&settings=voice"))).toBe(
      "?settings=voice",
    );
    expect(shellOverlaySearch(new URLSearchParams("?routine=r_1"))).toBe("");
  });
});

it("redirects API plan deep links only in store builds", () => {
  const params = new URLSearchParams("settings=api-plan");
  expect(readShellOverlay(params)).toEqual({kind:"settings",section:"api-plan"});
  vi.stubEnv("VITE_STORE_PACKAGE", "android");
  try {
    expect(readShellOverlay(params)).toEqual({kind:"settings",section:"api-usage"});
  } finally { vi.unstubAllEnvs(); }
});
