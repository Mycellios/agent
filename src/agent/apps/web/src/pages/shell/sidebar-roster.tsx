import { visiblePreview } from "../../lib/activity-feed";
import { openParallelChat } from "../../lib/parallel-chats";
import { useGeneralPreferences } from "../../lib/general-preferences";
import { orderSidebarChats } from "../../lib/sidebar-chat-order";
import { filterSidebarGroups, sidebarFilterActive, useSidebarFilter, writeSidebarFilter, EMPTY_SIDEBAR_FILTER } from "../../lib/sidebar-filter";
import { micoConversationScope, setMicoConversationsOpen, useOpenMicoConversations, useSidebarConversationRows } from "../../lib/sidebar-conversations";
import { closeTab, NEW_CONVERSATION_TAB, updateConversationTabs, useConversationRows, useConversationTabs } from "../../lib/thread-tabs";
import { type RpcClient, rpcForSpace } from "../../lib/rpc";
import { rosterWaitLabel, useMinuteClock } from "../../lib/event-wait-label";
import { useRunningDelegations } from "../../lib/running-delegations";
import { HoverConversations, MicoDelegations, OpenMicoConversations, SidebarMicoConversations } from "../../components/SidebarMicoConversations";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, BotSection, Group, Me, Space, ThreadSnapshot } from "@mycellios/contracts";
import { assertSidebarFolderParent, sidebarFolderTree } from "@mycellios/core";
import {
  BotAvatar,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  GroupAvatar,
} from "@mycellios/ui-web";
import { Check, ChevronRight, Columns2, Folder, FolderOpen, FolderPlus, MoreHorizontal, Pencil, Pin, PinOff, Trash2, Clock, LoaderCircle, MessageCircleQuestion, TriangleAlert } from "lucide-react";

// Space header controls stay quiet until the header is hovered or a control has focus.
const hoverReveal = "opacity-0 transition-opacity group-hover/space-header:opacity-100 group-focus-within/space-header:opacity-100";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ROSTER_HOVER_INTENT_MS, type RosterHistoryTarget, rosterHistoryPreloads } from "../../lib/roster-history-preload";
import { revealActiveRosterRow } from "../../lib/roster-active-scroll";
import { IconTooltip } from "../../components/IconTooltip";
import { RosterMessagePreview } from "../../components/RosterMessagePreview";
import type { BotsSidebarDensity } from "../../lib/bots-sidebar-density-pref";
import {
  compactRosterStatusLabel,
  rosterConversationStatusLabel,
  rosterHasUndismissedRunError,
  rosterPcWaitingLabel,
  rosterRowSignal,
  unreadBadgeText,
} from "../../lib/roster-status";
import type { RosterDropAction, RosterDropTarget } from "./roster-drop";
import { type sidebarGroupsForSpace, splitRosterChats } from "./space-sidebar";

export type RosterMenuTarget = { kind: "bot" | "group"; id: string; viaButton?: boolean };

