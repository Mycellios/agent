import { useLingui } from "@lingui/react/macro";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@mycellios/ui-web";
import { Blocks, Globe, Pin } from "lucide-react";
import {
  ActivityIcon,
  DashboardIcon,
  BoardIcon,
  LibraryIcon,
  MemoryIcon,
  MicoIcon,
  MoreIcon,
  PrivateIcon,
  RoutinesIcon,
  ScheduleIcon,
  SettingsIcon,
  StoreIcon,
  TasksIcon,
  UsageIcon,
  WorkflowsIcon,
  type RailIcon,
} from "./rail-icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { MycelliosWordmark } from "../../components/MycelliosBrand";
import { desktopBridge, desktopHidesTitleBar, windowChromeKind } from "../../lib/desktop";
import {
  type RailPage,
  railPinsKey,
  readRailPins,
  writeRailPins,
} from "../../lib/workspace-rail-pins";
import { WindowChrome } from "../WindowChrome";
import { ProviderQuota } from "../../components/ProviderQuota";
import { HelpMenu } from "../../components/HelpMenu";
import { ServerConnections } from "../../components/ServerConnections";
import { hifaStoreEnabled } from "../../lib/hifa-store";
import { routinesAvailable } from "../../lib/routines-availability";
import { workflowsAvailable } from "../../lib/workflows-availability";

type WorkspaceRailProps = {
  mobile?: boolean;
  header?: ReactNode;
  footer?: ReactNode;
  /** Rail entry for referral gifts (Invite friends). */
  invite?: ReactNode;
  onNavigate?: () => void;
  scope: string;
  /** The open Mico: a This PC Mico's plan usage comes from its own PC's Codex. */
  activeBotId?: string;
  activity: boolean;
  dashboard?: boolean;
  hasDashboard?: boolean;
  onDashboard?: () => void;
  library?: boolean;
  memory?: boolean;
  onMemory?: () => void;
  usage?: boolean;
  marketplace?: boolean;
  apps?: boolean;
  onApps?: () => void;
  integrations?: boolean;
  onMarketIntegrations?: () => void;
  networkStats?: boolean;
  onNetworkStats?: () => void;
  schedule?: boolean;
  onSchedule?: () => void;
  tasks?: boolean;
  onTasks?: () => void;
  workflows?: boolean;
  onWorkflows?: () => void;
  routines?: boolean;
  onRoutines?: () => void;
  onChats: () => void;
  onActivity: () => void;
  onArtifacts: () => void;
  onIntegrations: () => void;
  onUsage: () => void;
  onSettings: () => void;
  onModels?: () => void;
  onWhatsNew?: () => void;
  onBoard?: () => void;
  /** Desktop only: Private Micos kept on this PC (specs/private-mico/spec.md). */
  onPrivate?: () => void;
};

export function WorkspaceRail(props: WorkspaceRailProps) {
  return <WorkspaceRailContent key={props.scope} {...props} />;
}

