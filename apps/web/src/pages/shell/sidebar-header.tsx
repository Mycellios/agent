import { ServerConnections } from "../../components/ServerConnections";
import { useLingui } from "@lingui/react/macro";
import type { Bot, SharedSpace, Space } from "@mycellios/contracts";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@mycellios/ui-web";
import { ArrowLeft, ArrowRight, Check, Search, FolderPlus, Bell, ChevronsUpDown, PanelLeftClose, PanelLeftOpen, Plus, Hash, Settings, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { desktopHidesTitleBar } from "../../lib/desktop";
import { spaceLabel } from "../../lib/space-label";
import type { Panel } from "../../lib/right-panel-state";
import { BotCreatePicker } from "./bot-picker";
import { isCreateMenuHotkey } from "./command-palette-hotkey";

/**
 * Whether the create menu is open, opened by Cmd/Ctrl-N. The shell holds it from its first render,
 * so the shortcut is not lost while the sidebar is still waiting for its first data.
 */
export function useCreateMenu() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!isCreateMenuHotkey(event)) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return [open, setOpen] as const;
}

export function SidebarHeader({
  mini = false,
  search,
  onSearch,
  onCreateProject,
  onCreateFolder,
  createMenuOpen,
  setCreateMenuOpen,
  activityMode,
  toggleActivityMode,
  setBotsSidebarCollapsedPref,
  bots,
  setMobileSidebarOpen,
  setPanel,
  navigate,
  setNewSpaceOpen,
  setCreateBotOpen,
  spaces,
  sharedSpaces = [],
  spaceId,
  onSpace,
  onSharedSpace,
  onChannels,
  onSpaceSettings,
  history,
  mobileMenu,
  onOpenNavigation,
}: {
  mini?: boolean;
  search?: ReactNode;
  onSearch?: () => void;
  onCreateProject?: () => void;
  onCreateFolder?: () => void;
  createMenuOpen: boolean;
  setCreateMenuOpen: (open: boolean) => void;
  activityMode: boolean;
  toggleActivityMode: () => void;
  setBotsSidebarCollapsedPref: (collapsed: boolean) => void;
  bots: Bot[];
  setMobileSidebarOpen: (open: boolean) => void;
  setPanel: (panel: Panel) => void;
  navigate: (path: string) => void;
  setNewSpaceOpen: (open: boolean) => void;
  setCreateBotOpen: (open: boolean) => void;
  spaces: Space[];
  /** Spaces other people own that the account joined. */
  sharedSpaces?: SharedSpace[];
  spaceId: string | null;
  onSpace: (spaceId: string, path: string) => void;
  onSharedSpace?: (spaceId: string) => void;
  onChannels?: () => void;
  onSpaceSettings: () => void;
  history: { canBack: boolean; canForward: boolean; back: () => void; forward: () => void };
  onRoutines?: () => void;
  onWorkflows?: () => void;
  onTasks?: () => void;
  onSchedule?: () => void;
  onUsage?: () => void;
  mobileMenu?: ReactNode;
  onOpenNavigation?: () => void;
}) {
  const { t } = useLingui();
  const hiddenTitleBar = desktopHidesTitleBar();
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const toggleLabel = mini ? t`Show bots` : t`Minimize bots`;
  const mobile = mobileMenu != null;
  const currentSpace = spaces.find(space => space.id === spaceId);
  const spaceName = currentSpace ? spaceLabel(currentSpace.name) : null;
  const createMenu = (
        <Popover open={createMenuOpen} onOpenChange={setCreateMenuOpen}>
          <IconTooltip label={t`Create`}>
            <PopoverTrigger
              className={`app-no-drag flex items-center justify-center rounded-full outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "size-11 bg-muted/90 text-foreground/75 backdrop-blur hover:bg-accent" : "rk-create-button"}`}
              aria-label={t`Create`}
              data-testid="create-menu-trigger"
            >
              <Plus size={mobile ? 22 : 17} strokeWidth={mobile ? 1.8 : 2.2} aria-hidden="true" />
            </PopoverTrigger>
          </IconTooltip>
          {/* Unmount with the state change so the panel it opens never coexists with the menu. */}
          {createMenuOpen ? (
            <PopoverContent
              align="end"
              className="app-no-drag w-auto gap-0 overflow-hidden p-0 data-closed:animate-none"
            >
              <BotCreatePicker
                bots={bots}
                onCreateFolder={onCreateFolder ? () => { setCreateMenuOpen(false); setMobileSidebarOpen(false); onCreateFolder(); } : undefined}
                onCreateBot={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setCreateBotOpen(true);
                }}
                onShowBot={(id) => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  navigate(`/app/${id}`);
                }}
                onCreateGroup={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setPanel("create-group");
                }}
              />
              {onCreateProject ? <Button variant="ghost" className="w-full justify-start rounded-none" onClick={() => { setCreateMenuOpen(false); onCreateProject(); }}><FolderPlus size={16} />{t`New project`}</Button> : null}
            </PopoverContent>
          ) : null}
        </Popover>
  );
  // Spaces stay a data boundary but are hidden in the interface; the switcher only remains
  // for Spaces shared with the account (and on mobile for several own Spaces). Space settings live in Settings.
  // Spaces shared by other people are only reachable here.
  const sharedVisible = Boolean(onSharedSpace) && sharedSpaces.length > 0;
  const multipleSpaces = spaces.length + (onSharedSpace ? sharedSpaces.length : 0) > 1;
  const showSwitcher = mobile ? multipleSpaces : sharedVisible;
  return (
    <>
    <div
      data-testid="sidebar-topbar"
      className={mobile
        // On macOS the window buttons sit in this corner; the sheet may render outside the shell,
        // so it clears them itself (7px inset + 59px group + 12px) and drags the window.
        ? `flex shrink-0 flex-wrap items-center gap-2 px-4 pb-1 pt-2 ${hiddenTitleBar ? "app-drag ps-[78px]" : ""}`
        : `${hiddenTitleBar ? "app-drag" : ""} rk-sidebar-topbar shrink-0 items-center gap-1 ${mini ? "flex flex-col px-1 py-2" : "grid grid-cols-[minmax(0,1fr)_auto] px-2"}`}
    >
      {mobile ? <Button variant="floating" size="icon-lg" className="size-11 shrink-0 rounded-full" aria-label={onOpenNavigation ? t`Workspace navigation` : t`Close navigation`} onClick={onOpenNavigation ?? (() => setMobileSidebarOpen(false))}><PanelLeftOpen size={22} /></Button> : null}
      {!mini && showSwitcher ? <div className={mobile ? "order-last mt-3 min-w-0 basis-full" : "flex min-w-0 items-center"}>
        <Popover open={workspaceOpen} onOpenChange={setWorkspaceOpen}>
        <PopoverTrigger
          className={`app-no-drag flex min-w-0 max-w-full items-center gap-2 rounded-md text-sm font-normal outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "-ms-1 min-h-11 max-w-full px-1 text-start text-[28px] font-semibold leading-9 text-foreground" : "h-8 w-fit justify-start px-1.5"}`}
          aria-label={t`Switch workspace`}
          aria-keyshortcuts="Shift+F10"
          onContextMenu={(event) => { event.preventDefault(); setWorkspaceOpen(true); }}
          onKeyDown={(event) => {
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
            event.preventDefault();
            setWorkspaceOpen(true);
          }}
        >
          <span className="truncate">{spaceName ?? t`Spaces`}</span><ChevronsUpDown size={mobile ? 20 : 12} className="shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        {workspaceOpen ? <PopoverContent align="start" className={`app-no-drag max-h-[var(--available-height)] w-64 gap-1 overflow-y-auto p-1 [&_button]:font-normal ${mobile ? "[&_button]:min-h-11" : ""}`}>
          {multipleSpaces ? <>
          {spaces.map(space => <Button key={space.id} variant="ghost" className="justify-start" aria-current={space.id === spaceId ? "true" : undefined} onClick={() => { setWorkspaceOpen(false); const first = space.bots[0]; const group = space.groups[0]; onSpace(space.id, first ? `/app/${first.id}` : group ? `/app/g/${group.id}` : "/onboarding"); }}><span className="min-w-0 flex-1 truncate text-start">{spaceLabel(space.name)}</span>{space.id === spaceId ? <Check size={15} aria-hidden="true" className="shrink-0" /> : null}</Button>)}
          {onSharedSpace ? sharedSpaces.map(space => <Button key={space.id} variant="ghost" className="justify-start gap-2" data-testid="shared-space" onClick={() => { setWorkspaceOpen(false); onSharedSpace(space.id); }}><span className="min-w-0 truncate">{spaceLabel(space.name)}</span>{space.ownerName ? <span className="ms-auto min-w-0 shrink truncate text-xs text-muted-foreground">{space.ownerName}</span> : null}</Button>) : null}
          <div className="my-1 border-t border-border" />
          </> : null}
          {onChannels ? <Button variant="ghost" className="justify-start" onClick={() => { setWorkspaceOpen(false); onChannels(); }}><Hash size={15} />{t`Channels`}</Button> : null}
          {spaceId ? <Button variant="ghost" className="justify-start" onClick={() => { setWorkspaceOpen(false); onSpaceSettings(); }}><Settings size={15} />{t`Space settings`}</Button> : null}
          <Button variant="ghost" className="justify-start" onClick={() => { setWorkspaceOpen(false); setNewSpaceOpen(true); }}><Plus size={15} />{t`New space`}</Button>
          {mobile ? <div className="mt-1 border-t border-border pt-1"><ServerConnections /></div> : null}
        </PopoverContent> : null}
      </Popover></div> : null}
      <div className={`relative flex shrink-0 items-center ${mobile ? "gap-2" : "gap-0.5"} ${mini ? "flex-col" : showSwitcher ? "ms-auto" : "col-span-2 w-full"}`}>
        {!mini ? <div className={`hidden items-center md:flex ${showSwitcher ? "" : "me-auto"}`} data-guest-allowed>
          <IconTooltip label={t`Back`}><Button variant="ghost" size="icon-sm" className="app-no-drag size-7" aria-label={t`Back`} disabled={!history.canBack} onClick={history.back}><ArrowLeft size={15} /></Button></IconTooltip>
          <IconTooltip label={t`Forward`}><Button variant="ghost" size="icon-sm" className="app-no-drag size-7" aria-label={t`Forward`} disabled={!history.canForward} onClick={history.forward}><ArrowRight size={15} /></Button></IconTooltip>
        </div> : null}
        {onSearch ? (
          <IconTooltip label={t`Search`}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t`Search`}
              data-testid="sidebar-search-trigger"
              onClick={onSearch}
              className="app-no-drag flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground/75"
            >
              <Search size={15} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        {!mobile ? <IconTooltip label={t`Activity`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Activity`}
            aria-pressed={activityMode}
            data-activity-mode={activityMode ? "on" : "off"}
            onClick={toggleActivityMode}
            className={`app-no-drag flex h-7 w-7 items-center justify-center rounded-md md:hidden ${
              activityMode
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground/70 hover:text-foreground/75"
            }`}
          >
            <Bell
              size={15}
              strokeWidth={1.8}
              fill={activityMode ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </Button>
        </IconTooltip> : null}
        <IconTooltip label={toggleLabel}>
          <Button
            variant="ghost"
            size="icon-sm"
            className="app-no-drag hidden h-7 w-7 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground/75 md:inline-flex"
            aria-label={toggleLabel}
            data-guest-allowed
            data-testid={mini ? "restore-bots-sidebar" : "minimize-bots-sidebar"}
            onClick={() => setBotsSidebarCollapsedPref(!mini)}
          >
            {mini ? (
              <PanelLeftOpen size={15} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} strokeWidth={1.8} aria-hidden="true" />
            )}
          </Button>
        </IconTooltip>
        {mini || mobile || !search ? createMenu : null}
        {mobileMenu}
        {mobile && onOpenNavigation ? <Button variant="floating" size="icon-lg" className="size-11 rounded-full" data-guest-allowed aria-label={t`Close navigation`} onClick={() => setMobileSidebarOpen(false)}><X aria-hidden /></Button> : null}
      </div>
    </div>
    {search && !mini && !mobile ? <div data-testid="sidebar-search-row" className="mx-2.5 my-2.5 flex shrink-0 items-center gap-1.5">{search}{createMenu}</div> : null}
    </>
  );
}
