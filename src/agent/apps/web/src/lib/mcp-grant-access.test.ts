import { beforeEach, expect, it, vi } from "vitest";
import { grantNewMcpServerAccess } from "./mcp-grant-access";
import type { RpcClient } from "./rpc";

const assignments = { approve: vi.fn(), replace: vi.fn() };
const client = { mcp: { assignments } } as unknown as RpcClient;

beforeEach(() => {
  assignments.approve.mockReset().mockResolvedValue({});
  assignments.replace.mockReset().mockResolvedValue([]);
});

it("adds the new server to each chosen agent without rewriting the agent's other servers", async () => {
  await expect(grantNewMcpServerAccess(client, "srv_new", ["bot_1", "bot_2"])).resolves.toEqual([]);
  expect(assignments.approve).toHaveBeenCalledTimes(2);
  expect(assignments.approve).toHaveBeenCalledWith({ botId: "bot_1", serverId: "srv_new" });
  expect(assignments.approve).toHaveBeenCalledWith({ botId: "bot_2", serverId: "srv_new" });
  // A whole-list replace from a stale snapshot could drop servers granted elsewhere meanwhile.
  expect(assignments.replace).not.toHaveBeenCalled();
});

it("reports the agents that could not get access and still tries the others", async () => {
  assignments.approve.mockImplementation(async ({ botId }: { botId: string }) => {
    if (botId === "bot_archived") throw new Error("not found");
    return {};
  });
  await expect(
    grantNewMcpServerAccess(client, "srv_new", ["bot_archived", "bot_2"]),
  ).resolves.toEqual(["bot_archived"]);
  expect(assignments.approve).toHaveBeenCalledWith({ botId: "bot_2", serverId: "srv_new" });
});

it("does nothing when no agent was chosen", async () => {
  await expect(grantNewMcpServerAccess(client, "srv_new", [])).resolves.toEqual([]);
  expect(assignments.approve).not.toHaveBeenCalled();
});
