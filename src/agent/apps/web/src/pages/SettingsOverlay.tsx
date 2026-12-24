import "./settings/settings.css";
import { ProfileOverview } from "./settings/ProfileOverview";
import { Disclosure, ExpandedSettings } from "@mycellios/ui-web/components/ui/disclosure";
import { ProactivitySettings } from "./settings/ProactivitySettings";
import { DesktopCompanionsPanel } from "./settings/DesktopCompanionsPanel";
import { AppBehaviorPanel } from "./settings/GeneralPreferences";
import { desktopBridge, desktopHidesTitleBar } from "../lib/desktop";
import { useLingui } from "@lingui/react/macro";
import { spaceLabel } from "../lib/space-label";
import type { Bot, BusyMessageMode, SpaceMemoryConfig } from "@mycellios/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  Input,
  OptionSelect,
} from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  PanelTop,
  Power,
  PanelRight,
  ArrowLeftRight,
  Bot as BotIcon,
  Brain,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Cpu,
  ChartColumn,
  CreditCard,
  KeyRound,
  ListChecks,
  MousePointer2,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  UserRound,
  Users,
  Hash,
  MessagesSquare,
  Volume2,
  XIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApprovalRulesSettings } from "../components/ApprovalRulesSettings";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { PcDevices } from "../components/PcDevices";
import { useDeveloperMode } from "../lib/developer-mode";
import { spaceQueries, useQueryUserId, writeSaved } from "../lib/query";
import { SpaceRpcProvider } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import {
  ComputerSettingsPanel,
  GeneralSettingsPanels,
  UsageSettingsPanel,
} from "./AccountSettingsOverlay";
import { BillingSettingsPanel } from "./BillingSettingsPanel";
import { MemorySettingsOverlay } from "./MemorySettingsOverlay";
import { McpServersOverlay } from "./McpServersOverlay";
import { ModelSettingsOverlay } from "./ModelSettingsOverlay";
import { SpaceSettingOverrides } from "./SpaceSettingOverrides";
import { RunLogsSettingsPanel } from "./RunLogsSettingsPanel";
import { SharedChannelsPanel } from "./SharedChannelsPanel";
import { SpaceMembersPanel } from "./SpaceMembersPanel";
import { SpaceSettingsPanel } from "./SpaceSettingsPanel";
import {
  MicosSettingsPanel,
  MobileSettingsPanel,
  VoiceEntryPanel,
} from "./settings/CompanionPanels";
import { ApiKeysSettingsPanel } from "./settings/ApiKeysSettings";
import { ApiPlanSettingsPanel, ApiUsageSettingsPanel } from "./settings/MycelliosApiSettings";
import { TransferSettingsPanel } from "./settings/TransferSettings";
import { NotificationsPanel } from "./settings/NotificationsPanel";
import { settingsKeywords, settingsMatch } from "./settings/navigation";
import { UpdatesPanel } from "./settings/UpdatesPanel";
import type { SettingsSpace } from "./shell/dialogs";
import { spaceSettingsSections, type SettingsSection } from "./shell-overlay";
import { VoiceSettingsOverlay } from "./VoiceSettingsOverlay";

/** Front pages that open on the section list on phones. */
const mobileListFirst: ReadonlySet<SettingsSection> = new Set(["general", "space"]);

/** Account settings that also display data from a selected space. */
const accountSectionsWithSpaceData: ReadonlySet<SettingsSection> = new Set([
  "logs", "agents", "proactivity", "notifications", "agent-dock",
]);

type NavItem = {
  id: SettingsSection | "chat-apps";
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  keywords?: string;
  /** Account and this computer sections sit under their own heading, as in the reference app. */
  group?: "account" | "computer";
  /** Opens another panel instead of a settings section. */
  action?: () => void;
};

