import { visiblePreview } from "../../lib/activity-feed";
import { openParallelChat } from "../../lib/parallel-chats";
import { useGeneralPreferences } from "../../lib/general-preferences";
import { orderSidebarChats } from "../../lib/sidebar-chat-order";
import { filterSidebarGroups, sidebarFilterActive, useSidebarFilter, writeSidebarFilter, EMPTY_SIDEBAR_FILTER } from "../../lib/sidebar-filter";
import { micoConversationScope, setMicoConversationsOpen, useOpenMicoConversations, useSidebarConversationRows } from "../../lib/sidebar-conversations";
import { useConversationRows } from "../../lib/thread-tabs";
import { type RpcClient, rpcForSpace } from "../../lib/rpc";
import { HoverConversations, SidebarMicoConversations } from "../../components/SidebarMicoConversations";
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
  GroupAvatar,
} from "@mycellios/ui-web";
import { Check, ChevronRight, CircleAlert, Clock, Columns2, Folder, FolderOpen, FolderPlus, MoreHorizontal, Pencil, Star, Trash2 } from "lucide-react";

// Space header controls stay quiet until the header is hovered or a control has focus.
const hoverReveal = "opacity-0 transition-opacity group-hover/space-header:opacity-100 group-focus-within/space-header:opacity-100";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ROSTER_HOVER_INTENT_MS, type RosterHistoryTarget, rosterHistoryPreloads } from "../../lib/roster-history-preload";
import { revealActiveRosterRow } from "../../lib/roster-active-scroll";
import { IconTooltip } from "../../components/IconTooltip";
import { RosterReplyIndicator } from "../../components/RosterReplyIndicator";
import { RosterMessagePreview } from "../../components/RosterMessagePreview";
import type { BotsSidebarDensity } from "../../lib/bots-sidebar-density-pref";
import {
  compactRosterStatusLabel,
  rosterConversationStatusLabel,
  rosterHasUndismissedRunError,
  rosterPcWaitingLabel,
  rosterWorkStatusLabel,
  unreadBadgeText,
} from "../../lib/roster-status";
import type { RosterDropAction, RosterDropTarget } from "./roster-drop";
import { type sidebarGroupsForSpaces, splitRosterChats } from "./space-sidebar";

const VISIBLE_MICOS = 4;

