import { Trans, useLingui } from "@lingui/react/macro";
import { isBelowDesktopMinimum, productBrand, type DesktopUpdateState } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { UpdateNotice } from "./UpdateNotice";
import { fetchAuthCapabilities, loadAuthCapabilities } from "../lib/auth-capabilities";
import { desktopBridge } from "../lib/desktop";
import { canRestartDesktop, canShowDesktopUpdate, desktopUpdateHasCall, endDesktopUpdateCall } from "../lib/desktop-update-work";
import { playUpdateMycelium } from "../lib/update-mycelium";

const UPDATE_DISK_SPACE_MESSAGE = "Free at least 6 GB of disk space before restarting to update.";
const ANOTHER_UPDATE_MESSAGE = "Another update is still running. Keep using Mycellios and finish that installation before retrying.";
/** The sidebar copy is one line; longer reasons stay in the tooltip and settings. */
const SIDEBAR_REASON_MAX_LENGTH = 48;
/** How often a long-running Desktop session rereads the server's minimum version. */
const MINIMUM_VERSION_REFRESH_MS = 6 * 60 * 60 * 1000;
/** "Not now" hides a required update for this long, so unsaved work can be finished. */
export const REQUIRED_UPDATE_SNOOZE_MS = 60 * 60 * 1000;

/** The server's minimum Desktop version, read at start and again every few hours. */
function useDesktopMinimumVersion(enabled: boolean) {
  const [minimum, setMinimum] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(first: boolean) {
      try {
        const capabilities = await (first ? fetchAuthCapabilities() : loadAuthCapabilities());
        if (!stopped) setMinimum(capabilities.desktopMinimumVersion ?? null);
      } catch {
        // An unreachable server keeps the last known minimum; it never invents one.
      } finally {
        if (!stopped) timer = setTimeout(() => void read(false), MINIMUM_VERSION_REFRESH_MS);
      }
    }
    void read(true);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [enabled]);
  return minimum;
}

function updateRequiresAttention(state: DesktopUpdateState | null) {
  return Boolean(state?.availableVersion && ["available", "downloading", "ready", "checking", "error"].includes(state.phase));
}

/** Both native restart controllers feed the same pending-update presentation. */
function observedUpdateState(state: DesktopUpdateState): DesktopUpdateState {
  if (state.installPending || !state.relaunchPending || (state.phase !== "ready" && !state.updateQueued)) return state;
  return { ...state, installPending: true, restartMode: "whenIdle",
    waitingFor: state.relaunchWaitingFor === "unsaved_work" ? "unsaved_work" : "local_work" };
}

function canScheduleDownload(state: DesktopUpdateState) {
  return state.canQueueUpdate === true && Boolean(state.availableVersion) &&
    (state.phase === "available" || state.phase === "downloading");
}

