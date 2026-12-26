import { BotAvatar, Button, GroupAvatar, type GroupAvatarMember } from "@mycellios/ui-web";
import { useState, type ReactNode } from "react";
import { ActivityRow } from "./ActivityRow";

/**
 * Lightweight peer event: one activity row ("Messaged …", "Update from …").
 * Clicking the whole row expands in place to the exchanged text (`body`) and,
 * through `replies`, the peer run's folded replies; the open-conversation
 * action lives inside the expanded content.
 */
export function CollaborationMarker({
  ariaLabel,
  color,
  identity,
  label,
  onOpenConversation,
  openConversationLabel,
  body,
  timestamp,
  replies,
}: {
  ariaLabel: string;
  color: string;
  identity: string;
  label: string;
  /** Opens the peer conversation; shown only while the row is expanded. */
  onOpenConversation?: () => void;
  openConversationLabel?: string;
  /** The message text, shown only while the marker is open. */
  body?: string;
  timestamp?: ReactNode;
  replies?: { expanded: boolean; onToggle: () => void };
}) {
  const [open, setOpen] = useState(false);
  const expanded = replies ? replies.expanded : open;
  const toggle = replies ? replies.onToggle : () => setOpen((value) => !value);
  return (
    <ActivityRow
      compact
      testId="peer-receipt-chip"
      ariaLabel={ariaLabel}
      label={label}
      expanded={expanded}
      onToggle={toggle}
      avatar={<BotAvatar color={color} identity={identity} size={20} />}
    >
      {body ? (
        <p
          data-testid="peer-message-body"
          dir="auto"
          className="max-w-[42rem] whitespace-pre-wrap break-words text-sm text-muted-foreground"
        >
          {body}
        </p>
      ) : null}
      {onOpenConversation ? (
        <div className="flex flex-wrap items-center gap-x-2">
          <Button
            variant="link"
            type="button"
            data-testid="peer-open-conversation"
            onClick={onOpenConversation}
            className="h-auto min-h-7 min-w-0 shrink px-0 text-start whitespace-normal text-foreground focus-visible:underline pointer-coarse:min-h-11"
          >
            {openConversationLabel}
          </Button>
          {timestamp}
        </div>
      ) : null}
    </ActivityRow>
  );
}

/** The working bot with what it is doing right now, such as its current tool call. */
export function ActiveBotGlyph({ bots, label }: { bots: GroupAvatarMember[]; label: string }) {
  return (
    <div role="status" className="flex min-h-10 min-w-0 items-center gap-2.5 px-1">
      <GroupAvatar members={bots} size={28} />
      <span dir="auto" className="min-w-0 truncate text-[15px] text-muted-foreground text-shimmer">
        {label}
      </span>
    </div>
  );
}
