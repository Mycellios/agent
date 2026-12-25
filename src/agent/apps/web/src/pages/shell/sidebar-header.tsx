import { ServerConnections } from "../../components/ServerConnections";
import { useLingui } from "@lingui/react/macro";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@mycellios/ui-web";
import { ArrowLeft, ArrowRight, Search, Bell, PanelLeft, PanelLeftOpen, Plus, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { desktopHidesTitleBar } from "../../lib/desktop";
import { useSidebarFilter, writeSidebarFilter } from "../../lib/sidebar-filter";
import type { Panel } from "../../lib/right-panel-state";
import { BotCreatePicker } from "./bot-picker";
import { isNewChatHotkey } from "./command-palette-hotkey";

/** Search and Create sit side by side in the top bar as quiet round buttons. */
const TOP_ACTION = "size-9 bg-sidebar-accent/70 text-foreground/80 hover:bg-sidebar-accent hover:text-foreground";

/**
 * Cmd/Ctrl-N starts a new chat. The shell listens from its first render; a press made before the
 * first data arrives runs once `ready`, so the shortcut is not lost.
 */
export function useNewChatHotkey(ready: boolean, onNewChat: () => void) {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!isNewChatHotkey(event)) return;
      event.preventDefault();
      setPending(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!pending || !ready) return;
    setPending(false);
    onNewChat();
  }, [pending, ready, onNewChat]);
}

type PendingFilter = {
  active: boolean;
  count: number;
  partial: boolean;
  onChange: (active: boolean) => void;
};

const filterButtonClass = "relative h-8 rounded-none border-0 px-0 text-[13px] font-medium text-muted-foreground hover:bg-transparent aria-pressed:text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 aria-pressed:after:bg-current";

function SidebarChatFilters({ statusFilter, pendingFilter }: { statusFilter: ReactNode; pendingFilter?: PendingFilter }) {
  const { t } = useLingui();
  const filter = useSidebarFilter();
  const unreadOnly = filter.states.length === 1 && filter.states[0] === "unread";
  return (
    <div data-testid="sidebar-chat-filters" className="mx-2.5 flex shrink-0 items-center gap-4 border-b border-border ps-2">
      {[false, true].map(unread => (
        <Button key={String(unread)} variant="ghost" size="sm" aria-pressed={!pendingFilter?.active && unreadOnly === unread}
          className={filterButtonClass}
          onClick={() => {
            pendingFilter?.onChange(false);
            writeSidebarFilter({ ...filter, states: unread ? ["unread"] : [] });
          }}>
          {unread ? t({ message: "Unread", context: "sidebar chats" }) : t({ message: "All", context: "sidebar chats" })}
        </Button>
      ))}
      {pendingFilter && (
        <Button variant="ghost" size="sm" data-testid="sidebar-decisions" aria-pressed={pendingFilter.active}
          className={filterButtonClass} onClick={() => pendingFilter.onChange(true)}>
          {t({ message: "Pending", context: "sidebar chats" })}
          {pendingFilter.count > 0 && (
            <span data-testid="activity-decisions"
              className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning/15 px-1 text-[11px] font-semibold tabular-nums text-warning">
              {Math.min(9, pendingFilter.count)}{pendingFilter.count > 9 || pendingFilter.partial ? "+" : null}
            </span>
          )}
        </Button>
      )}
      <div className="ms-auto flex shrink-0">{statusFilter}</div>
    </div>
  );
}

