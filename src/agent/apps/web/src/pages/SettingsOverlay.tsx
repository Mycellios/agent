import { isStoreApp } from "../lib/store-app";
import "./settings/settings-dialog.css";
import "./settings/settings.css";
import { useLingui } from "@lingui/react/macro";
import type { Bot, BusyMessageMode, Group, SpaceMemoryConfig } from "@mycellios/contracts";
import { accountDisplay } from "@mycellios/core";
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
} from "@mycellios/ui-web";
import { Disclosure, ExpandedSettings } from "@mycellios/ui-web/components/ui/disclosure";
import {
  Archive,
  ArrowLeftRight,
  Bell,
  Bot as BotIcon,
  Brain,
  CalendarClock,
  ChartColumn,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Cpu,
  CreditCard,
  KeyRound,
  ListChecks,
  MessagesSquare,
  MousePointer2,
  Palette,
  PanelRight,
  PanelTop,
  Plug,
  Power,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  UserRound,
  Volume2,
  XIcon,
} from "lucide-react";
import type { ComponentType, KeyboardEvent } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ApprovalRulesSettings } from "../components/ApprovalRulesSettings";
import { PcDevices } from "../components/PcDevices";
import { desktopHidesTitleBar } from "../lib/desktop";
import { useDeveloperMode } from "../lib/developer-mode";
import { useQueryUserId } from "../lib/query";
import {
  AppearanceSettingsPanel,
  ComputerSettingsPanel,
  GeneralSettingsPanels,
  UsageSettingsPanel,
} from "./AccountSettingsOverlay";
import { BillingSettingsPanel } from "./BillingSettingsPanel";
import { McpServersOverlay } from "./McpServersOverlay";
import { MemorySettingsOverlay } from "./MemorySettingsOverlay";
import { ModelSettingsOverlay } from "./ModelSettingsOverlay";
import { RunLogsSettingsPanel } from "./RunLogsSettingsPanel";
import { SpaceExportSection } from "./SpaceExportSection";
import { SpaceSettingOverrides } from "./SpaceSettingOverrides";
import { ApiKeysSettingsPanel } from "./settings/ApiKeysSettings";
import {
  MicosSettingsPanel,
  MobileSettingsPanel,
  VoiceEntryPanel,
} from "./settings/CompanionPanels";
import { DesktopCompanionsPanel } from "./settings/DesktopCompanionsPanel";
import { AppBehaviorPanel } from "./settings/GeneralPreferences";
import { ApiPlanSettingsPanel, ApiUsageSettingsPanel } from "./settings/MycelliosApiSettings";
import { NotificationsPanel } from "./settings/NotificationsPanel";
import { type ProactivityDestination, settingsFieldMatch, settingsKeywords, settingsMatch } from "./settings/navigation";
import { ProactivitySettings } from "./settings/ProactivitySettings";
import { ProfileOverview } from "./settings/ProfileOverview";
import { useSettingsDescription } from "./settings/section-description";
import { SettingsJumpMenu } from "./settings/SettingsJumpMenu";
import { TransferSettingsPanel } from "./settings/TransferSettings";
import { UpdatesPanel } from "./settings/UpdatesPanel";
import { ArchivedChats, type ArchivedChatsActions } from "./shell/archived-chats";
import type { SettingsSection } from "./shell-overlay";
import { VoiceSettingsOverlay } from "./VoiceSettingsOverlay";

/** Front pages that open on the section list on phones. */
const mobileListFirst: ReadonlySet<SettingsSection> = new Set(["general"]);

type NavItem = {
  id: SettingsSection | "chat-apps";
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Opens another panel instead of a settings section. */
  action?: () => void;
};

