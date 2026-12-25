import { Trans } from "@lingui/react/macro";
import { FIRST_MICO_SPAWN_KEY, isDeviceModelId, MAGNITUDE_AUTO_MODEL_ID, MANAGED_FREE_MODEL_ID, parsePairedAntseedModelId, type Bot, type LocalModelInfo, type LocalModelsStatus, type Me } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { memberSpawnKey, proposeTeam } from "../onboarding/team-catalog";
import type { RpcClient } from "../../lib/rpc";
import { connectThisComputer, desktopBridge } from "../../lib/desktop";
import { formatModelSize, localModelsBridge, useLocalModels } from "../../lib/local-models";
import type { ChatModelPatch } from "./chat-header-model";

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

export function failedFreeModel(bot: Profile, defaultModel: string | null | undefined, failedModel: string | null | undefined) {
  // Failures before provider dispatch can leave the run without a recorded model.
  return (!bot.agentEngine || bot.agentEngine === "pi") && (failedModel == null || failedModel === MANAGED_FREE_MODEL_ID) &&
    (usesMainModel(bot) ? defaultModel : bot.modelId) === MANAGED_FREE_MODEL_ID;
}

function isConcreteDeviceModel(model: LocalModelInfo) {
  return isDeviceModelId(model.id) && model.id !== MAGNITUDE_AUTO_MODEL_ID && !parsePairedAntseedModelId(model.id);
}

function fitsDeviceSetup(model: LocalModelInfo) {
  return model.fit === "fast" || (model.engine === "magnitude" && model.fit === "slower");
}

function chooseDeviceSetupModel(info: LocalModelsStatus) {
  const standard = info.models.filter(model => !model.engine && isConcreteDeviceModel(model) && fitsDeviceSetup(model));
  const magnitude = info.models.find(model => model.engine === "magnitude" && model.id === info.magnitudeAuto?.modelId &&
    isConcreteDeviceModel(model) && fitsDeviceSetup(model));
  const recommended = standard.find(model => model.id === info.recommended);
  const reusable = (model: LocalModelInfo) => model.installed && model.speed.measured && model.fit === "fast";
  const installed = standard.find(model => model.id === info.loaded && reusable(model)) ?? standard.find(reusable);
  if (installed) return installed;
  if (magnitude && reusable(magnitude)) return magnitude;
  return info.hardware?.tier === "weak" ? magnitude ?? recommended : recommended ?? magnitude;
}

function deviceSetupReady(status: LocalModelsStatus, model: LocalModelInfo) {
  const entry = status.models.find(candidate => candidate.id === model.id && candidate.engine === model.engine);
  return status.supported && status.inspected && !(status.job && !status.job.error) && status.loaded === model.id &&
    entry?.installed && entry.speed.measured && fitsDeviceSetup(entry) &&
    (model.engine !== "magnitude" || (status.magnitudeAuto?.modelId === model.id && status.magnitudeAuto.downloadBytes === 0));
}