export function SidebarRoster({
  sidebarGroups,
  chatFolders, creatingFolder, directChats, parallelEnabled = false,
  onTogglePin,
  collapsedSidebarSections,
  bootstrapMe,
  botSections,
  rosterDropKey,
  setRosterDropKey,
  rosterDropAction,
  applyRosterDrop,
  openSpaceChat,
  folderMenuAnchor,
  setFolderMenu,
  setRenameSectionTarget,
  setDeleteSectionTarget,
  onCreateFolder,
  onMoveFolder,
  toggleSidebarSection,
  inGroup,
  active,
  activeGroup,
  botsSidebarDensity,
  dismissedRunErrorIds,
  displayedRunError,
  draggedBotId,
  setDraggedBotId,
  botMenu,
  setBotMenu,
  reorderRosterBot,
  activeSnapshot,
  botMenuContent,
  mini = false,
  mobile = false,
  activeSpaceId,
  userId,
  implicitPersonalSpaceId,
  activeThreadId,
  onOpenConversation,
  conversationClient = rpcForSpace,
  onWarmChat,
  onPreloadChats,
}: {
  parallelEnabled?: boolean;
  chatFolders?: ReactNode;
  creatingFolder?: boolean;
  directChats?: ReactNode;
  onTogglePin: (id: string, pinned: boolean, kind?: "bot" | "group") => void;
  sidebarGroups: ReturnType<
    typeof sidebarGroupsForSpace<Space["bots"][number], Space["groups"][number]>
  >;
  collapsedSidebarSections: ReadonlySet<string>;
  bootstrapMe: Pick<Me, "spaceId"> | null | undefined;
  botSections: BotSection[];
  rosterDropKey: string | null;
  setRosterDropKey: (key: string | null) => void;
  rosterDropAction: (target: RosterDropTarget, sameList: boolean) => RosterDropAction | null;
  applyRosterDrop: (target: RosterDropTarget, sameList: boolean, botIds: string[]) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  folderMenuAnchor: RefObject<HTMLElement | null>;
  setFolderMenu: (menu: { spaceId: string; position: { x: number; y: number } }) => void;
  setRenameSectionTarget: (target: { section: BotSection; spaceId: string }) => void;
  setDeleteSectionTarget: (target: { section: BotSection; spaceId: string }) => void;
  onCreateFolder: (parentId: string | null, spaceId: string) => void;
  onMoveFolder: (section: BotSection, parentId: string | null, spaceId: string) => void;
  toggleSidebarSection: (key: string) => void;
  inGroup: boolean;
  active: Pick<Bot, "id"> | undefined;
  activeGroup: Pick<Group, "id"> | undefined;
  botsSidebarDensity: BotsSidebarDensity;
  dismissedRunErrorIds: ReadonlySet<string>;
  displayedRunError: string | null;
  draggedBotId: string | null;
  setDraggedBotId: (id: string | null) => void;
  botMenu: RosterMenuTarget | null;
  setBotMenu: Dispatch<SetStateAction<RosterMenuTarget | null>>;
  reorderRosterBot: (sourceId: string, targetId: string, groupBotIds: string[]) => void;
  activeSnapshot: ThreadSnapshot | null;
  botMenuContent: ReactNode;
  mini?: boolean;
  mobile?: boolean;
  activeSpaceId?: string | null;
  /** Keys the conversation lists shared with each Mico's tabs. */
  userId?: string;
  implicitPersonalSpaceId?: string | null;
  /** The conversation open in the chat, marked in its Mico's expanded list. */
  activeThreadId?: string;
  /** Opens one of a Mico's conversations in the chat. */
  onOpenConversation?: (spaceId: string, botId: string, threadId: string) => void;
  /** Reads an expanded Mico's conversations in its own Space. */
  conversationClient?: (spaceId: string) => Pick<RpcClient, "development" | "tasks">;
  /** Warms the history a click on this row would open, without marking it read. */
  onWarmChat?: (spaceId: string, botId: string, taskThreadId?: string) => void;
  /** Warms the first visible Micos in the background; returns a cancel function. */
  onPreloadChats?: (targets: RosterHistoryTarget[]) => (() => void) | undefined;
}) {
  const { t } = useLingui();
  const micosLabel = t`Micos`;
  const { sidebarChatOrder } = useGeneralPreferences();
  const folders = useMemo(() => sidebarFolderTree(botSections), [botSections]);
  const sidebarFilter = useSidebarFilter();
  const openMicos = useOpenMicoConversations();
  // Only a mounted conversation takes the highlight from its Mico. This follows
  // the actual list through loading, View all, closing a tab and Space changes.
  const [conversationVisible, setConversationVisible] = useState(false);
  const currentRef = useCallback((node: HTMLElement | null) => setConversationVisible(node !== null), []);
  const filtering = !mini && sidebarFilterActive(sidebarFilter);
  const chatOrder = filtering && sidebarChatOrder === "inbox" ? "recent" : sidebarChatOrder;
  // Order the other rows independently so activity never reorders desktop pins.
  const desktop = !mini && !mobile;
  const isFavorites = (group: (typeof sidebarGroups)[number]) => group.key === "pinned";
  const orderedChats = desktop || (chatOrder === "inbox" && !mini)
    ? [...sidebarGroups.filter(isFavorites), ...orderSidebarChats(sidebarGroups.filter(group => !isFavorites(group)), chatOrder, t`Unread`)]
    : orderSidebarChats(sidebarGroups, chatOrder, t`Unread`);
  const allGroups = filtering ? filterSidebarGroups(orderedChats, sidebarFilter, folders) : orderedChats;
  const orderedGroups = allGroups.filter(group => mini || filtering || !group.ancestorKeys.some(key => collapsedSidebarSections.has(key)));
  const scopeFor = (chat: { spaceId: string; id: string }) =>
    micoConversationScope(userId, chat.spaceId, chat.id, implicitPersonalSpaceId);
  const conversationsOf = (spaceId: string, botId: string, threadId: string) => onOpenConversation?.(spaceId, botId, threadId);
  const preloadTargets = JSON.stringify(onPreloadChats && !filtering
    ? rosterHistoryPreloads(orderedGroups, activeSpaceId, inGroup ? undefined : active?.id) : []);
  useEffect(() => onPreloadChats?.(JSON.parse(preloadTargets) as RosterHistoryTarget[]), [onPreloadChats, preloadTargets]);
  // Rows keep their places while the pointer is over them, so "Done" never moves the next click.
  const [orderHeld, setOrderHeld] = useState(false);
  const shownOrder = useRef(new Map<string, string[]>());
  const hoverIntent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverIntent.current), []);
  // A search result opens its Mico with the roster remounted at the top; reveal the
  // selected row so the chat that opened is the one highlighted in the sidebar.
  const activeRowKey = inGroup ? `group:${activeGroup?.id ?? ""}` : `bot:${active?.id ?? ""}`;
  const activePinned = orderedGroups.some(group => isFavorites(group) && group.bots.some(row =>
    row.kind === "bot" && row.chat.id === active?.id));
  useEffect(() => {
    if (activeRowKey === "bot:" || activeRowKey === "group:") return;
    revealActiveRosterRow(document.querySelector('[data-testid="bots-sidebar"]'));
  }, [activeRowKey, activePinned, activeThreadId, conversationVisible]);
  const warmRow = (item: (typeof orderedGroups)[number]["bots"][number], delay = 0) => {
    clearTimeout(hoverIntent.current);
    if (!onWarmChat || item.kind !== "bot") return;
    const warm = () => onWarmChat(item.chat.spaceId, item.chat.id);
    if (delay) hoverIntent.current = setTimeout(warm, delay);
    else warm();
  };
  // Inbox flattens the folders. Split its group chats just like the loose manual rows.
  const { team: sections, chats } = mini || filtering
    ? { team: orderedGroups, chats: [] }
    : splitRosterChats(orderedGroups.map(group => group.key.endsWith(":inbox")
      ? { ...group, key: "unassigned" } : group), t`Chats`);
  const chatsOpen = !collapsedSidebarSections.has("loose-chats");
  // The Micos heading carries "New folder"; folders have their own context menu.
  const isMicosGroup = (group: (typeof orderedGroups)[number]) =>
    !group.sectionId && /(^|:)(unassigned|inbox)$/.test(group.key);
  // Preserve the empty drop target while moving a Mico between folders.
  const isHiddenGroup = (group: (typeof orderedGroups)[number]) =>
    !draggedBotId && !group.leading && group.key === "unassigned" && !group.bots.length;
  // Merge after splitting loose chats so pinned groups stay in their original position.
  const pinnedGroup = sections.find(isFavorites);
  const team = !desktop || !pinnedGroup ? sections : sections.flatMap(group => {
    if (group !== pinnedGroup) return isMicosGroup(group) ? [] : [group];
    const regular = sections.find(isMicosGroup);
    return [{
      ...group,
      key: regular?.key ?? "unassigned",
      title: micosLabel,
      bots: [...group.bots, ...(regular?.bots ?? [])],
    }];
  });
  // Filed Micos can leave no heading. Keep folder creation reachable.
  const bareMicosSpace = !mini && !filtering && sidebarGroups.length > 0 && activeSpaceId &&
    !team.some(group => isMicosGroup(group) && !isHiddenGroup(group))
    ? activeSpaceId : null;
  const openHeadingMenu = (anchor: HTMLElement, spaceId: string, position: { x: number; y: number }) => {
    folderMenuAnchor.current = anchor;
    setFolderMenu({ spaceId, position });
  };
  // A desktop row names a Mico by what comes before " · ", unless two would then read alike.
  const shortName = (name: string) => name.split(/\s+·\s+/, 1)[0] || name;
  const shortNames = new Map<string, Set<string>>();
  for (const group of orderedGroups) {
    for (const row of group.bots) {
      if (row.kind !== "bot") continue;
      const key = shortName(row.chat.name);
      shortNames.set(key, (shortNames.get(key) ?? new Set()).add(row.chat.id));
    }
  }
  // Delegated work shows under the Mico doing it, read per space and again when conversations move.
  const now = useMinuteClock(orderedGroups.some(group => group.bots.some(row => row.kind === "bot" && row.chat.eventWait)));
  const rosterBots = orderedGroups.flatMap(group => group.bots).flatMap(row => row.kind === "bot" ? [row.chat] : []);
  const delegations = useRunningDelegations(conversationClient,
    mini ? [] : rosterBots.map(chat => chat.spaceId),
    rosterBots.map(chat => chat.conversations?.revision ?? "").join());
  const renderDelegations = (item: (typeof orderedGroups)[number]["bots"][number]) =>
    item.kind === "bot" && <MicoDelegations key={item.chat.id} onControl={delegations.control}
      rows={delegations.rows.filter(row => row.botId === item.chat.id)}
      onOpen={threadId => threadId ? conversationsOf(item.chat.spaceId, item.chat.id, threadId)
        : openSpaceChat(item.chat.spaceId, `/app/${encodeURIComponent(item.chat.id)}`)} />;
  // Waiting for the person first, then the rest; pinned stay on top.
  const orderByPending = <T extends (typeof orderedGroups)[number]["bots"][number]>(key: string, rows: T[], sort: boolean): T[] => {
    if (!sort) return rows;
    const rank = (row: T) => {
      if (row.kind !== "bot") return 2;
      const chat = row.chat;
      return chat.status === "waiting_input" || chat.status === "waiting_takeover" || (chat.conversations?.waiting ?? 0) > 0 ? 0 : 2;
    };
    const ordered = [...rows].sort((a, b) => Number(Boolean(b.chat.pinned)) - Number(Boolean(a.chat.pinned)) || rank(a) - rank(b));
    const held = orderHeld ? shownOrder.current.get(key) : undefined;
    const place = (row: T) => { const index = held!.indexOf(row.chat.id); return index < 0 ? held!.length : index; };
    const result = held ? ordered.sort((a, b) => place(a) - place(b)) : ordered;
    shownOrder.current.set(key, result.map(row => row.chat.id));
    return result;
  };
  const renderGroup = (group: (typeof orderedGroups)[number], groupIndex: number) => {
        if (isHiddenGroup(group)) return null;
        const loose = group.key === "loose-chats";
        const tiles = mobile && !mini && isFavorites(group);
        const pins = desktop && isMicosGroup(group) ? pinnedGroup?.bots : undefined;
        const favorite = tiles ? group.bots.find(row => row.kind === "bot" && row.chat.id === active?.id && !inGroup) : undefined;
        // A filter shows its matches even inside closed folders.
        const collapsed = loose ? !chatsOpen : !filtering && Boolean(group.title) && collapsedSidebarSections.has(group.key);
        const title = filtering ? group.title
          : tiles ? t`Favorites`
          : group.key === "unassigned" && (chatOrder === "inbox" || !botSections.length) ? micosLabel
          : group.title;
        const pinnedBotIds = pins?.flatMap(item => item.kind === "bot" ? [item.chat.id] : []) ?? [];
        const groupBotIds = group.bots.flatMap((item) =>
          item.kind === "bot" && !(desktop && item.chat.pinned) ? [item.chat.id] : [],
        );
        const micos = isMicosGroup(group);
        const manageFavorites = tiles && group.spaceId === bootstrapMe?.spaceId && group.bots.length > 0;
        const hasActions = micos || manageFavorites;
        const headerDropTarget: RosterDropTarget | null =
          sidebarChatOrder === "manual" && group.spaceId === bootstrapMe?.spaceId &&
          (group.sectionId || group.key === "unassigned")
            ? { kind: "section", sectionId: group.sectionId }
            : null;
        const headerDropKey = `header:${group.key}`;
        const section = group.sectionId
          ? botSections.find((item) => item.id === group.sectionId)
          : undefined;
        const folderDepth = folders.find(folder => folder.id === section?.id)?.depth ?? 0;
        const destinations = section ? [null, ...folders].filter(parent => {
          try { assertSidebarFolderParent(folders, section.id, parent?.id ?? null); return true; } catch { return false; }
        }) : [];
        const unread = section ? allGroups.filter(item => item.key === group.key || item.ancestorKeys.includes(group.key))
          .reduce((count,item) => count + item.bots.filter(row => row.chat.unread).length,0) : 0;
        return (
          <Collapsible
            key={group.key}
            open={mini || !collapsed}
            onOpenChange={() => {
              if (!mini) toggleSidebarSection(group.key);
            }}
            data-sidebar-group={group.key}
            className={`flex min-w-0 shrink-0 flex-col gap-0.5 ${mini && groupIndex > 0 ? "mt-2 border-t border-sidebar-border pt-2" : ""}`}
          >
            {!mini && !loose && (group.title || micos) ? (
              // biome-ignore lint/a11y/useSemanticElements: groups sidebar controls, not form fields; Move to remains the keyboard alternative.
              <div
                role="group"
                data-roster-drop={rosterDropKey === headerDropKey ? "true" : undefined}
                className={`${
                  group.title && hasActions
                    ? "grid"
                    : `flex items-center${group.title ? "" : " justify-end"}`
                } group/space-header sticky top-0 z-10 pb-0.5 ${section ? folderDepth > 0 ? "pt-0" : "pt-2" : "pt-3"} ${mobile ? "" : "rounded-lg"} ${rosterDropKey === headerDropKey ? "bg-sidebar-accent" : mobile ? "bg-background dark:bg-sidebar" : "bg-sidebar"}`}
                onDragOver={(event) => {
                  if (!headerDropTarget || !rosterDropAction(headerDropTarget, false)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (rosterDropKey !== headerDropKey) setRosterDropKey(headerDropKey);
                }}
                onDragLeave={() => {
                  if (rosterDropKey === headerDropKey) setRosterDropKey(null);
                }}
                onDrop={(event) => {
                  if (!headerDropTarget) return;
                  event.preventDefault();
                  applyRosterDrop(headerDropTarget, false, groupBotIds);
                }}
              >
                {group.title ? (
                  <ContextMenu disabled={!section}>
                    <ContextMenuTrigger
                      render={<CollapsibleTrigger />}
                      className={`flex min-w-0 items-center gap-2 rounded-lg px-2.5 ${mobile ? "min-h-11 justify-start text-sm font-medium text-muted-foreground transition-colors hover:bg-accent focus-visible:bg-accent motion-reduce:transition-none" : `justify-between py-1 ${desktop && micos ? "min-h-8 text-[13px]" : "text-xs"} ${section ? "font-medium text-foreground" : "font-normal text-muted-foreground"}`} ${hasActions ? "col-start-1 row-start-1 w-full transition-colors hover:text-foreground focus-visible:text-foreground" : "flex-1"}`}
                      onContextMenu={
                        section
                          ? (event) => event.currentTarget.focus()
                          : micos
                            ? (event) => {
                                event.preventDefault();
                                openHeadingMenu(event.currentTarget, group.spaceId, { x: event.clientX, y: event.clientY });
                              }
                            : undefined
                      }
                      aria-label={collapsed ? t`Expand ${title}` : t`Collapse ${title}`}
                    >
                      <span
                        className={`flex min-w-0 items-center gap-1.5 truncate ${hasActions ? mobile ? "pe-11" : "pe-7" : ""}`}
                      >
                        {section && <ChevronRight size={13} aria-hidden className={collapsed ? "" : "rotate-90"} />}
                        <span className="truncate">{title}</span>
                        {!section && !(desktop && micos) && <span className={mobile ? "text-sm tabular-nums" : "text-[11px] tabular-nums"}>{group.bots.length}</span>}
                      </span>
                      {section ? <span className="ms-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
                        {collapsed && unread > 0 ? <span className="text-[11px] tabular-nums">{unread}</span> : null}
                        {collapsed ? <Folder size={14} aria-hidden="true" /> : <FolderOpen size={14} aria-hidden="true" />}
                      </span> : (
                        <ChevronRight size={14} aria-hidden className={`ms-auto shrink-0 ${mobile ? "size-5 transition-transform rtl:-scale-x-100 motion-reduce:transition-none" : ""} ${collapsed ? "" : mobile ? "rotate-90 rtl:-rotate-90" : "rotate-90"}`} />
                      )}
                    </ContextMenuTrigger>
                    {section ? (
                      <ContextMenuContent
                        aria-label={t`Actions for ${section.name}`}
                        className="w-[220px]"
                      >
                        <ContextMenuItem disabled={folderDepth >= 2} onClick={() => onCreateFolder(section.id, group.spaceId)}>
                          <FolderPlus />{t`New folder inside`}
                        </ContextMenuItem>
                        <ContextMenuSub>
                          <ContextMenuSubTrigger><Folder />{t`Move to`}</ContextMenuSubTrigger>
                          <ContextMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                            {destinations.map(parent => <ContextMenuItem key={parent?.id ?? "root"} onClick={() => onMoveFolder(section, parent?.id ?? null, group.spaceId)}>
                              <span>{parent?.path ?? t`Top level`}</span>
                              {(section.parentId ?? null) === (parent?.id ?? null) ? <Check className="ms-auto" /> : null}
                            </ContextMenuItem>)}
                          </ContextMenuSubContent>
                        </ContextMenuSub>
                        <ContextMenuItem
                          onClick={() =>
                            setRenameSectionTarget({ section, spaceId: group.spaceId })
                          }
                        >
                          <Pencil />
                          {t`Rename folder`}
                        </ContextMenuItem>
                        <ContextMenuItem
                          variant="destructive"
                          onClick={() =>
                            setDeleteSectionTarget({ section, spaceId: group.spaceId })
                          }
                        >
                          <Trash2 />
                          {t`Delete folder`}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    ) : null}
                  </ContextMenu>
                ) : null}
                {manageFavorites && (
                  <DropdownMenu>
                    <DropdownMenuTrigger aria-label={t`Actions for ${title}`}
                      render={<Button variant="ghost" size="icon" className="col-start-1 row-start-1 me-11 size-11 justify-self-end self-center text-muted-foreground focus-visible:bg-accent" />}>
                      <MoreHorizontal className="size-5" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-1rem)] motion-reduce:animate-none">
                      {group.bots.map(row => (
                        <DropdownMenuItem key={row.chat.id} className="min-h-11 gap-2"
                          onClick={() => onTogglePin(row.chat.id, false, row.kind)}>
                          <PinOff aria-hidden />{t`Unpin`} <span dir="auto" className="truncate">{row.chat.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {micos ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={
                      group.title
                        ? `col-start-1 row-start-1 justify-self-end self-center ${mobile ? "me-11 size-11 text-muted-foreground focus-visible:bg-accent" : `me-7 ${hoverReveal}`}`
                        : undefined
                    }
                    aria-label={t`Actions for ${title}`}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      openHeadingMenu(event.currentTarget, group.spaceId, { x: rect.left, y: rect.bottom });
                    }}
                  >
                    <MoreHorizontal size={14} className={mobile ? "size-5" : undefined} aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <CollapsibleContent className="min-w-0">
              <div data-roster-favorites={tiles ? "" : undefined}
                className={tiles ? "flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain py-1" : "flex flex-col gap-0.5"}
                onPointerEnter={() => setOrderHeld(true)} onPointerLeave={() => setOrderHeld(false)}>
              {mobile && group.sectionId && group.bots.length === 0 && !allGroups.some(item => item.ancestorKeys.includes(group.key)) ? (
                <p className="px-2.5 pb-2 text-sm text-muted-foreground">{t`No chats in this folder`}</p>
              ) : null}
              {orderByPending(group.key, group.bots, desktop && micos && !filtering).map(item => {
                const selected =
                  (item.kind === "bot" && !inGroup && active?.id === item.chat.id) ||
                  (item.kind === "group" && inGroup && activeGroup?.id === item.chat.id);
                const current = selected && !conversationVisible;
                // The script envelope and its entire payload are internal, including in hover cards.
                const preview = visiblePreview(item.chat.preview);
                const pinned = desktop && item.chat.pinned;
                const scope = scopeFor(item.chat);
                const desktopMico = desktop && item.kind === "bot";
                const compact = !mobile && (!filtering || botsSidebarDensity === "compact");
                const pcWaitingLabel = item.kind === "bot" ? rosterPcWaitingLabel(item.chat) : null;
                const conversationCount = item.kind === "bot" ? (item.chat.conversations?.open ?? 0) : 0;
                const expandable = item.kind === "bot" && !mini && !tiles;
                const expanded = expandable && openMicos.includes(item.chat.id);
                const unreadText = item.chat.unread && item.kind === "bot" ? unreadBadgeText(item.chat.unreadCount) : null;
                const conversationUnread = item.kind === "bot" && !item.chat.unread && (item.chat.conversations?.unread ?? 0) > 0;
                // A failed turn in any of its chats (routines and other Micos' messages too) stops its work.
                const failedRunId = item.kind === "bot" ? item.chat.failedWork?.latestRunId : undefined;
                const rowError =
                  item.kind === "bot" &&
                  (Boolean(failedRunId && !dismissedRunErrorIds.has(failedRunId)) || rosterHasUndismissedRunError(item.chat.runErrorId, dismissedRunErrorIds) ||
                    (active?.id === item.chat.id && Boolean(displayedRunError)));
                const signal = item.kind === "bot" ? rosterRowSignal(item.chat, rowError) : null;
                const statusLabel = item.kind !== "bot" ? null
                  : signal === "error" ? t`Error`
                  : signal === "conversation-waiting" ? t`A conversation needs you`
                  : compactRosterStatusLabel(item.chat.status) ?? rosterConversationStatusLabel(item.chat) ?? pcWaitingLabel;
                const statusId = statusLabel ? `roster-status-${item.kind}-${item.chat.id}` : undefined;
                // A desktop row says nothing at rest; the last message stays in the hover card.
                const rosterLine = item.kind === "bot"
                  ? !desktopMico && !compact ? preview : null
                  : compact ? null : preview || item.chat.members.map(member => member.name).join(", ");
                const waitingCount = item.kind === "bot" ? Math.max(1, item.chat.conversations?.waiting ?? 0) : 0;
                const needsYou = signal === "answer" || signal === "takeover" || signal === "conversation-waiting";
                const needsYouState = { Icon: MessageCircleQuestion, tone: mobile ? "text-foreground [&_svg]:text-warning" : "text-warning", label: waitingCount > 1 ? t`${waitingCount} need you` : t`Needs you` };
                const stateSignal = mobile && pcWaitingLabel && !needsYou && signal !== "error" && signal !== "working" ? "pc-waiting" : signal;
                const rowState = needsYou ? needsYouState
                  : signal === "working" ? { Icon: LoaderCircle, tone: "text-muted-foreground", label: (mobile && statusLabel) || t`Working…` }
                  : mobile && pcWaitingLabel ? { Icon: Clock, tone: "text-muted-foreground", label: pcWaitingLabel }
                  : null;
                // The lowest-priority line: only a Mico with nothing newer to say shows what it waits for.
                const waitLabel = item.kind === "bot" && !signal && !rowState ? rosterWaitLabel(item.chat.eventWait, now) : null;
                const emphasize = needsYou || item.chat.unread || conversationUnread;
                const menuOpen = botMenu?.kind === item.kind && botMenu.id === item.chat.id;
                const actionsButton = mobile && !tiles && item.chat.spaceId === bootstrapMe?.spaceId;
                const buttonMenu = actionsButton && botMenu?.viaButton;
                const changeMenu = (open: boolean, viaButton = false) => {
                  // Closing one trigger must never dismiss a sibling's menu.
                  setBotMenu(current => open ? { kind: item.kind, id: item.chat.id, viaButton }
                    : current?.kind === item.kind && current.id === item.chat.id && Boolean(current.viaButton) === viaButton
                      ? null : current);
                };
                const rowName = desktopMico && shortNames.get(shortName(item.chat.name))?.size === 1
                  ? shortName(item.chat.name) : item.chat.name;
                const listsWaiting = desktopMico && !expanded && item.kind === "bot" && (item.chat.conversations?.waiting ?? 0) > 0;
                const rowDropTarget: RosterDropTarget | null =
                  item.chat.spaceId !== bootstrapMe?.spaceId
                    ? null
                    : item.kind === "bot"
                      ? { kind: "bot", chat: item.chat }
                      : {
                          kind: "group",
                          chat: {
                            id: item.chat.id,
                            memberIds: item.chat.members.map((member) => member.botId),
                          },
                        };
                const siblings = pinned ? pinnedBotIds : groupBotIds;
                const rowSameList =
                  Boolean(draggedBotId) && siblings.includes(draggedBotId ?? "");
                const rowDropKey = `row:${item.kind}:${item.chat.id}`;
                const avatar =
                  item.kind === "bot" ? (
                    <BotAvatar
                      color={item.chat.color}
                      identity={item.chat.id}
                      size={mini ? 46 : tiles ? 44 : mobile ? 40 : 32}
                      status={item.chat.status}
                      unread={Boolean(item.chat.unread)}
                    />
                  ) : (
                    <GroupAvatar
                      members={
                        item.chat.id === activeSnapshot?.groupId
                          ? (activeSnapshot.members ?? item.chat.members)
                          : item.chat.members
                      }
                      size={pinned ? 32 : tiles ? 44 : mini || mobile ? 40 : 26}
                    />
                  );
                const parallel = parallelEnabled && !mobile && item.kind === "bot" && item.chat.spaceId === activeSpaceId;
                const openChat = () => {
                  const params = new URLSearchParams();
                  // The Mico always opens its main chat. Pending decisions target specific questions.
                  if (item.kind === "bot" && item.chat.status === "waiting_input" && !item.chat.waitingTaskThreadId) {
                    params.set("respond", "1");
                  }
                  if (tiles && item.kind === "bot") {
                    setMicoConversationsOpen(item.chat.id, !selected || !openMicos.includes(item.chat.id) || !!activeThreadId);
                  }
                  openSpaceChat(item.chat.spaceId, item.kind === "bot"
                    ? `/app/${encodeURIComponent(item.chat.id)}${params.size ? `?${params}` : ""}` : `/app/g/${encodeURIComponent(item.chat.id)}`);
                };
                const markedAvatar = (
                  <span className="relative shrink-0">
                    {avatar}
                    {statusLabel && (
                      <>
                        <span hidden id={statusId}>{statusLabel}</span>
                        {(mini || tiles) && <span aria-hidden="true" title={statusLabel}
                          data-roster-status={signal === "error" ? "error" : item.kind === "bot" ? item.chat.status : undefined}
                          className={`absolute -end-0.5 bottom-0 size-1.5 rounded-full ring-2 ring-sidebar ${
                            signal === "working" ? "bg-status-working"
                              : signal === "answer" || signal === "takeover" || signal === "conversation-waiting" ? "bg-warning"
                              : "bg-muted-foreground"
                          }`} />}
                      </>
                    )}
                    {(mini || tiles) && (item.chat.unread || conversationUnread) && (
                      <>
                        {conversationUnread ? (
                          <span aria-hidden="true" data-roster-conversation-unread
                            className="absolute -end-0.5 top-0 size-2 rounded-full border-[1.5px] border-unread bg-sidebar" />
                        ) : (
                          <span aria-hidden="true" data-roster-unread-dot
                            className="absolute -end-0.5 top-0 size-2 rounded-full bg-unread ring-2 ring-sidebar" />
                        )}
                        <span hidden id={`roster-unread-${item.kind}-${item.chat.id}`}>
                          {conversationUnread ? t`, new replies in conversations` : unreadText ? t`, ${unreadText} unread` : <Trans> (unread)</Trans>}
                        </span>
                      </>
                    )}
                  </span>
                );
                const description = [
                  statusId,
                  (mini || tiles) && (item.chat.unread || conversationUnread) ? `roster-unread-${item.kind}-${item.chat.id}` : null,
                ].filter(Boolean).join(" ") || undefined;
                const chatTrigger = (
                  <ContextMenuTrigger
                    render={<button type="button" />}
                    data-guest-allowed
                    draggable={item.kind === "bot" && (parallel || sidebarChatOrder === "manual")}
                    data-parallel-bot={parallel ? item.chat.id : undefined}
                    data-mico-avatar-hover=""
                    data-roster-bot-id={item.kind === "bot" ? item.chat.id : undefined}
                    data-roster-pinned={pinned ? "true" : undefined}
                    data-roster-active={current ? "true" : undefined}
                    data-roster-unread={item.chat.unread ? "true" : undefined}
                    data-roster-error={rowError ? "true" : undefined}
                    aria-current={current ? "page" : undefined}
                    aria-label={mini || tiles ? item.chat.name : undefined}
                    aria-describedby={description}
                    aria-keyshortcuts={
                      item.kind === "bot" && sidebarChatOrder === "manual" ? "Alt+ArrowUp Alt+ArrowDown" : undefined
                    }
                    onDragStart={(event) => {
                      if (item.kind !== "bot") { event.preventDefault(); return; }
                      if (parallel) {
                        event.dataTransfer.setData("application/x-mycellios-bot-id", item.chat.id);
                        event.dataTransfer.effectAllowed = sidebarChatOrder === "manual" ? "copyMove" : "copy";
                      }
                      if (sidebarChatOrder !== "manual") return;
                      setDraggedBotId(item.chat.id);
                      if (!parallel) event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.chat.id);
                    }}
                    onDragOver={(event) => {
                      if (!rowDropTarget || !rosterDropAction(rowDropTarget, rowSameList)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      if (rosterDropKey !== rowDropKey) setRosterDropKey(rowDropKey);
                    }}
                    onDragLeave={() => {
                      if (rosterDropKey === rowDropKey) setRosterDropKey(null);
                    }}
                    onDrop={(event) => {
                      if (!rowDropTarget) return;
                      event.preventDefault();
                      applyRosterDrop(rowDropTarget, rowSameList, siblings);
                    }}
                    onDragEnd={() => {
                      setDraggedBotId(null);
                      setRosterDropKey(null);
                    }}
                    data-roster-drop={rosterDropKey === rowDropKey ? "true" : undefined}
                    onKeyDown={(event) => {
                      if (
                        sidebarChatOrder !== "manual" ||
                        item.kind !== "bot" ||
                        !event.altKey ||
                        // Alt+Shift+arrows move between a Mico's conversations.
                        event.shiftKey ||
                        (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                      )
                        return;
                      const index = siblings.indexOf(item.chat.id);
                      const target = siblings[index + (event.key === "ArrowUp" ? -1 : 1)];
                      if (!target) return;
                      event.preventDefault();
                      reorderRosterBot(item.chat.id, target, siblings);
                    }}
                    onClick={openChat}
                    onPointerEnter={selected ? undefined : () => warmRow(item, ROSTER_HOVER_INTENT_MS)}
                    onPointerLeave={() => clearTimeout(hoverIntent.current)}
                    onPointerDown={selected ? undefined : () => warmRow(item)}
                    onFocus={selected ? undefined : () => warmRow(item)}
                    // Focus the row so closing the menu returns focus here.
                    onContextMenu={(event) => event.currentTarget.focus()}
                    className={`flex items-center ${
                      tiles ? `h-20 w-20 flex-col justify-center gap-1 rounded-xl px-1 text-sm ${emphasize ? "font-semibold" : "font-normal"}`
                        : mini ? "mx-auto size-12 justify-center rounded-xl"
                        : mobile ? `min-h-16 w-full gap-3 rounded-[10px] py-2 ps-2 active:bg-accent ${expandable && actionsButton ? "pe-[88px]" : expandable || actionsButton ? "pe-11" : "pe-2"}`
                        : `w-full rounded-[10px] ps-2 py-1 ${expandable ? "gap-3" : "gap-2"} ${!expandable ? "pe-2"
                          // Room for the row's buttons only while they show.
                          : `${expanded ? "pe-9" : "pe-2"} ${parallel ? "group-hover/row:pe-20 group-focus-within/row:pe-20 pointer-coarse:pe-20" : "group-hover/row:pe-14 group-focus-within/row:pe-14 pointer-coarse:pe-14"}`
                        } ${expandable ? "min-h-12" : botsSidebarDensity === "compact" ? "min-h-9" : "min-h-[38px]"}`
                    } text-start transition-colors focus-visible:bg-accent motion-reduce:transition-none ${
                      item.kind === "bot" && sidebarChatOrder === "manual" ? "cursor-grab active:cursor-grabbing" : ""
                    } ${
                      current || rosterDropKey === rowDropKey
                        ? "bg-sidebar-accent"
                        : "group-hover/row:bg-accent"
                    }`}
                  >
                    {markedAvatar}
                    {tiles ? <span dir="auto" title={item.chat.name} data-roster-bot-name={item.kind === "bot" ? "" : undefined}
                      className="w-full truncate text-center">{item.kind === "bot" ? item.chat.name.split(/\s+·\s+/, 1)[0] : item.chat.name}</span> : !mini ? (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                            <span
                              dir="auto"
                              data-roster-bot-name={item.kind === "bot" ? "" : undefined}
                              className={`min-w-0 truncate text-foreground ${mobile ? "text-base leading-5" : desktopMico ? "text-sm leading-5" : "text-[13px]"} ${
                                mobile ? emphasize ? "font-semibold" : "font-normal"
                                  : desktopMico || pinned || item.chat.unread ? "font-semibold" : "font-medium"
                              }`}
                            >
                              {rowName}
                            </span>
                            {item.chat.unread ? (
                              <span className="sr-only">
                                {unreadText ? t`, ${unreadText} unread` : <Trans> (unread)</Trans>}
                              </span>
                            ) : conversationUnread ? (
                              <span className="sr-only">{t`, new replies in conversations`}</span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {signal === "error" ? (
                              // Quiet on purpose: the chat and "Needs you" explain the failure.
                              <span aria-hidden="true" title={statusLabel ?? undefined} data-roster-status="error">
                                <TriangleAlert size={14} className="text-muted-foreground" />
                              </span>
                            ) : desktopMico && signal === "working" ? (
                              <span aria-hidden="true" title={statusLabel ?? undefined} data-roster-status={item.chat.status}>
                                <LoaderCircle size={14} className="text-muted-foreground motion-safe:animate-spin" />
                              </span>
                            ) : null}
                            {item.kind === "group" && !compact ? (
                              <span
                                data-roster-time
                                className={`whitespace-nowrap tabular-nums ${mobile ? "text-xs text-muted-foreground" : "text-[11px] text-muted-foreground"}`}
                              >
                                {formatRosterTime(item.chat.updatedAt)}
                              </span>
                            ) : null}
                            {unreadText ? (
                              <span
                                aria-hidden="true"
                                data-roster-unread-dot
                                data-roster-unread-count={unreadText}
                                className={`inline-flex items-center justify-center rounded-full bg-unread px-1 font-semibold leading-none text-white tabular-nums ${mobile ? "h-5 min-w-5 text-xs" : desktopMico ? "h-[18px] min-w-[18px] text-xs" : "h-4 min-w-4 text-[10px]"}`}
                              >
                                {unreadText}
                              </span>
                            ) : item.chat.unread ? (
                              <span
                                aria-hidden="true"
                                data-roster-unread-dot
                                className="inline-block h-2 w-2 rounded-full bg-unread"
                              />
                            ) : signal === "conversation-unread" ? (
                              <span
                                aria-hidden="true"
                                data-roster-conversation-unread
                                title={t`New replies in conversations`}
                                className="inline-block size-2 rounded-full border-[1.5px] border-unread"
                              />
                            ) : null}
                          </div>
                        </div>
                        {rowState && (desktopMico ? needsYou : !compact) ? (
                          // The trigger already describes this state to assistive technology.
                          <div aria-hidden="true" data-roster-state={stateSignal} title={statusLabel ?? undefined}
                            data-roster-status={item.kind === "bot" ? item.chat.status : undefined}
                            className={`flex min-w-0 items-center gap-1 ${rowState.tone} ${mobile ? "mt-0.5 text-sm" : "text-xs leading-4"}`}>
                            {!desktopMico && <rowState.Icon size={mobile ? 15 : 12} className={`shrink-0 ${signal === "working" ? "motion-safe:animate-spin" : ""}`} />}
                            <span className="truncate">{rowState.label}</span>
                          </div>
                        ) : waitLabel ? (
                          <div dir="auto" data-roster-wait title={waitLabel}
                            className={`truncate font-normal text-muted-foreground ${mobile ? "mt-0.5 text-sm" : "text-xs leading-4"}`}>
                            {waitLabel}
                          </div>
                        ) : rosterLine ? (
                          <div dir="auto" data-roster-preview="true"
                            className={`truncate font-normal text-muted-foreground ${mobile ? "mt-0.5 text-sm" : "text-xs"}`}>
                            {rosterLine}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </ContextMenuTrigger>
                );
                const conversationCard = item.kind === "bot" && conversationCount > 0 && !mobile ? (
                  <HoverConversationsFor scope={scope}
                    summary={item.chat.conversations}
                    onOpen={threadId => conversationsOf(item.chat.spaceId, item.chat.id, threadId)} />
                ) : undefined;

                return (
                  <Fragment key={`${item.kind}:${item.chat.id}`}>
                  <div
                    className="group/row relative min-w-0 shrink-0"
                    data-stacked-actions={(expandable && actionsButton) || undefined}
                    style={{
                      opacity: item.kind === "bot" && draggedBotId === item.chat.id ? 0.55 : 1,
                    }}
                  >
                    <ContextMenu
                      disabled={item.chat.spaceId !== bootstrapMe?.spaceId}
                      open={menuOpen && !buttonMenu}
                      onOpenChange={open => changeMenu(open)}
                    >
                      {item.kind === "bot" ? (
                        <RosterMessagePreview name={item.chat.name} status={item.chat.status} preview={preview}
                          hasError={rowError} mini={mini} pcWaiting={pcWaitingLabel} disabled={mobile || Boolean(draggedBotId) || Boolean(botMenu)}
                          conversations={conversationCard}>
                          {chatTrigger}
                        </RosterMessagePreview>
                      ) : mini ? (
                        <IconTooltip
                          side="inline-end"
                          label={item.chat.name}
                        >
                          {chatTrigger}
                        </IconTooltip>
                      ) : (
                        chatTrigger
                      )}
                      {menuOpen && !buttonMenu ? (
                        <Suspense fallback={null}>{botMenuContent}</Suspense>
                      ) : null}
                    </ContextMenu>
                    {parallel && (
                      <Button size="icon-xs" variant="ghost" data-parallel-open={item.chat.id}
                        aria-label={t`Open beside the chat`} title={t`Open beside the chat`}
                        className={`absolute size-6 rounded-md bg-sidebar-accent text-muted-foreground hover:text-foreground ${mini || tiles ? "start-0 top-0" : "end-[52px] top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"}`}
                        onClick={() => openParallelChat(item.chat.id)}><Columns2 size={14} /></Button>
                    )}
                    {actionsButton && (
                      <DropdownMenu open={menuOpen && !!buttonMenu} onOpenChange={open => changeMenu(open, true)}>
                        <DropdownMenuTrigger data-roster-actions={item.chat.id} aria-label={t`Actions for ${item.chat.name}`}
                          render={<Button variant="ghost" size="icon"
                            className={`absolute top-1/2 size-11 -translate-y-1/2 text-muted-foreground focus-visible:bg-accent motion-reduce:transition-none ${expandable ? "end-11" : "end-0"}`} />}>
                          <MoreHorizontal className="size-5" aria-hidden />
                        </DropdownMenuTrigger>
                        {menuOpen && buttonMenu && <Suspense fallback={null}>{botMenuContent}</Suspense>}
                      </DropdownMenu>
                    )}
                    {desktopMico && item.chat.spaceId === bootstrapMe?.spaceId && (
                      <Button size="icon-xs" variant="ghost" aria-label={pinned ? t`Unpin` : t`Pin`} title={pinned ? t`Unpin` : t`Pin`}
                        className="absolute end-7 top-1/2 size-6 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100"
                        onClick={() => onTogglePin(item.chat.id, !pinned)}>
                        <Pin size={13} fill={pinned ? "currentColor" : "none"} />
                      </Button>
                    )}
                    {expandable ? (
                      <Button size="icon-xs" variant="ghost" data-roster-expand={item.chat.id}
                        aria-expanded={expanded}
                        aria-label={expanded ? t`Hide conversations of ${item.chat.name}` : t`Show conversations of ${item.chat.name}`}
                        title={expanded ? t`Hide conversations` : t`Show conversations`}
                        className={`absolute end-0 top-1/2 -translate-y-1/2 rounded text-muted-foreground aria-expanded:bg-transparent hover:bg-background aria-expanded:hover:bg-background hover:text-foreground ${mobile ? "size-11" : "size-7"} ${mobile || expanded ? "" : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100"}`}
                        onClick={() => setMicoConversationsOpen(item.chat.id, !expanded)}
                      >
                        <ChevronRight size={16} aria-hidden="true" className={`${mobile ? "size-5" : ""} transition-transform motion-reduce:transition-none rtl:-scale-x-100 ${expanded ? "rotate-90 rtl:-rotate-90" : ""}`} />
                      </Button>
                    ) : null}
                  </div>
                  {expanded && item.kind === "bot" ? (
                    <ExpandedMicoConversations openSpaceChat={openSpaceChat} spaceId={item.chat.spaceId} botId={item.chat.id} scope={scope} clientFor={conversationClient}
                      revision={item.chat.conversations?.revision} currentRef={currentRef} activeThreadId={selected ? activeThreadId : undefined}
                      onOpen={threadId => conversationsOf(item.chat.spaceId, item.chat.id, threadId)} />
                  ) : desktopMico && item.kind === "bot" ? (
                    <OpenRows waiting={listsWaiting} spaceId={item.chat.spaceId} botId={item.chat.id} scope={scope} clientFor={conversationClient}
                      revision={item.chat.conversations?.revision} currentRef={currentRef} activeThreadId={selected ? activeThreadId : undefined}
                      onOpen={threadId => conversationsOf(item.chat.spaceId, item.chat.id, threadId)} />
                  ) : null}
                  {!mini && !tiles && renderDelegations(item)}
                  </Fragment>
                );
              })}
              </div>
              {/* Delegations need the full width, outside the horizontal favorites strip. */}
              {tiles && group.bots.map(renderDelegations)}
              {favorite && favorite.kind === "bot" && openMicos.includes(favorite.chat.id) && (
                <ExpandedMicoConversations key={favorite.chat.id} openSpaceChat={openSpaceChat}
                  spaceId={favorite.chat.spaceId} botId={favorite.chat.id} scope={scopeFor(favorite.chat)} clientFor={conversationClient}
                  revision={favorite.chat.conversations?.revision} currentRef={currentRef} activeThreadId={activeThreadId}
                  onOpen={threadId => conversationsOf(favorite.chat.spaceId, favorite.chat.id, threadId)} />
              )}
              {micos && !mini && (!filtering || creatingFolder) && chatFolders}
            </CollapsibleContent>
          </Collapsible>
        );
  };
  return (
    <>
      {filtering && orderedGroups.every(group => group.bots.length === 0) ? (
        <div data-testid="sidebar-filter-empty" className="flex flex-col items-center gap-2 px-3 py-6 text-center text-sm text-muted-foreground">
          <p>{t`No chats match these filters`}</p>
          <Button size="sm" variant="secondary" onClick={() => writeSidebarFilter(EMPTY_SIDEBAR_FILTER)}>{t`Clear filters`}</Button>
        </div>
      ) : null}
      {team.map(renderGroup)}
      {bareMicosSpace ? (
        <div data-testid="sidebar-micos-heading" className="flex shrink-0 items-center justify-between gap-1 pt-3 ps-2.5 text-xs text-muted-foreground"
          onContextMenu={event => {
            event.preventDefault();
            openHeadingMenu(event.currentTarget, bareMicosSpace, { x: event.clientX, y: event.clientY });
          }}>
          <span>{t`Micos`}</span>
          <Button variant="ghost" size="icon-sm" className={mobile ? "size-11" : undefined}
            aria-label={t`Actions for ${micosLabel}`}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              openHeadingMenu(event.currentTarget, bareMicosSpace, { x: rect.left, y: rect.bottom });
            }}><MoreHorizontal size={14} aria-hidden="true" /></Button>
        </div>
      ) : null}
      {bareMicosSpace && chatFolders}
      {!mini && !filtering && (chats.length > 0 || directChats) && (
        <section className="mt-2 min-w-0 shrink-0">
          <div className="flex items-center">
            <Button variant="text" aria-expanded={chatsOpen} onClick={() => toggleSidebarSection("loose-chats")}
              className={`h-auto w-full min-w-0 justify-between gap-2 border-0 px-2.5 text-[13px] aria-expanded:text-muted-foreground hover:text-foreground aria-expanded:hover:text-foreground focus-visible:text-foreground aria-expanded:focus-visible:text-foreground ${mobile ? "min-h-10 font-semibold tracking-tight" : "min-h-8 font-normal"}`}>
              {t`Chats`}<ChevronRight size={14} aria-hidden className={`size-3.5 ${chatsOpen ? "rotate-90" : ""}`} />
            </Button>
          </div>
          {chats.map(renderGroup)}
          {chatsOpen && directChats}
        </section>
      )}
    </>
  );
}

function formatRosterTime(isoDate?: string | null): string {
  if (!isoDate) return "";
  try {
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return "";
    const locale = i18n.locale || "en";
    const now = new Date();
    const isToday =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    if (isToday) return rosterTimeFormat(locale, "time").format(d);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
      d.getDate() === yesterday.getDate() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getFullYear() === yesterday.getFullYear();
    if (isYesterday) return t`Yesterday`;
    const diffDays = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays < 7) return rosterTimeFormat(locale, "weekday").format(d);
    return rosterTimeFormat(locale, "date").format(d);
  } catch {
    return "";
  }
}

const ROSTER_TIME_OPTIONS = {
  time: { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
  weekday: { weekday: "short" },
  date: { month: "short", day: "numeric" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;
const rosterTimeFormats = new Map<string, Intl.DateTimeFormat>();

/** One formatter per locale and kind: building an Intl formatter for every row is costly. */
function rosterTimeFormat(locale: string, kind: keyof typeof ROSTER_TIME_OPTIONS) {
  const key = `${locale}\u0000${kind}`;
  let format = rosterTimeFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, ROSTER_TIME_OPTIONS[kind]);
    rosterTimeFormats.set(key, format);
  }
  return format;
}

/** A Mico row's hover card part: its conversations as already loaded, never read on hover. */
function HoverConversationsFor({ scope, summary, onOpen }: {
  scope: string;
  summary?: Space["bots"][number]["conversations"];
  onOpen: (threadId: string) => void;
}) {
  const rows = useConversationRows(scope);
  return <HoverConversations rows={rows} summary={summary} onOpen={onOpen} />;
}

/** A collapsed Mico's open tabs: read only when it has some, or something waits for the person. */
function OpenRows({ waiting, spaceId, botId, scope, revision, activeThreadId, currentRef, onOpen, clientFor }: {
  waiting: boolean;
  clientFor: (spaceId: string) => Pick<RpcClient, "development">;
  spaceId: string;
  botId: string;
  scope: string;
  revision?: string;
  activeThreadId?: string;
  currentRef: (node: HTMLElement | null) => void;
  onOpen: (threadId: string) => void;
}) {
  const client = useMemo(() => clientFor(spaceId), [clientFor, spaceId]);
  const tabIds = useConversationTabs(scope).ids;
  const enabled = waiting || tabIds.some(id => id !== NEW_CONVERSATION_TAB);
  const { rows } = useSidebarConversationRows({ enabled, rpc: client, scope, botId, revision });
  if (!enabled) return null;
  return <OpenMicoConversations rows={rows} tabIds={tabIds} activeThreadId={activeThreadId} currentRef={currentRef} onOpen={onOpen}
    onClose={threadId => updateConversationTabs(scope, state => closeTab(state, threadId))} />;
}

/** The list under an expanded Mico row, read again whenever the roster says its conversations moved. */
function ExpandedMicoConversations({ openSpaceChat, spaceId, botId, scope, revision, activeThreadId, currentRef, onOpen, clientFor }: {
  openSpaceChat: (spaceId: string, path: string) => void;
  clientFor: (spaceId: string) => Pick<RpcClient, "development">;
  spaceId: string;
  botId: string;
  scope: string;
  revision?: string;
  activeThreadId?: string;
  currentRef: (node: HTMLElement | null) => void;
  onOpen: (threadId: string) => void;
}) {
  const [all, setAll] = useState(false);
  const client = useMemo(() => clientFor(spaceId), [clientFor, spaceId]);
  const { rows, loaded } = useSidebarConversationRows({ enabled: true, rpc: client, scope, botId, revision });
  const tabIds = useConversationTabs(scope).ids;
  return <SidebarMicoConversations tabIds={tabIds}
    onClose={threadId => updateConversationTabs(scope, state => closeTab(state, threadId))} rows={rows} all={all} onToggleAll={() => setAll(value => !value)}
    onMain={() => openSpaceChat(spaceId, `/app/${encodeURIComponent(botId)}`)}
    onNew={() => openSpaceChat(spaceId, `/app/${encodeURIComponent(botId)}?draft=1`)}
    activeThreadId={activeThreadId} currentRef={currentRef} onOpen={onOpen} loading={!loaded} />;
}
