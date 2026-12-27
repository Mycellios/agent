import { DashboardWrite, readDashboardSnapshot } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { builtinAgentTools } from "./builtin-tools.js";
import { dashboardSnapshot } from "./dashboard.js";

describe("dashboard tool", () => {
  it("offers a bounded declarative input, with no execution or publishing fields", () => {
    expect(builtinAgentTools.find((tool) => tool.name === "dashboard")).toBeDefined();
    const item = { key: "week", title: "Week", content: { kind: "live", source: "messages" } };
    expect(DashboardWrite.safeParse(item).success).toBe(true);
    expect(DashboardWrite.safeParse({ ...item, publish: true }).success).toBe(false);
    expect(
      DashboardWrite.safeParse({ ...item, content: { ...item.content, command: "ignored" } })
        .success,
    ).toBe(false);
    expect(DashboardWrite.safeParse({ ...item, key: "../foreign" }).success).toBe(false);
    expect(
      DashboardWrite.safeParse({ ...item, content: { kind: "html", body: "x".repeat(48001) } })
        .success,
    ).toBe(false);
  });
  it("round trips reports without executing markup in the share document", () => {
    const entry = DashboardWrite.parse({
      key: "week",
      title: "Órbita </h1><script>",
      content: {
        kind: "html",
        body: "<script>void 0</script><h2>Resumen</h2>",
        choices: ["Sí", "No"],
      },
    });
    const bytes = dashboardSnapshot(entry);
    expect(bytes.toString()).toContain('iframe sandbox=""');
    expect(bytes.toString()).not.toContain("<script>");
    expect(readDashboardSnapshot(bytes.toString("base64"))).toEqual(entry);
    expect(() => readDashboardSnapshot(btoa("<html></html>"))).toThrow();
  });
});
