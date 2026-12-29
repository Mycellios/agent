import "./notifications.css";
import { useLingui } from "@lingui/react/macro";
import { type Bot, NOTIFICATION_PAUSE_MINUTES, NOTIFICATIONS_PAUSED_UNTIL_RESUMED, NOTIFICATIONS_PAUSED_UNTIL_RESUMED_MS, type NotificationSettings, notificationPauseIsIndefinite } from "@mycellios/contracts";
import { BotAvatar, Button, Input, Label, OptionSelect, Switch } from "@mycellios/ui-web";
import { BellOff, BellPlus, BellRing, Hand, type LucideIcon, Moon } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { rememberNotificationSettings } from "../../lib/account-notifications";
import { type AndroidNotificationStatus, androidNotificationRequest, isAndroidHost } from "../../lib/android-host";
import { requestBrowserNotificationPermission, showSystemNotification } from "../../lib/browser-notifications";
import { desktopBridge } from "../../lib/desktop";
import { notificationEnvironment } from "../../lib/notification-environment";
import { notificationPreferences, notificationSnapshot, saveNotificationPreferences, subscribeNotifications } from "../../lib/notification-preferences";
import { rpc } from "../../lib/rpc";
import { enableWebPush, isInstalledWebApp, notificationClientId, pushSupported } from "../../lib/web-push";
import { settingsMatch } from "./navigation";
import { SoundSettings } from "./SoundSettings";

type Status = Awaited<ReturnType<typeof rpc.notifications.webStatus>>;
type Level = NotificationSettings["level"];
const LEVELS = ["all", "needs_me", "off"] as const satisfies readonly Level[];
function useLevelLabels(): Record<Level, string> {
  const { t } = useLingui();
  return { all: t`All`, needs_me: t`If I’m needed`, off: t`No alerts` };
}
const LEVEL_ICONS: Record<Level, LucideIcon> = { all: BellRing, needs_me: Hand, off: BellOff };
/**
 * A segmented control whose raised thumb slides to the choice, with what that choice means below.
 * The thumb moves as soon as a choice is tapped; aria-pressed follows only the saved level, and a
 * failed save slides the thumb back when the controls are released.
 */
