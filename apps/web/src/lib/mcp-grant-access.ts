import type { RpcClient } from "./rpc";

/** Grants a newly created MCP server to the chosen agents. Each grant is one
    server-side upsert, so an agent's other servers are never rewritten from a
    stale client snapshot. Returns the agents that could not get access. */
export async function grantNewMcpServerAccess(
  client: RpcClient,
  serverId: string,
  botIds: readonly string[],
): Promise<string[]> {
  const results = await Promise.allSettled(
    botIds.map((botId) => client.mcp.assignments.approve({ botId, serverId })),
  );
  return botIds.filter((_, index) => results[index]?.status === "rejected");
}
