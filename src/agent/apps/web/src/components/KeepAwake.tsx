import { useLingui } from "@lingui/react/macro";
import type { DesktopBehaviorSettings } from "@mycellios/contracts";
import { Label, Switch } from "@mycellios/ui-web";
import { useEffect, useId, useState } from "react";
import { desktopBridge } from "../lib/desktop";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/**
 * Desktop's keep-awake switches (specs/pc-away-work/spec.md §7), the same native settings as
 * Settings → General: shown as Desktop confirms them, and absent on the web or on a computer
 * that cannot keep itself awake (Linux).
 */
function useKeepAwake() {
  const bridge = desktopBridge()?.settings;
  const [value, setValue] = useState<DesktopBehaviorSettings>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    if (bridge) void bridge.state().then((next) => { if (active) setValue(next); }, () => undefined);
    return () => { active = false; };
  }, [bridge]);
  async function save(patch: Pick<Partial<DesktopBehaviorSettings>, "keepAwake" | "keepAwakeOnBattery" | "wakeForRoutines">) {
    if (!bridge || busy) return;
    setBusy(true); setFailed(false);
    try { setValue(await bridge.update(patch)); } catch { setFailed(true); } finally { setBusy(false); }
  }
  const available = Boolean(bridge && value && value.keepAwake !== null);
  return { value, available, busy, failed, save };
}

/** Settings → Computer: keep this PC available for its Micos' routines. */
export function KeepAwakeGroup() {
  const { t } = useLingui();
  const id = useId();
  const awake = useKeepAwake();
  if (!awake.available || !awake.value) return null;
  const { keepAwake, keepAwakeOnBattery, wakeForRoutines } = awake.value;
  return (
    <SettingsGroup title={t`Keep this PC available`} data-testid="keep-awake-group">
      <SettingsRow label={<Label htmlFor={`${id}-awake`}>{t`Keep the computer awake`}</Label>}
        description={t`Routines run on time while the computer is plugged in. The screen can turn off.`}
        control={<Switch id={`${id}-awake`} checked={keepAwake === true} disabled={awake.busy}
          onCheckedChange={(next) => void awake.save({ keepAwake: next })} />} />
      <SettingsRow label={<Label htmlFor={`${id}-battery`}>{t`Also on battery`}</Label>}
        description={t`Keep the computer awake on battery too. The battery drains faster.`}
        control={<Switch id={`${id}-battery`} checked={keepAwakeOnBattery} disabled={awake.busy || keepAwake !== true}
          onCheckedChange={(next) => void awake.save({ keepAwakeOnBattery: next })} />} />
      {/* Only where Desktop can set wake timers (Windows, macOS); older Desktops do not report it. */}
      {typeof wakeForRoutines === "boolean" ? (
        <SettingsRow label={<Label htmlFor={`${id}-wake`}>{t`Wake up for routines`}</Label>}
          description={t`Wakes this computer from sleep a couple of minutes before a routine of its Micos. On Windows the power plan must allow wake timers; on a Mac, turning it on asks once for an administrator password.`}
          control={<Switch id={`${id}-wake`} checked={wakeForRoutines} disabled={awake.busy}
            onCheckedChange={(next) => void awake.save({ wakeForRoutines: next })} />} />
      ) : null}
      {awake.failed ? <p role="alert" className="px-4 py-2 text-sm text-destructive">{t`Could not save this preference.`}</p> : null}
    </SettingsGroup>
  );
}

/**
 * The routine editor of a This PC Mico, opened in Desktop while this computer may sleep:
 * offers to keep it awake so the routine runs on time. Gone once it is on.
 */
export function KeepAwakeOffer() {
  const { t } = useLingui();
  const id = useId();
  const awake = useKeepAwake();
  if (!awake.available || awake.value?.keepAwake !== false) return null;
  return (
    <div className="mt-3 flex items-start gap-2 text-sm" data-testid="keep-awake-offer">
      <Switch id={`${id}-offer`} checked={false} disabled={awake.busy} onCheckedChange={(next) => void awake.save({ keepAwake: next })} />
      <Label htmlFor={`${id}-offer`} className="block font-normal">
        {t`Keep this computer awake`}
        <span className="block text-xs text-muted-foreground">
          {t`A sleeping PC runs its routines only when it wakes. While plugged in, it stays awake; the screen can turn off.`}
        </span>
        {awake.failed ? <span role="alert" className="block text-xs text-destructive">{t`Could not save this preference.`}</span> : null}
      </Label>
    </div>
  );
}
