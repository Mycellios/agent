import { Trans } from "@lingui/react/macro";
import type { Me } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { RpcClient } from "../../lib/rpc";

type Team = Pick<Me, "userId" | "spaceId"> & { leadId: string };
const setupKey = (team: Team) => JSON.stringify(["first-team", team.userId, team.spaceId, team.leadId]);

// A reload during an outage should resume setup, without opting existing teams in.
export function markFreeSetup(team: Team) {
  try { localStorage.setItem(setupKey(team), "pending"); } catch { /* Router state still works. */ }
}

export function hasFreeSetup(team: Team, navigation?: Team) {
  if (navigation?.leadId === team.leadId && navigation.spaceId === team.spaceId && navigation.userId === team.userId) return true;
  try { return localStorage.getItem(setupKey(team)) === "pending"; } catch { return false; }
}

const delays = [3_000, 10_000, 30_000];

export function useFreeSetup(rpc: RpcClient, team: Team | null, paused: boolean, ready: (me: Me) => void) {
  const [retry, setRetry] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const userId = team?.userId, spaceId = team?.spaceId, leadId = team?.leadId;
  useEffect(() => {
    if (!userId || !spaceId || !leadId || paused) return;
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
        if (me.needsModel) {
          await rpc.models.connectFreeMycellios({ expectedUserId, expectedSpaceId }, options);
          me = await rpc.me(undefined, options);
        }
        if (signal.aborted || me.userId !== expectedUserId || me.spaceId !== expectedSpaceId) return;
        if (!me.needsModel) {
          try { localStorage.removeItem(setupKey({ ...me, leadId })); } catch { /* Storage disabled. */ }
          ready(me);
          return;
        }
      } catch { /* No fallback. The person can still edit their draft. */ }
      if (signal.aborted) return;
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
  }, [rpc, userId, spaceId, leadId, ready, paused, retry]);
  return { waiting, retry: () => setRetry(value => value + 1) };
}

export function FreeSetupNotice({ waiting, retry, settings }: ReturnType<typeof useFreeSetup> & { settings: () => void }) {
  return (
    <div className="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-3 bg-background px-4 py-2 text-sm">
      <span role="status" className="text-muted-foreground">
        {waiting ? <Trans>Free AI is unavailable. You can keep writing.</Trans> : <Trans>Connecting free AI. You can start writing.</Trans>}
      </span>
      {waiting && <Button variant="link" size="sm" onClick={retry}><Trans>Retry</Trans></Button>}
      <Button variant="link" size="sm" onClick={settings}><Trans>Use my AI subscription</Trans></Button>
    </div>
  );
}
