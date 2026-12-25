import { Trans, useLingui } from "@lingui/react/macro";
import { Command, CommandGroup, CommandItem, CommandList } from "@mycellios/ui-web";
import { Folder, Info, Plus, SquarePen, Users } from "lucide-react";
import { IconTooltip } from "../../components/IconTooltip";

export function BotCreatePicker({
  onNewChat,
  onCreateBot,
  onCreateGroup,
  onCreateSpace,
}: {
  onNewChat: () => void;
  onCreateBot: () => void;
  onCreateGroup: () => void;
  onCreateSpace?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div data-testid="bot-create-picker" className="w-[min(240px,calc(100vw-2rem))]">
      {/* Focusable so arrows and Enter keep working without a search field. */}
      <Command tabIndex={0} className="h-auto max-h-(--available-height) rounded-none border-0 bg-transparent p-0 outline-none">
        <CommandList className="max-h-none p-1">
          <CommandGroup>
            <CommandItem value="new-chat" data-testid="create-new-chat" onSelect={onNewChat} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><SquarePen size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New chat</Trans>
            </CommandItem>
            <CommandItem value="create-new-bot" data-testid="create-new-bot" onSelect={onCreateBot} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><Plus size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New bot</Trans>
            </CommandItem>
            <CommandItem value="create-group" data-testid="create-new-group" onSelect={onCreateGroup} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><Users size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New group</Trans>
            </CommandItem>
            {onCreateSpace ? <CommandItem value="create-space" data-testid="create-new-space" onSelect={onCreateSpace} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><Folder size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <span className="min-w-0 flex-1 truncate"><Trans>New project</Trans></span>
              <PickerInfo testId="picker-info-space" label={t`Keep related Micos, conversations, files and memory together.`} />
            </CommandItem> : null}
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  );
}

/** Explains a command row on hover without selecting the row. */
function PickerInfo({ testId, label }: { testId: string; label: string }) {
  return (
    <IconTooltip label={label} side="right">
      <button
        type="button"
        data-testid={testId}
        aria-label={label}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          event.preventDefault();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="-mr-2 shrink-0 cursor-default rounded p-1 text-muted-foreground/70 opacity-0 transition-opacity duration-150 group-focus-within/command-item:opacity-100 group-hover/command-item:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Info size={14} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </IconTooltip>
  );
}
