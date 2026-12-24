import { Trans } from "@lingui/react/macro";
import { FIRST_MICO_SPAWN_KEY, type Bot, type Me } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { memberSpawnKey, proposeTeam } from "../onboarding/team-catalog";
import type { RpcClient } from "../../lib/rpc";

type Team = Pick<Me, "userId" | "spaceId"> & { leadId: string };
type Profile = Pick<Bot, "id" | "spawnKey" | "agentEngine" | "modelProvider" | "modelId">;

export function usesMainModel(bot: Profile) {
  return !(bot.modelProvider && bot.modelId) && (!bot.agentEngine || bot.agentEngine === "pi");
}

// Team shape alone cannot distinguish a new signup from a disconnected account.
const setupKey = (team: Team) => JSON.stringify(["pendingFree", team.userId, team.spaceId, team.leadId]);
type Owner = Pick<Me, "userId" | "spaceId">;
const ownerKey = (owner: Owner) => JSON.stringify(["pendingFree", owner.userId, owner.spaceId]);
const pending = new Map<string, string>();
export function beginFreeSetup(team: Team) {
  const key = ownerKey(team);
  pending.set(key, team.leadId);
  try { sessionStorage.setItem(key, team.leadId); } catch { /* In-memory setup still works. */ }
}
function pendingSetup(team: Team) {
  const key = ownerKey(team);
  if (pending.has(key)) return pending.get(key) === team.leadId;
  try { return sessionStorage.getItem(key) === team.leadId; } catch { return false; }
}
function endFreeSetup(owner: Owner) {
  const key = ownerKey(owner);
  pending.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
}

const memberKeys = proposeTeam().members.slice(1).map(id => memberSpawnKey(id, false));
export function defaultTeamLead(bots: readonly Profile[]) {
  const lead = bots.find(bot => bot.spawnKey === FIRST_MICO_SPAWN_KEY);
  return lead && usesMainModel(lead) && bots.some(bot => bot.spawnKey && memberKeys.includes(bot.spawnKey))
    ? lead : undefined;
}

export function useChatWelcome(rpc: RpcClient, me: Me | null | undefined, bot: Profile | null | undefined,
  untouched: boolean, refreshBots: () => Promise<unknown>) {
  const attempts = useRef(new Set<string>());
  const key = untouched && bot && me && !(me.needsModel && usesMainModel(bot))
    ? [bot.id, bot.modelProvider, bot.modelId, bot.agentEngine, me.defaultModel].join("|") : null;
  const botId = bot?.id;
  useEffect(() => {
    if (!key || !botId || attempts.current.has(key)) return;
    attempts.current.add(key);
    void Promise.resolve()
      .then(() => rpc.bots.welcome({ botId }))
      .then(({ queued }) => (queued ? refreshBots() : undefined))
      .catch(() => undefined);
  }, [key, botId, rpc, refreshBots]);
}

const delays = [3_000, 10_000, 30_000];

export function useFreeSetup(rpc: RpcClient, team: Team | null, paused: boolean, ready: (me: Me) => void, automatic: boolean,
  account: Pick<Me, "userId" | "spaceId" | "needsModel"> | null | undefined) {
  // A refresh can observe a model connected elsewhere even with no active chat.
  const connectedUser = account?.needsModel === false ? account.userId : undefined;
  const connectedSpace = account?.spaceId;
  useEffect(() => {
    if (connectedUser && connectedSpace) endFreeSetup({ userId: connectedUser, spaceId: connectedSpace });
  }, [connectedUser, connectedSpace]);
  const completed = useRef<string | null>(null);
  const [requested, setRequested] = useState<Team | null>(null);
  const enabled = Boolean(automatic && team && pendingSetup(team)) || Boolean(team && requested?.userId === team.userId &&
    requested.spaceId === team.spaceId && requested.leadId === team.leadId);
  const [retry, setRetry] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const userId = team?.userId, spaceId = team?.spaceId, leadId = team?.leadId;
  useEffect(() => {
    if (!userId || !spaceId || !leadId || paused) {
      if (userId && spaceId && leadId && paused) endFreeSetup({ userId, spaceId });
      completed.current = null;
      setRequested(null);
      return;
    }
    const key = setupKey({ userId, spaceId, leadId });
    if (completed.current === key) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    let resumeAt = Infinity;
    async function connect(expectedUserId: string, expectedSpaceId: string, leadId: string) {
      resumeAt = Infinity;
      setWaiting(false);
      const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) };
      try {
        // Recheck the effective model after Settings, another tab, or a lost response.
        let me = await rpc.me(undefined, options);
        if (signal.aborted || me.userId !== expectedUserId || me.spaceId !== expectedSpaceId) return;
        if (me.needsModel && enabled) {
          await rpc.models.connectFreeMycellios({ expectedUserId, expectedSpaceId }, options);
          me = await rpc.me(undefined, options);
        }
        if (signal.aborted || me.userId !== expectedUserId || me.spaceId !== expectedSpaceId) return;
        if (!me.needsModel) {
          completed.current = key;
          endFreeSetup(me);
          setRequested(null);
          ready(me);
          return;
        }
      } catch { /* No fallback. The person can still edit their draft. */ }
      if (signal.aborted || !enabled) return;
      setWaiting(true);
      const delay = delays[attempt++];
      if (delay !== undefined) timer = setTimeout(() => void connect(expectedUserId, expectedSpaceId, leadId), delay);
      else resumeAt = Date.now() + 30_000;
    }
    void connect(userId, spaceId, leadId);
    const resume = () => {
      if (Date.now() >= resumeAt) void connect(userId, spaceId, leadId);
    };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
    };
  }, [rpc, userId, spaceId, leadId, ready, paused, retry, enabled]);
  return { enabled, waiting, retry: () => { setRequested(team); setRetry(value => value + 1); } };
}

export function FreeSetupNotice({ enabled, waiting, retry, settings }: ReturnType<typeof useFreeSetup> & { settings: () => void }) {
  return (
    <div className="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-3 bg-background px-4 py-2 text-sm">
      {!enabled ? <Button variant="link" size="sm" onClick={retry}><Trans>Connect free AI</Trans></Button> :
      <span role="status" className="text-muted-foreground">
        {waiting ? <Trans>Free AI is unavailable. You can keep writing.</Trans> : <Trans>Connecting free AI. You can start writing.</Trans>}
      </span>}
      {enabled && waiting && <Button variant="link" size="sm" onClick={retry}><Trans>Retry</Trans></Button>}
      <Button variant="link" size="sm" onClick={settings}><Trans>Use my AI subscription</Trans></Button>
    </div>
  );
}
