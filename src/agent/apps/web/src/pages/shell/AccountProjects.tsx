import { useLingui } from "@lingui/react/macro";
import type { Space, SharedSpace } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { Brain, ChevronDown, CircleUserRound, Files, Folder, FolderOpen, Plus, Settings, Users } from "lucide-react";
import { useState } from "react";
import { selectedSpaceLabel } from "../../lib/space-label";

type Destination = Pick<Space, "id" | "isDefault" | "name" | "bots" | "groups">;

export function AccountProjects({
  spaces, currentId, shared, onOpen, onSettings, onShared, onCreate, onFiles, onMemory,
}: {
  spaces: readonly Destination[];
  currentId: string | null;
  shared: readonly SharedSpace[];
  onOpen(id: string, path: string): void;
  onSettings(id: string): void;
  onShared(id: string): void;
  onCreate(): void;
  onFiles(): void;
  onMemory(): void;
}) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState<boolean>();
  const collapsed = !(expanded ?? (shared.length > 0));
  const waiting = (space: Destination) => space.bots.some(bot =>
    bot.status === "waiting_input" || bot.status === "waiting_takeover" || (bot.conversations?.waiting ?? 0) > 0);
  const unread = (space: Destination) => space.bots.some(bot => bot.unread || (bot.conversations?.unread ?? 0) > 0)
    || space.groups.some(group => group.unread);
  function signal(rows: readonly Destination[]) {
    const pending = rows.some(waiting);
    if (!pending && !rows.some(unread)) return null;
    return <span data-project-signal={pending ? "waiting" : "unread"}
      className={`size-2 shrink-0 rounded-full ${pending ? "bg-warning" : "bg-unread"}`}>
      <span className="sr-only">{pending ? t`Needs you` : t`New messages`}</span>
    </span>;
  }
  const account = spaces.find(item => item.isDefault);
  const projects = spaces.filter(item => !item.isDefault);
  const current = spaces.find(item => item.id === currentId);
  const row = (item: Destination) => {
    const active = item.id === currentId;
    const Icon = item.isDefault ? CircleUserRound : active ? FolderOpen : Folder;
    const label = selectedSpaceLabel(spaces, item.id);
    const first = item.bots[0];
    const group = item.groups[0];
    const path = first ? `/app/${first.id}` : group ? `/app/g/${group.id}` : "/app";
    return (
      <div key={item.id} data-destination={item.id} className={`flex min-w-0 items-center rounded-lg ${active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/60"}`}>
        <Button variant="ghost" title={label} className="h-9 min-w-0 flex-1 justify-start gap-2 px-2 hover:bg-transparent max-md:h-11"
          aria-current={active ? "page" : undefined} onClick={() => { if (!active) onOpen(item.id, path); }}>
          <Icon aria-hidden size={17} className="shrink-0" />
          <span className={`truncate ${active ? "font-semibold" : "font-normal"}`}>{label}</span>
          {!active && signal([item])}
          <span className="ms-auto text-xs font-normal tabular-nums text-muted-foreground">{item.bots.length}<span className="sr-only"> {item.bots.length === 1 ? t`Mico` : t`Micos`}</span></span>
        </Button>
        <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground max-md:size-11"
          data-testid={active ? "current-destination-settings" : undefined} aria-label={t`Settings for ${label}`} title={t`Settings for ${label}`} onClick={() => onSettings(item.id)}>
          <Settings size={15} aria-hidden />
        </Button>
      </div>
    );
  };
  return (
    <nav aria-label={t`Account and projects`} className="mb-1 min-w-0 border-b border-sidebar-border pb-2">
      {account && row(account)}
      <div className="mt-1 flex items-center justify-between">
        <Button variant="text" size="sm" aria-expanded={!collapsed} onClick={() => setExpanded(collapsed)}
          className="min-w-0 flex-1 justify-start gap-1 px-2 text-xs font-medium text-muted-foreground max-md:h-11">
          {t`Projects`}
          {collapsed && signal(projects.filter(project => project.id !== currentId))}
          <ChevronDown aria-hidden size={14} className={`transition-transform motion-reduce:transition-none ${collapsed ? "-rotate-90" : ""}`} />
        </Button>
        <Button variant="ghost" size="icon-sm" className="max-md:size-11" aria-label={t`New project`} title={t`New project`} onClick={onCreate}><Plus aria-hidden size={16} /></Button>
      </div>
      {collapsed ? current && !current.isDefault && row(current) : <>
        {projects.map(row)}
        {shared.map(item => (
          <Button key={item.id} variant="ghost" data-testid="shared-space" className="h-9 w-full justify-start gap-2 px-2 max-md:h-11" onClick={() => onShared(item.id)}>
            <Users aria-hidden size={16} /><span className="truncate">{item.name}</span>
            <span className="ms-auto truncate text-xs text-muted-foreground">{item.ownerName}</span>
          </Button>
        ))}
        {!projects.length && !shared.length && (
          <Button variant="ghost" onClick={onCreate} className="h-10 w-full justify-start gap-2 px-2 text-sm text-muted-foreground max-md:h-11">
            <Folder size={16} aria-hidden />{t`Create your first project`}
          </Button>
        )}
      </>}
      {current && <div className="mt-2 grid grid-cols-2 gap-1">
        <Button size="sm" variant="ghost" className="min-w-0 gap-1.5 px-1 max-md:h-11" onClick={onFiles}><Files aria-hidden size={15} /><span className="truncate">{t`Files`}</span></Button>
        <Button size="sm" variant="ghost" className="min-w-0 gap-1.5 px-1 max-md:h-11" onClick={onMemory}><Brain aria-hidden size={15} /><span className="truncate">{t`Memory`}</span></Button>
      </div>}
    </nav>
  );
}
