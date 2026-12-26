import { t } from "@lingui/core/macro";
import type { BotMcpServer, McpServer } from "@mycellios/contracts";
import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { setMcpServerShared } from "./mcp-share";
import { fetchFresh, useSpaceQueries, writeSaved } from "./query";
import { useSpaceRpc } from "./space-rpc";
import { errorText } from "./user-error";

type Access = "none" | "limited" | "full";

export type MicoAccessModel = {
  micos: readonly { id: string; name: string }[];
  accessFor: (botId: string, serverId: string) => Access;
  /** Sharing is the default for Micos without their own assignment. */
  isShared: (serverId: string) => boolean;
  setShared: (serverId: string, shared: boolean) => void;
  ready: boolean;
  error: string | null;
  busyKey: string | null;
  setAllowed: (botId: string, serverId: string, allowed: boolean) => void;
};

function explicitAccess(entry: BotMcpServer | undefined): Access | undefined {
  if (!entry) return undefined;
  if (entry.allowAllTools) return "full";
  return entry.allowedTools.length ? "limited" : "none";
}

export function useMicoAccess(activeBotId?: string): MicoAccessModel {
  const queries = useSpaceQueries();
  const servers = useQuery(queries.mcp.servers.list.queryOptions());
  return useServerMicoAccess(servers, activeBotId);
}

/** The MCP settings page already owns the server query, including its installation poll. */
export function useServerMicoAccess(
  serversQuery: Pick<UseQueryResult<McpServer[]>, "data" | "isSuccess" | "isFetching" | "isError">,
  activeBotId?: string,
): MicoAccessModel {
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const botsOptions = queries.bots.list.queryOptions();
  const botsQuery = useQuery(botsOptions);
  const assignmentsOptions = queries.mcp.assignments.all.queryOptions();
  const assignmentsQuery = useQuery(assignmentsOptions);
  const serversOptions = queries.mcp.servers.list.queryOptions();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const micos = useMemo(() => (botsQuery.data ?? [])
    .filter(bot => !bot.archivedAt)
    .map(bot => ({ id: bot.id, name: bot.name }))
    .sort((a, b) => (a.id === activeBotId ? -1 : b.id === activeBotId ? 1 : a.name.localeCompare(b.name))), [botsQuery.data, activeBotId]);
  const servers = useMemo(
    () => new Map<string, McpServer>(serversQuery.data?.map(server => [server.id, server] as const)),
    [serversQuery.data],
  );
  const assignments = useMemo(
    () => new Map<string, BotMcpServer>(assignmentsQuery.data?.map(entry => [`${entry.botId}:${entry.serverId}`, entry] as const)),
    [assignmentsQuery.data],
  );
  const loadFailed = botsQuery.isError || assignmentsQuery.isError || serversQuery.isError;
  const ready = botsQuery.isSuccess && !botsQuery.isFetching && assignmentsQuery.isSuccess &&
    !assignmentsQuery.isFetching && serversQuery.isSuccess && !serversQuery.isFetching;

  function accessFor(botId: string, serverId: string): Access {
    const server = servers.get(serverId);
    if (!server || !assignmentsQuery.data) return "none";
    return explicitAccess(assignments.get(`${botId}:${serverId}`)) ??
      (server.allMicos && !server.networkId ? "full" : "none");
  }

  async function change(serverId: string, key: string, save: (server: McpServer) => Promise<void>) {
    const shown = servers.get(serverId);
    if (busyRef.current || !ready || !shown) return;
    busyRef.current = true;
    setBusyKey(key);
    setFailure(null);
    try {
      const apply = async () => {
        const current = (await fetchFresh(queryClient, serversOptions)).find(server => server.id === serverId);
        if (!current || current.enabled !== shown.enabled || current.spaceId !== shown.spaceId || current.revision !== shown.revision ||
          current.allMicos !== shown.allMicos || current.accountWide !== shown.accountWide ||
          current.networkId !== shown.networkId) {
          await fetchFresh(queryClient, assignmentsOptions);
          setFailure(t`This item changed since you looked, so the list was updated. Check it and try again.`);
          return;
        }
        await save(current);
      };
      // Serialize settings and marketplace edits within this browser.
      if (navigator.locks) await navigator.locks.request(`mcp-access:${shown.spaceId}`, apply);
      else await apply();
    } catch (error) {
      setFailure(errorText(error, t`Could not update agent access`));
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
  }

  function setAllowed(botId: string, serverId: string, allow: boolean) {
    const access = accessFor(botId, serverId);
    if (allow === (access !== "none") || (allow && !servers.get(serverId)?.enabled)) return;
    const key = `${botId}:${serverId}`;
    void change(serverId, key, async server => {
      const current = await rpc.mcp.assignments.list({ botId });
      const target = current.find(entry => entry.serverId === serverId);
      const publish = (rows: BotMcpServer[]) =>
        writeSaved(queryClient, assignmentsOptions.queryKey, (all) => [
          ...(all ?? []).filter(entry => entry.botId !== botId), ...rows,
        ]);
      if (explicitAccess(target) !== explicitAccess(assignments.get(key))) {
        await publish(current);
        setFailure(t`This item changed since you looked, so the list was updated. Check it and try again.`);
        return;
      }

      if (allow && !server.allMicos && !target) {
        const approved = await rpc.mcp.assignments.approve({ botId, serverId });
        await writeSaved(queryClient, assignmentsOptions.queryKey, (all) => [
          ...(all ?? []).filter(entry => entry.botId !== botId || entry.serverId !== serverId),
          approved,
        ]);
        return;
      }

      await publish(await rpc.mcp.assignments.setAccess({
        botId, serverId, allow, shared: Boolean(server.allMicos),
        expected: target ? { id: target.id, updatedAt: target.updatedAt } : null,
      }));
    });
  }

  function setShared(serverId: string, share: boolean) {
    if ((share && !servers.get(serverId)?.enabled) || servers.get(serverId)?.networkId) return;
    void change(serverId, `shared:${serverId}`, async () => {
      // Only Micos inheriting access need a grant when sharing stops. A denial or
      // limited assignment must survive both directions of this switch.
      const assigned = new Set<string>();
      let botIds: string[] = [];
      if (!share && servers.get(serverId)?.enabled) {
        const [all, bots] = await Promise.all([
          fetchFresh(queryClient, assignmentsOptions), fetchFresh(queryClient, botsOptions),
        ]);
        for (const entry of all) if (entry.serverId === serverId) assigned.add(entry.botId);
        botIds = bots.filter(bot => !bot.archivedAt).map(bot => bot.id);
      }
      const { failed } = await setMcpServerShared(rpc, serverId, share, assigned, botIds);
      await Promise.all([fetchFresh(queryClient, serversOptions), fetchFresh(queryClient, assignmentsOptions)]);
      if (failed.length > 0) setFailure(t`Could not update agent access`);
    });
  }

  return {
    micos, accessFor, isShared: serverId => Boolean(servers.get(serverId)?.allMicos),
    setShared, ready, busyKey, setAllowed,
    error: failure ?? (loadFailed ? t`Could not load MCP servers` : null),
  };
}