export function useDeviceSetup(rpc: RpcClient, me: Me | null | undefined, bot: Bot | null | undefined,
  save: (botId: string, patch: ChatModelPatch) => Promise<void>) {
  const scope = bot && me && JSON.stringify([me.userId, me.spaceId, me.needsModel, me.defaultModel,
    bot.id, bot.modelProvider, bot.modelId, bot.agentEngine, bot.computerMode]);
  const current = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"idle" | "checking" | "installing" | "binding" | "error" | "unsupported">("idle");
  const busy = phase === "checking" || phase === "installing" || phase === "binding";
  const [installing, setInstalling] = useState<string>();
  const { status } = useLocalModels(phase === "installing");
  useLayoutEffect(() => {
    setPhase("idle");
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [scope, rpc]);

  const bridge = localModelsBridge();
  const available = Boolean(scope && bridge && desktopBridge()?.computer?.connect && phase !== "unsupported");
  async function start() {
    if (!available || !bridge || !bot || !me || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setPhase("checking");
    try {
      let info = await bridge.status();
      signal.throwIfAborted();
      if (!info.supported) { setPhase("unsupported"); return; }
      if (info.job && !info.job.error) throw new Error("Busy");
      if (!info.inspected) {
        await bridge.inspect();
        signal.throwIfAborted();
        info = await bridge.status();
      }
      signal.throwIfAborted();
      const model = info.supported && info.inspected ? chooseDeviceSetupModel(info) : undefined;
      if (!model) { setPhase("unsupported"); return; }
      if (info.job && !info.job.error) throw new Error("Busy");
      if (model.installed && model.speed.measured && bridge.warm) {
        await bridge.warm(model.id);
      } else {
        setInstalling(model.id);
        setPhase("installing");
        await bridge.install(model.id);
      }
      signal.throwIfAborted();
      const ready = await bridge.status();
      signal.throwIfAborted();
      if (!deviceSetupReady(ready, model)) throw new Error("Model not ready");
      setPhase("binding");
      // A download can outlive the original chat, account or model selection.
      const [account, profiles] = await Promise.all([rpc.me(), rpc.bots.list()]);
      signal.throwIfAborted();
      const active = profiles.find(candidate => candidate.id === bot.id);
      if (account.userId !== me.userId || account.spaceId !== me.spaceId || account.needsModel !== me.needsModel ||
          account.defaultModel !== me.defaultModel || !active || active.spaceId !== me.spaceId || active.archivedAt ||
          active.agentEngine !== bot.agentEngine || active.modelId !== bot.modelId || active.modelProvider !== bot.modelProvider ||
          active.computerMode !== bot.computerMode) throw new Error("Chat changed");
      // Never move a Mico from a different PC or bypass Desktop consent.
      await connectThisComputer(bot.id);
      signal.throwIfAborted();
      // Desktop consent can leave time for another chat to switch the loaded model.
      const confirmed = await bridge.status();
      signal.throwIfAborted();
      if (!deviceSetupReady(confirmed, model)) throw new Error("Model not ready");
      const bound = await rpc.bots.setComputer({ botId: bot.id, mode: "dedicated" });
      signal.throwIfAborted();
      if (bound.id !== bot.id || bound.spaceId !== me.spaceId || bound.computerMode !== "dedicated" ||
          bound.modelId !== bot.modelId || bound.modelProvider !== bot.modelProvider || bound.agentEngine !== bot.agentEngine)
        throw new Error("Chat changed");
      await save(bot.id, { agentEngine: "pi", nativeConfig: null, modelProvider: "device", modelId: model.id, thinkingLevel: null });
      if (!signal.aborted) setPhase("idle");
    } catch {
      if (!signal.aborted) setPhase("error");
    } finally {
      if (current.current === controller) current.current = null;
    }
  }
  async function cancel() {
    if (phase !== "installing" || !current.current || !bridge?.cancel) return;
    const controller = current.current;
    controller.abort();
    try { await bridge.cancel(); } catch { /* Never assign after cancellation. */ }
    if (current.current === controller || !current.current) setPhase("idle");
  }
  const job = phase === "installing" && status?.job?.modelId === installing && !status?.job?.error ? status?.job : undefined;
  return { phase, available, busy, start, cancel, job, cancellable: phase === "installing" && Boolean(bridge?.cancel) };
}

export function FreeSetupNotice({ enabled, waiting, retry, settings, device, connectedFailure = false }:
  ReturnType<typeof useFreeSetup> & { settings: () => void; device: ReturnType<typeof useDeviceSetup>; connectedFailure?: boolean }) {
  const offer = device.available && (connectedFailure || !enabled || waiting);
  const job = device.job;
  return (
    <div className="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-background px-4 py-2 text-sm">
      {device.busy ? <>
        <span role="status" className="text-muted-foreground tabular-nums">
          {device.phase === "checking" ? <Trans>Checking your PC…</Trans> :
            job && (job.phase === "download" || job.phase === "engine") && job.total > 0 ?
              <><Trans>Downloading…</Trans> {job.downloaded ? formatModelSize(job.downloaded) : "0 MB"} / {formatModelSize(job.total)}</> :
              job?.phase === "verify" ? <Trans>Checking the download…</Trans> :
              job?.phase === "measure" ? <Trans>Measuring its speed on this PC…</Trans> :
              <Trans>Starting AI on this computer…</Trans>}
        </span>
        {device.cancellable && <Button variant="link" size="sm" onClick={device.cancel}><Trans>Cancel</Trans></Button>}
      </> : <>
        <span role="status" className="text-muted-foreground">
          {device.phase === "error" ? <Trans>Could not start AI on this computer.</Trans> :
            device.phase === "unsupported" ? <Trans>No fast model is available for this computer.</Trans> :
            offer ? (connectedFailure || waiting ? <Trans>Free AI is unavailable. We’ll download what you need.</Trans> :
              <Trans>We’ll download what you need.</Trans>) :
            connectedFailure || waiting ? <Trans>Free AI is unavailable. You can keep writing.</Trans> :
            enabled ? <Trans>Connecting free AI. You can start writing.</Trans> : null}
        </span>
        {offer && <Button size="sm" onClick={device.start}>
          {device.phase === "error" ? <Trans>Try again on this computer</Trans> : <Trans>Start on this computer</Trans>}
        </Button>}
        {!connectedFailure && (!enabled || waiting) && <Button variant="link" size="sm" onClick={retry}>
          {enabled ? <Trans>Retry</Trans> : <Trans>Connect free AI</Trans>}
        </Button>}
        <Button variant="link" size="sm" onClick={settings}><Trans>Use my AI subscription</Trans></Button>
      </>}
    </div>
  );
}
