import { useLingui } from "@lingui/react/macro";
import { Button, Switch } from "@mycellios/ui-web";
import { CircleAlert, CircleCheck, LoaderCircle, MousePointer2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ComputersUnavailableHint } from "../../components/ComputersUnavailableHint";
import { KeepAwakeGroup } from "../../components/KeepAwake";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { desktopBridge } from "../../lib/desktop";
import { refreshSandboxFromServer, sandboxProviderLabel } from "../../lib/computer-sandbox";
import "./computer-use-settings.css";

type Phase = "checking" | "configured" | "unavailable" | "unknown" | "error";
export function computerSetupPhase(provider: string | null | undefined): Exclude<Phase, "checking" | "error"> {
  if (provider === "none" || provider === "") return "unavailable";
  return ["docker", "desktop", "e2b", "daytona", "boat"].includes(provider ?? "") ? "configured" : "unknown";
}

export function ComputerSettingsPanel({ sandboxProvider, onSandboxProviderChange, onRecoveryDismissed, onBusyChange, showTechnicalDetails = false }: {
  sandboxProvider?: string | null;
  showTechnicalDetails?: boolean;
  onSandboxProviderChange?: (provider: string) => void;
  onRecoveryDismissed?: () => void;
  /** A native setting is being saved: the settings page keeps the person here until it ends. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const [phase, setPhase] = useState<Phase>("checking");
  const [provider, setProvider] = useState<string | null>(null);
  const request = useRef(0), locked = useRef(false);
  const callbacks = useRef({ onSandboxProviderChange, onRecoveryDismissed });
  callbacks.current = { onSandboxProviderChange, onRecoveryDismissed };
  const native = !!desktopBridge()?.computer;
  const appControl = useAppControl();
  const commandSandbox = useCommandSandbox();
  const passwords = usePasswordManager();
  const t3Code = useT3Code();
  const busy = appControl.busy || commandSandbox.busy || passwords.busy || t3Code.busy;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const sandboxState = commandSandbox.state;
  const saveError = commandSandbox.failed || passwords.failed || t3Code.failed;
  async function check(manual = false) {
    if (locked.current) return;
    locked.current = true; const id = ++request.current; setPhase("checking"); setProvider(null);
    try {
      const result = await refreshSandboxFromServer();
      if (id !== request.current) return;
      const next = computerSetupPhase(result.sandboxProvider);
      setProvider(result.sandboxProvider); setPhase(next);
      if (manual && next === "configured" && result.sandboxProvider !== sandboxProvider) callbacks.current.onSandboxProviderChange?.(result.sandboxProvider);
    } catch {
      if (id === request.current) { setPhase("error"); setProvider(null); }
    } finally { if (id === request.current) locked.current = false; }
  }
  useEffect(() => {
    void check();
    return () => { request.current++; locked.current = false; };
  }, [sandboxProvider]);
  useEffect(() => () => callbacks.current.onRecoveryDismissed?.(), []);
  const title = phase === "checking" ? t`Checking computer setup…` : phase === "configured" ? t`The work environment is configured` : phase === "unavailable" ? t`Computer tools need setup` : phase === "error" ? t`Could not verify computer setup` : t`Computer access is not confirmed`;
  const description = phase === "configured" ? t`The server reports a configured environment for your Micos. Screen access and each Mico’s connection are checked separately.`
    : phase === "unavailable" ? t`Chat and connected apps still work. Configure a work environment to use computer tools.`
    : phase === "checking" ? t`Checking the server connection and the environment reported for your account.`
    : phase === "error" ? t`Check your connection and try again. A previous status does not confirm current access.`
    : t`The server has not reported a supported work environment. No access is assumed.`;
  const Icon = phase === "checking" ? LoaderCircle : phase === "configured" ? CircleCheck : CircleAlert;
  return <div data-testid="computers-setup-settings" className="rk-general-settings space-y-6">
    <div className="computer-use-status" data-phase={phase} role="status" aria-live="polite" aria-busy={phase === "checking"}>
      <Icon aria-hidden className={phase === "checking" ? "animate-spin" : undefined} size={18} />
      <div><p className="font-medium">{title}</p><p>{description}</p></div>
    </div>
    <SettingsGroup title={t`Access and connection`}>
      <SettingsRow label={t`This device`} description={native ? t`Local computer access is authorized when you connect a Mico in Desktop. This check does not grant new permissions.` : t`You are using the web app. This page does not grant access to applications or files on this device.`}
        control={<span className="inline-flex items-center gap-2 text-sm text-muted-foreground"><MousePointer2 aria-hidden size={15} />{native ? t`Mycellios Desktop` : t`Web app`}</span>} />
      <SettingsRow label={t`Mico work environment`} description={t`Choose each Mico’s computer from its chat tools. A configured environment does not confirm a screen connection.`}
        control={<span className="text-sm text-muted-foreground">{provider && phase !== "checking" ? provider === "none" || provider === "" ? t`Not configured` : provider === "fake" ? t`Test environment` : sandboxProviderLabel(provider) : t`Not confirmed`}</span>} />
      {appControl.state?.available && <SettingsRow label={t`Use apps on this PC`} description={t`Micos can read your open windows and use buttons, menus and fields. Each action asks for approval.`}
        control={<Switch aria-label={t`Use apps on this PC`} checked={appControl.state.enabled} disabled={appControl.busy} onCheckedChange={value => void appControl.set(value)} />} />}
      <SettingsRow label={t`Check connection`} description={t`Refresh the status without restarting tasks or changing permissions.`} control={<Button variant="outline" size="sm" disabled={phase === "checking"} onClick={() => void check(true)}>{phase === "checking" ? t`Checking…` : t`Check again`}</Button>} />
    </SettingsGroup>
    <KeepAwakeGroup />
    {(sandboxState?.available || passwords.state?.available || t3Code.state?.available) && <SettingsGroup title={t`Commands on this PC`}>
      {sandboxState?.available && <SettingsRow label={t`Restrict commands`}
        description={sandboxState.networkControl
          ? t`Commands that Micos run on this PC can only change their own folder, the projects and folders you shared, and private temporary files. They can still read your files. Applies to the next command.`
          : t`Commands that Micos run on this PC can only change their own folder, the projects and folders you shared, and private temporary files. They can still read your files. Commands run in PowerShell instead of Git Bash. Applies to the next command.`}
        control={<Switch aria-label={t`Restrict commands`} checked={sandboxState.enabled} disabled={busy}
          onCheckedChange={enabled => void commandSandbox.set({ enabled, network: sandboxState.network })} />} />}
      {sandboxState?.available && sandboxState.enabled && (sandboxState.networkControl || sandboxState.network === "deny") &&
        <SettingsRow label={t`Block network for commands`}
          description={sandboxState.networkControl
            ? t`Restricted commands cannot reach the internet or other devices.`
            : t`This PC cannot block the network for commands, so no command runs while this is on. Turn it off to run commands again.`}
          control={<Switch aria-label={t`Block network for commands`} checked={sandboxState.network === "deny"} disabled={busy}
            onCheckedChange={deny => void commandSandbox.set({ enabled: true, network: deny ? "deny" : "allow" })} />} />}
      {t3Code.state?.available && <SettingsRow label={t`T3 Code on this PC`}
        description={t`Your own Micos on this PC can list and read your T3 Code threads, send them messages and start new ones. Only the account signed in now can use it; shared projects and messaging channels never can.`}
        control={<Switch aria-label={t`T3 Code on this PC`} checked={t3Code.state.enabled} disabled={busy}
          onCheckedChange={value => void t3Code.set(value)} />} />}
      {passwords.state?.available && <SettingsRow label={t`Passwords from your password manager`}
        description={t`Micos you talk to on this PC can ask to use an item from 1Password or Bitwarden in their commands. Each use asks for your approval in Desktop, and the Mico never sees the value.`}
        control={<Switch aria-label={t`Passwords from your password manager`} checked={passwords.state.enabled} disabled={busy}
          onCheckedChange={value => void passwords.set(value)} />} />}
      {passwords.state?.enabled && passwords.state.managers.map(manager => {
        const status = passwords.state?.statuses?.[manager];
        if (!status || status === "ready") return null;
        const action = desktopBridge()?.computer?.passwordManagerAction;
        const label = manager === "bitwarden"
          ? status === "signed_out" ? t`Bitwarden is not signed in` : t`Bitwarden is locked`
          : t`1Password is locked or not connected`;
        const description = manager === "bitwarden"
          ? status === "signed_out"
            ? t`Sign in once with bw login in a terminal on this PC, then unlock Bitwarden here.`
            : t`Unlock it here so Micos can ask for its passwords. Mycellios keeps it unlocked for 30 minutes at most and locks it again when you turn passwords off.`
          : t`Open 1Password, unlock it and turn on Settings > Developer > Integrate with 1Password CLI. Mycellios never types your password.`;
        const button = manager === "bitwarden" ? status === "locked" ? t`Unlock Bitwarden` : undefined : t`Open 1Password`;
        return <SettingsRow key={manager} label={label} description={description}
          control={button && action ? <Button variant="outline" size="sm" disabled={busy}
            onClick={() => void passwords.run(() => action(manager))}>{button}</Button> : undefined} />;
      })}
      {saveError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{t`Could not save this setting. The previous choice is still in effect.`}</p>}
    </SettingsGroup>}
    {phase === "unavailable" && showTechnicalDetails && <ComputersUnavailableHint sandboxProvider={provider} showRetry={false} showTechnicalDetails className="text-sm text-muted-foreground" />}
  </div>;
}

type CommandSandboxState = { available: boolean; enabled: boolean; network: "allow" | "deny"; networkControl?: boolean };
type PasswordManagerKind = "1password" | "bitwarden";
type PasswordManagerState = {
  available: boolean; enabled: boolean; managers: PasswordManagerKind[];
  statuses?: Partial<Record<PasswordManagerKind, "ready" | "locked" | "signed_out" | "unavailable">>;
};

/**
 * A native setting shown only as Desktop confirms it: a change that fails keeps the previous
 * state on screen (and says so) instead of showing the requested one as selected.
 */
function useNativeSetting<State, Value>(read: (() => Promise<State>) | undefined, write: ((value: Value) => Promise<State>) | undefined) {
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    void read?.().then(next => { if (live) setState(next); }, () => undefined);
    return () => { live = false; };
  }, []);
  async function set(value: Value) {
    if (write) await run(() => write(value));
  }
  /** Any native change whose answer is the state afterwards, such as an unlock action. */
  async function run(change: () => Promise<State>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setFailed(false);
    try { setState(await change()); }
    catch {
      setFailed(true);
      // Show what Desktop applied, which may differ from what the page last knew.
      try { const current = await read?.(); if (current) setState(current); } catch { /* Keep the last confirmed state. */ }
    } finally { pending.current = false; setBusy(false); }
  }
  return { state, busy, failed, set, run };
}

function useCommandSandbox() {
  const computer = desktopBridge()?.computer;
  return useNativeSetting<CommandSandboxState, { enabled: boolean; network: "allow" | "deny" }>(computer?.commandSandbox, computer?.setCommandSandbox);
}

function useT3Code() {
  const computer = desktopBridge()?.computer;
  return useNativeSetting<{ available: boolean; enabled: boolean }, boolean>(computer?.t3Code, computer?.setT3Code);
}

function usePasswordManager() {
  const computer = desktopBridge()?.computer;
  return useNativeSetting<PasswordManagerState, boolean>(computer?.passwordManager, computer?.setPasswordManager);
}

/** Reads the native opt-in without requesting anything; only the switch asks Desktop to change it. */
function useAppControl() {
  const [state, setState] = useState<{ available: boolean; enabled: boolean }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void desktopBridge()?.computer?.appControl?.().then(next => { if (live) setState(next); }, () => undefined);
    return () => { live = false; };
  }, []);
  async function set(value: boolean) {
    const change = desktopBridge()?.computer?.setAppControl;
    if (!change) return;
    setBusy(true);
    try { setState(await change(value)); } catch { /* Keep the confirmed state. */ } finally { setBusy(false); }
  }
  return { state, busy, set };
}
