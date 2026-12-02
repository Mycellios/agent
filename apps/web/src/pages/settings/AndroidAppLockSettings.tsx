import { useLingui } from "@lingui/react/macro";
import { Label, Switch } from "@mycellios/ui-web";
import { useEffect, useId, useState } from "react";
import { SettingsRow } from "../../components/SettingsRows";
import { androidHostRequest, isAndroidHost } from "../../lib/android-host";

type LockStatus = { enabled: boolean; available: boolean; confirmed: boolean };

async function lockRequest(enabled?: boolean): Promise<LockStatus> {
  const text = await androidHostRequest(
    enabled === undefined ? "app-lock-status" : "app-lock-set",
    enabled === undefined ? {} : { enabled: enabled ? 1 : 0 },
    "app-lock-result",
    enabled === undefined ? 2500 : 90_000,
  );
  const status = JSON.parse(text);
  if (typeof status?.enabled !== "boolean" || typeof status.available !== "boolean" ||
      typeof status.confirmed !== "boolean") throw new Error("Invalid Android app lock status");
  return status;
}

export function AndroidAppLockSettings() {
  const { t } = useLingui();
  const id = useId();
  const [status, setStatus] = useState<LockStatus>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isAndroidHost()) return;
    let active = true;
    const refresh = () => {
      void lockRequest().then(result => {
        if (active) setStatus(result);
      }).catch(() => { /* Older Android builds do not report this capability. */ });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, []);

  async function change(enabled: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      const result = await lockRequest(enabled);
      setStatus(result);
      setFailed(!result.confirmed);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;
  return <>
    <SettingsRow
      label={<Label htmlFor={id}>{t`Lock Mycellios`}</Label>}
      description={status.available
        ? t`Use your Android screen lock to unlock Mycellios after you leave the app. Notification previews are hidden.`
        : t`Set a screen lock in Android Settings to use this option.`}
      control={<Switch id={id} checked={status.enabled} disabled={busy || !status.available}
        onCheckedChange={enabled => void change(enabled)} />}
    />
    {failed && <p role="status" className="px-4 py-2 text-sm text-muted-foreground">
      {t`The lock setting was not changed. Confirm with your device to try again.`}
    </p>}
  </>;
}