export function SidebarRoster({
  sidebarGroups,
  projects, directChats, parallelEnabled = false,
  onTogglePin,
  collapsedSidebarSections,
  bootstrapMe,
  botSections,
  spaces,
  rosterDropKey,
  setRosterDropKey,
  rosterDropAction,
  applyRosterDrop,
  openSpaceChat,
  spaceMenuAnchor,
  setSpaceMenu,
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
  activeThreadId,
  onOpenConversation,
  conversationClient = rpcForSpace,
  onWarmChat,
  onPreloadChats,
}: {
  parallelEnabled?: boolean;
  projects: ReactNode;
  directChats?: ReactNode;
  onTogglePin: (botId: string, pinned: boolean) => void;
  sidebarGroups: ReturnType<
    typeof sidebarGroupsForSpaces<Space["bots"][number], Space["groups"][number]>
  >;
  collapsedSidebarSections: ReadonlySet<string>;
  bootstrapMe: Pick<Me, "spaceId"> | null | undefined;
  botSections: BotSection[];
  spaces: Space[];
  rosterDropKey: string | null;
  setRosterDropKey: (key: string | null) => void;
  rosterDropAction: (target: RosterDropTarget, sameList: boolean) => RosterDropAction | null;
  applyRosterDrop: (target: RosterDropTarget, sameList: boolean, botIds: string[]) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  spaceMenuAnchor: RefObject<HTMLElement | null>;
  setSpaceMenu: (menu: { id: string; position: { x: number; y: number }; newFolder?: boolean; folderOnly?: boolean }) => void;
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
  botMenu: { kind: "bot" | "group"; id: string } | null;
  setBotMenu: Dispatch<SetStateAction<{ kind: "bot" | "group"; id: string } | null>>;
  reorderRosterBot: (sourceId: string, targetId: string, groupBotIds: string[]) => void;
  activeSnapshot: ThreadSnapshot | null;
  botMenuContent: ReactNode;
  mini?: boolean;
  mobile?: boolean;
  activeSpaceId?: string | null;
  /** Keys the conversation lists shared with each Mico's tabs. */
  userId?: string;
  /** The conversation open in the chat, marked in its Mico's expanded list. */
  activeThreadId?: string;
  /** Opens one of a Mico's conversations in the chat. */
  onOpenConversation?: (spaceId: string, botId: string, threadId: string) => void;
  /** Reads an expanded Mico's conversations in its own Space. */
  conversationClient?: (spaceId: string) => Pick<RpcClient, "development">;
  /** Warms the history a click on this row would open, without marking it read. */
  onWarmChat?: (spaceId: string, botId: string, taskThreadId?: string) => void;
  /** Warms the first visible Micos in the background; returns a cancel function. */
  onPreloadChats?: (targets: RosterHistoryTarget[]) => (() => void) | undefined;
}) {
  const { t } = useLingui();
  const micosLabel = t`Micos`;
  const { sidebarChatOrder } = useGeneralPreferences();
  const folderTrees = useMemo(() => {
    const trees = new Map(spaces.map(space => [space.id, sidebarFolderTree(space.botSections)] as const));
    if (bootstrapMe?.spaceId) trees.set(bootstrapMe.spaceId, sidebarFolderTree(botSections));
    return trees;
  }, [spaces, botSections, bootstrapMe?.spaceId]);
  const sidebarFilter = useSidebarFilter();
  const openMicos = useOpenMicoConversations();
  const allFolders = useMemo(() => [...folderTrees.values()].flat(), [folderTrees]);
  const filtering = !mini && sidebarFilterActive(sidebarFilter);
  const chatOrder = filtering && sidebarChatOrder === "inbox" ? "recent" : sidebarChatOrder;
  // Conversations order flattens folders, but the favorites strip stays on its own.
  const isFavorites = (group: (typeof sidebarGroups)[number]) => group.key === "pinned" || group.key.endsWith(":pinned");
  const orderedChats = chatOrder === "inbox" && !mini
    ? [...new Set(sidebarGroups.map(group => group.spaceId))].flatMap(spaceId => {
        const own = sidebarGroups.filter(group => group.spaceId === spaceId);
        return [...own.filter(isFavorites), ...orderSidebarChats(own.filter(group => !isFavorites(group)), chatOrder, t`Unread`)];
      })
    : orderSidebarChats(sidebarGroups, chatOrder, t`Unread`);
  const allGroups = filtering ? filterSidebarGroups(orderedChats, sidebarFilter, allFolders) : orderedChats;
  const orderedGroups = allGroups.filter(group => mini || filtering || !group.ancestorKeys.some(key => collapsedSidebarSections.has(key)));
  const conversationsOf = (spaceId: string, botId: string, threadId: string) => onOpenConversation?.(spaceId, botId, threadId);
  const preloadTargets = JSON.stringify(onPreloadChats && !filtering
    ? rosterHistoryPreloads(orderedGroups, activeSpaceId, inGroup ? undefined : active?.id) : []);
  useEffect(() => onPreloadChats?.(JSON.parse(preloadTargets) as RosterHistoryTarget[]), [onPreloadChats, preloadTargets]);
  const hoverIntent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverIntent.current), []);
  // A search result opens its Mico with the roster remounted at the top; reveal the
  // selected row so the chat that opened is the one highlighted in the sidebar.
  const activeRowKey = inGroup ? `group:${activeGroup?.id ?? ""}` : `bot:${active?.id ?? ""}`;
  const activePinned = orderedGroups.some(group => group.key === "pinned" && group.bots.some(row =>
    row.kind === "bot" && row.chat.id === active?.id));
  useEffect(() => {
    if (activeRowKey === "bot:" || activeRowKey === "group:") return;
    revealActiveRosterRow(document.querySelector('[data-testid="bots-sidebar"]'));
  }, [activeRowKey, activePinned]);
  const warmRow = (item: (typeof orderedGroups)[number]["bots"][number], delay = 0) => {
    clearTimeout(hoverIntent.current);
    if (!onWarmChat || item.kind !== "bot") return;
    const warm = () => onWarmChat(item.chat.spaceId, item.chat.id);
    if (delay) hoverIntent.current = setTimeout(warm, delay);
    else warm();
  };
  // Inbox flattens the current Space. Split its group chats just like the loose manual rows.
  const { team, chats } = mini || filtering
    ? { team: orderedGroups, chats: [] }
    : splitRosterChats(orderedGroups.map(group => group.key.endsWith(":inbox")
      ? { ...group, key: "unassigned" } : group), t`Chats`);
  const [allInSpace, showAllInSpace] = useState<string | null>(null);
  const chatsOpen = !collapsedSidebarSections.has("loose-chats");
  // The Micos heading of each Space carries "New folder"; folders have their own context menu.
  const isMicosGroup = (group: (typeof orderedGroups)[number]) =>
    !group.sectionId && !group.emptySpaceId && /(^|:)(unassigned|actions|inbox)$/.test(group.key);
  // Preserve the empty drop target while moving a Mico between folders.
  const isHiddenGroup = (group: (typeof orderedGroups)[number]) =>
    !draggedBotId && !group.canOpenSpaceSettings && group.key === "unassigned" && !group.bots.length;
  // Every Mico pinned or filed leaves no Micos heading; keep folder creation reachable.
  const bareMicosSpace = !mini && !filtering && sidebarGroups.length > 0 && activeSpaceId &&
    !team.some(group => group.spaceId === activeSpaceId && isMicosGroup(group) && !isHiddenGroup(group))
    ? activeSpaceId : null;
  const openHeadingMenu = (anchor: HTMLElement, spaceId: string, position: { x: number; y: number }, micos: boolean, spaceActions: boolean) => {
    spaceMenuAnchor.current = anchor;
    setSpaceMenu({ id: spaceId, position, ...(micos ? { newFolder: true, folderOnly: !spaceActions } : {}) });
  };
  const renderGroup = (group: (typeof orderedGroups)[number], groupIndex: number) => {
        if (isHiddenGroup(group)) return null;
        const loose = group.key === "loose-chats";
        const limited = !mini && !filtering && group.key === "unassigned" && group.bots.length > VISIBLE_MICOS;
        const showAll = allInSpace === group.spaceId;
        const rows = limited && !showAll ? group.bots.slice(0, VISIBLE_MICOS) : group.bots;
        // A search or deep link may select a Mico beyond the first four.
        if (limited && !showAll && !inGroup && active) {
          const selected = group.bots.find(item => item.chat.id === active.id);
          if (selected && !rows.includes(selected)) rows[VISIBLE_MICOS - 1] = selected;
        }
        const tiles = !mini && (group.key === "pinned" || group.key.endsWith(":pinned"));
        const favorite = tiles ? group.bots.find(row => row.kind === "bot" && row.chat.id === active?.id && !inGroup) : undefined;
        // A filter shows its matches even inside closed folders.
        const collapsed = loose ? !chatsOpen : !filtering && Boolean(group.title) && collapsedSidebarSections.has(group.key);
        const currentScope = !filtering && group.spaceId === activeSpaceId && !group.emptySpaceId;
        const title = !currentScope ? group.title
          : tiles ? t`Favorites`
          : group.key === "unassigned" && (chatOrder === "inbox" || !botSections.length) ? t`Micos`
          : group.subtitle ?? (group.title === group.spaceName ? t`Micos` : group.title);
        const subtitle = currentScope ? undefined : group.subtitle;
        const groupBotIds = group.bots.flatMap((item) =>
          item.kind === "bot" ? [item.chat.id] : [],
        );
        const hasSpaceActions = group.canOpenSpaceSettings;
        const micos = isMicosGroup(group);
        const hasMenu = hasSpaceActions || micos;
        const headerDropTarget: RosterDropTarget | null =
          sidebarChatOrder === "manual" && group.spaceId === bootstrapMe?.spaceId &&
          !group.emptySpaceId &&
          (group.sectionId || group.key.endsWith("unassigned"))
            ? { kind: "section", sectionId: group.sectionId }
            : null;
        const headerDropKey = `header:${group.key}`;
        const section = group.sectionId
          ? (group.spaceId === bootstrapMe?.spaceId
              ? botSections
              : (spaces.find((space) => space.id === group.spaceId)?.botSections ?? [])
            ).find((item) => item.id === group.sectionId)
          : undefined;
        const folders = folderTrees.get(group.spaceId) ?? [];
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
            {!mini && !loose && (group.title || hasMenu) ? (
              // biome-ignore lint/a11y/useSemanticElements: groups sidebar controls, not form fields; Move to remains the keyboard alternative.
              <div
                role="group"
                data-roster-drop={rosterDropKey === headerDropKey ? "true" : undefined}
                className={`${
                  group.title && hasMenu
                    ? "grid"
                    : `flex items-center${group.title ? "" : " justify-end"}`
                } group/space-header sticky top-0 z-10 pb-0.5 ${section ? folderDepth > 0 ? "pt-0" : "pt-2" : "pt-3"} ${mobile ? "" : "rounded-lg"} ${rosterDropKey === headerDropKey ? "bg-sidebar-accent" : mobile ? "bg-background" : "bg-sidebar"}`}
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
                  // Prefer the section menu over the space menu when both apply;
                  // the dedicated space-actions button still opens the space menu.
                  <ContextMenu disabled={!section}>
                    <ContextMenuTrigger
                      render={
                        group.emptySpaceId ? <button type="button" /> : <CollapsibleTrigger />
                      }
                      className={`flex min-w-0 items-center gap-2 rounded-lg px-2.5 ${mobile ? "min-h-10 justify-start text-[13px] font-semibold tracking-tight text-muted-foreground" : `justify-between py-1 text-xs ${section ? "font-medium text-foreground" : "font-normal text-muted-foreground"}`} ${hasMenu ? "col-start-1 row-start-1 w-full" : "flex-1"}`}
                      onClick={() => {
                        if (group.emptySpaceId) {
                          openSpaceChat(group.emptySpaceId, "/app");
                        }
                      }}
                      onContextMenu={
                        section
                          ? (event) => event.currentTarget.focus()
                          : hasMenu
                            ? (event) => {
                                event.preventDefault();
                                openHeadingMenu(event.currentTarget, group.spaceId,
                                  { x: event.clientX, y: event.clientY }, micos, hasSpaceActions);
                              }
                            : undefined
                      }
                      aria-label={
                        group.emptySpaceId
                          ? t`Open ${headerName({ title, subtitle })}`
                          : collapsed
                            ? t`Expand ${headerName({ title, subtitle })}`
                            : t`Collapse ${headerName({ title, subtitle })}`
                      }
                    >
                      <span
                        className={`flex min-w-0 items-center gap-1.5 truncate ${hasMenu ? "pe-7" : ""}`}
                      >
                        {section && !group.emptySpaceId && <ChevronRight size={13} aria-hidden className={collapsed ? "" : "rotate-90"} />}
                        <span className="truncate">{title}</span>
                        {!section && !group.emptySpaceId && <span className="text-[11px] tabular-nums">{group.bots.length}</span>}
                        {subtitle ? (
                          <span className="ms-0.5 truncate text-muted-foreground">
                            {subtitle}
                          </span>
                        ) : null}
                      </span>
                      {section ? <span className="ms-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
                        {collapsed && unread > 0 ? <span className="text-[11px] tabular-nums">{unread}</span> : null}
                        {collapsed ? <Folder size={14} aria-hidden="true" /> : <FolderOpen size={14} aria-hidden="true" />}
                      </span> : group.emptySpaceId ? null : (
                        <ChevronRight size={14} aria-hidden className={`ms-auto shrink-0 ${hasMenu ? "me-7" : ""} ${collapsed ? "" : "rotate-90"}`} />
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
                {hasMenu ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={
                      group.title
                        ? `col-start-1 row-start-1 justify-self-end self-center ${mobile ? "size-11" : hoverReveal}`
                        : undefined
                    }
                    aria-label={hasSpaceActions ? t`Actions for ${group.spaceName}` : t`Actions for ${headerName({ title, subtitle })}`}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      openHeadingMenu(event.currentTarget, group.spaceId, { x: rect.left, y: rect.bottom }, micos, hasSpaceActions);
                    }}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <CollapsibleContent className="min-w-0">
              <div className={tiles ? "rk-scroll flex min-w-0 gap-1 overflow-x-auto py-1" : "flex flex-col gap-0.5"}>
              {mobile && group.sectionId && group.bots.length === 0 && !allGroups.some(item => item.ancestorKeys.includes(group.key)) ? (
                <p className="px-2.5 pb-2 text-sm text-muted-foreground">{t`No chats in this folder`}</p>
              ) : null}
              {rows.map((item) => {
                const selected =
                  (item.kind === "bot" && !inGroup && active?.id === item.chat.id) ||
                  (item.kind === "group" && inGroup && activeGroup?.id === item.chat.id);
                // The script envelope and its entire payload are internal, including in hover cards.
                const preview = visiblePreview(item.chat.preview);
                const desktopMico = !mobile && !mini && !tiles && item.kind === "bot";
                const compact = !filtering || botsSidebarDensity === "compact";
                const workStatusLabel =
                  item.kind === "bot" ? rosterWorkStatusLabel(item.chat.status) : null;
                // The main chat is idle but a conversation waits or works: say so in its place.
                const conversationLabel =
                  item.kind === "bot" ? rosterConversationStatusLabel(item.chat) : null;
                // Unattended work waits for the Mico's away PC: a clock line, never "working".
                const pcWaitingLabel = item.kind === "bot" ? rosterPcWaitingLabel(item.chat) : null;
                const conversationCount = item.kind === "bot" ? (item.chat.conversations?.open ?? 0) : 0;
                const conversationWaiting = item.kind === "bot" && (item.chat.conversations?.waiting ?? 0) > 0;
                const expandable = item.kind === "bot" && !mini && !tiles;
                const expanded = expandable && openMicos.includes(item.chat.id);
                const unreadText = item.chat.unread && item.kind === "bot" ? unreadBadgeText(item.chat.unreadCount) : null;
                const conversationUnread = item.kind === "bot" && !item.chat.unread && (item.chat.conversations?.unread ?? 0) > 0;
                const rowError =
                  item.kind === "bot" &&
                  (rosterHasUndismissedRunError(item.chat.runErrorId, dismissedRunErrorIds) ||
                    (active?.id === item.chat.id && Boolean(displayedRunError)));
                const compactStatusLabel =
                  (compact || mini || tiles) && item.kind === "bot"
                    ? rowError
                      ? t`Error`
                      : (compactRosterStatusLabel(item.chat.status) ?? conversationLabel ?? pcWaitingLabel)
                    : null;
                const rosterLine = compact
                  ? compactStatusLabel
                  : (workStatusLabel ?? conversationLabel ?? pcWaitingLabel ??
                    (item.kind === "bot"
                      ? preview || (item.chat.status !== "idle" ? item.chat.status : "")
                      : preview ||
                        item.chat.members.map((member) => member.name).join(", ")));
                const pcWaitingShown = pcWaitingLabel !== null && rosterLine === pcWaitingLabel;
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
                const rowSameList =
                  Boolean(draggedBotId) && groupBotIds.includes(draggedBotId ?? "");
                const rowDropKey = `row:${item.kind}:${item.chat.id}`;
                const avatar =
                  item.kind === "bot" ? (
                    <BotAvatar
                      color={item.chat.color}
                      identity={item.chat.id}
                      size={mini ? 46 : tiles ? 34 : botsSidebarDensity === "compact" ? 24 : 28}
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
                      size={mini ? 40 : tiles ? 34 : 26}
                    />
                  );
                const parallel = parallelEnabled && !mobile && item.kind === "bot" && item.chat.spaceId === activeSpaceId;
                const chatTrigger = (
                  <ContextMenuTrigger
                    render={<button type="button" />}
                    data-guest-allowed
                    draggable={item.kind === "bot" && (parallel || sidebarChatOrder === "manual")}
                    data-parallel-bot={parallel ? item.chat.id : undefined}
                    data-mico-avatar-hover=""
                    data-roster-bot-id={item.kind === "bot" ? item.chat.id : undefined}
                    data-roster-active={selected ? "true" : undefined}
                    data-roster-unread={item.chat.unread ? "true" : undefined}
                    data-roster-error={rowError && (compact || mini || tiles) ? "true" : undefined}
                    aria-current={selected ? "page" : undefined}
                    aria-label={mini || tiles ? item.chat.name : undefined}
                    aria-describedby={
                      mini || tiles
                        ? [
                            item.chat.unread ? `roster-unread-${item.kind}-${item.chat.id}` : null,
                            compactStatusLabel
                              ? `roster-status-${item.kind}-${item.chat.id}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        : undefined
                    }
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
                      applyRosterDrop(rowDropTarget, rowSameList, groupBotIds);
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
                      const siblings = groupBotIds;
                      const index = siblings.indexOf(item.chat.id);
                      const target = siblings[index + (event.key === "ArrowUp" ? -1 : 1)];
                      if (!target) return;
                      event.preventDefault();
                      reorderRosterBot(item.chat.id, target, groupBotIds);
                    }}
                    onClick={() => {
                      const params = new URLSearchParams();
                      // The Mico always opens its main chat. Activity targets specific questions.
                      if (item.kind === "bot" && item.chat.status === "waiting_input" && !item.chat.waitingTaskThreadId) {
                        params.set("respond", "1");
                      }
                      if (tiles && item.kind === "bot") {
                        setMicoConversationsOpen(item.chat.id, !selected || !openMicos.includes(item.chat.id) || !!activeThreadId);
                      }
                      openSpaceChat(item.chat.spaceId, item.kind === "bot"
                        ? `/app/${encodeURIComponent(item.chat.id)}${params.size ? `?${params}` : ""}` : `/app/g/${encodeURIComponent(item.chat.id)}`);
                    }}
                    onPointerEnter={selected ? undefined : () => warmRow(item, ROSTER_HOVER_INTENT_MS)}
                    onPointerLeave={() => clearTimeout(hoverIntent.current)}
                    onPointerDown={selected ? undefined : () => warmRow(item)}
                    onFocus={selected ? undefined : () => warmRow(item)}
                    // Focus the row so closing the menu returns focus here.
                    onContextMenu={(event) => event.currentTarget.focus()}
                    className={`flex items-center ${
                      tiles ? "h-[74px] w-14 flex-col justify-center gap-1 rounded-xl px-0.5 text-[11.5px]"
                        : mini ? "mx-auto size-12 justify-center rounded-xl"
                        : `w-full gap-2 rounded-lg ps-2 py-1 ${expandable ? "pe-14" : "pe-2"} ${mobile ? "min-h-11" : botsSidebarDensity === "compact" ? "min-h-9" : "min-h-[38px]"}`
                    } text-start ${
                      item.kind === "bot" && sidebarChatOrder === "manual" ? "cursor-grab active:cursor-grabbing" : ""
                    } ${
                      selected || rosterDropKey === rowDropKey
                        ? "bg-sidebar-accent"
                        : "group-hover/row:bg-accent"
                    }`}
                  >
                    {mini || tiles ? (
                      <span className="relative shrink-0">
                        {avatar}
                        {item.kind === "bot" ? <RosterReplyIndicator status={item.chat.status} avatar /> : null}
                        {rowError ? (
                          <span
                            aria-hidden="true"
                            className="absolute -end-0.5 bottom-0 size-2 rounded-full bg-destructive ring-2 ring-sidebar"
                          />
                        ) : null}
                        {compactStatusLabel ? (
                          <span
                            className="sr-only"
                            id={`roster-status-${item.kind}-${item.chat.id}`}
                          >
                            {compactStatusLabel}
                          </span>
                        ) : null}
                        {conversationUnread ? (
                          <span aria-hidden="true" data-roster-conversation-unread
                            className="absolute -end-0.5 top-0 size-2 rounded-full border-[1.5px] border-unread bg-sidebar" />
                        ) : null}
                        {item.chat.unread ? (
                          <>
                            <span
                              aria-hidden="true"
                              data-roster-unread-dot
                              className="absolute -end-0.5 top-0 size-2 rounded-full bg-unread ring-2 ring-sidebar"
                            />
                            <span
                              id={`roster-unread-${item.kind}-${item.chat.id}`}
                              className="sr-only"
                            >
                              <Trans> (unread)</Trans>
                            </span>
                          </>
                        ) : null}
                      </span>
                    ) : (
                      <span className="relative shrink-0">{avatar}{item.kind === "bot" ? <RosterReplyIndicator status={item.chat.status} avatar /> : null}</span>
                    )}
                    {tiles ? <span dir="auto" title={item.chat.name} data-roster-bot-name={item.kind === "bot" ? "" : undefined}
                      className="w-full truncate text-center">{item.chat.name}</span> : !mini ? (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                            <span
                              dir="auto"
                              data-roster-bot-name={item.kind === "bot" ? "" : undefined}
                              className={`min-w-0 truncate text-foreground ${mobile ? "text-sm" : "text-[13px]"} ${
                                desktopMico || mobile || item.chat.unread ? "font-semibold" : "font-medium"
                              }`}
                            >
                              {item.chat.name}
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
                            {item.kind === "bot" && item.chat.status === "waiting_input" && !item.chat.waitingTaskThreadId ? <RosterReplyIndicator status={item.chat.status} /> : !compact ? (
                              <span
                                data-roster-time
                                className={`tabular-nums ${mobile ? "text-xs text-muted-foreground" : "text-[10.5px] text-faint-foreground/80"}`}
                              >
                                {formatRosterTime(item.chat.updatedAt)}
                              </span>
                            ) : null}
                            {unreadText ? (
                              <span
                                aria-hidden="true"
                                data-roster-unread-dot
                                data-roster-unread-count={unreadText}
                                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-unread px-1 text-[10px] font-semibold leading-none text-white tabular-nums"
                              >
                                {unreadText}
                              </span>
                            ) : item.chat.unread ? (
                              <span
                                aria-hidden="true"
                                data-roster-unread-dot
                                className="inline-block h-2 w-2 rounded-full bg-unread"
                              />
                            ) : conversationUnread ? (
                              <span
                                aria-hidden="true"
                                data-roster-conversation-unread
                                title={t`New replies in conversations`}
                                className="inline-block size-2 rounded-full border-[1.5px] border-unread"
                              />
                            ) : null}
                          </div>
                        </div>
                        {compact ? (
                          compactStatusLabel ? (
                            <div
                              dir="auto"
                              data-roster-status={
                                rowError
                                  ? "error"
                                  : item.kind === "bot"
                                    ? item.chat.status
                                    : undefined
                              }
                              data-roster-pc-waiting={pcWaitingShown ? "true" : undefined}
                              className={`mt-0.5 flex items-center gap-1 text-[11.5px] ${
                                rowError
                                  ? "font-medium text-destructive"
                                  : workStatusLabel
                                    ? "font-semibold text-status-working"
                                    : pcWaitingShown
                                      ? "font-medium text-muted-foreground"
                                      : "font-medium text-foreground/75"
                              }`}
                            >
                              {rowError ? <CircleAlert size={12} aria-hidden="true" /> : pcWaitingShown ? <Clock size={12} aria-hidden="true" /> : null}
                              <span>{compactStatusLabel}</span>
                            </div>
                          ) : desktopMico && preview ? (
                            <div dir="auto" data-roster-preview="true" className="truncate text-xs font-normal text-muted-foreground">
                              {preview}
                            </div>
                          ) : null
                        ) : rosterLine ? (
                          <div
                            dir="auto"
                            data-roster-preview={!workStatusLabel && !conversationLabel && !pcWaitingShown ? "true" : undefined}
                            data-roster-conversation-status={conversationLabel ? "true" : undefined}
                            data-roster-pc-waiting={pcWaitingShown ? "true" : undefined}
                            className={`truncate ${mobile ? "mt-0.5 text-sm" : "text-xs"} ${
                              workStatusLabel
                                ? "font-semibold text-status-working"
                                : conversationLabel
                                  ? conversationWaiting ? "font-medium text-warning" : "font-medium text-status-working"
                                : pcWaitingShown
                                  ? "font-medium text-muted-foreground"
                                : item.chat.unread && !desktopMico
                                  ? "font-medium text-foreground/75"
                                  : "text-muted-foreground"
                            }`}
                          >
                            {pcWaitingShown ? <Clock aria-hidden="true" className="me-1 inline size-3 align-[-2px]" /> : null}
                            {rosterLine}
                            {(workStatusLabel || conversationLabel) && preview && preview !== rosterLine
                              ? <span className="font-normal text-muted-foreground"> · {preview}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </ContextMenuTrigger>
                );
                const conversationCard = item.kind === "bot" && conversationCount > 0 && !mobile ? (
                  <HoverConversationsFor scope={micoConversationScope(userId, item.chat.spaceId, item.chat.id)}
                    summary={item.chat.conversations}
                    onOpen={threadId => conversationsOf(item.chat.spaceId, item.chat.id, threadId)} />
                ) : undefined;

                return (
                  <Fragment key={`${item.kind}:${item.chat.id}`}>
                  <div
                    className="group/row relative shrink-0"
                    style={{
                      opacity: item.kind === "bot" && draggedBotId === item.chat.id ? 0.55 : 1,
                    }}
                  >
                    <ContextMenu
                      disabled={item.chat.spaceId !== bootstrapMe?.spaceId}
                      open={botMenu?.kind === item.kind && botMenu.id === item.chat.id}
                      // A sibling row's menu may already own the state; only clear our own.
                      onOpenChange={(open) =>
                        setBotMenu((current) =>
                          open
                            ? { kind: item.kind, id: item.chat.id }
                            : current?.kind === item.kind && current.id === item.chat.id
                              ? null
                              : current,
                        )
                      }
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
                          label={
                            compactStatusLabel
                              ? `${item.chat.name}: ${compactStatusLabel}`
                              : item.chat.name
                          }
                        >
                          {chatTrigger}
                        </IconTooltip>
                      ) : (
                        chatTrigger
                      )}
                      {botMenu?.kind === item.kind && botMenu.id === item.chat.id ? (
                        <Suspense fallback={null}>{botMenuContent}</Suspense>
                      ) : null}
                    </ContextMenu>
                    {parallel && (
                      <Button size="icon-xs" variant="ghost" data-parallel-open={item.chat.id}
                        aria-label={t`Open beside the chat`} title={t`Open beside the chat`}
                        className={`absolute size-6 rounded-md bg-sidebar-accent text-muted-foreground hover:text-foreground ${mini || tiles ? "start-0 top-0" : "end-[52px] top-1/2 -translate-y-1/2"}`}
                        onClick={() => openParallelChat(item.chat.id)}><Columns2 size={14} /></Button>
                    )}
                    {tiles && item.kind === "bot" && item.chat.spaceId === bootstrapMe?.spaceId && (
                      <Button size="icon-xs" variant="ghost" aria-label={t`Unpin`} title={t`Unpin`}
                        className={`absolute end-0 top-0 size-5 rounded-full bg-sidebar text-primary ${mobile ? "" : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"}`}
                        onClick={() => onTogglePin(item.chat.id, false)}><Star size={12} fill="currentColor" /></Button>
                    )}
                    {expandable && item.chat.spaceId === bootstrapMe?.spaceId && (
                      <Button size="icon-xs" variant="ghost" aria-label={t`Pin`} title={t`Pin`}
                        className={`absolute end-7 top-1/2 size-6 -translate-y-1/2 text-muted-foreground ${mobile ? "" : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"}`}
                        onClick={() => onTogglePin(item.chat.id, true)}><Star size={13} /></Button>
                    )}
                    {expandable ? (
                      <Button size="icon-xs" variant="ghost" data-roster-expand={item.chat.id}
                        aria-expanded={expanded}
                        aria-label={expanded ? t`Hide conversations of ${item.chat.name}` : t`Show conversations of ${item.chat.name}`}
                        title={expanded ? t`Hide conversations` : t`Show conversations`}
                        className="absolute end-0.5 top-1/2 size-7 -translate-y-1/2 rounded text-muted-foreground hover:bg-background hover:text-foreground"
                        onClick={() => setMicoConversationsOpen(item.chat.id, !expanded)}
                      >
                        <ChevronRight size={13} aria-hidden="true" className={`transition-transform rtl:-scale-x-100 ${expanded ? "rotate-90 rtl:-rotate-90" : ""}`} />
                      </Button>
                    ) : null}
                  </div>
                  {expanded && item.kind === "bot" ? (
                    <ExpandedMicoConversations openSpaceChat={openSpaceChat} spaceId={item.chat.spaceId} botId={item.chat.id} userId={userId} clientFor={conversationClient}
                      revision={item.chat.conversations?.revision} activeThreadId={selected ? activeThreadId : undefined}
                      onOpen={threadId => conversationsOf(item.chat.spaceId, item.chat.id, threadId)} />
                  ) : null}
                  </Fragment>
                );
              })}
              </div>
              {limited && <Button size="sm" variant="ghost" aria-expanded={showAll}
                className="w-full justify-start gap-2 px-2 text-muted-foreground"
                onClick={() => showAllInSpace(showAll ? null : group.spaceId)}>
                <ChevronRight size={14} aria-hidden className={showAll ? "rotate-90" : ""} />
                {showAll ? t`Show less` : <>{t`View all`} ({group.bots.length})</>}
              </Button>}
              {favorite && favorite.kind === "bot" && openMicos.includes(favorite.chat.id) && (
                <ExpandedMicoConversations key={favorite.chat.id} openSpaceChat={openSpaceChat}
                  spaceId={favorite.chat.spaceId} botId={favorite.chat.id} userId={userId} clientFor={conversationClient}
                  revision={favorite.chat.conversations?.revision} activeThreadId={activeThreadId}
                  onOpen={threadId => conversationsOf(favorite.chat.spaceId, favorite.chat.id, threadId)} />
              )}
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
            openHeadingMenu(event.currentTarget, bareMicosSpace, { x: event.clientX, y: event.clientY }, true, false);
          }}>
          <span>{t`Micos`}</span>
          <Button variant="ghost" size="icon-sm" className={mobile ? "size-11" : undefined}
            aria-label={t`Actions for ${micosLabel}`}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              openHeadingMenu(event.currentTarget, bareMicosSpace, { x: rect.left, y: rect.bottom }, true, false);
            }}><MoreHorizontal size={14} aria-hidden="true" /></Button>
        </div>
      ) : null}
      {!mini && projects}
      {!mini && !filtering && (chats.length > 0 || directChats) && (
        <section className="mt-2 min-w-0 shrink-0">
          <div className="flex items-center">
            <Button size="sm" variant="ghost" aria-expanded={chatsOpen} onClick={() => toggleSidebarSection("loose-chats")}
              className="min-w-0 flex-1 justify-between px-2 text-xs font-medium text-muted-foreground">
              {t`Chats`}<ChevronRight size={14} aria-hidden className={chatsOpen ? "rotate-90" : ""} />
            </Button>
            {chats.map(group => group.canOpenSpaceSettings && <Button key={group.key} size="icon-sm" variant="ghost"
              aria-label={t`Actions for ${group.spaceName}`} onClick={event => {
                spaceMenuAnchor.current = event.currentTarget;
                const rect = event.currentTarget.getBoundingClientRect();
                setSpaceMenu({ id: group.spaceId, position: { x: rect.left, y: rect.bottom } });
              }}><MoreHorizontal size={14} /></Button>)}
          </div>
          {chats.map(renderGroup)}
          {chatsOpen && directChats}
        </section>
      )}
    </>
  );
}