function LevelPicker({ label, value, disabled, onChange }: { label: string; value: Level; disabled: boolean; onChange: (value: Level) => void }) {
  const { t } = useLingui(), labels = useLevelLabels();
  const [pending, setPending] = useState<Level>();
  // A choice that started no save (the controls never locked) also falls back to the saved level.
  useEffect(() => { if (!disabled) setPending(undefined); }, [disabled, value, pending]);
  const shown = pending ?? value;
  const hints: Record<Level, string> = {
    all: t`Every reply, finished task and request for your help.`,
    needs_me: t`Only questions, approvals and other requests for your help.`,
    off: t`No alerts from this server. Everything stays in the app.`,
  };
  return <div className="rk-level">
    <fieldset aria-label={label} aria-busy={pending ? true : undefined} data-pending={pending ? "" : undefined} className="rk-level-picker min-w-0"
      style={{ "--level-index": LEVELS.indexOf(shown) } as CSSProperties}>
      <span className="rk-level-picker-thumb" aria-hidden />
      {LEVELS.map(level => {
        const Icon = LEVEL_ICONS[level];
        return <Button key={level} type="button" variant="ghost" size="sm" aria-pressed={value === level} data-shown={shown === level || undefined} disabled={disabled}
          className="rk-level-picker-item" onClick={() => { if (level !== value) { setPending(level); onChange(level); } }}><Icon aria-hidden />{labels[level]}</Button>;
      })}
    </fieldset>
    <p key={shown} className="rk-level-hint" aria-live="polite">{hints[shown]}</p>
  </div>;
}
const DEVICE_ACTIONS = new Set(["permission", "register", "test", "system"]);
/** A Mico follows the server level until it gets its own; the menu's first choice returns it there. */
const INHERIT = "inherit";
function MicoLevelSelect({ label, value, disabled, onChange }: { label: string; value: Level | typeof INHERIT; disabled: boolean; onChange: (value: Level | null) => void }) {
  const { t } = useLingui(), labels = useLevelLabels();
  return <OptionSelect aria-label={label} value={value} disabled={disabled}
    options={[{ value: INHERIT, label: t`Default` }, ...LEVELS.map(level => ({ value: level, label: labels[level] }))]}
    onValueChange={next => { if (next !== value) onChange(next === INHERIT ? null : next); }} />;
}
/** Offers each pause length, or a resume button with when the current pause ends. */
function PauseControl({ label, until, now, disabled, onPause, onResume }: { label: string; until: number; now: number; disabled: boolean;
  onPause: (minutes: number | null) => void; onResume: () => void }) {
  const { t } = useLingui();
  if (until > now) return <Button variant="outline" size="sm" disabled={disabled} onClick={onResume}>{t`Resume notifications`}</Button>;
  const lengths: Record<string, string> = { "15": t`For 15 minutes`, "60": t`For 1 hour`, "180": t`For 3 hours`, "480": t`For 8 hours`, "1440": t`For 24 hours` };
  return <OptionSelect aria-label={label} value="" className="w-48 max-w-full" disabled={disabled}
    options={[{ value: "", label: t`Pause for…` }, ...NOTIFICATION_PAUSE_MINUTES.map(minutes => minutes === null
      ? { value: "always", label: t`Until I turn it back on` }
      : { value: String(minutes), label: lengths[String(minutes)] ?? String(minutes) })]}
    onValueChange={choice => { if (choice) onPause(choice === "always" ? null : Number(choice)); }} />;
}
function usePauseUntilText() {
  const { t } = useLingui();
  return (until: number) => {
    if (notificationPauseIsIndefinite(until)) return t`Until you turn them back on.`;
    const time = new Date(until).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
    return t`Until ${time}.`;
  };
}
type NotificationPanelProps = { scope: string; serverName?: string; bots?: Bot[]; onUpdate?: (id: string, enabled: boolean) => Promise<void>; onBusyChange?: (value: boolean) => void };
export function NotificationsPanel(props: NotificationPanelProps) { return <NotificationControls key={props.scope} {...props} />; }
function NotificationControls({ scope, serverName, bots = [], onUpdate, onBusyChange }: NotificationPanelProps) {
  const { t } = useLingui(), id = useId();
  useSyncExternalStore(useCallback(listener => subscribeNotifications(scope, listener), [scope]), useCallback(() => notificationSnapshot(scope), [scope]), () => "");
  const value = notificationPreferences(scope);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<{ scope: string; state: Status }>();
  const push = loaded?.scope === scope ? loaded.state : undefined;
  const [loadError, setLoadError] = useState(false), [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState<string | null>(null), lock = useRef(false);
  const [message, setMessage] = useState(""), [error, setError] = useState("");
  // Feedback appears beside the device actions it answers, or at the end for account and Mico saves.
  const [feedbackAt, setFeedbackAt] = useState<"device" | "end">("end");
  const activeScope = useRef(scope); activeScope.current = scope;
  const generation = useRef(0);
  const [now, setNow] = useState(Date.now);
  const localPaused = value.mutedUntil > now;
  const accountPausedUntil = push?.settings.mutedUntil ? Date.parse(push.settings.mutedUntil) : 0;
  const accountPaused = accountPausedUntil > now;
  const pauseUntilText = usePauseUntilText();
  const native = desktopBridge()?.notifications;
  const [nativeStatus, setNativeStatus] = useState<{ supported: boolean; settingsAvailable: boolean }>();
  const android = isAndroidHost();
  const [androidStatus, setAndroidStatus] = useState<AndroidNotificationStatus>();
  const [androidServer, setAndroidServer] = useState<boolean | null>(null);
  const [permission, setPermission] = useState(() => typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const environment = notificationEnvironment({ userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints,
    secure: window.isSecureContext, installed: isInstalledWebApp(), push: pushSupported(), androidHost: isAndroidHost(), nativeDesktop: Boolean(desktopBridge()) });
  useEffect(() => {
    let disposed = false;
    const sync = () => { if (!android) setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission); void native?.status().then(state => { if (!disposed) setNativeStatus(state); }).catch(() => undefined); };
    sync(); window.addEventListener("focus", sync); return () => { disposed = true; window.removeEventListener("focus", sync); };
  }, [native, android]);
  useEffect(() => {
    if (!android || !scope) return;
    let disposed = false;
    const sync = async () => {
      try {
        const [status, service] = await Promise.all([androidNotificationRequest("status", { accountId: scope }), rpc.notifications.androidStatus()]);
        if (!disposed) { setAndroidStatus(status); setPermission(status.permission); setAndroidServer(service.configured); }
      } catch { if (!disposed) setError(t`Update Mycellios Android to configure native notifications.`); }
    };
    void sync(); window.addEventListener("focus", sync); window.addEventListener("mycellios:notifications-changed", sync);
    return () => { disposed = true; window.removeEventListener("focus", sync); window.removeEventListener("mycellios:notifications-changed", sync); };
  }, [android, scope]);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (!scope || lock.current) return;
      const request = ++generation.current;
      try {
        const state = await rpc.notifications.webStatus({ clientId: notificationClientId() });
        if (!cancelled && request === generation.current) { setLoaded({ scope, state }); rememberNotificationSettings(scope, state.settings); setLoadError(false); }
      } catch { if (!cancelled && request === generation.current) setLoadError(true); }
    };
    void refresh(); window.addEventListener("focus", refresh); window.addEventListener("mycellios:notifications-changed", refresh);
    return () => { cancelled = true; ++generation.current; window.removeEventListener("focus", refresh); window.removeEventListener("mycellios:notifications-changed", refresh); };
  }, [scope, retry]);
  useEffect(() => { onBusyChange?.(busy !== null); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  useEffect(() => {
    const expires = [value.mutedUntil, push?.settings.mutedUntil ? Date.parse(push.settings.mutedUntil) : 0]
      .filter(at => at > Date.now() && !notificationPauseIsIndefinite(at));
    if (!expires.length) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.min(...expires) - Date.now() + 1, 3_600_001));
    return () => window.clearTimeout(timer);
  }, [now, value.mutedUntil, push?.settings.mutedUntil]);
  async function action(key: string, work: () => Promise<void>) {
    if (lock.current) return;
    const owner = scope;
    lock.current = true;
    // A local test or a task switch can finish before the first account read.
    // Only invalidate a refresh when there is already a snapshot to supersede.
    if (push) ++generation.current;
    setBusy(key); setError(""); setMessage("");
    setFeedbackAt(DEVICE_ACTIONS.has(key) ? "device" : "end");
    try { await work(); } catch { if (activeScope.current === owner) setError(t`Could not save or complete this action. Try again.`); }
    finally { lock.current = false; if (activeScope.current === owner) setBusy(null); }
  }
  function save(patch: Partial<typeof value>) {
    setFeedbackAt("device");
    try { saveNotificationPreferences(scope, { ...value, ...patch }); setError(""); } catch { setError(t`Could not save this preference.`); }
  }
  async function saveAccount(patch: Partial<NotificationSettings>) {
    if (!push) return;
    const owner = scope;
    await action("account", async () => {
      const settings = await rpc.notifications.saveSettings({ ...push.settings, ...patch });
      if (activeScope.current !== owner) return;
      rememberNotificationSettings(owner, settings); setLoaded({ scope: owner, state: { ...push, settings } });
      window.dispatchEvent(new Event("mycellios:notifications-changed"));
    });
  }
  const changeMico = (botId: string, level: NotificationSettings["level"] | null) => {
    if (!push) return;
    const next = { ...push.settings.bots }; if (level === null) delete next[botId]; else next[botId] = level;
    void saveAccount({ bots: next });
  };
  const canTest = nativeStatus?.supported || permission === "granted" && (!android || androidStatus?.registered);
  // The same conditions as the former separate rows; the status card keeps every device action together.
  const needsPermission = !nativeStatus?.supported && (permission !== "granted" || android && !androidStatus?.registered);
  const canRequestPermission = permission === "default" || android && permission === "granted" && !androidStatus?.registered;
  const canRegister = push?.configured && !push.registered && permission === "granted" && environment !== "desktop" && environment !== "android-host";
  // One headline for the device: what is true now and, below it, the one thing to do next.
  const blocked = needsPermission && !canRequestPermission;
  const deviceState = !value.enabled ? "off" : localPaused ? "paused" : blocked ? "blocked" : needsPermission || canRegister ? "setup" : "on";
  const DeviceIcon = { off: BellOff, paused: Moon, blocked: BellOff, setup: BellPlus, on: BellRing }[deviceState];
  const [ring, setRing] = useState(0);
  const statusText =
    environment === "desktop" ? t`Desktop alerts work while Mycellios is running. Fully quitting the app stops delivery on this computer.` :
    environment === "ios-install" ? t`On iPhone or iPad, add Mycellios to your Home Screen and open it there to enable background notifications.` :
    environment === "android-host" ? androidStatus?.configured && androidServer ? t`Native Android alerts use Firebase and open the corresponding chat. Enable system permission to register this device.` : t`Firebase must be configured in the Android app and on the server before native push can be enabled.` :
    environment === "insecure" ? t`Open Mycellios over HTTPS to enable system notifications.` :
    push?.registered ? t`This device is registered for closed-app alerts. Delivery also depends on your system and network settings.` :
    push && !push.configured ? t`Background push is not configured on this server. Alerts are available only while the app is running.` : t`Enable system permission and register this device to receive background alerts.`;
  const deviceTitle = {
    off: t`Notifications are off`, paused: t`Paused on this device`, setup: t`One more step`, on: t`Notifications are on`,
    blocked: permission === "denied" ? t`Notifications are blocked` : t`Notifications are not available`,
  }[deviceState];
  const deviceText = deviceState === "off" ? t`Turn them on to get alerts on this device.`
    : deviceState === "paused" ? pauseUntilText(value.mutedUntil)
    : deviceState === "blocked" && permission === "denied" ? t`Allow notifications in your browser or system settings, then return here.` : statusText;
  const feedback = error ? <p role="alert" className="rk-notification-feedback text-destructive">{error}</p>
    : message ? <p role="status" className="rk-notification-feedback text-muted-foreground">{message}</p> : null;
  // Keep the visible Space rows in place when the account response arrives.
  // Additional account Micos have a level but no task switch in this Space.
  const owned = new Map(bots.map(bot => [bot.id, bot]));
  const eligible = new Set(push?.bots.map(bot => bot.id));
  const micos = [...bots, ...(push?.bots.filter(bot => !owned.has(bot.id)) ?? [])];
  const searchable = micos.length > 8;
  const matchingMicos = searchable ? micos.filter(mico => settingsMatch({ label: mico.name }, search)) : micos;
  return <div className="rk-general-settings rk-notification-settings space-y-7">
    <SettingsGroup title={t`This device`}>
      <div className="rk-notification-status" data-state={deviceState}>
        <div className="rk-notification-status-main">
          <span key={`${deviceState}:${ring}`} className="rk-notification-status-icon" data-ring={ring > 0 || undefined} aria-hidden><DeviceIcon /></span>
          <div className="min-w-0 flex-1">
            <p key={deviceState} className="rk-notification-status-title">{deviceTitle}</p>
            <p role="status" className="rk-notification-status-text">{deviceText}</p>
          </div>
          <Switch id={`${id}-enabled`} data-testid="notification-enabled" aria-label={t`Notifications on this device`} checked={value.enabled} disabled={busy !== null}
            onCheckedChange={enabled => { if (enabled) setRing(count => count + 1); save({ enabled }); }} />
        </div>
        {(value.enabled || android || nativeStatus?.settingsAvailable) && <div className="rk-notification-actions">
          {value.enabled && needsPermission && canRequestPermission && <Button size="sm" disabled={busy !== null} onClick={() => void action("permission", async () => {
            if (android) {
              const service = await rpc.notifications.androidStatus();
              if (!service.configured) throw Error("Android push unavailable");
              const status = await androidNotificationRequest("enable", { accountId: scope });
              if (activeScope.current !== scope) return;
              setAndroidStatus(status); setPermission(status.permission);
              window.dispatchEvent(new Event("mycellios:notifications-changed")); return;
            }
            const next = await requestBrowserNotificationPermission(); if (activeScope.current !== scope) return;
            setPermission(next ?? "unsupported"); if (next !== "granted") throw Error("Permission unavailable");
            if (push?.publicKey) await enableWebPush(push.publicKey, scope);
          })}>{t`Enable notifications`}</Button>}
          {value.enabled && canRegister && <Button size="sm" disabled={busy !== null} onClick={() => void action("register", async () => { if (!push.publicKey) throw Error("Not configured"); await enableWebPush(push.publicKey, scope); setRetry(v => v + 1); })}>{t`Connect this device`}</Button>}
          {value.enabled && <Button variant="outline" size="sm" disabled={!canTest || busy !== null} onClick={() => void action("test", async () => {
            if (android) await androidNotificationRequest("test", { accountId: scope });
            else await showSystemNotification("Mycellios", t`If you can see this alert, system notifications are enabled.`, "mycellios-settings-test", "/app", value.sound);
            if (activeScope.current === scope) { setMessage(t`Test requested. Check your notification center; system focus or Do Not Disturb may silence it.`); setRing(count => count + 1); }
          })}>{t`Send test`}</Button>}
          {android && <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void action("system", async () => { await androidNotificationRequest("settings"); })}>{t`Open system notification settings`}</Button>}
          {nativeStatus?.settingsAvailable && <Button variant="ghost" size="sm" disabled={busy !== null}
            onClick={() => void action("system", async () => { if (!await native?.openSettings()) throw Error("Settings unavailable"); })}>{t`Open system notification settings`}</Button>}
        </div>}
        {feedbackAt === "device" && feedback}
      </div>
      {/* The rest only matters while this device shows alerts: it folds away, keeping its values. */}
      <div className="rk-collapse" data-open={value.enabled || undefined} inert={!value.enabled || undefined}>
        <div className="rk-collapse-inner">
          <SettingsRow label={<Label htmlFor={`${id}-preview`}>{t`Show message previews`}</Label>}
            description={t`Hide previews to keep message content out of system notifications.`}
            control={<Switch id={`${id}-preview`} data-testid="notification-preview" checked={value.preview} disabled={!value.enabled || busy !== null} onCheckedChange={preview => save({ preview })} />} />
          <SettingsRow label={<Label htmlFor={`${id}-sound`}>{t`Notification sound`}</Label>}
            control={<Switch id={`${id}-sound`} checked={value.sound} disabled={!value.enabled || busy !== null} onCheckedChange={sound => save({ sound })} />} />
          <SettingsRow label={localPaused ? t`Paused on this device` : t`Pause on this device`}
            description={localPaused ? pauseUntilText(value.mutedUntil) : undefined}
            control={<PauseControl label={t`Pause on this device`} until={value.mutedUntil} now={now} disabled={!value.enabled}
              onResume={() => { setNow(Date.now()); setRing(count => count + 1); save({ mutedUntil: 0 }); }}
              onPause={minutes => { setNow(Date.now()); save({ mutedUntil: minutes === null ? NOTIFICATIONS_PAUSED_UNTIL_RESUMED_MS : Date.now() + minutes * 60_000 }); }} />} />
          {value.attentionOnly && <SettingsRow label={t`Legacy device filter: only when needed`} description={t`Use the account filter above to keep the same behavior on all devices.`}
            control={<Button size="sm" variant="outline" onClick={() => save({ attentionOnly: false })}>{t`Use account setting`}</Button>} />}
        </div>
      </div>
    </SettingsGroup>
    <SettingsGroup title={t`What to notify you about`}>
      {!push ? (loadError ? <div className="rk-notification-load" role="alert"><span>{t`Could not load account notification settings.`}</span> <Button size="sm" variant="outline" onClick={() => setRetry(v => v + 1)}>{t`Retry`}</Button></div> : <LoadingSkeleton layout="settings" className="px-4 py-3" />) : <>
        <SettingsRow label={serverName ?? t`Current server`}
          description={t`Applies to every Mico unless you change one below.`}
          control={<LevelPicker label={t`Server notifications`} value={push.settings.level} disabled={busy !== null} onChange={level => void saveAccount({ level })} />} />
        <SettingsRow label={<Label htmlFor={`${id}-task-replies`}>{t`Replies in task conversations`}</Label>}
          description={t`Include finishes and failures from a Mico’s own task conversations. Requests for your help still follow the notification level above.`}
          control={<Switch id={`${id}-task-replies`} data-testid="notification-task-replies" checked={push.settings.taskReplies !== false} disabled={busy !== null} onCheckedChange={taskReplies => void saveAccount({ taskReplies })} />} />
        <SettingsRow label={<Label htmlFor={`${id}-push-preview`}>{t`Show push previews`}</Label>}
          description={t`Message content in background alerts on your devices. This device can hide it too.`}
          control={<Switch id={`${id}-push-preview`} checked={push.settings.previews} disabled={busy !== null} onCheckedChange={previews => void saveAccount({ previews })} />} />
        <SettingsRow label={accountPaused ? t`Notifications paused on all devices` : t`Pause on all devices`}
          description={accountPaused ? pauseUntilText(accountPausedUntil) : undefined}
          control={<PauseControl label={t`Pause on all devices`} until={accountPausedUntil} now={now} disabled={busy !== null}
            onResume={() => void saveAccount({ mutedUntil: null })}
            onPause={minutes => { setNow(Date.now()); void saveAccount({ mutedUntil: minutes === null ? NOTIFICATIONS_PAUSED_UNTIL_RESUMED : new Date(Date.now() + minutes * 60_000).toISOString() }); }} />} />
        {loadError && <p role="alert" className="px-4 py-3 text-sm text-destructive">{t`Could not refresh. Showing the last loaded settings.`}</p>}
      </>}
    </SettingsGroup>
    {micos.length > 0 && <SettingsGroup title={t`Notifications by Mico`}>
      {searchable && <div className="py-3">
        <Input type="search" aria-label={t`Search Micos`} placeholder={t`Search Micos…`}
          value={search} onChange={event => setSearch(event.target.value)} />
      </div>}
      {!matchingMicos.length && <p role="status" className="py-3 text-sm text-muted-foreground">{t`No Micos match your search.`}</p>}
      {matchingMicos.map(mico => {
        const own = owned.get(mico.id);
        const level = eligible.has(mico.id) ? push?.settings : undefined;
        const override = level?.bots[mico.id];
        const serverOff = level?.level === "off";
        const note = !level ? undefined : serverOff ? t`Server notifications are off.` : override === undefined ? t`Uses the server setting.` : undefined;
        return <SettingsRow key={mico.id}
          label={<span className="rk-notification-mico"><BotAvatar color={own?.color ?? "green"} identity={mico.id} size={32} />
            <span className="min-w-0"><span className="block break-words">{mico.name}</span>{note && <span className="rk-settings-description block text-[13px] leading-[1.4] text-muted-foreground">{note}</span>}</span></span>}
          control={level && <MicoLevelSelect label={`${t`Notifications`}: ${mico.name}`} value={serverOff ? "off" : override ?? INHERIT}
            disabled={busy !== null || serverOff} onChange={next => changeMico(mico.id, next)} />}>
          {own && <div className="rk-notification-mico-task">
            <Label htmlFor={`${id}-task-${mico.id}`} className="rk-notification-mico-task-label">{t`Task alerts`}</Label>
            <Switch id={`${id}-task-${mico.id}`} aria-label={`${t`Task alerts`}: ${own.name}`} checked={own.notifyOnFinish} disabled={!onUpdate || busy !== null}
              onCheckedChange={enabled => void action(own.id, async () => { await onUpdate?.(own.id, enabled); })} />
          </div>}
        </SettingsRow>;
      })}
    </SettingsGroup>}
    <SoundSettings />
    {feedbackAt === "end" && feedback}
  </div>;
}
