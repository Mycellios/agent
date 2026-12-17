import type { McpServer } from "@mycellios/contracts";
import type { RpcClient } from "./rpc";

/**
 * Shares a connector with every Mico, or stops sharing it. Stopping first gives each Mico that
 * could use it through the share its own assignment, so turning "All Micos" off never takes
 * the connector away from anyone; the person then removes the ones they do not want. If an
 * assignment fails nothing changes and the failed Micos are returned.
 */
export async function setMcpServerShared(
  client: RpcClient,
  serverId: string,
  allMicos: boolean,
  assignedBotIds: ReadonlySet<string>,
  botIds: readonly string[],
): Promise<{ server: McpServer | null; failed: string[] }> {
  if (!allMicos) {
    const missing = botIds.filter((botId) => !assignedBotIds.has(botId));
    const results = await Promise.allSettled(
      missing.map((botId) => client.mcp.assignments.approve({ botId, serverId })),
    );
    const failed = missing.filter((_, index) => results[index]?.status === "rejected");
    if (failed.length > 0) return { server: null, failed };
  }
  return { server: await client.mcp.servers.share({ id: serverId, allMicos }), failed: [] };
}
