import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The one row style for activity from another Mico: chevron, small avatar,
 * name and short topic, one height and one text size, tappable on mobile.
 * Clicking the whole row expands in place; actions such as opening the
 * conversation live in the expanded content, never beside the row.
 */
export function ActivityRow({
  avatar,
  label,
  ariaLabel,
  expanded,
  onToggle,
  testId,
  truncateLabel = false,
  actions,
  children,
}: {
  avatar?: ReactNode;
  label: ReactNode;
  ariaLabel?: string;
  expanded: boolean;
  onToggle: () => void;
  testId?: string;
  truncateLabel?: boolean;
  /** Message actions, anchored beside the row itself so they never cover other content. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start">
      <div className="relative w-fit max-w-full">
        <button
          type="button"
          data-testid={testId}
          aria-expanded={expanded}
          aria-label={ariaLabel}
          onClick={onToggle}
          className="flex min-h-11 w-fit max-w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-start text-sm text-muted-foreground outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <ChevronRight
            aria-hidden
            size={14}
            strokeWidth={1.8}
            className={`shrink-0 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
          />
          {avatar}
          <span dir="auto" className={truncateLabel ? "min-w-0 truncate" : "min-w-0 wrap-anywhere"}>
            {label}
          </span>
        </button>
        {actions}
      </div>
      {expanded && children ? (
        <div className="ms-9 mt-0.5 max-w-full">{children}</div>
      ) : null}
    </div>
  );
}
