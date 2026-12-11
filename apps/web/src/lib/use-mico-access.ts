import { t } from "@lingui/core/macro";
import type { BotMcpServer } from "@mycellios/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useSpaceQueries, writeSaved } from "./query";
import { useSpaceRpc } from "./space-rpc";
import { errorText } from "./user-error";

/** Which Micos may use which MCP servers, as the app's own page shows and changes it. */
export type MicoAccessModel = {
  micos: readonly { id: string; name: string }[];
  isAllowed: (botId: string, serverId: string) => boolean;
  /** Everything is read, so a change cannot overwrite a Mico's other servers from a stale list. */
  ready: boolean;
  error: string | null;
  /** `<botId>:<serverId>` of the change being saved. */
  busyKey: string | null;
  setAllowed: (botId: string, serverId: string, allowed: boolean) => void;
};

/**
 * The per-Mico access of MCP servers, reusing the assignments that MCP servers already edits:
 * allowing is one server-side upsert (the Mico gets every tool), removing rewrites that Mico's list from a
 * fresh read, exactly as MCP servers does. Nothing here grants access unless the person turns it on.
 */
export function useMicoAccess(activeBotId?: string): MicoAccessModel {
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const assignmentsOptions = queries.mcp.assignments.all.queryOptions();
  const assignmentsQuery = useQuery(assignmentsOptions);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // The state above re-renders the switches; this ref stops a second click that lands before that render.
  const busyRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const assignments = assignmentsQuery.data;
  const micos = useMemo(() => (botsQuery.data ?? [])
    .filter(bot => !bot.archivedAt)
    .map(bot => ({ id: bot.id, name: bot.name }))
    .sort((a, b) => (a.id === activeBotId ? -1 : b.id === activeBotId ? 1 : a.name.localeCompare(b.name))), [botsQuery.data, activeBotId]);
  const allowed = useMemo(() => new Set((assignments ?? []).map(entry => `${entry.botId}:${entry.serverId}`)), [assignments]);
  const loadFailed = botsQuery.isError || assignmentsQuery.isError;

  async function setAllowed(botId: string, serverId: string, allow: boolean) {
    if (busyRef.current || !assignmentsQuery.isSuccess) return;
    busyRef.current = true;
    const key = `${botId}:${serverId}`;
    setBusyKey(key);
    setFailure(null);
    try {
      if (allow) {
        const approved = await rpc.mcp.assignments.approve({ botId, serverId });
        await writeSaved(queryClient, assignmentsOptions.queryKey, (all: BotMcpServer[] | undefined) => [
          ...(all ?? []).filter(entry => !(entry.botId === botId && entry.serverId === serverId)), approved,
        ]);
      } else {
        // replace() overwrites a Mico's whole list, so it starts from the stored one, not from this screen's copy.
        const current = (await rpc.mcp.assignments.list({ botId })).filter(entry => entry.serverId !== serverId);
        const updated = await rpc.mcp.assignments.replace({
          botId,
          assignments: current.map(entry => ({ serverId: entry.serverId, allowAllTools: entry.allowAllTools, allowedTools: entry.allowedTools })),
        });
        await writeSaved(queryClient, assignmentsOptions.queryKey, (all: BotMcpServer[] | undefined) => [
          ...(all ?? []).filter(entry => entry.botId !== botId), ...updated,
        ]);
      }
    } catch (error) {
      setFailure(errorText(error, t`Could not update agent access`));
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
  }

  return {
    micos,
    isAllowed: (botId, serverId) => allowed.has(`${botId}:${serverId}`),
    ready: assignmentsQuery.isSuccess && !assignmentsQuery.isFetching,
    error: failure ?? (loadFailed ? t`Could not load MCP servers` : null),
    busyKey,
    setAllowed: (botId, serverId, allow) => void setAllowed(botId, serverId, allow),
  };
}
