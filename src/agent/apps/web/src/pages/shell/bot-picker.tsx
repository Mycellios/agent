import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import {
  BotAvatar,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@mycellios/ui-web";
import { Folder, FolderPlus, Info, MessageSquarePlus, Plus, SquarePen, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { IconTooltip } from "../../components/IconTooltip";

export function BotCreatePicker({
  bots,
  onNewChat,
  onCreateChatFolder,
  onCreateBot,
  onShowBot,
  onCreateGroup,
  onCreateSpace,
  onCreateFolder,
}: {
  bots: Bot[];
  onNewChat: () => void;
  onCreateChatFolder?: () => void;
  onCreateBot: () => void;
  onShowBot: (botId: string) => void;
  onCreateGroup: () => void;
  onCreateSpace?: () => void;
  onCreateFolder?: () => void;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matched = useMemo(() => {
    if (!needle) return bots;
    return bots.filter(
      (bot) => bot.name.toLowerCase().includes(needle) || bot.title.toLowerCase().includes(needle),
    );
  }, [bots, needle]);
  const showCreate =
    !needle ||
    "new bot".includes(needle) ||
    needle.split(/\s+/).every((part) => "new bot".includes(part));

  const showNewChat = !needle || "new chat".includes(needle) || t`New chat`.toLowerCase().includes(needle);

  return (
    <div data-testid="bot-create-picker" className="w-[min(320px,calc(100vw-2rem))]">
      <Command
        shouldFilter={false}
        className="h-auto max-h-(--available-height) rounded-none border-0 bg-transparent p-0"
      >
        <label className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <span className="shrink-0 text-[13px] text-muted-foreground">
            <Trans>To:</Trans>
          </span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t`Search`}
            aria-label={t`Search`}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <CommandList className="flex min-h-0 max-h-none flex-col overflow-hidden p-1 [&>[cmdk-list-sizer]]:flex [&>[cmdk-list-sizer]]:min-h-0 [&>[cmdk-list-sizer]]:flex-col">
          <CommandEmpty>
            <Trans>No bots match</Trans>
          </CommandEmpty>
          <CommandGroup className="shrink-0">
            {showNewChat ? <CommandItem value="new-chat" data-testid="create-new-chat" onSelect={onNewChat} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><SquarePen size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New chat</Trans>
            </CommandItem> : null}
            {showCreate ? (
              <CommandItem
                value="create-new-bot"
                data-testid="create-new-bot"
                onSelect={() => onCreateBot()}
                className="gap-2"
              >
                <span className="flex size-[22px] shrink-0 items-center justify-center">
                  <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <Trans>New bot</Trans>
              </CommandItem>
            ) : null}
            <CommandItem
              value="create-group"
              data-testid="create-new-group"
              onSelect={() => onCreateGroup()}
              className="gap-2"
            >
              <span className="flex size-[22px] shrink-0 items-center justify-center">
                <Users size={16} strokeWidth={1.8} aria-hidden="true" />
              </span>
              <Trans>New group chat</Trans>
            </CommandItem>
            {onCreateSpace ? <CommandItem
              value="create-space"
              data-testid="create-new-space"
              onSelect={() => onCreateSpace()}
              className="gap-2"
            >
              <span className="flex size-[22px] shrink-0 items-center justify-center">
                <Folder size={16} strokeWidth={1.8} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 truncate">
                <Trans>New project</Trans>
              </span>
              <PickerInfo
                testId="picker-info-space"
                label={t`Keep related Micos, conversations, files and memory together.`}
              />
            </CommandItem> : null}
            {onCreateChatFolder ? <CommandItem value="create-chat-folder" data-testid="create-new-chat-folder" onSelect={onCreateChatFolder} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><MessageSquarePlus size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New chat folder</Trans>
            </CommandItem> : null}
            {onCreateFolder ? <CommandItem value="create-folder" data-testid="create-new-folder" onSelect={onCreateFolder} className="gap-2">
              <span className="flex size-[22px] shrink-0 items-center justify-center"><FolderPlus size={16} strokeWidth={1.8} aria-hidden="true" /></span>
              <Trans>New folder</Trans>
            </CommandItem> : null}
          </CommandGroup>
          <CommandSeparator className="shrink-0" />
          <CommandGroup className="min-h-0 max-h-60 overflow-y-auto">
            {matched.map((bot) => (
              <CommandItem
                key={bot.id}
                value={bot.id}
                data-testid={`picker-bot-${bot.id}`}
                onSelect={() => onShowBot(bot.id)}
                className="gap-2"
              >
                <BotAvatar color={bot.color} identity={bot.id} size={22} status={bot.status} />
                <span className="min-w-0 flex-1 truncate">{bot.name}</span>
              </CommandItem>
            ))}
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
