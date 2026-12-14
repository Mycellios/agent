import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it } from "vitest";
import type { FleetPrepareDeps, FleetRun } from "./fleet-tools.js";
import { assignChildConnector, prepareFleetRequest } from "./fleet-tools.js";

const run: FleetRun = {
  spaceId: "space-1",
  userId: "user-1",
  botId: "mico",
  groupId: null,
  threadId: "thread-mico",
  runId: "run-1",
};

type Server = { id: string; name: string; enabled?: boolean; networkId?: string | null; healthStatus?: string; healthMessage?: string | null };

function fake(input: { servers: Server[]; assigned?: Array<{ botId: string; serverId: string }> }) {
  const bots = [
    { id: "mico", name: "Mico", thread: { id: "thread-mico" } },
    { id: "nereo", name: "Nereo", thread: { id: "thread-nereo" } },
  ];
  const assigned = [...(input.assigned ?? [])];
  const eligible = (where: { name?: string; id?: string }) =>
    input.servers.filter(
      (server) =>
        (server.enabled ?? true) &&
        !server.networkId &&
        (where.name === undefined || server.name === where.name) &&
        (where.id === undefined || server.id === where.id),
    );
  const prisma = {
    bot: {
      findMany: async ({ where }: { where: { id?: string; name?: string } }) =>
        bots.filter((bot) => (!where.id || bot.id === where.id) && (!where.name || bot.name === where.name)),
    },
    mcpServer: {
      findMany: async ({ where }: { where: { name?: string } }) => eligible(where),
      findFirst: async ({ where }: { where: { id?: string } }) => eligible(where)[0] ?? null,
    },
    botMcpServer: {
      findFirst: async ({ where }: { where: { botId: string; serverId: string } }) =>
        assigned.find((row) => row.botId === where.botId && row.serverId === where.serverId) ?? null,
      upsert: async ({ create }: { create: Record<string, unknown> & { botId: string; serverId: string } }) => {
        if (!assigned.some((row) => row.botId === create.botId && row.serverId === create.serverId))
          assigned.push(create);
        return create;
      },
    },
  };
  return { prisma: prisma as unknown as PrismaClient, assigned };
}

const prepare = (prisma: PrismaClient, args: Record<string, unknown>) =>
  prepareFleetRequest({ prisma, modelChange: {} } as unknown as FleetPrepareDeps, run, "assign_child_connector", args);

describe("assign_child_connector", () => {
  const servers: Server[] = [{ id: "s1", name: "Borradores" }];

  it("shows the bot and the connector on the card and binds their ids", async () => {
    const { prisma } = fake({ servers });
    const prepared = await prepare(prisma, { bot_name: "Nereo", connector_name: "Borradores" });
    expect(prepared).toMatchObject({
      ok: true,
      canonical: { botId: "nereo", serverId: "s1", serverName: "Borradores" },
    });
    if (prepared.ok) {
      expect(prepared.summary.title).toContain("Nereo");
      expect(prepared.summary.lines.join("\n")).toContain("Borradores");
    }
  });

  it("warns on the card when the connector's last check failed", async () => {
    const { prisma } = fake({
      servers: [{ id: "s1", name: "Borradores", healthStatus: "error", healthMessage: "token expired" }],
    });
    const prepared = await prepare(prisma, { bot_name: "Nereo", connector_name: "Borradores" });
    expect(prepared.ok && prepared.summary.lines.join("\n")).toContain("token expired");
  });

  it("refuses unknown, disabled and private-network connectors and lists what is available", async () => {
    const { prisma } = fake({
      servers: [...servers, { id: "s2", name: "Off", enabled: false }, { id: "s3", name: "Private", networkId: "n1" }],
    });
    for (const connector_name of ["Nope", "Off", "Private"]) {
      const refused = await prepare(prisma, { bot_name: "Nereo", connector_name });
      expect(refused).toMatchObject({ ok: false });
      if (!refused.ok) expect(refused.error).toContain("Borradores");
    }
  });

  it("refuses a bot that already has it, the caller itself and a missing connector_name", async () => {
    const { prisma } = fake({ servers, assigned: [{ botId: "nereo", serverId: "s1" }] });
    expect(await prepare(prisma, { bot_name: "Nereo", connector_name: "Borradores" })).toMatchObject({ ok: false });
    expect(await prepare(prisma, { bot_name: "Mico", connector_name: "Borradores" })).toMatchObject({ ok: false });
    expect(await prepare(prisma, { bot_name: "Nereo" })).toMatchObject({ ok: false });
  });

  it("assigns the approved connector with all its tools, once", async () => {
    const { prisma, assigned } = fake({ servers });
    const prepared = await prepare(prisma, { bot_name: "Nereo", connector_name: "Borradores" });
    if (!prepared.ok) throw new Error(prepared.error);
    const done = await assignChildConnector({ prisma } as never, run, prepared.canonical);
    expect(done).toMatchObject({ ok: true, botId: "nereo", connector: "Borradores" });
    await assignChildConnector({ prisma } as never, run, prepared.canonical);
    expect(assigned).toHaveLength(1);
    expect(assigned[0]).toMatchObject({ allowAllTools: true, allowedTools: [], spaceId: "space-1", userId: "user-1" });
  });

  it("does not assign when the connector was disabled while the card waited", async () => {
    const { prisma, assigned } = fake({ servers });
    const prepared = await prepare(prisma, { bot_name: "Nereo", connector_name: "Borradores" });
    if (!prepared.ok) throw new Error(prepared.error);
    servers[0] = { id: "s1", name: "Borradores", enabled: false };
    const { prisma: later } = fake({ servers });
    const done = await assignChildConnector({ prisma: later } as never, run, prepared.canonical);
    expect(done).toMatchObject({ error: expect.stringContaining("no longer available") });
    expect(assigned).toHaveLength(0);
  });
});
