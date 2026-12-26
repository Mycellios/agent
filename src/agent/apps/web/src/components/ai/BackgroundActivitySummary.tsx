import { Trans } from "@lingui/react/macro";
import { ActivityRow } from "./ActivityRow";

/** One collapsed line for a run of routine successes and peer updates. */
export function BackgroundActivitySummary({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div data-testid="background-activity">
      <ActivityRow
        compact
        expanded={open}
        onToggle={onToggle}
        label={<><Trans>Background activity</Trans> · {count}</>}
      />
    </div>
  );
}
