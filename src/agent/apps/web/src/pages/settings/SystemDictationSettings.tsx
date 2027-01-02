import { useLingui } from "@lingui/react/macro";
import type { SystemDictationState } from "@mycellios/contracts";
import { Button, Label, Switch } from "@mycellios/ui-web";
import { Kbd, KbdGroup } from "@mycellios/ui-web/components/ui/kbd";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { desktopBridge } from "../../lib/desktop";
import { pressedShortcut, shortcutKeys } from "../../lib/system-dictation-shortcut";

/** Dictation into any app of this computer. `model` is the download row while no local model is ready. */
export function SystemDictationSettings({ model }: { model?: ReactNode }) {
  const { t } = useLingui();
  const id = useId();
  const desktop = desktopBridge();
  const bridge = desktop?.systemDictation;
  const platform = desktop?.platform ?? "";
  const [state, setState] = useState<SystemDictationState>();
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void bridge
        ?.state()
        .then((next) => {
          if (live) setState(next);
        })
        .catch(() => {});
    refresh();
    // The macOS permission is granted in another window.
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [bridge]);
  if (!bridge || !state) return null;

  async function save(patch: { enabled?: boolean; shortcut?: string }) {
    setSaving(true);
    setError("");
    try {
      setState(await bridge!.update(patch));
    } catch {
      setError(t`Could not save this preference.`);
    } finally {
      setSaving(false);
    }
  }
  function record(on: boolean) {
    setRecording(on);
    void bridge!.capture(on).catch(() => {});
  }
  function pressed(event: KeyboardEvent<HTMLButtonElement>) {
    if (!recording || event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      record(false);
      return;
    }
    const shortcut = pressedShortcut(event.nativeEvent, platform);
    if (!shortcut) return;
    setRecording(false);
    void save({ shortcut });
  }
  return (
    <SettingsGroup title={t`Dictate in any app`} data-testid="system-dictation">
      <SettingsRow
        layout="inline"
        label={<Label htmlFor={id}>{t`Write with your voice`}</Label>}
        description={
          state.hold
            ? t`Hold the shortcut and speak, or tap it to start and again to finish. Transcribed on this computer, no credits.`
            : t`Press the shortcut to start and again to finish. Transcribed on this computer, no credits.`
        }
        control={
          <Switch
            id={id}
            checked={state.enabled}
            disabled={saving}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        }
      />
      {state.enabled && (
        <SettingsRow
          label={t`Shortcut`}
          description={
            state.status === "taken" ? (
              <span className="text-destructive">{t`Another app uses this shortcut. Choose a different one.`}</span>
            ) : recording ? (
              t`Press the new shortcut, or Esc to cancel.`
            ) : undefined
          }
          control={
            <Button
              variant="outline"
              size="sm"
              className="max-md:min-h-11"
              disabled={saving}
              aria-pressed={recording}
              aria-label={
                recording
                  ? t`Press the new shortcut, or Esc to cancel.`
                  : `${t`Change shortcut`}: ${shortcutKeys(state.shortcut, platform).join(" ")}`
              }
              onClick={() => {
                if (!recording) record(true);
              }}
              onKeyDown={pressed}
              onBlur={() => {
                if (recording) record(false);
              }}
            >
              {recording ? (
                t`Press the keys…`
              ) : (
                <KbdGroup>
                  {shortcutKeys(state.shortcut, platform).map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </KbdGroup>
              )}
            </Button>
          }
        />
      )}
      {state.enabled && model}
      {state.status === "permission" && (
        <p className="py-3 text-sm text-muted-foreground">{t`To write in other apps, allow Mycellios in System Settings → Privacy & Security → Accessibility. Until then the text is copied.`}</p>
      )}
      {state.enabled && state.status === "ready" && !state.inserts && (
        <p className="py-3 text-sm text-muted-foreground">{t`This system does not let Mycellios write in other apps. The text is copied so you can paste it.`}</p>
      )}
      {error && (
        <p role="alert" className="py-3 text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsGroup>
  );
}