export function SettingsOverlay({
  bots = [],
  onBotNotificationsChange,
  onBusyMessageModeChange,
  onOpenMico,
  onWhatsNew,
  onOpenVoice,
  voiceTarget,
  space,
  spaces = [],
  currentSpaceId,
  onSpaceChange,
  onRenameSpace,
  onDeleteSpace,
  spaceMembersEnabled = false,
  onLeaveSpace,
  email,
  name,
  usage,
  onUsageOpen,
  followUps,
  section: initialSection,
  onSectionChange,
  onNameSaved,
  timezone,
  onTimezoneChange,
  billingEnabled = false,
  sandboxProvider,
  onSandboxProviderChange,
  messagingEnabled = false,
  onOpenMessaging,
  onOpenSkills,
  memoryConfig,
  onMemoryConfigChange,
  onClose,
}: {
  followUps?: boolean;
  bots?: Bot[];
  onBotNotificationsChange?: (id: string, enabled: boolean) => Promise<void>;
  onBusyMessageModeChange?: (id: string, value: BusyMessageMode | null) => Promise<void>;
  onOpenMico?: (id: string) => void;
  onWhatsNew?: () => void;
  onOpenVoice?: () => void;
  voiceTarget?: { id: string; name: string; providerReady?: boolean; transcribe?: boolean };
  /** The space the per-space sections act on; it need not be the selected space. */
  space?: SettingsSpace | null;
  spaces?: { id: string; name: string; isDefault?: boolean }[];
  /** The space the app is showing; its memory config comes from the shell. */
  currentSpaceId?: string | null;
  onSpaceChange?: (spaceId: string) => void;
  onRenameSpace?: (spaceId: string, name: string) => Promise<void>;
  onDeleteSpace?: (spaceId: string) => Promise<void>;
  /** The deployment lets owners invite people to Spaces other than Personal. */
  spaceMembersEnabled?: boolean;
  /** The viewer left a Space someone else owns. */
  onLeaveSpace?: (spaceId: string) => void;
  email?: string | null;
  name: string;
  usage?: {
    runs: number;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens?: number | null;
  } | null;
  onUsageOpen: () => void;
  /** The section to show; a new value moves the open panel there. */
  section: SettingsSection;
  /** Notified after the panel moves; the panel owns its current section. */
  onSectionChange?: (section: SettingsSection) => void;
  onNameSaved?: () => Promise<void>;
  timezone: string | null;
  onTimezoneChange: (timezone: string) => Promise<void>;
  billingEnabled?: boolean;
  sandboxProvider?: string | null;
  onSandboxProviderChange?: (sandboxProvider: string) => void;
  messagingEnabled?: boolean;
  onOpenMessaging?: () => void;
  onOpenSkills?: () => void;
  memoryConfig: SpaceMemoryConfig | null | undefined;
  onMemoryConfigChange: (config: SpaceMemoryConfig | null) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const [developerMode] = useDeveloperMode();
  const panelRef = useRef<HTMLDivElement>(null);
  const [navElement, setNavElement] = useState<HTMLElement | null>(null);
  // Phones show either the section list or one section, as native settings do. Opening the
  // panel's front page starts on the list; a deep link opens its section with a way back.
  const [mobileList, setMobileList] = useState(() => mobileListFirst.has(initialSection));
  // Which way the phone moved last: into a section slides it in, Back slides the list back.
  const [mobileMotion, setMobileMotion] = useState<"push" | "pop">();
  const mobileFocus = useRef<"list" | "section" | null>(null);
  const mobileOpener = useRef<SettingsSection | null>(null);
  const sectionTitleRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const usageRef = useRef<HTMLDivElement>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [localVoiceBusy, setLocalVoiceBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [formState, setFormState] = useState({ busy: false, dirty: false });
  // The Micos section reports busy separately; it only adds its unsaved instruction draft.
  const micosDirty = useCallback((dirty: boolean) => setFormState(current => current.dirty === dirty ? current : { ...current, dirty }), []);
  const [leaveAction, setLeaveAction] = useState<(() => void) | null>(null);
  const [search, setSearch] = useState("");
  const userId = useQueryUserId();
  // Section changes stay inside this panel: lifting them into the shell re-rendered the
  // whole app (roster, transcript) behind the overlay on every click.
  const [requestedSection, setRequestedSection] = useState(initialSection);
  const [shownInitial, setShownInitial] = useState(initialSection);
  if (shownInitial !== initialSection) {
    setShownInitial(initialSection);
    setRequestedSection(initialSection);
    setMobileList(false);
  }
  const changeSection = (next: SettingsSection) => {
    setRequestedSection(next);
    if (mobileList) {
      setMobileMotion("push");
      mobileFocus.current = "section";
      mobileOpener.current = next;
    }
    setMobileList(false);
    onSectionChange?.(next);
  };
  useLayoutEffect(() => {
    const target = mobileFocus.current;
    mobileFocus.current = null;
    if (!target || window.matchMedia?.("(min-width: 48rem)").matches !== false) return;
    if (target === "section") {
      sectionTitleRef.current?.focus({ preventScroll: true });
      return;
    }
    const opener = mobileOpener.current
      ? navElement?.querySelector<HTMLButtonElement>(`[data-testid="settings-nav-${mobileOpener.current}"]:not(:disabled)`)
      : navElement?.querySelector<HTMLButtonElement>('[aria-current="page"]:not(:disabled)');
    (opener ?? searchRef.current)?.focus();
  }, [mobileList, navElement]);
  const [, setKeepComputerRecovery] = useState(false);
  const recoveryHoldTimer = useRef<number | undefined>(undefined);
  const showComputer = true;
  const showUpdates = true;
  // A shared Space offers its channels and membership. Its settings stay with its owner.
  const sharedSpace = Boolean(space?.role && space.role !== "owner");
  const membersAvailable = spaceMembersEnabled && Boolean(space) && !space?.isDefault;
  // Keep unavailable device/developer sections out; Billing explains disabled payments in place.
  const availableSection =
    (requestedSection === "logs" && !developerMode) ||
    (requestedSection === "computer" && !showComputer) ||
    (requestedSection === "updates" && !showUpdates)
      ? "general"
      : requestedSection === "usage" ? "profile" : requestedSection;
  const section: SettingsSection = sharedSpace
    ? availableSection === "space-members" || availableSection === "api-keys" ? availableSection : "space-channels"
    : (availableSection === "space-members" || availableSection === "space-channels") && !membersAvailable
      ? "space"
      : availableSection;
  const [companionBusy, setCompanionBusy] = useState(false);
  const [behaviorBusy, setBehaviorBusy] = useState(false);
  const [computerBusy, setComputerBusy] = useState(false);
  const panelBusy = memoryBusy || voiceBusy || localVoiceBusy || notificationBusy || companionBusy || behaviorBusy || computerBusy || formState.busy;
  const serverSettings = spaceSettingsSections.has(section);
  const spaceScoped = serverSettings || accountSectionsWithSpaceData.has(section);
  const overrideSetting =
    section === "space-providers" ? "models" :
    section === "space-voice" ? "voice" :
    section === "space-approvals" ? "confirmations" : null;
  const spaceId = spaceScoped ? (space?.id ?? null) : null;
  // The shell only holds the selected space's memory config; another space's loads here.
  const otherSpace = Boolean(spaceId && currentSpaceId && spaceId !== currentSpaceId);
  // Cached per space, so a switch never shows the previous space's config.
  const queryClient = useQueryClient();
  const accountId = spaces.find(item => item.isDefault)?.id ?? null;
  const accountServers = useQuery(spaceQueries(userId, accountId).mcp.servers.list.queryOptions({
    enabled: section === "space-mcp" && Boolean(accountId && spaceId && accountId !== spaceId && !sharedSpace),
  }));
  const otherMemoryOptions = spaceQueries(userId, spaceId).memory.providerConfig.queryOptions({
    enabled: section === "memory" && otherSpace,
  });
  const otherMemory = useQuery(otherMemoryOptions);
  const otherBotsOptions = spaceQueries(userId, spaceId).bots.list.queryOptions({
    enabled: otherSpace && (section === "agents" || section === "notifications" || section === "agent-dock" || (section === "api-keys" && !sharedSpace)),
  });
  const otherBots = useQuery(otherBotsOptions);
  const shownBots = (otherSpace ? (otherBots.data ?? []) : bots).filter(
    (bot) => !spaceId || bot.spaceId === spaceId,
  );
  const botsBlocked = otherSpace && (otherBots.isError || otherBots.data === undefined);
  const botsReadState = otherBots.isError ? (
    <div role="alert" className="space-y-3">
      <p className="text-sm text-destructive">
        {errorText(otherBots.error, t`Could not load Micos.`)}
      </p>
      <Button variant="outline" onClick={() => void otherBots.refetch()}>{t`Retry`}</Button>
    </div>
  ) : (
    <LoadingSkeleton />
  );
  async function updateNotification(id: string, enabled: boolean) {
    await onBotNotificationsChange?.(id, enabled);
    if (otherSpace)
      await writeSaved(queryClient, otherBotsOptions.queryKey, (current) =>
        (current ?? []).map((bot) => (bot.id === id ? { ...bot, notifyOnFinish: enabled } : bot)),
      );
  }
  const otherMemoryError =
    otherMemory.isError && !otherMemory.isFetching && otherMemory.data === undefined
      ? errorText(otherMemory.error)
      : undefined;
  const otherMemoryConfig = otherMemory.data;
  const setOtherMemoryConfig = (config: SpaceMemoryConfig | null) =>
    void writeSaved(queryClient, otherMemoryOptions.queryKey, () => config);
  const releaseComputerRecovery = useCallback(() => {
    window.clearTimeout(recoveryHoldTimer.current);
    recoveryHoldTimer.current = undefined;
    setKeepComputerRecovery(false);
  }, []);
  const holdComputerRecovery = useCallback(() => {
    setKeepComputerRecovery(true);
    window.clearTimeout(recoveryHoldTimer.current);
    recoveryHoldTimer.current = window.setTimeout(() => {
      recoveryHoldTimer.current = undefined;
      setKeepComputerRecovery(false);
    }, 4000);
  }, []);

  useEffect(() => {
    if (section !== "computer") releaseComputerRecovery();
  }, [section, releaseComputerRecovery]);
  useEffect(() => () => window.clearTimeout(recoveryHoldTimer.current), []);

  useEffect(() => {
    if (section === "profile") {
      onUsageOpen();
      if (requestedSection === "usage") usageRef.current?.focus();
    }
  }, [section, requestedSection, onUsageOpen]);

  const settingsTitle = serverSettings && !space?.isDefault ? t`Project settings` : t`Account settings`;
  // macOS draws the window buttons over the top-left of this full-window panel.
  const macWindowButtons = desktopHidesTitleBar();
  const channelsNav: NavItem = { id: "space-channels", label: t`Channels`, icon: Hash };
  const navItems: NavItem[] = sharedSpace ? [
    channelsNav,
    { id: "space-members", label: t`Members`, icon: Users },
    { id: "api-keys", label: t`API keys`, icon: KeyRound, group: "account" },
  ] : serverSettings ? [
    { id: "space", label: t`General`, icon: Settings },
    ...(membersAvailable ? [channelsNav, { id: "space-members" as const, label: t`Members`, icon: Users }] : []),
    { id: "memory", label: t`Memory`, icon: Brain },
    { id: "space-mcp", label: t`Connections`, keywords: "MCP", icon: Cpu },
    { id: "space-providers", label: t`Providers`, icon: Cpu },
    { id: "space-voice", label: t`Voice`, icon: Volume2 },
    { id: "space-approvals", label: t`Approvals`, icon: ShieldCheck },
  ] : [
    { id: "general", label: t`General`, icon: Settings },
    { id: "agents", label: t`Micos`, icon: BotIcon },
    { id: "proactivity", label: t`Proactivity`, icon: Bell },
    ...(messagingEnabled && onOpenMessaging
      ? [{ id: "chat-apps" as const, label: t`Chat apps`, icon: MessagesSquare, action: onOpenMessaging }]
      : []),
    { id: "models", label: t`Models`, icon: Cpu },
    { id: "notifications", label: t`Notifications`, icon: Bell },
    { id: "voice", label: t`Voice`, icon: Volume2 },
    { id: "confirmations", label: t`Approvals`, icon: ShieldCheck },
    { id: "space-mcp" as const, label: t`Connections`, keywords: "MCP", icon: Cpu },
    ...(developerMode ? [{ id: "logs" as const, label: t`Logs`, icon: ListChecks }] : []),
    { id: "profile", label: t`Profile`, icon: UserRound, group: "account" as const },
    { id: "billing" as const, label: t`Billing`, icon: CreditCard, group: "account" as const },
    { id: "api-keys" as const, label: t`API keys`, icon: KeyRound, group: "account" as const },
    { id: "api-plan" as const, label: t`API subscription`, icon: Receipt, group: "account" as const },
    { id: "api-usage" as const, label: t`API usage`, icon: ChartColumn, group: "account" as const },
    { id: "transfer" as const, label: t`Transfer`, icon: ArrowLeftRight, group: "account" as const },
    { id: "mobile", label: t`Mobile connection`, icon: Smartphone, group: "account" as const },
    { id: "app-behavior" as const, label: t`Application behavior`, icon: Power, group: "computer" as const },
    { id: "dynamic-island" as const, label: t`Mycellios Island`, icon: PanelTop, group: "computer" as const },
    { id: "agent-dock" as const, label: t`Mico dock`, icon: PanelRight, group: "computer" as const },
    ...(showComputer ? [{ id: "computer" as const, label: t`Computer use`, icon: MousePointer2, group: "computer" as const }] : []),
    ...(showUpdates ? [{ id: "updates" as const, label: t`Updates`, icon: CloudDownload, group: "computer" as const }] : []),
  ];
  const navGroups = [
    { id: undefined, label: null },
    { id: "account" as const, label: t`Account` },
    { id: "computer" as const, label: t`This computer` },
  ];
  const extraSections = new Set<NavItem["id"]>(serverSettings ? [] : ["models", "confirmations", "logs"]);
  const visibleItems = navItems.filter((item) =>
    settingsMatch({ ...item, keywords: settingsKeywords[item.id] }, search),
  );

  useEffect(() => {
    const nav = navElement;
    if (!nav) return;
    // A long list scrolls: keep the selected section in view after deep links and resizes.
    const revealSection = () => {
      if (nav.scrollHeight > nav.clientHeight || nav.scrollWidth > nav.clientWidth) {
        nav.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
        });
      }
    };
    revealSection();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(revealSection);
    observer?.observe(nav);
    return () => observer?.disconnect();
  }, [navElement, section, showComputer, billingEnabled, showUpdates, i18n.locale, search]);

  function renderNavItem(item: NavItem) {
    const Icon = item.icon;
    const active = item.id === section;
    return (
      <button
        key={item.id}
        type="button"
        data-testid={`settings-nav-${item.id}`}
        aria-current={active ? "page" : undefined}
        disabled={panelBusy}
        onClick={() => {
          const { id, action } = item;
          leaveSettings(() => (action ? action() : id !== "chat-apps" && changeSection(id)));
        }}
        className={`rk-settings-nav-item flex shrink-0 items-center gap-3 rounded-[10px] px-3 py-2.5 text-start text-[15px] transition-colors md:gap-2 md:rounded-md md:px-2 md:py-[5px] md:text-[13px] md:leading-tight disabled:pointer-events-none disabled:opacity-50 ${
          active
            ? "md:bg-accent md:text-accent-foreground"
            : "md:text-muted-foreground md:hover:bg-accent md:hover:text-foreground"
        }`}
      >
        <Icon className="size-[18px] shrink-0 text-muted-foreground md:size-[15px] md:text-current" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 break-words">{item.label}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground md:hidden rtl:rotate-180" />
      </button>
    );
  }

  useEffect(() => {
    if (!search.trim() || panelBusy) return;
    const rows = [...(panelRef.current?.querySelectorAll<HTMLElement>(".rk-settings-row") ?? [])];
    const row = rows.find(row => settingsMatch({ label: row.textContent ?? "" }, search));
    if (!row) return;
    row.setAttribute("data-settings-match", "");
    const frame = requestAnimationFrame(() => row.scrollIntoView?.({ block: "center", behavior: "instant" }));
    return () => { cancelAnimationFrame(frame); row.removeAttribute("data-settings-match"); };
  }, [search, section, panelBusy]);

  const sectionTitle =
    navItems.find((item) => item.id === section)?.label ??
    (section === "general" ? t`General` : t`Settings`);

  const closeLabel =
    section === "models"
      ? t`Close model settings`
      : section === "memory"
        ? t`Close memory settings`
        : section === "voice"
          ? t`Close voice settings`
          : t`Close user settings`;

  function leaveSettings(next: () => void) {
    if (panelBusy) return;
    if (formState.dirty) {
      setLeaveAction(() => next);
      return;
    }
    next();
  }

  function requestClose() {
    leaveSettings(onClose);
  }

  return (
    <ExpandedSettings><Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (panelBusy || formState.dirty) {
          details.cancel();
          if (!panelBusy) requestClose();
          return;
        }
        requestClose();
      }}
    >
      <DialogContent
        ref={panelRef}
        data-testid="user-settings"
        data-settings-section={section}
        data-settings-scope={serverSettings ? "space" : "account"}
        data-window-buttons={macWindowButtons ? "darwin" : undefined}
        showCloseButton={false}
        initialFocus={() =>
          requestedSection === "usage" ? (usageRef.current ?? panelRef.current) : panelRef.current
        }
        className="inset-0 top-0 left-0 flex max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none bg-background p-0 pt-(--rk-app-top-inset) pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] ring-0 sm:max-w-none data-open:animate-none data-closed:animate-none"
      >
        <div className="flex min-h-0 flex-1 flex-col md:flex-row" data-mobile-view={mobileList ? "list" : "section"} data-mobile-motion={mobileMotion}>
          <div className={`rk-settings-master flex min-h-0 flex-col md:w-[220px] md:shrink-0 md:border-e md:border-border ${mobileList ? "max-md:flex-1" : "max-md:hidden"}`}>
            <div className="space-y-3 px-4 pt-3 pb-3 md:space-y-2 md:px-3 md:pt-3 md:pb-1">
              <div className="flex min-h-10 items-center justify-between gap-2 md:min-h-0">
                <p className={macWindowButtons ? "rk-settings-title app-drag text-[22px] font-semibold tracking-[-0.01em] md:text-sm" : "text-[22px] font-semibold tracking-[-0.01em] md:text-sm"}>{settingsTitle}</p>
                <DialogClose
                  aria-label={closeLabel}
                  disabled={panelBusy}
                  className="md:hidden"
                  render={<Button variant="ghost" size="icon" className="size-11" />}
                >
                  <XIcon />
                </DialogClose>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground md:start-2.5 md:size-3.5" />
                <Input
                  ref={searchRef}
                  data-testid="settings-search"
                  aria-label={t`Search settings`}
                  placeholder={t`Search settings…`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && search) {
                      event.stopPropagation();
                      setSearch("");
                    }
                    if (event.key === "Enter" && visibleItems.length === 1) {
                      event.preventDefault();
                      const { id, action } = visibleItems[0]!;
                      leaveSettings(() => (action ? action() : id !== "chat-apps" && changeSection(id)));
                    }
                  }}
                  className="h-11 rounded-[10px] bg-muted/70 ps-9 pe-12 text-base md:h-8 md:rounded-lg md:bg-muted/50 md:ps-8 md:pe-8 md:text-xs"
                />
                {search ? (
                  <button
                    type="button"
                    className="absolute end-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring md:size-7"
                    aria-label={t`Clear settings search`}
                    onClick={() => setSearch("")}
                  >
                    <XIcon size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <nav
              ref={setNavElement}
              data-testid="settings-nav"
              aria-label={settingsTitle}
              className="rk-scroll flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 pt-1 pb-6 md:gap-px md:px-2 md:py-1"
            >
              {navGroups.map(({ id, label }) => {
                const items = visibleItems.filter(item => item.group === id);
                if (!items.length) return null;
                return <div key={id ?? "main"} className="flex flex-col md:contents">
                  {label ? <p className="px-1 pb-1.5 text-[13px] font-medium text-muted-foreground md:px-2 md:pt-3 md:pb-0.5 md:text-[11px]">{label}</p> : null}
                  <div className="rk-settings-nav-group flex flex-col md:contents">
                    {items.filter(item => !extraSections.has(item.id)).map(renderNavItem)}
                    {items.filter(item => extraSections.has(item.id)).map(renderNavItem)}
                  </div>
                </div>;
              })}
              {!visibleItems.length ? (
                <p
                  role="status"
                  className="px-2 py-3 text-sm text-muted-foreground"
                >{t`No settings found.`}</p>
              ) : null}
            </nav>
          </div>

          <div className={`rk-settings-detail flex min-h-0 min-w-0 flex-1 flex-col ${mobileList ? "max-md:hidden" : ""}`}>
            <div
              data-testid="settings-header"
              // On macOS the panel covers the top row, so its header moves the window instead.
              className={`${macWindowButtons ? "app-drag " : ""}flex shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-2 md:items-start md:gap-4 md:px-8 md:pb-5 md:pt-7`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-1 md:items-start">
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 md:hidden"
                  aria-label={t`Back`}
                  disabled={panelBusy}
                  onClick={() => leaveSettings(() => {
                    mobileFocus.current = "list";
                    setMobileMotion("pop");
                    setMobileList(true);
                  })}
                >
                  <ChevronLeft className="size-5 rtl:rotate-180" />
                </Button>
                <div className="flex min-w-0 flex-col gap-1 md:gap-2">
                  <DialogTitle ref={sectionTitleRef} tabIndex={-1} className="truncate text-[17px] font-semibold text-foreground md:whitespace-normal md:text-heading2 md:font-medium">
                    {sectionTitle}
                  </DialogTitle>
                  {!spaceScoped ? null : space && !sharedSpace && spaces.length > 1 && onSpaceChange ? (
                    <OptionSelect
                      className="w-56 max-w-full"
                      data-testid="settings-space"
                      aria-label={t`Account and projects`}
                      options={spaces.map((option) => ({ value: option.id, label: option.isDefault ? t`Account` : spaceLabel(option.name) }))}
                      value={space.id}
                      disabled={panelBusy}
                      onValueChange={(next) => {
                        if (next !== space.id) leaveSettings(() => onSpaceChange(next));
                      }}
                    />
                  ) : space && (serverSettings || spaces.length > 1) ? (
                    <p
                      data-testid="settings-space"
                      className="break-words text-[13px] text-muted-foreground md:text-sm"
                    >
                      {space.isDefault ? t`Account` : spaceLabel(space.name)}
                    </p>
                  ) : null}
                </div>
              </div>
              <DialogClose
                aria-label={closeLabel}
                disabled={panelBusy}
                render={<Button variant="ghost" size="icon-sm" className="max-md:size-11" />}
              >
                <XIcon />
              </DialogClose>
            </div>

            <SpaceRpcProvider spaceId={spaceId}>
              <div
                key={spaceId ?? "selected"}
                data-testid="settings-scroll"
                className={`rk-settings-page min-h-0 flex-1 ${
                  section === "memory"
                    ? "flex flex-col overflow-hidden"
                    : "rk-scroll overflow-y-auto overscroll-contain px-4 pb-8 pt-5 md:px-8 md:pb-8 md:pt-6"
                }`}
              >
                {section === "general" ? (
                  <div className="rk-settings-shortcuts mb-4">
                    <Button variant="outline" size="sm" onClick={() => leaveSettings(() => changeSection("api-keys"))}>
                      <KeyRound aria-hidden size={14} />{t`API keys`}
                    </Button>
                  </div>
                ) : null}
                {section === "general" || section === "profile" ? (
                  <GeneralSettingsPanels
                    key={section}
                    mode={section === "profile" ? "profile" : "general"}
                    accountId={userId ?? undefined}
                    profileOverview={(edit, busy) => <SpaceRpcProvider key={JSON.stringify([userId,space?.id ?? currentSpaceId])} spaceId={space?.id ?? currentSpaceId}>
                      <ProfileOverview name={name} accountId={userId ?? ""} bots={shownBots} timezone={timezone} onEdit={edit} disabled={busy} />
                    </SpaceRpcProvider>}
                    onFormStateChange={setFormState}
                    email={email}
                    name={name}
                    onNameSaved={onNameSaved}
                    timezone={timezone}
                    onTimezoneChange={onTimezoneChange}
                    messagingEnabled={messagingEnabled}
                    onOpenSkills={onOpenSkills ? () => leaveSettings(onOpenSkills) : undefined}
                    onOpenMessaging={
                      onOpenMessaging ? () => leaveSettings(onOpenMessaging) : undefined
                    }
                  />
                ) : null}
                {section === "agent-dock" && botsBlocked ? botsReadState : (section === "dynamic-island" || section === "agent-dock") && <DesktopCompanionsPanel
                  key={section} kind={section === "agent-dock" ? "dock" : "island"} bots={shownBots} accountId={userId ?? undefined} spaces={spaces} currentSpaceId={currentSpaceId} onBusyChange={setCompanionBusy} />}
                {section === "proactivity" && <ProactivitySettings key={spaceId} openList={followUps} onLeaveList={() => onSectionChange?.("proactivity")} />}
                {section === "agents" && botsBlocked ? (
                  botsReadState
                ) : section === "agents" ? (
                  <MicosSettingsPanel
                    onProactivity={() => leaveSettings(() => changeSection("proactivity"))}
                    bots={shownBots}
                    onBusyChange={setCompanionBusy}
                    onDirtyChange={micosDirty}
                    onBusyMessageModeChange={onBusyMessageModeChange}
                    onOpen={onOpenMico ? (id) => leaveSettings(() => onOpenMico(id)) : undefined}
                    onSkills={onOpenSkills ? () => leaveSettings(onOpenSkills) : undefined}
                    onModels={() => leaveSettings(() => changeSection("models"))}
                  />
                ) : null}
                {section === "notifications" && botsBlocked ? (
                  botsReadState
                ) : section === "notifications" ? (
                  <NotificationsPanel
                    key={userId ?? "anonymous"}
                    scope={userId ?? ""}
                    bots={shownBots}
                    onUpdate={onBotNotificationsChange ? updateNotification : undefined}
                    onBusyChange={setNotificationBusy}
                  />
                ) : null}
                {section === "mobile" ? <MobileSettingsPanel accountId={userId ?? undefined} /> : null}
                {section === "api-keys" ? <ApiKeysSettingsPanel key={userId ?? "signed-out"} accountId={userId ?? undefined} accountOnly={sharedSpace} bots={sharedSpace || botsBlocked ? [] : shownBots} /> : null}
                {section === "api-plan" ? <ApiPlanSettingsPanel key={userId ?? "signed-out"} accountId={userId ?? undefined} /> : null}
                {section === "api-usage" ? <ApiUsageSettingsPanel key={userId ?? "signed-out"} accountId={userId ?? undefined} /> : null}
                {section === "transfer" ? <TransferSettingsPanel key={`${userId ?? "signed-out"}:${space?.id ?? ""}`} /> : null}
                {section === "app-behavior" ? <AppBehaviorPanel onBusyChange={setBehaviorBusy} /> : null}
                {section === "space" && space ? (
                  <SpaceSettingsPanel
                    key={space.id}
                    space={space}
                    onRename={(name) => onRenameSpace?.(space.id, name) ?? Promise.resolve()}
                    onDelete={() => onDeleteSpace?.(space.id) ?? Promise.resolve()}
                  />
                ) : null}
                {section === "space-channels" && space && userId ? (
                  <SharedChannelsPanel key={`${userId}:${space.id}`} spaceId={space.id}
                    userId={userId} owner={!sharedSpace} />
                ) : null}
                {section === "space-members" && space ? (
                  <SpaceMembersPanel
                    key={space.id}
                    spaceName={space.name}
                    onLeft={() => onLeaveSpace?.(space.id)}
                  />
                ) : null}
                {overrideSetting && space ? (
                  <SpaceSettingOverrides
                    key={overrideSetting}
                    setting={overrideSetting}
                    onClose={requestClose}
                    onBusyChange={setVoiceBusy}
                    onFormStateChange={setFormState}
                    onRequestLeave={leaveSettings}
                  />
                ) : null}
                {section === "space-mcp" && space ? (
                  <McpServersOverlay
                    embedded
                    account={space.isDefault === true}
                    inherited={accountId && space.id !== accountId ? accountServers.data : undefined}
                    onManageAccount={accountId && space.id !== accountId && onSpaceChange
                      ? () => leaveSettings(() => onSpaceChange(accountId)) : undefined}
                    onClose={requestClose}
                  />
                ) : null}
                {section === "confirmations" ? <ApprovalRulesSettings scope="account" /> : null}
                {section === "profile" ? (
                  <Disclosure summary={t`Usage and costs`} className="rk-settings-details mt-6">
                    <SpaceRpcProvider key={JSON.stringify([userId,space?.id ?? currentSpaceId])} spaceId={space?.id ?? currentSpaceId}>
                      <UsageSettingsPanel usage={usage} panelRef={usageRef} />
                    </SpaceRpcProvider>
                  </Disclosure>
                ) : null}
                {section === "logs" ? <RunLogsSettingsPanel /> : null}
                {section === "computer" && showComputer ? (
                  <div className="space-y-4"><ComputerSettingsPanel
                    showTechnicalDetails={developerMode}
                    sandboxProvider={sandboxProvider}
                    onSandboxProviderChange={(next) => {
                      onSandboxProviderChange?.(next);
                      holdComputerRecovery();
                    }}
                    onRecoveryDismissed={releaseComputerRecovery}
                    onBusyChange={setComputerBusy}
                  /><SpaceRpcProvider key={JSON.stringify([userId,space?.id ?? currentSpaceId])} spaceId={space?.id ?? currentSpaceId}>
                    <PcDevices />
                  </SpaceRpcProvider><div className="rk-settings-shortcuts"><Button variant="outline" size="sm" onClick={() => leaveSettings(() => changeSection("confirmations"))}>{t`Manage approvals`}</Button></div></div>
                ) : null}
                {section === "billing" ? <div className="space-y-4"><BillingSettingsPanel enabled={billingEnabled} /><div className="rk-settings-shortcuts"><Button variant="outline" size="sm" onClick={() => leaveSettings(() => changeSection("usage"))}>{t`View usage`}</Button></div></div> : null}
                {section === "updates" && showUpdates ? (
                  <UpdatesPanel
                    ownerId={userId ?? undefined}
                    onWhatsNew={onWhatsNew ? () => leaveSettings(onWhatsNew) : undefined}
                    onClose={requestClose}
                    onBusyChange={setCompanionBusy}
                  />
                ) : null}
                {section === "models" ? (
                  <ModelSettingsOverlay
                    embedded
                    providersOnly
                    scope="account"
                    onClose={requestClose}
                    onFormStateChange={setFormState}
                    onRequestLeave={leaveSettings}
                    onBackupSettings={() => leaveSettings(() => changeSection("agents"))}
                  />
                ) : null}
                {section === "memory" && otherSpace && otherMemoryError ? (
                  <div className="px-6 py-6 sm:px-8">
                    <p className="mb-4 text-sm text-destructive">{otherMemoryError}</p>
                    <Button variant="outline" onClick={() => void otherMemory.refetch()}>
                      {t`Retry`}
                    </Button>
                  </div>
                ) : section === "memory" ? (
                  <MemorySettingsOverlay
                    embedded
                    onClose={requestClose}
                    config={otherSpace ? otherMemoryConfig : memoryConfig}
                    onConfigChange={otherSpace ? setOtherMemoryConfig : onMemoryConfigChange}
                    onBusyChange={setMemoryBusy}
                    onFormStateChange={setFormState}
                  />
                ) : null}
                {section === "voice" ? (
                  <>
                    <VoiceEntryPanel onBusyChange={setLocalVoiceBusy} accountId={userId ?? undefined} previewBotId={voiceTarget?.id ?? shownBots[0]?.id} voiceTarget={voiceTarget}
                      onModels={() => leaveSettings(() => changeSection("models"))}
                      spaceId={space?.id ?? currentSpaceId}
                      onOpen={onOpenVoice ? () => leaveSettings(onOpenVoice) : undefined} />
                    <Disclosure collapsibleInSettings summary={t`Connected voice services`} className="rk-settings-details"
                      summaryClassName="w-full py-3 text-sm font-medium">
                    <VoiceSettingsOverlay
                      onFormStateChange={setFormState}
                      embedded
                      scope="account"
                      onClose={requestClose}
                      onBusyChange={setVoiceBusy}
                    />
                    </Disclosure>
                  </>
                ) : null}
              </div>
            </SpaceRpcProvider>
          </div>
        </div>
        <AlertDialog
          open={leaveAction !== null}
          onOpenChange={(open) => {
            if (!open) setLeaveAction(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Discard unsaved changes?`}</AlertDialogTitle>
              <AlertDialogDescription>{t`Your changes have not been saved. Stay here to save them, or discard them to continue.`}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t`Keep editing`}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  const next = leaveAction;
                  setLeaveAction(null);
                  setFormState({ busy: false, dirty: false });
                  next?.();
                }}
              >{t`Discard changes`}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog></ExpandedSettings>
  );
}
