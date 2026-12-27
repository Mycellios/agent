import { Plural, Trans } from "@lingui/react/macro";
import { CircleAlert } from "lucide-react";
import type { BackgroundActivityGroup } from "../../lib/background-activity-groups";
import { ActivityRow } from "./ActivityRow";

/** The one collapsed line for everything that happened between answers and needs nothing. */
export function BackgroundActivitySummary({ group, open, onToggle }: {
  group: BackgroundActivityGroup;
  open: boolean;
  onToggle: () => void;
}) {
  const { files, failures: count } = group;
  return (
    <div data-testid="background-activity">
      <ActivityRow
        compact
        expanded={open}
        onToggle={onToggle}
        label={<>
          <Trans>In the background</Trans> · {group.memberIds.length}
          {files ? <> · <Plural value={files} one="# file" other="# files" /></> : null}
          {count ? <> · <span className="whitespace-nowrap text-destructive">
            <CircleAlert aria-hidden size={13} className="me-1 inline-block align-[-2px]" />
            <Plural value={count} one="# failure" other="# failures" />
          </span></> : null}
        </>}
      />
    </div>
  );
}