function WorkspaceRailContent(props: WorkspaceRailProps) {
  const { t } = useLingui();
  const storeAvailable = hifaStoreEnabled();
  const desktop = desktopBridge();
  const [savedPins, setPins] = useState(() => readRailPins(props.scope));
  const hiddenKey = railPinsKey(props.scope) + ":dashboard-hidden";
  const readHidden = () => {
    try { return localStorage.getItem(hiddenKey) === "1"; } catch { return false; }
  };
  const [hidden, setHidden] = useState(readHidden);
  const pins: RailPage[] = !hidden && !savedPins.includes("dashboard") && (props.hasDashboard || props.dashboard)
    ? [...savedPins, "dashboard"] : savedPins;
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === hiddenKey) setHidden(readHidden());
      if (event.key === null || event.key === railPinsKey(props.scope))
        setPins(readRailPins(props.scope));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [props.scope]);
  const pages: {
    id: RailPage;
    label: string;
    icon: RailIcon;
    action: () => void;
    current?: boolean;
    extra?: boolean;
    unavailable?: boolean;
  }[] = [
    ...(props.onRoutines
      ? [
          {
            id: "routines" as const,
            label: t`Routines`,
            icon: RoutinesIcon,
            action: props.onRoutines,
            current: props.routines,
            unavailable: !routinesAvailable(),
          },
        ]
      : []),
    ...(props.onWorkflows
      ? [
          {
            id: "workflows" as const,
            label: t`Workflows`,
            icon: WorkflowsIcon,
            action: props.onWorkflows,
            current: props.workflows,
            unavailable: !workflowsAvailable(),
          },
        ]
      : []),
    ...(props.onTasks
      ? [
          {
            id: "tasks" as const,
            label: t`Tasks`,
            icon: TasksIcon,
            action: props.onTasks,
            current: props.tasks,
          },
        ]
      : []),
    ...(props.onSchedule
      ? [
          {
            id: "schedule" as const,
            label: t`Schedule`,
            icon: ScheduleIcon,
            action: props.onSchedule,
            current: props.schedule,
          },
        ]
      : []),
    { id: "usage", label: t`Usage`, icon: UsageIcon, action: props.onUsage, current: props.usage },
    {
      id: "activity",
      label: t`Run history`,
      icon: ActivityIcon,
      action: props.onActivity,
      current: props.activity,
      extra: true,
    },
    ...(props.onDashboard
      ? [{ id: "dashboard" as const, label: t`Dashboard`, icon: DashboardIcon, action: props.onDashboard, current: props.dashboard, extra: true }]
      : []),
    { id: "files", label: t`Library`, icon: LibraryIcon, action: props.onArtifacts, current: props.library, extra: true },
    ...(props.onMemory
      ? [{ id: "memory" as const, label: t`Memory`, icon: MemoryIcon, action: props.onMemory, current: props.memory, extra: true }]
      : []),
    ...(props.onBoard
      ? [
          {
            id: "board" as const,
            label: t`Board`,
            icon: BoardIcon,
            action: props.onBoard,
            extra: true,
          },
        ]
      : []),
    ...(props.onPrivate
      ? [{ id: "private" as const, label: t`Private Micos`, icon: PrivateIcon, action: props.onPrivate, extra: true }]
      : []),
  ];
  const togglePin = (id: RailPage, checked: boolean) => {
    if (id === "dashboard") {
      setHidden(!checked);
      try { localStorage.setItem(hiddenKey, checked ? "0" : "1"); } catch { /* Window only */ }
    }
    setPins((current) => {
      const next = checked
        ? [...current.filter((page) => page !== id), id]
        : current.filter((page) => page !== id);
      writeRailPins(props.scope, next);
      return next;
    });
  };
  if (props.mobile) {
    const go = (action: () => void) => () => { props.onNavigate?.(); action(); };
    return <nav className="rk-mobile-workspace-menu" aria-label={t`Workspace navigation`}>
      {props.header}
      <div className="rk-mobile-workspace-links">
        <Button variant="ghost" aria-current={!props.activity && !props.networkStats && !pages.some(page => page.current) && !props.apps ? "page" : undefined} onClick={go(props.onChats)}><MicoIcon aria-hidden /><span>{t`Micos`}</span></Button>
        {pages.map(({ id, label, icon: Icon, action, current, unavailable }) =>
          <Button key={id} variant="ghost" disabled={unavailable} aria-current={current ? "page" : undefined} onClick={go(action)}>
            <Icon aria-hidden /><span>{label}</span>
            {unavailable ? <span className="ms-auto text-xs text-muted-foreground">{t`Coming soon`}</span> : null}
          </Button>)}
        {props.onApps ? <Button variant="ghost" disabled={!storeAvailable} onClick={go(props.onApps)}><StoreIcon aria-hidden /><span>Hifa Store</span>
          {!storeAvailable ? <span className="ms-auto text-xs text-muted-foreground">{t`Coming soon`}</span> : null}</Button> : null}
        <div className="my-3 border-t border-border" />
        <Button variant="ghost" onClick={go(props.onSettings)}><SettingsIcon aria-hidden />{t`Settings`}</Button>
      </div>
      <div className="mt-auto shrink-0 pt-4">{props.footer}</div>
    </nav>;
  }
  return (
    <nav
      data-testid="workspace-rail"
      className="rk-workspace-rail"
      aria-label={t`Workspace navigation`}
    >
      <div className={`${desktopHidesTitleBar(desktop) ? "app-drag" : ""} flex h-[51px] shrink-0 items-center justify-center`}>
        {windowChromeKind(desktop) === "controls" ? (
          <WindowChrome />
        ) : desktop?.platform === "darwin" ? null : (
          <MycelliosWordmark compact />
        )}
      </div>
      <div className="rk-rail-pages flex flex-col items-center gap-1">
        <IconTooltip label={t`Micos`}>
          <Button
            variant="ghost"
            size="icon"
            className="app-no-drag rk-rail-button"
            aria-label={t`Micos`}
            data-guest-allowed
            aria-current={(props.onApps && props.apps) || props.marketplace || props.networkStats || pages.some((page) => page.current) ? undefined : "page"}
            onClick={props.onChats}
          >
            <MicoIcon size={20} strokeWidth={1.6} aria-hidden="true" />
          </Button>
        </IconTooltip>
        <span className="rk-rail-divider" aria-hidden="true" />
        {pages
          .filter((page) => page.id === "tasks" && pins.includes(page.id))
          .map(({ id, label, icon: Icon, action, current }) => (
            <IconTooltip key={id} label={label}>
              <Button
                variant="ghost"
                size="icon"
                className="app-no-drag rk-rail-button"
                aria-label={label}
                aria-current={current ? "page" : undefined}
                onClick={action}
              >
                <Icon size={20} strokeWidth={1.6} aria-hidden="true" />
              </Button>
            </IconTooltip>
          ))}
        {pages
          .filter((page) => page.id !== "tasks" && pins.includes(page.id))
          .map(({ id, label, icon: Icon, action, current, unavailable }) => (
            <IconTooltip key={id} label={unavailable ? `${label} · ${t`Coming soon`}` : label}>
              <Button
                variant="ghost"
                size="icon"
                className="app-no-drag rk-rail-button"
                aria-label={label}
                aria-disabled={unavailable || undefined}
                title={unavailable ? `${label} · ${t`Coming soon`}` : label}
                style={unavailable ? { opacity: 0.5, cursor: "default" } : undefined}
                aria-current={current ? "page" : undefined}
                onClick={unavailable ? undefined : action}
              >
                <Icon size={20} strokeWidth={1.6} aria-hidden="true" />
              </Button>
            </IconTooltip>
          ))}
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(open) => {
            if (open && trigger.current) {
              const rect = trigger.current.getBoundingClientRect();
              anchor.current = { getBoundingClientRect: () => rect };
            }
            setMenuOpen(open);
          }}
        >
          <DropdownMenuTrigger
            ref={trigger}
            className="app-no-drag rk-rail-button"
            aria-label={t`More`}
            aria-current={
              pages.some(
                (page) => page.current && !pins.includes(page.id),
              )
                ? "page"
                : undefined
            }
          >
            <MoreIcon size={19} strokeWidth={1.6} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="right"
            align="start"
            sideOffset={2}
            anchor={() => anchor.current ?? trigger.current}
            className="app-no-drag rk-rail-more-menu"
            aria-label={t`More`}
          >
            {pages.map(({ id, label, icon: Icon, action, current, extra, unavailable }, index) => (
              <div key={id} role="none">
                {extra && !pages[index - 1]?.extra ? <DropdownMenuSeparator /> : null}
                <div
                  role="none"
                  className="rk-rail-more-row"
                  data-pinned={pins.includes(id) ? "" : undefined}
                >
                  <DropdownMenuItem disabled={unavailable} onClick={unavailable ? undefined : action} aria-current={current ? "page" : undefined}>
                    <Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                    <span className="whitespace-nowrap">{label}</span>
                    {unavailable ? <span className="ms-auto whitespace-nowrap text-xs font-normal text-muted-foreground">{t`Coming soon`}</span> : null}
                  </DropdownMenuItem>
                  <DropdownMenuCheckboxItem
                    className="rk-rail-more-pin"
                    closeOnClick={false}
                    checked={pins.includes(id)}
                    onCheckedChange={(checked) => togglePin(id, checked)}
                    aria-label={t`Pin ${label}`}
                    title={pins.includes(id) ? t`Unpin` : t`Pin`}
                  >
                    <Pin size={16} strokeWidth={1.6} aria-hidden="true" />
                  </DropdownMenuCheckboxItem>
                </div>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mt-auto flex flex-col items-center gap-1 pb-2">
        {props.onModels ? <ProviderQuota scope={props.scope} botId={props.activeBotId} onModels={props.onModels} onUsage={props.onUsage} /> : null}
        {props.onApps ? (
          <IconTooltip label={storeAvailable ? "Hifa Store" : `Hifa Store · ${t`Coming soon`}`}>
            <Button
              variant="ghost"
              size="icon"
              className="app-no-drag rk-rail-button"
              aria-label="Hifa Store"
              aria-disabled={!storeAvailable || undefined}
              title={storeAvailable ? "Hifa Store" : `Hifa Store · ${t`Coming soon`}`}
              style={!storeAvailable ? { opacity: 0.5, cursor: "default" } : undefined}
              aria-current={props.apps ? "page" : undefined}
              onClick={storeAvailable ? props.onApps : undefined}
            >
              <StoreIcon size={20} strokeWidth={1.6} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        {props.onNetworkStats ? (
          <IconTooltip label={t`Network stats`}>
            <Button variant="ghost" size="icon" className="app-no-drag rk-rail-button" aria-label={t`Network stats`} aria-current={props.networkStats ? "page" : undefined} onClick={props.onNetworkStats}>
              <Globe size={20} strokeWidth={1.6} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        {props.onMarketIntegrations ? (
          <IconTooltip label={t`Integrations`}>
            <Button
              variant="ghost"
              size="icon"
              className="app-no-drag rk-rail-button"
              aria-label={t`Integrations`}
              aria-current={props.integrations ? "page" : undefined}
              onClick={props.onMarketIntegrations}
            >
              <Blocks size={20} strokeWidth={1.6} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        {props.invite}
        <HelpMenu onWhatsNew={props.onWhatsNew ?? props.onSettings} />
        <IconTooltip label={t`Settings`}>
          <Button
            variant="ghost"
            size="icon"
            className="app-no-drag rk-rail-button"
            aria-label={t`Settings`}
            onClick={props.onSettings}
          >
            <SettingsIcon size={20} strokeWidth={1.6} />
          </Button>
        </IconTooltip>
        {props.footer}
        <ServerConnections rail />
      </div>
    </nav>
  );
}
