import { Trans } from "@lingui/react/macro";
import { ActivityRow } from "./ActivityRow";

/** One collapsed line for a run of routine successes and peer updates. */
export function BackgroundActivitySummary({
  count,
  sources,
  open,
  onToggle,
}: {
  count: number;
  sources?: string[];
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div data-testid="background-activity">
      <ActivityRow
        compact
        truncateLabel={Boolean(sources)}
        expanded={open}
        onToggle={onToggle}
        label={sources
          ? <><Trans>Activity</Trans> · {count}{sources.length ? ` · ${sources.join(", ")}` : null}</>
          : <><Trans>Background activity</Trans> · {count}</>}
      />
    </div>
  );
}
