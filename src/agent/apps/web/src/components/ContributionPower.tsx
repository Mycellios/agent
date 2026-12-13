import { useLingui } from "@lingui/react/macro";
import { CONTRIBUTION_POWER_LEVELS, type ContributionPower } from "@mycellios/contracts";
import { useId } from "react";

/**
 * How much of this PC contribution may use, as one slim row: a three-step bar and
 * the level's name. Low keeps the PC smooth; high earns faster but can slow it down.
 * Shared by the native node and the browser worker.
 */
export function ContributionPowerPicker({ value, onChange, disabled, note, error }: {
  value: ContributionPower | null;
  onChange: (level: ContributionPower) => void;
  disabled?: boolean;
  /** A word or two shown instead of the level's name, e.g. while a change is on its way. */
  note?: string;
  /** A failure, on its own line below the bar so it is never cut off. */
  error?: string;
}) {
  const { t } = useLingui();
  const labelId = useId();
  const names: Record<ContributionPower, string> = { light: t`Low power`, balanced: t`Medium power`, max: t`High power` };
  const hints: Record<ContributionPower, string> = {
    light: t`You will barely notice it. Earns slowly.`,
    balanced: t`Earns steadily while you keep using your PC.`,
    max: t`Uses almost all of your PC. It may feel slow.`,
  };
  const selected = value ? CONTRIBUTION_POWER_LEVELS.indexOf(value) : -1;
  return (
    <>
      <div className="rk-power" data-level={value ?? undefined} title={value ? hints[value] : undefined}>
        <span id={labelId} className="rk-wallet-label">{t`Power`}</span>
        <div className="rk-power-steps" role="radiogroup" aria-labelledby={labelId}>
          {CONTRIBUTION_POWER_LEVELS.map((level, index) => (
            <button key={level} type="button" role="radio" aria-checked={value === level} aria-label={`${names[level]}. ${hints[level]}`}
              disabled={disabled} className="rk-power-step" data-on={index <= selected || undefined}
              onClick={() => { if (value !== level) onChange(level); }} />
          ))}
        </div>
        <span className="rk-power-name" aria-live="polite">{note ?? (value ? names[value] : "")}</span>
      </div>
      {error ? <p role="alert" className="px-0.5 text-[11px] text-destructive">{error}</p> : null}
    </>
  );
}
