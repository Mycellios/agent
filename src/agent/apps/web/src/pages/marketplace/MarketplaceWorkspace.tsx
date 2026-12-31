import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  Blocks,
  BookOpen,
  Bot as BotIcon,
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  LayoutGrid,
} from "lucide-react";
import type { connectedAppMarks } from "../../lib/connected-apps";
import { desktopDragClass } from "../../lib/desktop";
import { hifaStoreEnabled } from "../../lib/hifa-store";
import { PluginsOverlay } from "../PluginsOverlay";
import { AgentsMarketplace } from "./AgentsMarketplace";
import { type MarketplaceTab } from "./catalog";
import { SkillsMarketplace } from "./SkillsMarketplace";
import { HostedWebs } from "./HostedWebs";
import "./marketplace.css";
import "./mycellios-apps.css";

const MENU_PREFERENCE = "mycellios:marketplace:menu-collapsed";

function showSection(nav: HTMLElement, section: Element) {
  if (nav.scrollWidth > nav.clientWidth) {
    section.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

export function MarketplaceWorkspace(props: {
  tab: MarketplaceTab;
  onTab: (tab: MarketplaceTab) => void;
  scope: string;
  spaceId?: string | null;
  bots: Bot[];
  activeBotId?: string;
  onExit: () => void;
  onMcp: () => void;
  onWhatsAppLink?: () => void;
  /** Opens a new conversation with the text already in the composer. */
  onStartChat?: (prompt: string) => void;
  onCreated: (bot: Bot) => void;
  onShowBot: (id: string) => void;
  onBotsChanged: () => Promise<void>;
  onCreateBot: () => void;
  onOpenStudio?: () => void;
  onConnectedAppsChange?: (apps: ReturnType<typeof connectedAppMarks>) => void;
  /** Slug of the integration whose page opens first, from a link on the public integration guides. */
  initialIntegration?: string | undefined;
  onInitialIntegrationOpened?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const storeAvailable = hifaStoreEnabled();
  const navigationId = useId();
  const navigation = useRef<HTMLElement>(null);
  // A deep link or larger text can put the current page beyond the mobile strip.
  useLayoutEffect(() => {
    const nav = navigation.current;
    const selected = nav?.querySelector('[aria-current="page"]');
    if (!nav || !selected) return;
    const reveal = () => showSection(nav, nav.querySelector(":focus-visible") ?? selected);
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [props.tab]);
  const [menuCollapsed, setMenuCollapsed] = useState(() => {
    try { return localStorage.getItem(MENU_PREFERENCE) === "1"; }
    catch { return false; }
  });
  const menuLabel = menuCollapsed ? t`Expand Marketplace menu` : t`Collapse Marketplace menu`;
  function toggleMenu() {
    const next = !menuCollapsed;
    setMenuCollapsed(next);
    try { localStorage.setItem(MENU_PREFERENCE, next ? "1" : "0"); }
    catch { /* The menu still works when browser storage is unavailable. */ }
  }
  const tabs = [
    { id: "mycellios-apps" as const, label: "Hifa Store", icon: LayoutGrid },
    { id: "apps" as const, label: t`Integrations`, icon: Blocks },
    { id: "agents" as const, label: t`Micos`, icon: BotIcon },
    { id: "skills" as const, label: t`Skills`, icon: BookOpen },
  ];
  return (
    <section className="rk-marketplace" data-testid="marketplace-workspace">
      <header
        className={`rk-page-header rk-market-topbar rk-window-buttons-clear ${desktopDragClass()}`}
        data-testid="conversation-header"
      >
        <Button
          variant="ghost"
          size="sm"
          className="app-no-drag max-md:-ms-3 rk-market-back"
          aria-label={t`Back to chat`}
          title={t`Back to chat`}
          onClick={props.onExit}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span className="max-md:hidden">{t`Back to chat`}</span>
        </Button>
        <span className="rk-market-title">Marketplace</span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="app-no-drag rk-market-menu-toggle"
          aria-label={menuLabel}
          title={menuLabel}
          aria-expanded={!menuCollapsed}
          aria-controls={navigationId}
          onClick={toggleMenu}
        >
          {menuCollapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
        </Button>
      </header>
      <div className="rk-market-layout">
        <aside className="rk-market-nav" id={navigationId} hidden={menuCollapsed}>
          <nav
            ref={navigation}
            aria-label={t`Marketplace sections`}
            onFocus={(event) => {
              if (event.target.matches(":focus-visible"))
                showSection(event.currentTarget, event.target);
            }}
          >
            {tabs.map(({ id, label, icon: Icon }) => (
              <Button
                variant="ghost"
                key={id}
                aria-current={id === props.tab ? "page" : undefined}
                disabled={id === "mycellios-apps" && !storeAvailable}
                onClick={() => props.onTab(id)}
              >
                <Icon size={16} strokeWidth={1.6} />
                <span>{label}</span>
                {id === "mycellios-apps" && !storeAvailable ? <span className="rk-market-soon-badge">{t`Coming soon`}</span> : null}
              </Button>
            ))}
          </nav>
        </aside>
        <div
          className="rk-market-content rk-scroll"
          key={`${props.scope}:${props.tab}`}
        >
          {props.tab === "mycellios-apps" ? (
            !storeAvailable ? <section className="rk-market-coming-soon" aria-labelledby="hifa-store-title">
              <LayoutGrid size={28} strokeWidth={1.4} aria-hidden="true" />
              <h1 id="hifa-store-title">Hifa Store</h1>
              <p className="rk-market-coming-soon-status">{t`Coming soon`}</p>
            </section> : <HostedWebs
              scope={props.scope}
              spaceId={props.spaceId}
              bots={props.bots}
              activeBotId={props.activeBotId}
              onOpenStudio={props.onOpenStudio}
              onShowBot={props.onShowBot}
              onCreateBot={props.onCreateBot}
            />
          ) : props.tab === "apps" ? (
            <PluginsOverlay
              onConnectedAppsChange={props.onConnectedAppsChange}
              activeBotId={props.activeBotId}
              onClose={props.onExit}
              onOpenMcp={props.onMcp}
              onOpenWhatsAppLink={props.onWhatsAppLink}
              onStartChat={props.onStartChat}
              initialIntegration={props.initialIntegration}
              onInitialIntegrationOpened={props.onInitialIntegrationOpened}
            />
          ) : props.tab === "agents" ? (
            <AgentsMarketplace
              bots={props.bots}
              scope={props.scope}
              onCreated={props.onCreated}
              onOpen={props.onShowBot}
              onChanged={props.onBotsChanged}
              onCreate={props.onCreateBot}
            />
          ) : (
            <SkillsMarketplace bots={props.bots} activeBotId={props.activeBotId} />
          )}
        </div>
      </div>
    </section>
  );
}