function useDesktopUpdates() {
  const { t } = useLingui();
  const bridge = desktopBridge()?.update;
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmedCheck, setConfirmedCheck] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [safeToInterrupt, setSafeToInterrupt] = useState(false);
  const [callActive, setCallActive] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);
  const minimumVersion = useDesktopMinimumVersion(Boolean(bridge));
  const required = Boolean(
    minimumVersion && state && isBelowDesktopMinimum(state.currentVersion, minimumVersion),
  );
  const checkedForMinimum = useRef<string | null>(null);
  const chatWindow = desktopBridge()?.chatWindow;
  useEffect(() => {
    const onPrepare = bridge?.onPrepare ?? chatWindow?.onPrepare;
    return onPrepare?.(canRestartDesktop);
  }, [bridge, chatWindow]);

  useEffect(() => {
    if (!bridge) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const started = revision.current;
      try {
        const next = observedUpdateState(await bridge!.state());
        if (!stopped && started === revision.current) {
          setSafeToInterrupt(updateRequiresAttention(next) && canShowDesktopUpdate());
          setCallActive(desktopUpdateHasCall());
          setState((current) =>
            current &&
            Object.entries(next).every(
              ([key, value]) => current[key as keyof DesktopUpdateState] === value,
            )
              ? current
              : next,
          );
        }
      } catch {
        // A disappearing bridge during shutdown should not interrupt the app.
      } finally {
        if (!stopped) timer = setTimeout(refresh, 2_000);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [bridge]);

  async function act(action: "check" | "download" | "install" | "forceInstall" | "cancelInstall" | "restartWhenIdle" | "installWhenIdle" | "cancelRestart") {
    if (!bridge || pending.current) return;
    pending.current = true;
    revision.current++;
    setBusy(true);
    setError(null);
    if (action === "forceInstall" && desktopUpdateHasCall()) endDesktopUpdateCall();
    if (action === "check") setConfirmedCheck(null);
    try {
      if (action === "forceInstall" && canRestartDesktop()) await playUpdateMycelium(document.activeElement);
      const method = action === "installWhenIdle" ? "install"
        : action === "restartWhenIdle" && bridge.relaunchWhenIdle ? "relaunchWhenIdle"
        : action === "cancelInstall" && state?.relaunchPending ? "cancelRestart"
        : action;
      const result = await bridge[method]?.();
      if (!result) throw new Error("Update action is unavailable");
      const next = observedUpdateState(result);
      setState(next);
      setSafeToInterrupt(updateRequiresAttention(next) && canShowDesktopUpdate());
      setCallActive(desktopUpdateHasCall());
      if (
        action === "check" &&
        next.phase === "idle" &&
        !next.message &&
        next.checkedAt !== state?.checkedAt
      ) {
        setConfirmedCheck(next.checkedAt);
      }
    } catch {
      setError(t`Could not complete the update. Try again.`);
    } finally {
      revision.current++;
      pending.current = false;
      setBusy(false);
    }
  }
  // A required update looks for the release at once instead of waiting for the next background check.
  useEffect(() => {
    if (!required || !minimumVersion || checkedForMinimum.current === minimumVersion) return;
    if (state?.phase !== "idle" || state.availableVersion) return;
    checkedForMinimum.current = minimumVersion;
    void act("check");
  });
  const message = error ?? (
    state?.installerError === "windows_approval" ? t`Windows confirmation did not complete.`
      : state?.installerError === "verification" ? t`The installer check did not complete.`
      : state?.relaunchError && !state.message ? t`Could not complete the update. Try again.` : state?.handoffComplete
      ? t`Opened the system installer. Restart Mycellios when it finishes.`
      : state?.message === UPDATE_DISK_SPACE_MESSAGE
      ? t`Free at least 6 GB of disk space before restarting to update.`
      : state?.message === ANOTHER_UPDATE_MESSAGE
        ? t`Another update is still running. Keep using Mycellios and finish that installation before retrying.`
      : state?.message === "Could not complete the update. Try again."
        ? t`Could not complete the update. Try again.`
      : state?.message ?? null
  );
  const installerCheckLabel = useInstallerCheckLabel(state);
  return { state, busy, message, installerCheckLabel, act, confirmedCheck, safeToInterrupt, callActive, required, minimumVersion,
    forceAvailable: state?.supportsForceRestart === true && typeof bridge?.forceInstall === "function" };
}

const UpdatesContext = createContext<ReturnType<typeof useDesktopUpdates> | null>(null);
export function useDesktopUpdateSettings() { return useContext(UpdatesContext); }

export function DesktopUpdatesProvider({ children }: { children: ReactNode }) {
  const updates = useDesktopUpdates();
  return <UpdatesContext.Provider value={updates}>{children}<DesktopRequiredUpdate /></UpdatesContext.Provider>;
}

/**
 * A server can require a newer Desktop release. The screen covers the app and offers the same
 * guarded download/restart actions; "Not now" hides it briefly so unsaved work can be finished.
 */
export function DesktopRequiredUpdate() {
  const { t } = useLingui();
  const updates = useContext(UpdatesContext);
  const update = useSidebarUpdate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [, setWoke] = useState(0);
  const state = updates?.state ?? null;
  const open = Boolean(updates?.required && state && Date.now() >= snoozedUntil);
  useEffect(() => {
    if (!snoozedUntil) return;
    const timer = setTimeout(() => setWoke((value) => value + 1), Math.max(0, snoozedUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [snoozedUntil]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  if (!updates?.required || !state || !updates.minimumVersion) return null;
  const minimum = updates.minimumVersion;
  const current = state.currentVersion;
  const ready = state.phase === "ready";
  const working = state.phase === "checking" || state.phase === "downloading" || state.installPending === true;
  const percent = typeof state.percent === "number" && Number.isFinite(state.percent)
    ? Math.max(0, Math.min(100, Math.round(state.percent))) : null;
  const action = ready ? (state.installAction === "system-installer" ? t`Open installer` : t`Restart to update`)
    : state.phase === "available" ? t`Download update`
    : state.phase === "downloading" ? (percent === null ? t`Downloading…` : `${percent}%`)
    : state.phase === "checking" ? t`Checking…`
    : t`Check for updates`;
  const onAction = ready ? update.install : state.phase === "available" ? update.download : update.check;
  return (
    <dialog
      ref={dialogRef}
      data-desktop-update-gate
      data-testid="desktop-required-update"
      aria-labelledby="desktop-required-update-title"
      onCancel={(event) => event.preventDefault()}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-background p-6 text-foreground backdrop:bg-background"
    >
      <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-4 text-center">
        <h2 id="desktop-required-update-title" className="text-heading2 font-medium">
          <Trans>Update Mycellios to continue</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          {t`This server needs version ${minimum} or later. You have ${current}.`}
        </p>
        {state.installPending ? (
          <p role="status" className="text-sm text-muted-foreground"><PendingRestart state={state} /></p>
        ) : updates.message ? (
          <p role="status" className="text-sm text-muted-foreground">{updates.message}</p>
        ) : null}
        {!state.managedByStore && (
          <Button disabled={updates.busy || working || state.handoffComplete === true} onClick={onAction}>
            {action}
          </Button>
        )}
        <div className="flex items-center gap-4">
          <Button
            variant="ghost"
            onClick={() => setSnoozedUntil(Date.now() + REQUIRED_UPDATE_SNOOZE_MS)}
          >
            <Trans>Not now</Trans>
          </Button>
          {!state.managedByStore && (state.phase === "idle" || state.phase === "error" || state.handoffComplete) && (
            <a
              href={new URL("/downloads/desktop", productBrand.apiBaseUrl).href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-muted-foreground underline underline-offset-4"
            >
              <Trans>Download the latest version</Trans>
            </a>
          )}
        </div>
      </div>
    </dialog>
  );
}

function useInstallerCheckLabel(state: DesktopUpdateState | null) {
  const { t } = useLingui();
  if (state?.installerCheck === "windows_approval") return t`Confirm in Windows`;
  if (state?.installerCheck === "verifying") return t`Checking installer…`;
  if (state?.installCommitted) return t`Saving work and restarting…`;
  return null;
}

function usePendingRestartLabel(state: DesktopUpdateState | null, compact = false) {
  const { t } = useLingui();
  const installerCheckLabel = useInstallerCheckLabel(state);
  if (installerCheckLabel) return installerCheckLabel;
  if (state?.updateQueued && state.relaunchWaitingFor === "update_download") return t`Downloading update…`;
  if (state?.waitingFor === "unsaved_work") return t`Save changes or finish the call to restart.`;
  if (state?.restartMode === "now") return t`Saving work and restarting…`;
  return compact ? t`Update waiting` : t`Waiting for local tasks and unsaved work…`;
}

function PendingRestart({ state }: { state: DesktopUpdateState }) {
  return usePendingRestartLabel(state);
}

/** Reuse the provider's bridge polling and guarded install action. */
export function useSidebarUpdate() {
  const updates = useContext(UpdatesContext);
  return {
    available: updates?.state?.phase === "ready",
    busy: (updates?.busy ?? false) || updates?.state?.installPending === true,
    state: updates?.state ?? null,
    error: updates?.message ?? null,
    install: () => { void updates?.act("installWhenIdle"); },
    download: () => { void updates?.act("download"); },
    check: () => { void updates?.act("check"); },
    cancel: () => { void updates?.act("cancelInstall"); },
    cancelBusy: updates?.busy ?? false,
  };
}

export function DesktopSidebarUpdate() {
  const { t } = useLingui();
  const update = useSidebarUpdate();
  const state = update.state;
  const waitingLabel = usePendingRestartLabel(state, true);
  const actionRef = useRef<HTMLButtonElement>(null);
  const animatedVersion = useRef<string | null>(null);
  useEffect(() => {
    if (state?.phase !== "downloading" || !state.availableVersion || animatedVersion.current === state.availableVersion) return;
    animatedVersion.current = state.availableVersion;
    void playUpdateMycelium(actionRef.current, "gather");
  }, [state?.phase, state?.availableVersion]);
  useEffect(() => {
    if (!state?.automaticRestartAt) return;
    const timer = setTimeout(() => {
      if (canRestartDesktop()) void playUpdateMycelium(actionRef.current);
    }, Math.max(0, state.automaticRestartAt - Date.now() - 1_400));
    return () => clearTimeout(timer);
  }, [state?.automaticRestartAt]);
  if (!state || !updateRequiresAttention(state)) return null;
  const ready = state.phase === "ready";
  const downloading = state.phase === "downloading" || state.phase === "checking";
  const waiting = Boolean(state.installPending || state.automaticRestartAt);
  const canPostpone = waiting && !state.installCommitted;
  const failed = state.phase === "error" || (!waiting && Boolean(update.error));
  const canSchedule = !waiting && !failed && canScheduleDownload(state);
  const percent = typeof state.percent === "number" && Number.isFinite(state.percent)
    ? Math.max(0, Math.min(100, Math.round(state.percent))) : null;
  const handedOff = state.handoffComplete === true;
  const failureLabel = state.message === UPDATE_DISK_SPACE_MESSAGE ? t`Not enough disk space to update.`
    : state.message === ANOTHER_UPDATE_MESSAGE ? t`Another update is running.`
    : update.error && update.error.length <= SIDEBAR_REASON_MAX_LENGTH ? update.error
    : t`Update failed`;
  const label = failed && !handedOff ? failureLabel
    : handedOff ? update.error ?? t`Update ready to install`
    : state.automaticRestartAt ? t`Updating shortly`
    : waiting ? waitingLabel
    : downloading ? t`Downloading update…`
    : ready ? t`Update ready` : t`Update available`;
  // One action per phase. Postponing keeps the downloaded update and uses the native cancellation guard.
  const actionLabel = canPostpone ? t`Later` : waiting ? t`Restarting…` : failed && !handedOff ? t`Retry`
    : canSchedule ? t`Update when idle` : ready ? t`Install update` : t`Download update`;
  const action = waiting ? actionLabel : failed && !handedOff ? t`Retry`
    : canSchedule ? actionLabel
    : downloading ? (percent === null ? state.phase === "checking" ? t`Checking…` : t`Downloading…` : `${percent}%`)
    : ready ? state.installAction === "system-installer" ? t`Open installer` : t`Restart`
    : t`Download`;
  // A staged installer retries the install itself; only an empty failure rereads the feed.
  const retry = ready ? update.install : update.check;
  return <UpdateNotice actionRef={actionRef} label={label} title={failed && !handedOff ? update.error ?? label : label}
    actionLabel={actionLabel}
    ready={ready} failed={failed && !handedOff} deferred={canPostpone}
    busy={canPostpone ? update.cancelBusy : waiting || update.busy || (downloading && !canSchedule)}
    disabled={canPostpone ? update.cancelBusy : waiting || update.busy || (downloading && !canSchedule) || handedOff}
    progress={downloading ? percent : undefined} progressLabel={t`Download progress`}
    action={action} onAction={waiting ? update.cancel : failed && !handedOff ? retry : canSchedule || ready ? update.install : update.download}
  />;

}
export function DesktopUpdateSection() {
  const updates = useContext(UpdatesContext);
  if (!updates?.state) return null;
  const { state, busy, message, act, confirmedCheck, forceAvailable } = updates;
  const ready = state.phase === "ready";
  const downloading = state.phase === "available" || state.phase === "downloading";
  const canSchedule = !state.installPending && !message && canScheduleDownload(state);
  const canForcePending = ready && forceAvailable && state.installPending &&
    state.restartMode !== "now" && !state.installerCheck && !state.installCommitted;
  return (
    <section
      data-testid="desktop-update-settings"
      className="mt-5 rounded-xl border border-border px-4 py-4"
    >
      <h3 className="text-heading3 font-medium text-foreground">
        <Trans>Desktop app</Trans>
      </h3>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-sm text-muted-foreground">v{state.currentVersion}</span>
        {!state.managedByStore && <Button
          variant="outline"
          disabled={busy || (state.installPending && !canForcePending) || (downloading && !canSchedule) || state.phase === "checking"}
          onClick={() => void act(canForcePending ? "forceInstall" : ready || canSchedule ? "installWhenIdle" : "check")}
        >
          {state.installAction === "system-installer" && ready ? <Trans>Open installer</Trans>
            : canForcePending ? (updates.callActive ? <Trans>End call and restart</Trans> : <Trans>Restart now</Trans>) : ready ? (
            <Trans>Restart to update</Trans>
          ) : canSchedule ? (
            <Trans>Update when idle</Trans>
          ) : downloading ? (
            <Trans>Downloading…</Trans>
          ) : busy || state.phase === "checking" ? (
            <Trans>Checking…</Trans>
          ) : (
            <Trans>Check for updates</Trans>
          )}
        </Button>}
      </div>
      {state.installPending ? (
        <div className="mt-2 flex items-center justify-between gap-3">
          <span role="status" className="text-sm text-muted-foreground"><PendingRestart state={state} /></span>
          {!state.installCommitted && <Button variant="ghost" disabled={busy} onClick={() => void act("cancelInstall")}><Trans>Cancel update</Trans></Button>}
        </div>
      ) : null}
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {state.installPending ? null : message ??
          (downloading ? (
            `${state.percent ?? 0}%`
          ) : state.phase === "idle" && confirmedCheck && state.checkedAt === confirmedCheck ? (
            <Trans>Up to date</Trans>
          ) : null)}
      </p>
      {message && !state.managedByStore && !state.installPending && !state.handoffComplete && <a
        href={new URL("/downloads/desktop", productBrand.apiBaseUrl).href}
        target="_blank" rel="noopener noreferrer"
        className="mt-2 inline-block text-xs text-muted-foreground underline underline-offset-4"
      ><Trans>Download the latest version</Trans></a>}
    </section>
  );
}