/** A space section header's name as one phrase, for accessible labels. */
function headerName(group: { title?: string | null; subtitle?: string }): string {
  return group.subtitle ? `${group.title}, ${group.subtitle}` : (group.title ?? "");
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

/** The list under an expanded Mico row, read again whenever the roster says its conversations moved. */
function ExpandedMicoConversations({ openSpaceChat, spaceId, botId, userId, revision, activeThreadId, onOpen, clientFor }: {
  openSpaceChat: (spaceId: string, path: string) => void;
  clientFor: (spaceId: string) => Pick<RpcClient, "development">;
  spaceId: string;
  botId: string;
  userId?: string;
  revision?: string;
  activeThreadId?: string;
  onOpen: (threadId: string) => void;
}) {
  const [all, setAll] = useState(false);
  const scope = micoConversationScope(userId, spaceId, botId);
  const client = useMemo(() => clientFor(spaceId), [clientFor, spaceId]);
  const { rows, loaded } = useSidebarConversationRows({ enabled: true, rpc: client, scope, botId, revision });
  return <SidebarMicoConversations rows={rows} all={all} onToggleAll={() => setAll(value => !value)}
    onMain={() => openSpaceChat(spaceId, `/app/${encodeURIComponent(botId)}`)}
    onNew={() => openSpaceChat(spaceId, `/app/${encodeURIComponent(botId)}?draft=1`)}
    activeThreadId={activeThreadId} onOpen={onOpen} loading={!loaded} />;
}
