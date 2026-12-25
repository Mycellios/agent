import { Trans } from "@lingui/react/macro";
import { Command, CommandGroup, CommandItem, CommandList } from "@mycellios/ui-web";
import { Plus, SquarePen, Users } from "lucide-react";

export function BotCreatePicker({
  onNewChat,
  onCreateBot,
  onCreateGroup,
}: {
  onNewChat: () => void;
  onCreateBot: () => void;
  onCreateGroup: () => void;
}) {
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
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  );
}
