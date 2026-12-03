import "./settings/settings.css";
import { ProfileOverview } from "./settings/ProfileOverview";
import { Disclosure, ExpandedSettings } from "@mycellios/ui-web/components/ui/disclosure";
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
  Volume2,
  XIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ApprovalRulesSettings } from "../components/ApprovalRulesSettings";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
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

/** Account settings that also display data from a selected space. */
const accountSectionsWithSpaceData: ReadonlySet<SettingsSection> = new Set([
  "logs", "agents", "notifications", "agent-dock",
]);

type NavItem = {
  id: SettingsSection;
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  keywords?: string;
  /** Account and this computer sections sit under their own heading, as in the reference app. */
  group?: "account" | "computer";
};

export function SettingsOverlay({
  bots = [],
  onBotNotificationsChange,
  onBusyMessageModeChange,
  onOpenMico,
  onWhatsNew,
  onOpenVoice,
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
  bots?: Bot[];
  onBotNotificationsChange?: (id: string, enabled: boolean) => Promise<void>;
  onBusyMessageModeChange?: (id: string, value: BusyMessageMode | null) => Promise<void>;
  onOpenMico?: (id: string) => void;
  onWhatsNew?: () => void;
  onOpenVoice?: () => void;
  /** The space the per-space sections act on; it need not be the selected space. */
  space?: SettingsSpace | null;
  spaces?: { id: string; name: string }[];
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
  const [navOverflow, setNavOverflow] = useState({ previous: false, next: false });
  const usageRef = useRef<HTMLDivElement>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [localVoiceBusy, setLocalVoiceBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [formState, setFormState] = useState({ busy: false, dirty: false });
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
  }
  const changeSection = (next: SettingsSection) => {
    setRequestedSection(next);
    onSectionChange?.(next);
  };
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
    ? availableSection === "space-members" ? "space-members" : "space-channels"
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
  const otherMemoryOptions = spaceQueries(userId, spaceId).memory.providerConfig.queryOptions({
    enabled: section === "memory" && otherSpace,
  });
  const otherMemory = useQuery(otherMemoryOptions);
  const otherBotsOptions = spaceQueries(userId, spaceId).bots.list.queryOptions({
    enabled: otherSpace && (section === "agents" || section === "notifications" || section === "agent-dock"),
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

  const settingsTitle = serverSettings ? t`Space settings` : t`Your settings`;
  // macOS draws the window buttons over the top-left of this full-window panel.
  const macWindowButtons = desktopHidesTitleBar();
  const channelsNav: NavItem = { id: "space-channels", label: t`Channels`, icon: Hash };
  const navItems: NavItem[] = serverSettings ? sharedSpace ? [
    channelsNav,
    { id: "space-members", label: t`Members`, icon: Users },
  ] : [
    { id: "space", label: t`General`, icon: Settings },
    ...(membersAvailable ? [channelsNav, { id: "space-members" as const, label: t`Members`, icon: Users }] : []),
    { id: "memory", label: t`Memory`, icon: Brain },
    { id: "space-mcp", label: "MCP", icon: Cpu },
    { id: "space-providers", label: t`Providers`, icon: Cpu },
    { id: "space-voice", label: t`Voice`, icon: Volume2 },
    { id: "space-approvals", label: t`Approvals`, icon: ShieldCheck },
  ] : [
    { id: "general", label: t`General`, icon: Settings },
    { id: "agents", label: t`Micos`, icon: BotIcon },
    { id: "models", label: t`Models`, icon: Cpu },
    { id: "notifications", label: t`Notifications`, icon: Bell },
    { id: "voice", label: t`Voice`, icon: Volume2 },
    { id: "confirmations", label: t`Approvals`, icon: ShieldCheck },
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
  const extraSections = new Set<SettingsSection>(serverSettings ? [] : ["models", "confirmations", "logs"]);
  const visibleItems = navItems.filter((item) =>
    settingsMatch({ ...item, keywords: settingsKeywords[item.id] }, search),
  );

  useEffect(() => {
    const nav = navElement;
    if (!nav) return;
    const measure = () => {
      const offset = Math.abs(nav.scrollLeft);
      const previous = offset > 1;
      const next = nav.scrollWidth - nav.clientWidth - offset > 1;
      setNavOverflow((current) => current.previous === previous && current.next === next
        ? current
        : { previous, next });
    };
    const revealSection = () => {
      if (nav.scrollWidth > nav.clientWidth) {
        nav.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
        });
      }
      measure();
    };
    revealSection();
    nav.addEventListener("scroll", measure);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(revealSection);
    observer?.observe(nav);
    return () => {
      nav.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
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
        onClick={() => leaveSettings(() => changeSection(item.id))}
        className={`flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-[13.5px] transition-colors md:gap-2 md:rounded-md md:px-2 md:py-[5px] md:text-[13px] md:leading-tight disabled:pointer-events-none disabled:opacity-50 ${
          active
            ? "bg-accent text-accent-foreground"
            : "text-muted-foreground hover:bg-accent hover:text-foreground"
        }`}
      >
        <Icon className="size-4 shrink-0 md:size-[15px]" strokeWidth={1.75} />
        <span className="whitespace-nowrap md:whitespace-normal">{item.label}</span>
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

  function scrollSections(direction: number) {
    const nav = navElement;
    if (!nav) return;
    const rtl = getComputedStyle(nav).direction === "rtl";
    nav.scrollBy({ left: nav.clientWidth * 0.75 * direction * (rtl ? -1 : 1), behavior: "smooth" });
  }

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
        className="inset-0 top-0 left-0 flex max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none bg-background p-0 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] ring-0 sm:max-w-none data-open:animate-none data-closed:animate-none"
      >
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="flex min-h-0 shrink-0 flex-col border-b border-border md:w-[220px] md:border-b-0 md:border-e">
            <div className="space-y-3 px-4 pt-4 pb-2 md:space-y-2 md:px-3 md:pt-3 md:pb-1">
              <p className={macWindowButtons ? "rk-settings-title app-drag text-sm font-semibold" : "text-sm font-semibold"}>{settingsTitle}</p>
              <div className="relative">
                <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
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
                      leaveSettings(() => changeSection(visibleItems[0]!.id));
                    }
                  }}
                  className="h-8 rounded-lg bg-muted/50 ps-8 pe-8 text-xs max-md:h-11 max-md:pe-12 max-md:text-base"
                />
                {search ? (
                  <button
                    type="button"
                    className="absolute end-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
                    aria-label={t`Clear settings search`}
                    onClick={() => setSearch("")}
                  >
                    <XIcon size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex min-h-0 items-center gap-1 px-3 md:flex-1 md:px-0">
              {/* Reserve arrow space so showing controls does not change the overflow measurement. */}
              <Button
                variant="ghost"
                size="icon-sm"
                className={`shrink-0 md:hidden ${navOverflow.previous || navOverflow.next ? "" : "invisible"}`}
                aria-label={t`Previous settings sections`}
                disabled={!navOverflow.previous || panelBusy}
                onClick={() => scrollSections(-1)}
              >
                <ChevronLeft className="rtl:rotate-180" />
              </Button>
              <nav
                ref={setNavElement}
                data-testid="settings-nav"
                aria-label={settingsTitle}
                className="flex min-h-0 min-w-0 flex-1 flex-row gap-1 overflow-x-auto py-2 max-md:[scrollbar-width:none] md:h-full md:w-full md:flex-col md:gap-px md:overflow-y-auto md:px-2 md:py-1"
              >
                {navGroups.map(({ id, label }) => {
                  const items = visibleItems.filter(item => item.group === id);
                  if (!items.length) return null;
                  return <Fragment key={id ?? "main"}>
                    {label ? <p className="hidden px-2 pt-3 pb-0.5 text-[11px] font-medium text-muted-foreground md:block">{label}</p> : null}
                    {items.filter(item => !extraSections.has(item.id)).map(renderNavItem)}
                    {items.filter(item => extraSections.has(item.id)).map(renderNavItem)}
                  </Fragment>;
                })}
                {!visibleItems.length ? (
                  <p
                    role="status"
                    className="px-2 py-3 text-sm text-muted-foreground"
                  >{t`No settings found.`}</p>
                ) : null}
              </nav>
              <Button
                variant="ghost"
                size="icon-sm"
                className={`shrink-0 md:hidden ${navOverflow.previous || navOverflow.next ? "" : "invisible"}`}
                aria-label={t`Next settings sections`}
                disabled={!navOverflow.next || panelBusy}
                onClick={() => scrollSections(1)}
              >
                <ChevronRight className="rtl:rotate-180" />
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div
              data-testid="settings-header"
              // On macOS the panel covers the top row, so its header moves the window instead.
              className={`${macWindowButtons ? "app-drag " : ""}flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 pb-5 pt-6 sm:px-8 sm:pt-7`}
            >
              <div className="flex min-w-0 flex-col gap-2">
                <DialogTitle className="text-heading2 font-medium text-foreground">
                  {sectionTitle}
                </DialogTitle>
                {!spaceScoped ? null : space && !sharedSpace && spaces.length > 1 && onSpaceChange ? (
                  <OptionSelect
                    className="w-56 max-w-full"
                    data-testid="settings-space"
                    aria-label={t`Space`}
                    options={spaces.map((option) => ({ value: option.id, label: spaceLabel(option.name) }))}
                    value={space.id}
                    disabled={panelBusy}
                    onValueChange={(next) => {
                      if (next !== space.id) leaveSettings(() => onSpaceChange(next));
                    }}
                  />
                ) : space && (serverSettings || spaces.length > 1) ? (
                  <p
                    data-testid="settings-space"
                    className="break-words text-sm text-muted-foreground"
                  >
                    {spaceLabel(space.name)}
                  </p>
                ) : null}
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
                    : "rk-scroll overflow-y-auto overscroll-contain px-6 pb-6 pt-6 sm:px-8 sm:pb-8"
                }`}
              >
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
                {section === "agents" && botsBlocked ? (
                  botsReadState
                ) : section === "agents" ? (
                  <MicosSettingsPanel
                    bots={shownBots}
                    onBusyChange={setCompanionBusy}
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
                {section === "api-keys" ? <ApiKeysSettingsPanel key={userId ?? "signed-out"} accountId={userId ?? undefined} /> : null}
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
                  <McpServersOverlay embedded onClose={requestClose} />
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
                  /><div className="rk-settings-shortcuts"><Button variant="outline" size="sm" onClick={() => leaveSettings(() => changeSection("confirmations"))}>{t`Manage approvals`}</Button></div></div>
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
                    <VoiceEntryPanel onBusyChange={setLocalVoiceBusy} accountId={userId ?? undefined} previewBotId={shownBots[0]?.id}
                      onModels={() => leaveSettings(() => changeSection("models"))}
                      spaceId={space?.id ?? currentSpaceId}
                      onOpen={onOpenVoice ? () => leaveSettings(onOpenVoice) : undefined} />
                    <Disclosure summary={t`Connected voice services`} className="rk-settings-details"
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
