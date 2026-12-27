import { Button, cn } from "@mycellios/ui-web";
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
  compact = false,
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
  compact?: boolean;
  /** Message actions, anchored beside the row itself so they never cover other content. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start">
      <div className="relative w-fit max-w-full">
        <Button
          variant="text"
          type="button"
          data-testid={testId}
          aria-expanded={expanded}
          aria-label={ariaLabel}
          onClick={onToggle}
          className={cn(
            "flex h-auto w-fit max-w-full cursor-pointer gap-2 rounded-md px-1 text-start font-normal whitespace-normal focus-visible:bg-accent",
            compact ? "min-h-7 max-md:min-h-11 max-md:text-body2 pointer-coarse:min-h-11" : "min-h-11 py-1.5",
          )}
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
        </Button>
        {actions}
      </div>
      {expanded && children ? (
        <div className="ms-9 mt-0.5 max-w-[calc(100%-2.25rem)]">{children}</div>
      ) : null}
    </div>
  );
}
