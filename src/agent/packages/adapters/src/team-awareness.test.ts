import { describe, expect, it } from "vitest";
import { listAgents } from "./team-awareness.js";

const caller = { spaceId: "space", userId: "user", botId: "mico" };

function fakePrisma(assignments: unknown[]) {
  return {
    bot: {
      findMany: async () => [
        { id: "nereo", name: "Nereo", title: "Marketing", description: "Publica en X" },
        { id: "alex", name: "Álex", title: "X", description: "" },
      ],
    },
    run: { findMany: async () => [], groupBy: async () => [] },
    task: { groupBy: async () => [] },
    botMcpServer: { findMany: async () => assignments },
  } as never;
}

describe("listAgents connectors", () => {
  it("lists each teammate's enabled connectors with name and health only", async () => {
    const { agents } = await listAgents(
      { prisma: fakePrisma([
        { botId: "nereo", server: { name: "Borradores", healthStatus: "ok", healthMessage: null } },
        { botId: "nereo", server: { name: "Tareas", healthStatus: "error", healthMessage: " MCP authorization expired. " } },
        { botId: "nereo", server: { name: "Nuevo", healthStatus: "weird", healthMessage: "ignored" } },
      ]) },
      caller,
    );
    const nereo = agents.find((agent) => agent.id === "nereo");
    expect(nereo?.connectors).toEqual([
      { name: "Borradores", health: "ok" },
      { name: "Tareas", health: "error", problem: "MCP authorization expired." },
      { name: "Nuevo", health: "unknown" },
    ]);
    expect(agents.find((agent) => agent.id === "alex")?.connectors).toEqual([]);
  });

  it("bounds the problem text and never returns endpoints or secrets", async () => {
    const { agents } = await listAgents(
      { prisma: fakePrisma([
        { botId: "alex", server: { name: "X", healthStatus: "error", healthMessage: "a".repeat(500), endpoint: "https://secret", headers: { k: "v" } } },
      ]) },
      caller,
    );
    const [connector] = agents.find((agent) => agent.id === "alex")?.connectors ?? [];
    expect(connector?.problem).toHaveLength(160);
    expect(JSON.stringify(agents)).not.toContain("secret");
  });
});
