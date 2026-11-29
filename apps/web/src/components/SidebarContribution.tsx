import { startContributionGrowth, stopContributionGrowth } from "../lib/contribution-growth";
import { useWalletBurst } from "../lib/use-wallet-burst";
import "./contribution.css";
import { ContributionSpinner } from "./ContributionSpinner";
import { useLingui } from "@lingui/react/macro";
import { Button, Switch } from "@mycellios/ui-web";
import { LoaderCircle, Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { fetchAuthCapabilities } from "../lib/auth-capabilities";
import { desktopBridge } from "../lib/desktop";
import { rpc } from "../lib/rpc";
import { BrowserContributionControl } from "./BrowserContributionControl";
import { ContributionPowerPicker } from "./ContributionPower";
import { ContributionDevice } from "./ContributionDevice";
import type { ContributionPower, DesktopRuntimeSetupProgress, DesktopRuntimeSetupStage } from "@mycellios/contracts";
import { setContributionActivity } from "../lib/contribution-activity";

/** Desktop's refusal for a page that is not the official Mycellios app (apps/desktop main.ts). */
/** An identity whose program or service is missing; older Desktops report only the program. */
function needsRepair(local: { enrolled: boolean; installed: boolean; repairable?: boolean }) {
  return local.enrolled && (local.repairable ?? !local.installed);
}

function isOfficialPageRefusal(cause: unknown) {
  return cause instanceof Error && cause.message.includes("Contribution requires the Mycellios application");
}


type Status = Awaited<ReturnType<typeof rpc.models.contributionStatus>>;

/** Shared sidebar; starting compute is an explicit user action, never an effect. */
export function SidebarContribution({ mini = false, activationLabel, expanded = false }: { mini?: boolean; activationLabel?: string; expanded?: boolean }) {
  const { t, i18n } = useLingui();
  const desktop = desktopBridge();
  const runtime = desktop?.runtime;
  const [node, setNode] = useState<Status | null>(null);
  const [requested, setRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [burst, playBurst] = useWalletBurst();
  const [powerBusy, setPowerBusy] = useState(false);
  const [powerFailed, setPowerFailed] = useState(false);
  /** The level just clicked, shown until the server answers with its own target. */
  const [requestedPower, setRequestedPower] = useState<ContributionPower | null>(null);
  const [error, setError] = useState(false);
  /** Desktop is installing or repairing the runtime (one elevated run); it takes minutes. */
  const [installing, setInstalling] = useState(false);
  /** The stage Desktop reports for that setup; older Desktops report none. */
  const [setupStage, setSetupStage] = useState<DesktopRuntimeSetupProgress | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [needsIdentity, setNeedsIdentity] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [accountUnavailable, setAccountUnavailable] = useState(false);
  const [upgradeAvailable, setUpgradeAvailable] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeFailed, setUpgradeFailed] = useState(false);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [updatesFailed, setUpdatesFailed] = useState(false);
  const updatesLabelId = useId();
  const [supported, setSupported] = useState(Boolean(runtime));
  const mounted = useRef(true);
  const reading = useRef(false);
  const operating = useRef(false);
  const revision = useRef(0);
  const indicator = useRef(Symbol("contribution"));
  async function refresh() {
    if (!runtime || reading.current || operating.current) return;
    const epoch = revision.current;
    reading.current = true;
    try {
      // A local/password-only server cannot authorize the cloud contributor.
      // The Desktop runtime belongs to its linked account, not this Dev login.
      const capabilities = await fetchAuthCapabilities();
      if (!capabilities.sso) {
        if (mounted.current && epoch === revision.current) { setAccountUnavailable(true); setNode(null); setError(false); }
        return;
      }
      let local: Awaited<ReturnType<typeof runtime.status>>;
      try { local = await runtime.status(); }
      catch (cause) {
        // Desktop runs the contributor only for the official Mycellios page; another server
        // (self-hosted or a local preview) is refused every time, so offer the browser path.
        if (!isOfficialPageRefusal(cause)) throw cause;
        if (mounted.current && epoch === revision.current) { setAccountUnavailable(true); setNode(null); setError(false); }
        return;
      }
      if (mounted.current && epoch === revision.current) setAccountUnavailable(false);
      const missingRuntime = needsRepair(local);
      if (mounted.current && epoch === revision.current) {
        setSupported(local.supported);
        setNeedsIdentity(!missingRuntime && local.installed && local.enrolled && !local.nodeId);
        // A Desktop that can repair it reinstalls the runtime on the next click instead.
        setIncomplete(missingRuntime && !runtime.repair);
        setUpgradeAvailable(Boolean(local.upgradeAvailable && runtime.upgrade));
      }
      const value = !missingRuntime && local.nodeId ? await rpc.models.contributionStatus({ nodeId: local.nodeId }) : null;
      if (mounted.current && epoch === revision.current) { setNode(value); setError(false); }
    } catch { if (mounted.current && epoch === revision.current) setError(true); }
    finally { reading.current = false; }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10_000);
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    return () => { mounted.current = false; window.clearInterval(timer); window.removeEventListener("focus", focus); };
  }, [runtime]);
  // While Desktop installs, read only its reported stage; the setup itself started from a click.
  useEffect(() => {
    if (!installing || !runtime) { setSetupStage(null); return; }
    let current = true;
    const read = async () => {
      try {
        const local = await runtime.status();
        if (current) setSetupStage(local.installing ? local.setup ?? null : null);
      } catch { /* Keep the last stage; the setup's own result decides success. */ }
    };
    void read();
    const timer = window.setInterval(() => { void read(); }, 1_500);
    return () => { current = false; window.clearInterval(timer); };
  }, [installing, runtime]);
  async function toggle() {
    if (busy || operating.current || accountUnavailable) return;
    if (!runtime || !supported) return;
    const action = node?.enabled === true ? "pause" : "resume";
    revision.current++; operating.current = true;
    setRequested(true); setBusy(true); setError(false); setSetupFailed(false);
    let settingUp = false;
    try {
      if (!(await fetchAuthCapabilities()).sso) {
        if (mounted.current) { setAccountUnavailable(true); setNode(null); }
        return;
      }
      let local = await runtime.status();
      // A verification click stays read-only even if another process has already
      // published the identity. Starting compute always needs a separate click.
      let verifyingOnly = needsIdentity || (local.enrolled && !local.nodeId);
      if (needsRepair(local)) {
        if (!runtime.repair) {
          if (mounted.current) { setIncomplete(true); setNode(null); }
          return;
        }
        // The identity stayed but the program is gone: reinstall it and resume that same
        // identity with a fresh pairing from this account, then start as asked.
        const grant = await rpc.models.contributionEnrollment();
        settingUp = true; if (mounted.current) setInstalling(true);
        local = await runtime.repair(grant);
        settingUp = false; if (mounted.current) setInstalling(false);
        verifyingOnly = false;
      }
      if (needsIdentity && !local.enrolled) throw new Error("The existing runtime identity is unavailable");
      if (!local.enrolled) {
        const grant = await rpc.models.contributionEnrollment();
        settingUp = true; if (mounted.current) setInstalling(true);
        local = await runtime.enroll(grant);
        settingUp = false; if (mounted.current) setInstalling(false);
      }
      else if (!local.nodeId && runtime.identify) local = await runtime.identify();
      if (!local.nodeId) throw new Error("Identity unavailable");
      if (mounted.current) setNeedsIdentity(false);
      // Never toggle stale state or replay a command whose result is uncertain.
      const current = await rpc.models.contributionStatus({ nodeId: local.nodeId });
      if (verifyingOnly || current.pending || current.enabled === (action === "resume")) {
        if (mounted.current) setNode(current);
        window.dispatchEvent(new Event("mycellios:contribution-changed"));
        return;
      }
      const next = await rpc.models.contributionControl({ nodeId: local.nodeId, action });
      if (mounted.current) setNode(next);
      window.dispatchEvent(new Event("mycellios:contribution-changed"));
    } catch { if (mounted.current) { setError(true); setSetupFailed(settingUp); } }
    finally { operating.current = false; if (mounted.current) { setBusy(false); setInstalling(false); } }
  }
  /** Changes the power level through the node's owner limits; one command at a time. */
  async function setPower(level: ContributionPower) {
    if (!node?.nodeId || powerBusy || operating.current) return;
    operating.current = true; setPowerBusy(true); setPowerFailed(false); setRequestedPower(level);
    try {
      const next = await rpc.models.contributionPower({ nodeId: node.nodeId, level });
      if (mounted.current) setNode(next);
    } catch { if (mounted.current) setPowerFailed(true); }
    finally { operating.current = false; if (mounted.current) { setPowerBusy(false); setRequestedPower(null); } }
  }
  /**
   * The owner's explicit consent for verified updates of their own computers. It never
   * installs a package: the server sends one signed component update when the node is idle.
   */
  async function setAutoUpdate(enabled: boolean) {
    if (!node?.nodeId || updatesBusy || operating.current) return;
    operating.current = true; setUpdatesBusy(true); setUpdatesFailed(false);
    try {
      const next = await rpc.models.contributionAutoUpdate({ nodeId: node.nodeId, enabled });
      if (mounted.current) setNode(next);
    } catch { if (mounted.current) setUpdatesFailed(true); }
    finally { operating.current = false; if (mounted.current) setUpdatesBusy(false); }
  }
  /** One-time, explicit lift of an older runtime to signed automatic updates. */
  async function upgradeRuntime() {
    if (!runtime?.upgrade || upgrading || operating.current) return;
    revision.current++; operating.current = true;
    setUpgrading(true); setUpgradeFailed(false);
    try {
      const local = await runtime.upgrade();
      if (mounted.current) setUpgradeAvailable(Boolean(local.upgradeAvailable));
    } catch { if (mounted.current) setUpgradeFailed(true); }
    finally { operating.current = false; if (mounted.current) setUpgrading(false); }
  }
  const waiting = Boolean(node?.pending);
  const active = node?.enabled === true;
  const hasError = !incomplete && (error || Boolean(node?.rejected));
  // Stopping must always stay possible: after a rejected command or a failed read,
  // a click on a running contributor sends a pause (toggle re-reads the current
  // state first). Starting again after an error still only refreshes.
  const retryPause = hasError && active;
  const confirmedActive = Boolean(runtime) && supported && active && node?.connected === true && !hasError && !incomplete && !accountUnavailable && !needsIdentity;
  useEffect(() => {
    const key = indicator.current;
    setContributionActivity(key, !expanded && confirmedActive);
    return () => { setContributionActivity(key, false); };
  }, [confirmedActive, expanded]);
  const idleLabel = activationLabel ?? t`Earn credits`;
  const shortLabel = t`Earn with your computer`;
  const unavailable = !runtime || !supported || incomplete || accountUnavailable;
  const label = busy ? needsIdentity ? t`Verifying this computer…` : installing ? t`Installing on this computer…` : t`Setting up contribution…`
    : needsIdentity ? t`Verify this computer` : hasError && !retryPause ? t`Retry`
    : waiting ? t`Waiting for this computer…` : active ? t`Pause contribution` : idleLabel;
  const stageNames: Record<DesktopRuntimeSetupStage, string> = {
    "downloading-runtime": t`Downloading the runtime`,
    verifying: t`Verifying the download`,
    "awaiting-approval": t`Waiting for your approval`,
    "installing-runtime": t`Installing the runtime`,
    "preparing-system": t`Preparing system components`,
    pairing: t`Linking this computer to your account`,
    "starting-service": t`Starting the contribution service`,
    "downloading-gpu": t`Downloading GPU support`,
    "installing-gpu": t`Installing GPU support`,
    "checking-gpu": t`Testing the GPU`,
    finishing: t`Finishing setup`,
  };
  const stage = installing && setupStage && setupStage.stage in stageNames ? setupStage : null;
  // A percent appears only when Desktop measured one (bytes of a download), never an estimate.
  const stagePercent = stage && typeof stage.percent === "number" && Number.isInteger(stage.percent) && stage.percent >= 0 && stage.percent <= 100 ? stage.percent : null;
  const stagePercentText = stagePercent === null ? null : new Intl.NumberFormat(i18n.locale, { style: "percent", maximumFractionDigits: 0 }).format(stagePercent / 100);
  const detail = accountUnavailable ? t`Contribute in your browser while this page stays open.`
    : incomplete ? t`The local contribution runtime is missing.`
    : needsIdentity ? error ? t`Could not verify this computer. Try again or open the dashboard.` : t`Verify the existing installation before contributing.`
    : installing && stage?.stage === "awaiting-approval" ? t`Accept the administrator prompt. Setup asks for it only once.`
    : installing && stage ? t`This takes a few minutes. You can keep using your computer.`
    : installing ? t`This takes a few minutes. Accept the Windows prompt if it appears.`
    : hasError && setupFailed ? t`The installation did not finish. Your data was kept. Try again.`
    : hasError ? t`Could not confirm contribution. Try again or open the dashboard.`
    : !runtime || !supported ? t`Use this browser to contribute while the page stays open.`
    : node && !node.connected ? t`Computer offline. Waiting for reconnection.`
    : active ? t`Credits are added after the network verifies your work.`
    : t`Share this computer’s resources and earn credits for verified work.`;
  const spinning = busy || (waiting && !hasError);
  const actionClass = `${!expanded ? "rk-contribution-button " : ""}h-auto min-h-9 min-w-0 justify-start gap-2.5 px-2.5 py-1 text-start text-xs font-medium`;
  const walletState = hasError ? "failed" : confirmedActive ? "live" : spinning || active ? "connecting" : "idle";
  const controls = <div data-testid="contribution-control" data-active={confirmedActive ? "true" : "false"} data-state={walletState} data-burst={burst || undefined} className={mini ? "shrink-0 px-2 py-1" : "rk-contribution-control min-w-0 max-w-full"}>
    <div className="flex min-w-0 items-center">
    <Button variant="ghost" className={actionClass}
      onClick={event => { if (active) stopContributionGrowth(); else if (!hasError && !needsIdentity) { startContributionGrowth(event.currentTarget); playBurst(); } if (hasError && !needsIdentity && !retryPause) void refresh(); else void toggle(); }} disabled={unavailable || busy || (waiting && !hasError)} aria-label={label} title={unavailable ? t`Available on Desktop` : mini ? `${label}. ${detail}` : detail}>
      {!mini && <span className="rk-wallet-live" aria-hidden />}
      {!mini && <span className="min-w-0 flex-1 text-start"><span className="block text-sm">{expanded ? (label === idleLabel ? shortLabel : label) : busy || waiting ? (node?.pending === "pause" ? t`Pausing…` : installing ? t`Installing…` : t`Connecting…`) : confirmedActive ? t`Earning credits` : t`Earn credits`}</span><span className="block text-[11px] text-muted-foreground">{hasError && !retryPause ? t`Retry` : needsIdentity ? t`Verify this computer` : active ? t`Pause` : t`Share computing power with the network`}</span></span>}
      <span className={mini ? "rk-contribution-play rk-contribution-play-mini" : "rk-contribution-play"}>{spinning ? <ContributionSpinner /> : (hasError && !retryPause) || needsIdentity ? <RefreshCw size={22} className="size-5" aria-hidden /> : active ? <Pause size={22} className="size-5" fill="currentColor" strokeWidth={0} aria-hidden /> : <Play size={22} className="size-5 ms-0.5" aria-hidden />}</span>
    </Button>
    </div>
    {!mini && !unavailable && !expanded && active && node?.device && <ContributionDevice kind={node.device.kind} name={node.device.name} />}
    {/* Only a server that reports the node's power level can change it; an older one omits it. */}
    {!mini && !unavailable && !expanded && node?.nodeId && node.power !== undefined && (
      // While a change is on its way the bar shows the level asked for; the node's own
      // report replaces it once it restarts with the new limits.
      <ContributionPowerPicker value={(powerBusy ? requestedPower : node.powerPending ? node.powerTarget : null) ?? node.power ?? null}
        onChange={level => void setPower(level)}
        disabled={powerBusy || Boolean(node.powerPending) || Boolean(node.pending)}
        note={powerBusy || node.powerPending ? t`Applying…` : undefined}
        error={powerFailed || node.powerRejected ? t`The power level could not be changed. Try again.` : undefined} />
    )}
    {/* Only a computer that carries the signed updater can update itself; older ones keep the one-time update below. */}
    {!mini && !unavailable && !expanded && node?.nodeId && node.updates?.runtime === "ready" && (
      <div className="rk-updates" data-testid="contribution-updates">
        <div className="rk-updates-row">
          <span id={updatesLabelId} className="rk-wallet-label">{t`Automatic updates`}</span>
          <Switch size="sm" aria-labelledby={updatesLabelId} checked={node.updates.automatic === true}
            disabled={updatesBusy || node.updates.automatic === null}
            onCheckedChange={(checked: boolean) => { void setAutoUpdate(checked); }} />
        </div>
        <p role={updatesFailed ? "alert" : undefined} className={`text-[11px] ${updatesFailed ? "text-destructive" : "text-muted-foreground"}`}>
          {updatesFailed ? t`Automatic updates could not be changed. Try again.`
            : node.updates.automatic === null ? t`Automatic updates are not available right now.`
            : node.updates.updating ? t`Installing a verified update…`
            : node.updates.failed ? t`The update did not finish. This computer keeps its current version.`
            : node.updates.automatic && !node.updates.available ? t`On. No verified update is published yet.`
            : node.updates.automatic ? t`Signed updates install when this computer is idle.`
            : t`Install signed updates when your computers are idle. Applies to all your computers.`}
        </p>
      </div>
    )}
    {!mini && unavailable && <p className="px-2 text-[11px] text-muted-foreground">{t`Available on Desktop`}</p>}
    {/* A computer the server reports with the signed updater never needs the package hop. */}
    {!mini && !unavailable && upgradeAvailable && node?.updates?.runtime !== "ready" && (
      <div className="px-2 pb-1">
        <Button variant="outline" size="sm" className="h-auto min-h-8 w-full justify-start gap-1.5 px-2 py-1 text-start text-xs" onClick={() => { void upgradeRuntime(); }} disabled={upgrading || busy}>
          {upgrading ? <LoaderCircle size={16} className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw size={16} className="size-4" aria-hidden />}
          <span className="min-w-0 flex-1">{upgrading ? t`Updating this computer…` : t`Update this computer`}</span>
        </Button>
        <p role={upgradeFailed ? "alert" : undefined} className={`pt-1 text-[11px] ${upgradeFailed ? "text-destructive" : "text-muted-foreground"}`}>
          {upgradeFailed ? t`The update did not finish. This computer keeps its current version.` : t`A one-time update. Afterwards this computer updates itself.`}
        </p>
      </div>
    )}
    {!mini && !unavailable && (hasError || (requested && (busy || needsIdentity)) || (expanded && active) || waiting) && (
      <div className="px-2 pb-1 text-[11px]">
        {stage && !hasError && (
          <div data-testid="contribution-setup-stage" data-stage={stage.stage}>
            <p className="rk-setup-stage" aria-live="polite">
              <span className="rk-setup-stage-name">{stageNames[stage.stage]}</span>
              {stagePercentText && <span className="rk-setup-stage-percent">{stagePercentText}</span>}
            </p>
            {stagePercent !== null && (
              <div className="rk-setup-bar" role="progressbar" aria-label={stageNames[stage.stage]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={stagePercent}>
                <span style={{ width: `${stagePercent}%` }} />
              </div>
            )}
          </div>
        )}
        <p role={hasError ? "alert" : "status"} className={hasError ? "text-destructive" : "text-muted-foreground"}>{detail}</p>
      </div>
    )}
  </div>;
  return unavailable ? <BrowserContributionControl mini={mini} /> : controls;
}