export function SidebarHeader({
  mini = false,
  search,
  statusFilter,
  pendingFilter,
  onSearch,
  onNewChat,
  onCreateProject,
  createMenuOpen,
  setCreateMenuOpen,
  activityMode,
  toggleActivityMode,
  setBotsSidebarCollapsedPref,
  setMobileSidebarOpen,
  setPanel,
  setCreateBotOpen,
  history,
  mobileMenu,
  onOpenNavigation,
}: {
  mini?: boolean;
  search?: ReactNode;
  statusFilter?: ReactNode;
  pendingFilter?: PendingFilter;
  onSearch?: () => void;
  onNewChat: () => void;
  onCreateProject?: () => void;
  createMenuOpen: boolean;
  setCreateMenuOpen: (open: boolean) => void;
  activityMode: boolean;
  toggleActivityMode: () => void;
  setBotsSidebarCollapsedPref: (collapsed: boolean) => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setPanel: (panel: Panel) => void;
  setCreateBotOpen: (open: boolean) => void;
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
  const mobile = mobileMenu != null;
  const compact = !mobile && !mini && !hiddenTitleBar && Boolean(search);
  const createMenu = (
        <Popover open={createMenuOpen} onOpenChange={setCreateMenuOpen}>
          <IconTooltip label={t`Create`}>
            <PopoverTrigger
              className={`app-no-drag flex items-center justify-center rounded-full outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "size-11 bg-muted/90 text-foreground/75 backdrop-blur hover:bg-accent" : mini ? "rk-create-button" : compact ? "size-7 shrink-0 text-muted-foreground hover:bg-sidebar-accent" : TOP_ACTION}`}
              aria-label={t`Create`}
              data-testid="create-menu-trigger"
            >
              <Plus size={mobile ? 22 : mini || compact ? 17 : 19} strokeWidth={mobile ? 1.8 : mini ? 2.2 : 1.9} aria-hidden="true" />
            </PopoverTrigger>
          </IconTooltip>
          {/* Unmount with the state change so the panel it opens never coexists with the menu. */}
          {createMenuOpen ? (
            <PopoverContent
              align="end"
              className="app-no-drag w-auto gap-0 overflow-hidden p-0 data-closed:animate-none"
            >
              <BotCreatePicker
                onNewChat={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  onNewChat();
                }}
                onCreateSpace={onCreateProject ? () => { setCreateMenuOpen(false); onCreateProject(); } : undefined}
                onCreateBot={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setCreateBotOpen(true);
                }}
                onCreateGroup={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setPanel("create-group");
                }}
              />
            </PopoverContent>
          ) : null}
        </Popover>
  );
  return (
    <>
    <div
      data-testid="sidebar-topbar"
      className={compact ? "rk-sidebar-topbar rk-sidebar-compact flex shrink-0 items-center px-2" : mobile
        // On macOS the window buttons sit in this corner; the sheet may render outside the shell,
        // so it clears them itself (7px inset + 59px group + 12px) and drags the window.
        ? `flex shrink-0 flex-wrap items-center gap-2 px-4 pb-1 pt-2 ${hiddenTitleBar ? "app-drag ps-[78px]" : ""}`
        : `${hiddenTitleBar ? "app-drag" : ""} rk-sidebar-topbar shrink-0 items-center gap-1 ${mini ? "flex flex-col px-1 py-2" : "grid grid-cols-[minmax(0,1fr)_auto] px-2"}`}
    >
      {mobile ? <Button variant="floating" size="icon-lg" className="size-11 shrink-0 rounded-full" aria-label={onOpenNavigation ? t`Workspace navigation` : t`Close navigation`} onClick={onOpenNavigation ?? (() => setMobileSidebarOpen(false))}><PanelLeftOpen size={22} /></Button> : null}
      {mobile ? <div className="order-last min-w-0 basis-full"><ServerConnections /></div> : null}
      <div className={compact ? "flex min-w-0 flex-1 items-center gap-1" : `relative flex shrink-0 items-center ${mobile ? "gap-2" : "gap-0.5"} ${mini ? "flex-col" : mobile ? "ms-auto" : "col-span-2 w-full justify-end"}`}>
        {!mini ? <div className={compact ? "flex shrink-0 items-center gap-1" : "hidden items-center md:flex"} data-guest-allowed>
          <IconTooltip label={t`Back`}><Button variant="ghost" size="icon-sm" className="app-no-drag size-7" aria-label={t`Back`} disabled={!history.canBack} onClick={history.back}><ArrowLeft size={15} /></Button></IconTooltip>
          <IconTooltip label={t`Forward`}><Button variant="ghost" size="icon-sm" className="app-no-drag size-7" aria-label={t`Forward`} disabled={!history.canForward} onClick={history.forward}><ArrowRight size={15} /></Button></IconTooltip>
        </div> : null}
        {compact ? <div data-testid="sidebar-search-row" className="flex min-w-0 flex-1 items-center gap-1">{search}{createMenu}</div> : null}
        {!compact && onSearch && (mini || !search || activityMode) ? (
          <IconTooltip label={t`Search`}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t`Search`}
              data-testid="sidebar-search-trigger"
              onClick={onSearch}
              className={`app-no-drag flex items-center justify-center rounded-full ${mini ? "h-7 w-7 text-muted-foreground/70 hover:text-foreground/75" : TOP_ACTION}`}
            >
              <Search size={mini ? 15 : 18} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        {!mobile && !compact ? <IconTooltip label={t`Run history`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Run history`}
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
        {mini || mobile || !search ? createMenu : null}
        {!mobile && <Button variant="ghost" size="icon-sm" className="app-no-drag size-7 text-muted-foreground"
          aria-label={mini ? t`Open navigation` : t`Close navigation`} onClick={() => setBotsSidebarCollapsedPref(!mini)}>
          <PanelLeft size={16} aria-hidden />
        </Button>}
        {mobileMenu}
        {mobile && onOpenNavigation ? <Button variant="floating" size="icon-lg" className="size-11 rounded-full" data-guest-allowed aria-label={t`Close navigation`} onClick={() => setMobileSidebarOpen(false)}><X aria-hidden /></Button> : null}
      </div>
    </div>
    {search && !mini && !mobile && !compact ? <div data-testid="sidebar-search-row" className="mx-2.5 mb-1 mt-1 flex shrink-0 items-center gap-1.5">{search}{createMenu}</div> : null}
    {!mini && !mobile && !activityMode && (statusFilter || pendingFilter) ? <SidebarChatFilters statusFilter={statusFilter} pendingFilter={pendingFilter} /> : null}
    </>
  );
}