export function SettingsOverlay({
  bots = [],
  onBotNotificationsChange,
  onBusyMessageModeChange,
  onOpenMico,
  onOpenApps,
  onOpenWorkspace,
  onWhatsNew,
  onOpenVoice,
  voiceTarget,
  archived,
  currentSpaceId,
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
  onOpenApps?: () => void;
  onOpenWorkspace?: (id: string, target: ProactivityDestination) => void;
  onWhatsNew?: () => void;
  onOpenVoice?: () => void;
  voiceTarget?: { id: string; name: string; providerReady?: boolean; transcribe?: boolean };
  /** Archived Micos and groups; absent for a guest, who has none. */
  archived?: { bots: Bot[]; groups: Group[] } & ArchivedChatsActions;
  /** The personal Space the app shows. */
  currentSpaceId?: string | null;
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
  const sectionTitleRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const usageRef = useRef<HTMLDivElement>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [localVoiceBusy, setLocalVoiceBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [formState, setFormState] = useState<{
    busy: boolean;
    dirty: boolean;
    oneTimeKey?: boolean;
  }>({
    busy: false,
    dirty: false,
  });
  // The Micos section reports busy separately; it only adds its unsaved instruction draft.
  const micosDirty = useCallback(
    (dirty: boolean) =>
      setFormState((current) => (current.dirty === dirty ? current : { ...current, dirty })),
    [],
  );
  // Back on phones hides the detail pane without unmounting its fields.
  // Remount only when the user has explicitly discarded a draft.
  const [formVersion, setFormVersion] = useState(0);
  const [leaveAction, setLeaveAction] = useState<(() => void) | null>(null);
  const [search, setSearch] = useState("");
  const [proactivityTarget, setProactivityTarget] = useState<string>();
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
  function singlePane() {
    const layout = panelRef.current?.querySelector<HTMLElement>("[data-mobile-view]");
    if (layout?.clientWidth) return getComputedStyle(layout).flexDirection === "column";
    return window.matchMedia?.("(min-width: 48rem)").matches === false;
  }
  const changeSection = (next: SettingsSection) => {
    if (next === "proactivity") setProactivityTarget(search.trim());
    setRequestedSection(next);
    if (mobileList) {
      if (singlePane()) setMobileMotion("push");
      mobileFocus.current = "section";
    }
    setMobileList(false);
    onSectionChange?.(next);
  };
  useLayoutEffect(() => {
    const target = mobileFocus.current;
    mobileFocus.current = null;
    if (!target || !singlePane()) return;
    if (target === "section") {
      sectionTitleRef.current?.focus({ preventScroll: true });
      return;
    }
    const opener = navElement?.querySelector<HTMLButtonElement>(
      '[aria-current="page"]:not(:disabled)',
    );
    (opener ?? searchRef.current)?.focus();
  }, [mobileList, navElement]);
  const [, setKeepComputerRecovery] = useState(false);
  const recoveryHoldTimer = useRef<number | undefined>(undefined);
  const showComputer = true;
  const showUpdates = true;
  // Keep unavailable device/developer sections out; Billing explains disabled payments in place.
  const section: SettingsSection =
    (requestedSection === "api-plan" && isStoreApp()) ||
    (requestedSection === "logs" && !developerMode) ||
    (requestedSection === "computer" && !showComputer) ||
    (requestedSection === "updates" && !showUpdates) ||
    (requestedSection === "archived-chats" && !archived)
      ? "general"
      : requestedSection === "usage"
        ? "profile"
        : requestedSection;
  const [companionBusy, setCompanionBusy] = useState(false);
  const [behaviorBusy, setBehaviorBusy] = useState(false);
  const [computerBusy, setComputerBusy] = useState(false);
  const panelBusy =
    memoryBusy ||
    voiceBusy ||
    localVoiceBusy ||
    notificationBusy ||
    companionBusy ||
    behaviorBusy ||
    computerBusy ||
    formState.busy;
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

  const description = useSettingsDescription(section);
  const account = accountDisplay({ name, email }, t`You`);
  const settingsTitle = t`Account settings`;
  const settingsTitleId = useId();
  // Keep the system window controls clear even on small macOS windows.
  const macWindowButtons = desktopHidesTitleBar();
  const navGroups: { id: string; label: string; items: NavItem[] }[] = [
    {
      id: "preferences",
      label: t`Preferences`,
      items: [
        { id: "general", label: t`General`, icon: Settings },
        { id: "appearance", label: t`Appearance`, icon: Palette },
        { id: "notifications", label: t`Notifications`, icon: Bell },
        { id: "voice", label: t`Voice`, icon: Volume2 },
        ...(messagingEnabled && onOpenMessaging
          ? [
              {
                id: "chat-apps" as const,
                label: t`Chat apps`,
                icon: MessagesSquare,
                action: onOpenMessaging,
              },
            ]
          : []),
      ],
    },
    {
      id: "micos",
      label: t`Micos and tools`,
      items: [
        { id: "agents", label: t`Micos`, icon: BotIcon },
        { id: "proactivity", label: t`Proactivity`, icon: CalendarClock },
        { id: "models", label: t`Models`, icon: Cpu },
        { id: "memory", label: t`Memory`, icon: Brain },
        { id: "space-mcp", label: t`Connections`, icon: Plug },
        { id: "confirmations", label: t`Approvals`, icon: ShieldCheck },
      ],
    },
    {
      id: "account",
      label: t`Account`,
      items: [
        { id: "profile", label: t`Profile`, icon: UserRound },
        ...(archived
          ? [{ id: "archived-chats" as const, label: t`Archived chats`, icon: Archive }]
          : []),
        { id: "billing", label: t`Billing`, icon: CreditCard },
        { id: "transfer", label: t`Transfer`, icon: ArrowLeftRight },
        { id: "mobile", label: t`Mobile connection`, icon: Smartphone },
      ],
    },
    {
      id: "api",
      label: t`API`,
      items: [
        { id: "api-keys", label: t`API keys`, icon: KeyRound },
        ...(isStoreApp() ? [] : [{ id: "api-plan" as const, label: t`API subscription`, icon: Receipt }]),
        { id: "api-usage", label: t`API usage`, icon: ChartColumn },
      ],
    },
    {
      id: "computer",
      label: t`This computer`,
      items: [
        { id: "app-behavior", label: t`Application behavior`, icon: Power },
        { id: "dynamic-island", label: t`Mycellios Island`, icon: PanelTop },
        { id: "agent-dock", label: t`Mico dock`, icon: PanelRight },
        ...(showComputer
          ? [{ id: "computer" as const, label: t`Computer use`, icon: MousePointer2 }]
          : []),
        ...(showUpdates
          ? [{ id: "updates" as const, label: t`Updates`, icon: CloudDownload }]
          : []),
        ...(developerMode ? [{ id: "logs" as const, label: t`Logs`, icon: ListChecks }] : []),
      ],
    },
  ];
  const navItems = navGroups.flatMap((group) => group.items);
  // Index translated field names alongside cross-language aliases. Never index form values.
  const fields: Partial<Record<NavItem["id"], string[]>> = {
    appearance: [
      t`Appearance`,
      t`Theme`,
      t`Preview`,
      t`Interface size`,
      t`Logo color`,
      t`Chat color`,
      t`Chat background`,
      t`Interface font`,
      t`Code font`,
    ],
    general: [
      t`Language`,
      t`Conversations`,
      t`Chat order`,
      t`Suggest the next message`,
      t`Send shortcut`,
      t`Show agent steps`,
      t`Compact message actions`,
      t`Sidebar density`,
      t`Privacy`,
      t`Help improve Mycellios`,
      t`Link analytics to my account`,
      t`Timezone`,
      t`Developer mode`,
      t`Stream replies`,
      t`Load web images automatically`,
    ],
    profile: [
      t`Account sessions`,
      t`Edit profile`,
      t`Password`,
      t`Usage and costs`,
      t`Security`,
      t`Delete account`,
    ],
    agents: [
      t`Instructions for all Micos`,
      t`Response style`,
      t`Models and connections`,
      t`Reviews and reminders`,
      t`Continue unfinished tasks`,
      t`Local memory`,
      t`Learn skills`,
      t`Git commits`,
    ],
    proactivity: [
      t`Automatic follow-ups`,
      t`Pending items`,
      t`Alerts`,
      t`Connections`,
      t`Read replies and approvals in Gmail`,
      t`GitHub checks`,
      t`Send me suggestions`,
      t`Private AI drafts`,
    ],
    notifications: [t`Desktop notifications`, t`Show message previews`, t`Notification sound`],
    models: [t`AI models`, t`Search providers`],
    voice: [t`Microphone`, t`Connected voice services`],
    "space-mcp": [t`Server name`, t`Add server`],
    "api-keys": [t`Key name`, t`API base URL`],
  };
  const wholeWord =
    Boolean(search.trim()) &&
    settingsFieldMatch(
      search,
      navItems.flatMap((item) => fields[item.id] ?? []),
    );
  const results = navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        settingsMatch(
          {
            label: item.label,
            keywords: [group.label, settingsKeywords[item.id], ...(fields[item.id] ?? [])].join(
              " ",
            ),
          },
          search,
          wholeWord,
        ),
      ),
    }))
    .filter((group) => group.items.length);
  // When Enter opens the first result, prefer a visible title over an incidental keyword.
  if (search.trim()) {
    const direct = (item: NavItem) => settingsMatch(item, search, wholeWord);
    for (const group of results) {
      group.items.sort((a, b) => Number(direct(b)) - Number(direct(a)));
    }
    results.sort((a, b) => Number(b.items.some(direct)) - Number(a.items.some(direct)));
  }

  function clearSearch() {
    setSearch("");
    setProactivityTarget(undefined);
    searchRef.current?.focus();
  }

  function navigateResults(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Escape" && search) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    const fromSearch = event.target === searchRef.current;
    if (!fromSearch && !navElement?.contains(event.target as Node)) return;
    if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const buttons = Array.from(
      navElement?.querySelectorAll<HTMLButtonElement>(".rk-settings-nav-item:enabled") ?? [],
    );
    if (event.key === "Enter" && fromSearch && search.trim()) {
      event.preventDefault();
      buttons[0]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      const next =
        event.key === "ArrowDown" ? index + 1 : fromSearch ? buttons.length - 1 : index - 1;
      (buttons[next] ?? searchRef.current)?.focus();
    }
  }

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
    const hint = search.trim()
      ? fields[item.id]?.find(
          (label) => label !== item.label && settingsMatch({ label }, search, wholeWord),
        )
      : item.id === "general"
        ? [t`Language`, t`Send shortcut`].join(" · ")
        : item.id === "appearance"
          ? [t`Theme`, t`Interface size`].join(" · ")
          : undefined;
    const hintId = `${settingsTitleId}-hint-${item.id}`;
    return (
      <Button
        variant="ghost"
        key={item.id}
        type="button"
        data-testid={`settings-nav-${item.id}`}
        aria-label={item.label}
        aria-describedby={hint ? hintId : undefined}
        onKeyDown={navigateResults}
        aria-current={active ? "page" : undefined}
        disabled={panelBusy}
        onClick={() => {
          const { id, action } = item;
          if (id === section && !action) {
            changeSection(id);
            return;
          }
          leaveSettings(() => (action ? action() : id !== "chat-apps" && changeSection(id)));
        }}
        className="rk-settings-nav-item h-auto w-full justify-start gap-3 px-3 py-2.5 text-start text-[15px] whitespace-normal @3xl/settings-shell:gap-1.5 @3xl/settings-shell:px-2 @3xl/settings-shell:py-1 @3xl/settings-shell:text-sm @3xl/settings-shell:leading-5"
      >
        <Icon
          className="size-[18px] shrink-0 text-muted-foreground @3xl/settings-shell:size-3.5"
          strokeWidth={1.6}
        />
        <span className="min-w-0 flex-1 break-words">
          {search.trim() && settingsMatch(item, search, wholeWord) ? (
            <mark>{item.label}</mark>
          ) : (
            item.label
          )}
          {hint && (
            <span
              id={hintId}
              className="block text-xs leading-snug font-normal text-muted-foreground [overflow-wrap:anywhere]"
            >
              {hint}
            </span>
          )}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground @3xl/settings-shell:hidden rtl:rotate-180"
        />
      </Button>
    );
  }

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [section, requestedSection]);

  useEffect(() => {
    const page = scrollRef.current;
    if (!page || !search.trim() || (mobileList && singlePane())) return;
    // Some panels load on demand. Stop observing as soon as their matching field arrives.
    let match: HTMLElement | undefined;
    function revealMatch() {
      const fields = page?.querySelectorAll<HTMLElement>(
        ".rk-settings-row, h3, label, [data-slot='field-label'], [role='tab'][aria-selected='true']",
      );
      match = Array.from(fields ?? []).find(
        (field) =>
          !field.closest("[hidden]") && settingsMatch({ label: field.textContent ?? "" }, search),
      );
      if (!match) return;
      observer.disconnect();
      match.setAttribute("data-settings-match", "");
      match.scrollIntoView?.({ block: "center", behavior: "instant" });
    }
    const observer = new MutationObserver(revealMatch);
    observer.observe(page, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    revealMatch();
    return () => {
      observer.disconnect();
      match?.removeAttribute("data-settings-match");
    };
  }, [search, section, requestedSection, mobileList, navElement, formVersion, proactivityTarget]);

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
    if (formState.dirty || formState.oneTimeKey) {
      setLeaveAction(() => next);
      return;
    }
    next();
  }

  function requestClose() {
    leaveSettings(onClose);
  }

  return (
    <ExpandedSettings>
      <Dialog
        open
        onOpenChange={(open, details) => {
          if (open) return;
          if (panelBusy || formState.dirty || formState.oneTimeKey) {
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
          aria-labelledby={settingsTitleId}
          data-settings-section={section}
          data-window-buttons={macWindowButtons ? "darwin" : undefined}
          showCloseButton={false}
          initialFocus={() =>
            requestedSection === "usage" ? (usageRef.current ?? panelRef.current) : panelRef.current
          }
          className="rk-settings-dialog @container/settings-shell inset-0 top-0 left-0 flex max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none bg-background p-0 pt-(--rk-app-top-inset) pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] ring-0 sm:max-w-none data-open:animate-none data-closed:animate-none"
        >
          <div
            className="flex min-h-0 flex-1 flex-col overflow-clip @3xl/settings-shell:flex-row"
            data-mobile-view={mobileList ? "list" : "section"}
            data-mobile-motion={mobileMotion}
          >
            <div
              className={`rk-settings-master flex min-h-0 flex-col @3xl/settings-shell:w-[224px] @3xl/settings-shell:shrink-0 ${mobileList ? "@max-3xl/settings-shell:flex-1" : "@max-3xl/settings-shell:hidden"}`}
            >
              <div className="rk-settings-searchbar space-y-3 px-4 pt-3 pb-3 @3xl/settings-shell:space-y-0 @3xl/settings-shell:px-2 @3xl/settings-shell:pt-3 @3xl/settings-shell:pb-0">
                <div className="flex min-h-10 items-center justify-between gap-2 @3xl/settings-shell:sr-only">
                  <p
                    id={settingsTitleId}
                    className={
                      macWindowButtons
                        ? "rk-settings-title app-drag text-[22px] font-semibold tracking-[-0.01em] @3xl/settings-shell:text-sm"
                        : "text-[22px] font-semibold tracking-[-0.01em] @3xl/settings-shell:text-sm"
                    }
                  >
                    {settingsTitle}
                  </p>
                  <DialogClose
                    aria-label={t`Close user settings`}
                    disabled={panelBusy}
                    className="@3xl/settings-shell:hidden"
                    render={<Button variant="ghost" size="icon" className="size-11" />}
                  >
                    <XIcon />
                  </DialogClose>
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground @3xl/settings-shell:start-2.5 @3xl/settings-shell:size-3.5" />
                  <Input
                    ref={searchRef}
                    data-testid="settings-search"
                    onKeyDown={navigateResults}
                    aria-label={t`Search settings`}
                    placeholder={t`Search settings`}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="h-11 rounded-[10px] bg-muted/70 ps-9 pe-12 text-base @3xl/settings-shell:h-8 @3xl/settings-shell:rounded-full @3xl/settings-shell:ps-7 @3xl/settings-shell:pe-8 @3xl/settings-shell:text-[13px]"
                  />
                  {search ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      className="absolute end-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-md @3xl/settings-shell:size-7"
                      aria-label={t`Clear settings search`}
                      onKeyDown={navigateResults}
                      onClick={clearSearch}
                    >
                      <XIcon size={13} />
                    </Button>
                  ) : null}
                </div>
              </div>
              <nav
                ref={setNavElement}
                data-testid="settings-nav"
                aria-label={settingsTitle}
                className="rk-scroll flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 pt-1 pb-6 @3xl/settings-shell:gap-5 @3xl/settings-shell:px-2 @3xl/settings-shell:pt-3"
              >
                {results.map(({ id, label, items }) => (
                  <section key={id} data-settings-group={id}>
                    <h3 className="px-1 pb-1.5 text-[13px] font-medium text-muted-foreground @3xl/settings-shell:px-2 @3xl/settings-shell:pb-1.5 @3xl/settings-shell:text-[11px] @3xl/settings-shell:font-semibold @3xl/settings-shell:uppercase">
                      {label}
                    </h3>
                    <div className="rk-settings-nav-group flex flex-col">
                      {items.map(renderNavItem)}
                    </div>
                  </section>
                ))}
                {!results.length ? (
                  <p
                    role="status"
                    className="px-2 py-3 text-sm text-muted-foreground"
                  >{t`No settings found.`}</p>
                ) : null}
              </nav>
              <Button
                type="button"
                variant="ghost"
                data-testid="settings-profile-shortcut"
                className="rk-settings-account h-auto w-full shrink-0 justify-start gap-2 rounded-none border-t border-border px-4 py-3 text-start font-normal"
                disabled={panelBusy}
                onClick={() => {
                  if (section === "profile") changeSection("profile");
                  else leaveSettings(() => changeSection("profile"));
                }}
              >
                <span
                  aria-hidden
                  className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                >
                  {account.initial ?? <UserRound size={14} />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{account.label}</span>
                  {email && email !== account.label && (
                    <span className="truncate text-[13px] text-muted-foreground">{email}</span>
                  )}
                </span>
              </Button>
            </div>

            <div
              className={`rk-settings-detail flex min-h-0 min-w-0 flex-1 flex-col ${mobileList ? "@max-3xl/settings-shell:hidden" : ""}`}
            >
              <div
                data-testid="settings-header"
                className={`${macWindowButtons ? "app-drag " : ""}rk-settings-header rk-scroll relative max-h-[50%] shrink-0 overflow-y-auto px-2 pt-2 @3xl/settings-shell:pt-6`}
              >
                <div className="mx-auto flex items-center justify-between gap-2 @3xl/settings-shell:gap-4">
                  <div className="rk-settings-title-row flex min-w-0 flex-1 items-center gap-1 @3xl/settings-shell:items-start">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11 shrink-0 @3xl/settings-shell:hidden"
                      aria-label={t`Back`}
                      disabled={panelBusy}
                      onClick={() =>
                        leaveSettings(() => {
                          if (formState.dirty || formState.oneTimeKey)
                            setFormVersion((value) => value + 1);
                          mobileFocus.current = "list";
                          setMobileMotion("pop");
                          setMobileList(true);
                        })
                      }
                    >
                      <ChevronLeft className="size-5 rtl:rotate-180" />
                    </Button>
                    <div className="rk-settings-title-text flex min-w-0 flex-col gap-1 @3xl/settings-shell:gap-2">
                      <DialogTitle
                        ref={sectionTitleRef}
                        tabIndex={-1}
                        className="break-words text-[17px] font-semibold text-foreground @3xl/settings-shell:text-xl @3xl/settings-shell:leading-7 @3xl/settings-shell:font-medium"
                      >
                        {sectionTitle}
                      </DialogTitle>
                    </div>
                  </div>
                  {(section === "general" ||
                    section === "appearance" ||
                    section === "agents" ||
                    section === "profile") && <SettingsJumpMenu key={section} page={scrollRef} />}
                  <DialogClose
                    aria-label={closeLabel}
                    disabled={panelBusy}
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="rk-settings-close text-muted-foreground @max-3xl/settings-shell:size-11"
                      />
                    }
                  >
                    <XIcon />
                  </DialogClose>
                </div>
              </div>

              <div
                key={formVersion}
                ref={scrollRef}
                data-testid="settings-scroll"
                // Keep the current form open if a desktop control changes the UI zoom
                // or the window narrows while the user is editing the initial section.
                onFocusCapture={() => {
                  if (mobileList && !singlePane()) setMobileList(false);
                }}
                className="rk-settings-page rk-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 pt-1 @3xl/settings-shell:pb-12"
              >
                <p className="rk-settings-intro mb-5 text-sm leading-5 text-muted-foreground @3xl/settings-shell:mb-6">
                  {description}
                </p>
                {section === "appearance" && <AppearanceSettingsPanel />}
                {section === "general" || section === "profile" ? (
                  <GeneralSettingsPanels
                    key={section}
                    mode={section === "profile" ? "profile" : "general"}
                    accountId={userId ?? undefined}
                    profileOverview={(edit, busy) => (
                      <ProfileOverview
                        key={userId}
                        name={name}
                        accountId={userId ?? ""}
                        bots={bots}
                        timezone={timezone}
                        onEdit={edit}
                        disabled={busy}
                      />
                    )}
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
                {section === "general" ? (
                  <div className="rk-settings-shortcuts mt-6">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => leaveSettings(() => changeSection("api-keys"))}
                    >
                      <KeyRound aria-hidden size={14} />
                      {t`API keys`}
                    </Button>
                  </div>
                ) : null}
                {(section === "dynamic-island" || section === "agent-dock") && (
                  <DesktopCompanionsPanel
                    key={section}
                    kind={section === "agent-dock" ? "dock" : "island"}
                    bots={bots}
                    accountId={userId ?? undefined}
                    currentSpaceId={currentSpaceId}
                    onBusyChange={setCompanionBusy}
                  />
                )}
                {section === "proactivity" && (
                  <ProactivitySettings
                    key={JSON.stringify([userId, currentSpaceId])}
                    bots={bots}
                    onOpenWorkspace={
                      onOpenWorkspace
                        ? (id, target) => leaveSettings(() => onOpenWorkspace(id, target))
                        : undefined
                    }
                    searchTarget={proactivityTarget}
                    onBusyChange={setCompanionBusy}
                    openList={followUps}
                    onLeaveList={() => onSectionChange?.("proactivity")}
                  />
                )}
                {section === "agents" ? (
                  <MicosSettingsPanel
                    onProactivity={() => leaveSettings(() => changeSection("proactivity"))}
                    bots={bots}
                    onBusyChange={setCompanionBusy}
                    onDirtyChange={micosDirty}
                    onBusyMessageModeChange={onBusyMessageModeChange}
                    onOpen={onOpenMico ? (id) => leaveSettings(() => onOpenMico(id)) : undefined}
                    onSkills={onOpenSkills ? () => leaveSettings(onOpenSkills) : undefined}
                    onModels={() => leaveSettings(() => changeSection("models"))}
                  />
                ) : null}
                {section === "notifications" ? (
                  <NotificationsPanel
                    key={userId ?? "anonymous"}
                    scope={userId ?? ""}
                    bots={bots}
                    onUpdate={onBotNotificationsChange}
                    onBusyChange={setNotificationBusy}
                  />
                ) : null}
                {section === "mobile" ? (
                  <MobileSettingsPanel accountId={userId ?? undefined} />
                ) : null}
                {section === "api-keys" ? (
                  <ApiKeysSettingsPanel
                    key={userId ?? "signed-out"}
                    accountId={userId ?? undefined}
                    bots={bots}
                    onFormStateChange={setFormState}
                  />
                ) : null}
                {section === "api-plan" ? (
                  <ApiPlanSettingsPanel
                    key={userId ?? "signed-out"}
                    accountId={userId ?? undefined}
                  />
                ) : null}
                {section === "api-usage" ? (
                  <ApiUsageSettingsPanel
                    key={userId ?? "signed-out"}
                    accountId={userId ?? undefined}
                  />
                ) : null}
                {section === "transfer" ? (
                  <TransferSettingsPanel key={userId ?? "signed-out"} />
                ) : null}
                {section === "app-behavior" ? (
                  <AppBehaviorPanel onBusyChange={setBehaviorBusy} />
                ) : null}
                {section === "archived-chats" && archived ? <ArchivedChats {...archived} /> : null}
                {section === "space-mcp" ? (
                  <>
                    {onOpenApps && (
                      <Button size="sm" onClick={() => leaveSettings(onOpenApps)}>
                        {t`Connect an app`}
                      </Button>
                    )}
                    <McpServersOverlay
                      embedded
                      onClose={requestClose}
                      onFormStateChange={setFormState}
                      onRequestLeave={leaveSettings}
                    />
                  </>
                ) : null}
                {section === "confirmations" ? (
                  <SpaceSettingOverrides
                    setting="confirmations"
                    onClose={requestClose}
                    onFormStateChange={setFormState}
                    onRequestLeave={leaveSettings}
                  >
                    <ApprovalRulesSettings scope="account" />
                  </SpaceSettingOverrides>
                ) : null}
                {section === "profile" ? (
                  <Disclosure
                    summary={t`Usage and costs`}
                    className="rk-settings-details mt-6"
                    defaultOpen={requestedSection === "usage"}
                  >
                    <UsageSettingsPanel usage={usage} panelRef={usageRef} />
                  </Disclosure>
                ) : null}
                {section === "profile" && archived && currentSpaceId ? (
                  <div className="mt-6">
                    <SpaceExportSection spaceId={currentSpaceId} />
                  </div>
                ) : null}
                {section === "logs" ? <RunLogsSettingsPanel /> : null}
                {section === "computer" && showComputer ? (
                  <div className="space-y-4">
                    <ComputerSettingsPanel
                      showTechnicalDetails={developerMode}
                      sandboxProvider={sandboxProvider}
                      onSandboxProviderChange={(next) => {
                        onSandboxProviderChange?.(next);
                        holdComputerRecovery();
                      }}
                      onRecoveryDismissed={releaseComputerRecovery}
                      onBusyChange={setComputerBusy}
                    />
                    <PcDevices />
                    <div className="rk-settings-shortcuts">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => leaveSettings(() => changeSection("confirmations"))}
                      >{t`Manage approvals`}</Button>
                    </div>
                  </div>
                ) : null}
                {section === "billing" ? (
                  <div className="space-y-4">
                    <BillingSettingsPanel enabled={billingEnabled} />
                    <div className="rk-settings-shortcuts">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => leaveSettings(() => changeSection("usage"))}
                      >{t`View usage`}</Button>
                    </div>
                  </div>
                ) : null}
                {section === "updates" && showUpdates ? (
                  <UpdatesPanel
                    ownerId={userId ?? undefined}
                    onWhatsNew={onWhatsNew ? () => leaveSettings(onWhatsNew) : undefined}
                    onClose={requestClose}
                    onBusyChange={setCompanionBusy}
                  />
                ) : null}
                {section === "models" ? (
                  <SpaceSettingOverrides
                    setting="models"
                    onClose={requestClose}
                    onFormStateChange={setFormState}
                    onRequestLeave={leaveSettings}
                  >
                    <ModelSettingsOverlay
                      embedded
                      providersOnly
                      scope="account"
                      onClose={requestClose}
                      onFormStateChange={setFormState}
                      onRequestLeave={leaveSettings}
                      onBackupSettings={() => leaveSettings(() => changeSection("agents"))}
                    />
                  </SpaceSettingOverrides>
                ) : null}
                {section === "memory" ? (
                  <MemorySettingsOverlay
                    embedded
                    onClose={requestClose}
                    config={memoryConfig}
                    onConfigChange={onMemoryConfigChange}
                    onBusyChange={setMemoryBusy}
                    onFormStateChange={setFormState}
                  />
                ) : null}
                {section === "voice" ? (
                  <>
                    <VoiceEntryPanel
                      onBusyChange={setLocalVoiceBusy}
                      accountId={userId ?? undefined}
                      previewBotId={voiceTarget?.id ?? bots[0]?.id}
                      voiceTarget={voiceTarget}
                      onModels={() => leaveSettings(() => changeSection("models"))}
                      spaceId={currentSpaceId}
                      onOpen={onOpenVoice ? () => leaveSettings(onOpenVoice) : undefined}
                    />
                    <Disclosure
                      collapsibleInSettings
                      summary={t`Connected voice services`}
                      className="rk-settings-details"
                      summaryClassName="w-full py-3 text-sm font-medium"
                    >
                      <SpaceSettingOverrides
                        setting="voice"
                        onClose={requestClose}
                        onBusyChange={setVoiceBusy}
                        onFormStateChange={setFormState}
                        onRequestLeave={leaveSettings}
                      >
                        <VoiceSettingsOverlay
                          onFormStateChange={setFormState}
                          embedded
                          scope="account"
                          onClose={requestClose}
                          onBusyChange={setVoiceBusy}
                        />
                      </SpaceSettingOverrides>
                    </Disclosure>
                  </>
                ) : null}
              </div>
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
                <AlertDialogTitle>
                  {formState.oneTimeKey ? t`New key` : t`Discard unsaved changes?`}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {formState.oneTimeKey
                    ? t`Copy your new key now. You will not be able to see it again.`
                    : t`Your changes have not been saved. Stay here to save them, or discard them to continue.`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>
                  {formState.oneTimeKey ? t`Back` : t`Keep editing`}
                </AlertDialogCancel>
                <AlertDialogAction
                  variant={formState.oneTimeKey ? "default" : "destructive"}
                  onClick={() => {
                    const next = leaveAction;
                    setLeaveAction(null);
                    setFormState({ busy: false, dirty: false });
                    next?.();
                  }}
                >
                  {formState.oneTimeKey ? t`Done` : t`Discard changes`}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
    </ExpandedSettings>
  );
}
