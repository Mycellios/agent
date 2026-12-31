import { describe, expect, it } from "vitest";
import type { ThreadMessage } from "@mycellios/contracts";
import { connectorDisplayName, describeRunActivity, runMessageRecipients } from "./run-activity-label";

describe("describeRunActivity", () => {
  it.each([
    ["delegate_task", { kind: "delegate" }],
    ["message_bot", { kind: "message" }],
    ["work_status", { kind: "work_status" }],
    ["list_agents", { kind: "teammates" }],
    ["ticket_update", { kind: "board_write" }],
    ["board_tickets", { kind: "board_read" }],
    ["schedule_update", { kind: "schedule_write" }],
    ["schedule_list", { kind: "schedule_read" }],
    ["await_event", { kind: "wait" }],
    ["proactivity_items", { kind: "notes" }],
    ["shell", { kind: "command" }],
    ["edit_file", { kind: "edit_files" }],
    ["web_search", { kind: "web_search" }],
    ["mcp__capflux__search", { kind: "connector", name: "Capflux" }],
    ["mcp__google-drive__list", { kind: "connector", name: "Google Drive" }],
    ["GOOGLECALENDAR_CREATE_EVENT", { kind: "connector", name: "Google Calendar" }],
  ])("names %s by its tool, not its input", (name, expected) => {
    expect(describeRunActivity({ name, label: "Running: rm -rf /private" })).toEqual(expected);
  });

  it("calls an unknown running tool a tool", () => {
    expect(describeRunActivity({ name: "unknown_tool", label: "Using unknown_tool" })).toEqual({ kind: "tool" });
    expect(describeRunActivity({ name: "unknown_tool" })).toEqual({ kind: "tool" });
  });

  it("reads the runtime's step labels when no tool name is known", () => {
    expect(describeRunActivity({ label: "Running: git status" })).toEqual({ kind: "command" });
    expect(describeRunActivity({ label: "Searching the web: private query" })).toEqual({ kind: "web_search" });
    expect(describeRunActivity({ label: "Reading page: https://example.test" })).toEqual({ kind: "web_page" });
    expect(describeRunActivity({ label: "Reading skill: release" })).toEqual({ kind: "skill" });
    expect(describeRunActivity({ label: "Reading src/a.ts" })).toEqual({ kind: "read_files" });
    expect(describeRunActivity({ label: "Using delegate_task" })).toEqual({ kind: "delegate" });
    expect(describeRunActivity({ label: "Using capflux: search" })).toEqual({ kind: "connector", name: "Capflux" });
    // After a reload a step is its tool name spelled out.
    expect(describeRunActivity({ label: "List files" })).toEqual({ kind: "read_files" });
    expect(describeRunActivity({ label: "Ticket update" })).toEqual({ kind: "board_write" });
    expect(describeRunActivity({ label: "Mcp  capflux  search" })).toEqual({ kind: "connector", name: "Capflux" });
  });

  it("never guesses from unknown wording", () => {
    expect(describeRunActivity({ label: "Checking the calendar" })).toBeUndefined();
    expect(describeRunActivity({ label: "Updating the release notes" })).toBeUndefined();
    expect(describeRunActivity({})).toBeUndefined();
  });
});

describe("connectorDisplayName", () => {
  it("turns slugs into short names and rejects empty or long ones", () => {
    expect(connectorDisplayName("capflux")).toBe("Capflux");
    expect(connectorDisplayName("GITHUB")).toBe("GitHub");
    expect(connectorDisplayName("my_crm-tool")).toBe("My Crm Tool");
    expect(connectorDisplayName(" ")).toBeUndefined();
    expect(connectorDisplayName("x".repeat(60))).toBeUndefined();
  });
});

describe("runMessageRecipients", () => {
  const receipt = (id: string, runId: string, createdAt: string, names: string[]): ThreadMessage => ({
    id, runId, threadId: "main", seq: 1, role: "bot", createdAt,
    blocks: [{
      kind: "bot_message_sent", toBotId: "a", toBotName: names[0]!, text: "private request",
      recipients: names.map((botName, index) => ({ botId: `b${index}`, botName })),
    }],
  });

  it("names the latest receipt of the same run sent since the step started", () => {
    const messages = [receipt("1", "r1", "2026-01-01T10:00:00Z", ["Research"]), receipt("2", "r1", "2026-01-01T10:05:00Z", ["Marketing", "MAC", "Marketing"])];
    expect(runMessageRecipients(messages, "r1")).toEqual(["Marketing", "MAC"]);
    expect(runMessageRecipients(messages, "r1", "2026-01-01T10:04:00Z")).toEqual(["Marketing", "MAC"]);
    expect(runMessageRecipients(messages, "r1", "2026-01-01T10:06:00Z")).toBeUndefined();
    expect(runMessageRecipients(messages, "r2")).toBeUndefined();
  });
});
