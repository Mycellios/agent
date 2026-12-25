import { accountNotificationAllowed, accountNotificationSettings } from "../lib/account-notifications";
import { useGuestMode } from "../lib/guest-mode";
import { GuestAnswerFooter, GuestSidebarCard, GuestStarters, GuestTranscriptNotice } from "./guest/GuestNotice";
import { prioritizeChatHistory } from "../lib/chat-read-priority";
import { WorkAreaHeader } from "../components/WorkAreaHeader";
import { createFramePublisher } from "../lib/frame-publisher";
import { deferThreadProgressPresentation } from "../lib/thread-events";
import { usePendingThreadSends } from "./shell/use-pending-thread-sends";
import { useConversationMotion } from "./shell/use-conversation-motion";
import { nextPromptRequest } from "./shell/next-chat-prompt";
import { activityIntent, activityTarget, focusAnswerWhenReady } from "./shell/activity-deep-link";
import { useNextPromptPreference } from "../lib/next-prompt-preference";
import { clearLocalConversationText, LocalConversationText, recentConversationText, showLocalConversationText,
  useLocalConversationText } from "./shell/local-conversation-text";
import { DesktopCompanions } from "../components/DesktopCompanions";
import { FloatingChatButton } from "../components/FloatingChatButton";
import { Dive } from "../components/Dive";
import { MicoEdgeDock } from "../components/MicoEdgeDock";
import { FreeSetupNotice, defaultTeamLead, failedFreeModel, useDeviceSetup, usesMainModel, useChatWelcome, useFreeSetup } from "./shell/free-setup";
import { getGeneralPreferences, setGeneralPreferences } from "../lib/general-preferences";
import { Meeting } from "./shell/meeting";
import { SideQuestion, type SideQuestionTarget } from "./shell/side-question";
import { isInstalledWebApp, pushSupported, useWebPushPresence, usesServerPush } from "../lib/web-push";
import { PcAwayNotice } from "../components/PcAwayNotice";
import { PushPermissionPrompt } from "../components/PushPermissionPrompt";
import { GitHubStarPrompt } from "../components/GitHubStarPrompt";
import { ConversationContextMeter } from "../components/ConversationContextMeter";
import { contextRefreshKey } from "../lib/conversation-context";
import { useAndroidShortcut } from "./shell/use-android-shortcut";
import { ShareToMicoDialog } from "./shell/share-to-mico";
import { useSharedContent } from "./shell/use-shared-content";
import { sharedDraftText } from "../lib/shared-content";
import { Trans, useLingui } from "@lingui/react/macro";
import { ParallelChats, SplitButton } from "./shell/parallel-chats";
import { Archive, CalendarClock, LayoutGrid, Pin, MessageSquare, Minimize2, RotateCcw, Store, Users } from "lucide-react";
import { ArtifactsPage } from "./Artifacts";
import { MemoryWorkspace } from "./MemoryWorkspace";
import { MemoryRecallGate } from "../components/memory/MemoryRecall";
import type {
  AgentSkillCatalogEntry,
  AppBootstrap,
  Bot,
  BotSection,
  ComputerReleaseReason,
  ComputerStatus,
  Connection,
  ConnectionCatalogItem,
  Group,
  Me,
  MessageReaction,
  ProductEvent,
  MicoMessagePin,
  Routine,
  SearchFilter,
  SearchHit,
  SharedSpace,
  Space,
  SpaceMemoryConfig,
  TaughtSkill,
  ThreadMessage,
  ThreadSnapshot,
  VoiceStatus,
} from "@mycellios/contracts";
import { ATTACHMENT_MAX_COUNT, attachmentMaxBytes, attachmentSizeLabel, FIRST_MICO_SPAWN_KEY, MICO_PRIMARY_AVATAR, NativeBotEngineSchema, videoStudioEnabled } from "@mycellios/contracts";
import type { AgentImportReader, ComposerMention, ReadBoundary } from "@mycellios/core";
import {
  accountDisplay,
  answerableAskMessageIds,
  anySignal,
  attachmentsForThread,
  buildComposerMentionOptions,
  chatUserBubbleColors,
  createChatQueues,
  createRefreshCoalescer,
  createScreenReconnects,
  dismissableAskMessageIds,
  foldPeerReplies,
  inferAttachmentMimeType,
  isActive,
  errorStatus,
  isRetryableError,
  isRunTerminalEvent,
  isRunWorking,
  jumpTargetId,
  normalizeRunError,
  reorderBotTo,
  resolveComposerSendPlan,
  runThreadSubscription,
  searchHitThreadTarget,
  settleReadBoundary,
  sidebarFolderTree,
  speechFromBlocks,
  withLiveStreamingProgress,
} from "@mycellios/core";
import type { GroupAvatarMember } from "@mycellios/ui-web";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  BotAvatar,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  GroupAvatar,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  Sidebar,
  Sheet,
  SheetContent,
  SheetTitle,
  Spinner,
  createSheetHandle,
  toast,
} from "@mycellios/ui-web";
import { useIsMobile } from "@mycellios/ui-web/hooks/use-mobile";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bell,
  Code2,
  FolderPlus,
  UserRound,
  MessageSquarePlus,
  Globe,
  Menu,
  Monitor,
  Phone,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { MutableRefObject } from "react";
import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ComputerMaintenanceActions } from "../components/ComputerMaintenanceActions";
import { computersAreUnavailable } from "../components/ComputersUnavailableHint";
import { ComputerUpdateProgress } from "../components/ComputerUpdateProgress";
import { CallCard, CallReturnBar } from "../components/call/CallCard";
import { IncomingCall } from "../components/call/IncomingCall";
import { lazyOverlay } from "../components/ErrorBoundary";
import { IconTooltip } from "../components/IconTooltip";
import { SidebarCredits } from "../components/SidebarCredits";
import { SidebarContribution } from "../components/SidebarContribution";
import { ChromeExtensionCard } from "../components/ChromeExtensionCard";
import { ShellLoading, TranscriptLoading } from "../components/ShellLoading";
import { DialogLoading, SettingsLoading } from "../components/LoadingSkeleton";
import { PasskeyOffer } from "../components/PasskeyOffer";
import { setLiveThreadConnection } from "../lib/live-thread-connection";
import { notificationPreferences } from "../lib/notification-preferences";
import { createReplySoundGate, createRunCueGate, playActionSound, playReplySound, unlockReplySound } from "../lib/reply-sound";
import { createGroupNoticeGate, createTeammateRunTracker, groupWorkStillRunning } from "../lib/notification-gates";
import { ReleaseNotes } from "../components/ReleaseNotes";
import { SidebarFooter } from "../components/SidebarFooter";
import { ServerConnectionDialogs } from "../components/ServerConnectionDialogs";
import { DesktopSidebarUpdate } from "../components/DesktopUpdates";
import { WebUpdateSlot } from "../components/web-update-slot";
import type { ActivityListFilters } from "../lib/activity-list-filters";
import { emptyActivityFilters } from "../lib/activity-list-filters";
import { readActivityMode, writeActivityMode } from "../lib/activity-mode";
import { appPath } from "../lib/app-path";
import type { ArtifactTarget } from "../lib/artifact-open";
import { localProjectLink, ReviewWorkspaceProvider, useReviewWorkspace } from "../lib/review-workspace";
import { connectThisComputer, defaultComputerMode, desktopBridge, desktopDragClass, desktopHidesTitleBar, whatsappBridge } from "../lib/desktop";
import { privateMicosBridge } from "../lib/private-micos";
import { notificationTarget } from "../pwa/notification-target";
import { ReviewWorkspacePanel } from "../components/ReviewWorkspacePanel";
import { AccountProjects } from "./shell/AccountProjects";
import { canUseDirectChat, DirectChat, directListKey } from "./shell/direct-chat";
import { AdeSearch, AdeViewProvider } from "./shell/ade-sidebar";
import { ParallelRow } from "../components/ParallelRow";
import { SidebarProjects } from "../components/SidebarProjects";
import { PrivateMicosRoster } from "../components/PrivateMicosRoster";
import { useProjects } from "../lib/use-projects";
import { projectHistoryPreferenceKey } from "../lib/project-history-preload";
import { authClient } from "../lib/auth";
import { autoReadStillWanted } from "../lib/auto-read";
import {
  discardPrimedBootstrap,
  peekBootstrapSeed,
  primeSpaceBootstrap,
  takeInitialBootstrap,
} from "../lib/bootstrap";
import { initialBootstrapTarget } from "../lib/bootstrap-target";
import type { BotsSidebarDensity } from "../lib/bots-sidebar-density-pref";
import {
  getBotsSidebarDensity,
  subscribeBotsSidebarDensity,
} from "../lib/bots-sidebar-density-pref";
import { readBotsSidebarCollapsed, writeBotsSidebarCollapsed } from "../lib/bots-sidebar-pref";
import {
  closeRequestNotification,
  deliverBrowserNotification as deliverNativeBrowserNotification,
  isRunResumeOrEnd,
  hasFocusedNotificationTab,
  requestBrowserNotificationPermission,
  requiresNotificationAttention,
  shouldNotifyBrowser,
  showSystemNotification,
  watchNotificationFocus,
} from "../lib/browser-notifications";
import {
  getSnapshot as getCallSnapshot,
  setCallMinimized,
  startCall,
  useCallSession,
} from "../lib/call-session";
import { newClientId } from "../lib/client-id";
import { appendComposerDraft, setComposerUnsavedWork, writeComposerDraft } from "../lib/composer-draft";
import {
  getComposerEnterToSend,
  subscribeComposerEnterToSend,
} from "../lib/composer-enter-to-send-pref";
import {
  bootComputerOnce,
  createScreenRefocus,
  embeddableScreenUrl,
  loadComputerScreen,
  reducedVncScreenUrl,
  watchScreenFrame,
} from "../lib/computer-screen";
import { connectedAppMarks } from "../lib/connected-apps";
import { InviteFriends } from "../components/InviteFriends";
import { NewChatControl } from "../components/composer/NewChatControl";
import { scheduleFocusPrompt } from "../lib/focus-prompt";
import { localTimezone } from "../lib/local-timezone";
import {
  readFileAsBase64,
  revokePendingAttachmentPreviews,
  usePendingAttachmentPreviewCleanup,
} from "../lib/pending-attachments";
import { markAfterPaint, markOnce } from "../lib/performance";
import { usePreloadRecoveryState } from "../lib/preload-recovery";
import { canPrepareImage, prepareImage } from "../lib/prepare-image";
import type { ChatTarget } from "../lib/query";
import {
  fetchFresh,
  lastChatKey,
  lastChatOf,
  primeConversationSeed,
  queryClient,
  readConversationHistory,
  routineMentionOptions,
  seedOnLeave,
  spaceQueries,
  spaceSeedKey,
  writeSaved,
} from "../lib/query";
import { getResponseStreamingEnabled, subscribeResponseStreaming } from "../lib/response-streaming";
import { rosterPollInterval } from "../lib/roster-poll";
import type { Panel, RightPanelState } from "../lib/right-panel-state";
import {
  readRightPanelState,
  rightPanelStorageKey,
  writeRightPanelState,
} from "../lib/right-panel-state";
import { clearSpaceSelection, createSpaceRpc, type RpcClient, rpcForSpace, selectedSpaceId, selectSpace } from "../lib/rpc";
import { SpaceRpcProvider, useSpaceRpc } from "../lib/space-rpc";
import { ResponseStyleContext, useSavedResponseStyle } from "../lib/response-style";
import { ConversationOpenerContext } from "../lib/conversation-opener";
import type { TaskThreadScope } from "../lib/task-thread-scope";
import { MicoTaskTabs } from "../components/MicoTaskTabs";
import { warmRememberedConversation } from "../lib/conversation-preload";
import { ConversationFailureCard, MicoStartedBanner, NewConversationIntro } from "../components/NewConversationIntro";
import { BranchOriginDivider } from "../components/BranchOriginDivider";
import { type BranchOriginBlock, branchConversation, branchSource } from "../lib/conversation-branch";
import {
  adoptNewConversation, forgetNewConversationRequest, isClosedConversation, NEW_CONVERSATION_TAB,
  newConversationRequest, openTab, updateConversationTabs, useConversationRows, useConversationTabs, writeConversationRows,
} from "../lib/thread-tabs";
import { openMovedConversation } from "../lib/moved-conversation";
import { ConversationsPane, waitingConversations } from "../components/ConversationsPane";
import { SideConversationView } from "../components/SideConversationView";
import { OpenWaits } from "../components/OpenWaits";
import { AwaitingReplies, type RenderAwaitingReplies } from "../components/AwaitingReplies";
import { SendToGroupContext } from "../components/SendToGroup";
import { closeBeside, openBeside, pruneBeside, showBeside, updateBeside, useBeside } from "../lib/conversation-pane";
import { micoConversationScope } from "../lib/sidebar-conversations";
import { SidebarViewMenu } from "./shell/sidebar-view-menu";
import { DecisionList, DecisionPanel, pendingCount, SidebarDecisions, needsYouUnavailable, useActivityFeed } from "../components/NeedsYouOverview";
import { sendFirstMessage } from "../lib/new-conversation";
import { MessagePinsContext, PinnedMessagesButton, useMessagePins } from "../components/PinnedMessages";
import { ChatSearchButton } from "../components/ChatSearch";
import { LocalProject } from "../components/LocalProject";
import { WorkflowWorkspace } from "./workflows/WorkflowWorkspace";
import { WorkflowsAvailability } from "./workflows/WorkflowsAvailability";
import { RoutineWorkspace } from "./routines/RoutineWorkspace";
import { RoutinesAvailability } from "./routines/RoutinesAvailability";
import { routinesAvailable } from "../lib/routines-availability";
import { NEW_ROUTINE_LINK, routineLinkTarget } from "../lib/routine-link";
import { TasksWorkspace } from "./tasks/TasksWorkspace";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { UsageWorkspace } from "./usage/UsageWorkspace";
import { MarketplaceWorkspace } from "./marketplace/MarketplaceWorkspace";
import { hifaStoreEnabled } from "../lib/hifa-store";
import { marketplaceTab, type MarketplaceTab } from "./marketplace/catalog";
import { NetworkStatsPage } from "./NetworkStatsPage";
import { WorkspaceRail } from "./shell/workspace-rail";
import { FrozenWhileCovered } from "./shell/frozen-while-covered";
import { useChatHistory } from "./shell/use-chat-history";
import { ChatHeaderModel, type ChatModelPatch } from "./shell/chat-header-model";
import { SuggestionToasts } from "./shell/suggestion-toasts";
import { EngineUpdateToasts } from "./shell/engine-update-toasts";
import { ChatHeaderTools, ChatToolsPanel, MobileChatActions } from "./shell/chat-tools-panel";
import {OpenMycelliosDev} from "../components/OpenMycelliosDev";
import { DeveloperContextLink } from "../components/DeveloperContextLink";
import {DevelopmentIdentity} from "../components/DevelopmentIdentity";
import { VoiceConversation } from "../components/call/VoiceConversation";
import type { VoiceGroup } from "../components/call/VoiceConversation";
import { groupReplyToRead, groupVoiceMember } from "../lib/group-voice";
import { ProviderQuota } from "../components/ProviderQuota";
import { HelpMenu } from "../components/HelpMenu";
import { unsafeRunRetryText } from "../lib/retry-error";
import { canRetryThreadRun, retryOriginalThreadRun } from "../lib/retry-thread-run";
import { readSeenRunErrorIds, rememberSeenRunErrorId } from "../lib/run-error-storage";
import { useSignOut } from "../lib/sign-out";
import {
  guardShellNavigate,
  markShellReady,
  remountShellForSpace,
  spaceSwitchDecision,
  useSpaceEpoch,
} from "../lib/space-switch";
import {
  activeThreadRuns,
  applyThreadSendReceipt,
  clearActiveThreadRuns,
  computerPanelNeedsMaintenance,
  computerPanelNeedsScreen,
  computerTakeoverBlocked,
  isComputerStatusEvent,
  isThreadSnapshotEvent,
  prependThreadMessagePage,
  reconcileRefreshedThread,
  reduceComputerStatus,
  reduceThreadSnapshot,
  screenMissing,
  screenReadLoaded,
  threadRunError,
  userHoldsComputerControl,
} from "../lib/thread-events";
import { getToolActivityEnabled, subscribeToolActivity } from "../lib/tool-activity-preference";
import { speaker } from "../lib/tts";
import { useDesktopBadge } from "../lib/use-desktop-badge";
import { errorText } from "../lib/user-error";
import { ActivityList } from "./ActivityList";
import { CreateGroupForm, GroupSettings, memberName } from "./GroupPanel";
import { HostComputerPrompt } from "./HostComputerPrompt";
import { ResizableSidePanel } from "./ResizableSidePanel";
import { RoutineEditor } from "./RoutineEditor";
import { SpaceSearchResults } from "./SpaceSearch";
import { settingsKeywords } from "./settings/navigation";
import { ChatPreferences } from "./onboarding/FirstRunPreferences";
import { AgentImportForm } from "./shell/agent-import";
import { ArchivedChats } from "./shell/archived-chats";
import { BotSettings } from "./shell/bot-panel";
import type { PendingAttachment } from "./shell/chat-shared";
import { FALLBACK_BOT_COLOR } from "./shell/chat-shared";
import { type CommandPaletteHandle, CommandPaletteHost, isCommandPaletteHotkey } from "./shell/command-palette";
import { Composer } from "./shell/composer";
import { ComputerOverlay } from "./shell/computer-overlay";
import { ComputerPanel } from "./shell/computer-panel";
import type { CreateBotDialogInput } from "./shell/create-bot-dialog";
import { CreateBotDialog } from "./shell/create-bot-dialog";
import {
  ClearConversationDialog,
  DeleteBotDialog,
  DeleteItemDialog,
  DeleteSpaceDialog,
  NewBotSectionDialog,
  NewSpaceDialog,
  RenameBotSectionDialog,
} from "./shell/dialogs";
import type { RosterDropTarget } from "./shell/roster-drop";
import { resolveRosterDrop } from "./shell/roster-drop";
import { SidebarHeader, useNewChatHotkey } from "./shell/sidebar-header";
import { BotsSidebarLayout } from "./shell/sidebar-layout";
import { SidebarRoster } from "./shell/sidebar-roster";
import { commitSpaceRename, countUnreadChats, sidebarGroupsForSpaces } from "./shell/space-sidebar";
import { PendingConversation, Transcript } from "./shell/transcript";
import { carryPendingSend, type SendOrigin } from "../lib/pending-thread-sends";
import { ComposerQuestionContext } from "../components/QuestionnaireCard";
import { useRoutineEditor } from "./shell/use-routine-editor";
import { useSidebarExpansion } from "./shell/use-sidebar-expansion";
import type { SettingsSection, ShellOverlay } from "./shell-overlay";
import {
  readShellOverlay,
  searchString,
  shellOverlaySearch,
  withShellOverlay,
} from "./shell-overlay";

const READ_ALOUD_TOAST = "read-aloud-error";

/** Chat read-aloud has no caption to carry a failure, so it surfaces as a toast. */
function readAloud(text: string, opts: { botId: string; messageId: string; browser?: boolean }) {
  void speaker.speak(text, opts).then((error) => {
    if (error) toast.error(error, { id: READ_ALOUD_TOAST });
  });
}

const AdeTools = lazyOverlay(() => import("./shell/ade-tools").then(module => module.AdeTools));
const BotContextMenu = lazyOverlay(() =>
  import("./BotContextMenu").then((module) => module.BotContextMenu),
);
const MessagingSettingsOverlay = lazyOverlay(() =>
  import("./MessagingSettingsOverlay").then((module) => module.MessagingSettingsOverlay),
);
const SettingsOverlay = lazyOverlay(() =>
  import("./SettingsOverlay").then((module) => module.SettingsOverlay),
);
const PeerMessagesOverlay = lazyOverlay(() =>
  import("./PeerMessagesOverlay").then((module) => module.PeerMessagesOverlay),
);

const AppsOverlay = lazyOverlay(() => import("./AppsOverlay").then(module => module.AppsOverlay));
const PrivateMicosOverlay = lazyOverlay(() => import("./PrivateMicosOverlay").then(module => module.PrivateMicosOverlay));
const McpServersOverlay = lazyOverlay(() =>
  import("./McpServersOverlay").then((module) => module.McpServersOverlay),
);

type PendingBrowserNotification = {
  event: Pick<ProductEvent, "id" | "type" | "threadId" | "botId" | "payload" | "runId">;
  botId: string | null;
  botName: string;
  groupId?: string;
  taskId?: string;
  /** From a Mico's own task conversation that is not a routine's (the task-replies switch). */
  taskConversation?: boolean;
};

/** How a live event may alert: quiet keeps the reply-sound bookkeeping but never alerts. */
type BrowserNoticeOptions = { quiet?: boolean; taskConversation?: boolean };

const THREAD_SNAPSHOT_TIMEOUT_MS = 2_000;
const CONVERSATION_HISTORY_TIMEOUT_MS = 15_000;
const FIRST_HISTORY_REUSE_MS = 1_500;
const NO_AGENT_SKILLS: AgentSkillCatalogEntry[] = [];
// Space settings the shell reads on every mount. Their editors write the saved value
// back into the cache, so a chat switch or scoped remount can reuse them for a while
// instead of reading each one from the API again. The client default refetches on every
// mount, which would ignore that freshness window.
const SHELL_METADATA_FRESHNESS = { staleTime: 5 * 60_000, refetchOnMount: true } as const;
const NO_PROVIDERS: string[] = [];
const MOBILE_SIDEBAR_SWIPE_EDGE_PX = 32;
const MOBILE_SIDEBAR_SWIPE_DISTANCE_PX = 56;
function threadSnapshotSignal(parent: AbortSignal, timeout = THREAD_SNAPSHOT_TIMEOUT_MS): AbortSignal {
  return anySignal([parent, AbortSignal.timeout(timeout)]);
}

// A successful folder edit should reveal its destination in the roster.
function revealFolderOrder() {
  if (getGeneralPreferences().sidebarChatOrder !== "inbox") return;
  try { setGeneralPreferences({ sidebarChatOrder: "manual" }); } catch { /* Storage may be unavailable. */ }
}

export function ShellPage() {
  // A new key per space switch, so nothing from the previous space survives it.
  const spaceEpoch = useSpaceEpoch();
  const reviewTarget = useParams();
  const [taskSearch] = useSearchParams();
  const taskThreadId = reviewTarget.botId && !taskSearch.has("view") ? taskSearch.get("task") || undefined : undefined;
  // A draft tab has no thread yet: the shell shows the Mico without its main chat.
  const newConversation = Boolean(reviewTarget.botId) && !taskThreadId && !taskSearch.has("view") && taskSearch.get("draft") === "1";
  const notificationSpace = taskSearch.get("noticeSpace");
  const taskSpaceId = (notificationSpace && /^[a-zA-Z0-9_-]{1,160}$/.test(notificationSpace)
    ? notificationSpace
    : taskThreadId ? taskSearch.get("taskSpace") : null) || selectedSpaceId();
  const taskScope = useMemo(() => taskThreadId && reviewTarget.botId
    ? { botId: reviewTarget.botId, taskThreadId } : undefined, [reviewTarget.botId, taskThreadId]);
  const scopedRpc = useMemo(() => createSpaceRpc(taskSpaceId, taskScope), [spaceEpoch, taskScope, taskSpaceId]);
  const owner = authClient.useSession().data?.user.id ?? "";
  useEffect(() => {
    document.documentElement.setAttribute("data-preview-owner", owner);
    return () => document.documentElement.removeAttribute("data-preview-owner");
  }, [owner]);
  return <SpaceRpcProvider spaceId={taskSpaceId} client={scopedRpc} taskScope={taskScope}>
    <AdeViewProvider key={JSON.stringify([owner, spaceEpoch])}>
      <ReviewWorkspaceProvider key={JSON.stringify([owner, spaceEpoch, taskSpaceId, taskScope, ...(newConversation ? [NEW_CONVERSATION_TAB] : [])])} scope={JSON.stringify(taskThreadId ? [owner, taskSpaceId, reviewTarget.botId, taskThreadId] : [owner, reviewTarget.botId ?? reviewTarget.groupId])}>
        <SpaceShell taskScope={taskScope} newConversation={newConversation} spaceId={taskSpaceId} />
      </ReviewWorkspaceProvider>
    </AdeViewProvider>
  </SpaceRpcProvider>;
}

function SpaceShell({ taskScope, newConversation = false, spaceId: initialSpaceId }: { taskScope?: TaskThreadScope; newConversation?: boolean; spaceId?: string | null }) {
  const { t, i18n } = useLingui();
  const reviewWorkspace = useReviewWorkspace();
  const { botId, groupId } = useParams();
  const locationState = useLocation().state;
  const firstMicoEngine = NativeBotEngineSchema.safeParse(locationState?.firstMicoEngine).data;
  const manualMicoSetup = locationState?.manualMicoSetup === true;
  const [shellSpaceId] = useState(() => initialSpaceId ?? selectedSpaceId());
  const rpc = useSpaceRpc();
  const responseStyle = useSavedResponseStyle(rpc);
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const guestMode = useGuestMode();
  const floatingChat = desktopBridge()?.chatWindow?.kind === "floating";
  const pushPublicKey = useWebPushPresence(userId);
  const chatHistory = useChatHistory();
  const [taskAgentsOpen, setTaskAgentsOpen] = useState(false);
  // A voice conversation keeps the chat it started in (client, Space and side thread), so it
  // goes on in the background while the person moves around the app.
  const [voiceConversation, setVoiceConversation] = useState<{ id: string; name: string; color: string; busyMessageMode?: "queue" | "steer" | null; group?: VoiceGroup; rpc: RpcClient; spaceId: string | null | undefined; taskThreadId?: string } | null>(null);
  // Closing from the composer lets the voice pill drip back into the header before it unmounts;
  // opening it again (a new conversation object) cancels that.
  const [voiceClosing, setVoiceClosing] = useState(false);
  const [voiceEpoch, setVoiceEpoch] = useState(0);
  const voiceClosingRef = useRef(false);
  voiceClosingRef.current = voiceClosing;
  useEffect(() => {
    // A pill already released its microphone and speaker while closing: start a fresh one.
    if (voiceClosingRef.current) setVoiceEpoch(epoch => epoch + 1);
    setVoiceClosing(false);
  }, [voiceConversation]);
  const [meetingKey, setMeetingKey] = useState<string | null>(null);
  const [sideQuestionTargets, setSideQuestionTargets] = useState<Record<string, SideQuestionTarget>>({});
  useEffect(() => setSideQuestionTargets({}), [userId]);
  const [folderCreationSpace, setFolderCreationSpace] = useState<string | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  // A revisited space, or the shell reopened from another page, starts from what it showed
  // last time while its fresh bootstrap loads.
  const [{ seed, startChat }] = useState(() => {
    if (taskScope) return {
      seed: queryClient.getQueryData(spaceSeedKey(userId ?? null, shellSpaceId, taskScope)),
      startChat: undefined,
    };
    const primed = peekBootstrapSeed(botId);
    if (primed) return { seed: primed, startChat: undefined };
    const cached = queryClient.getQueryData(spaceSeedKey(userId ?? null, shellSpaceId));
    const lastChat = queryClient.getQueryData(lastChatKey(userId ?? null, shellSpaceId));
    return { seed: cached, startChat: botId || groupId || !getGeneralPreferences().restoreLastWorkspace ? undefined : lastChatOf(cached, lastChat) };
  });
  // Tab switches already have the sidebar and account metadata. Only the destination
  // transcript needs an initial read; bootstrap would fetch it a second time.
  const [conversationSwitch] = useState(() => locationState?.conversationSwitch === true);
  const conversationElement = useConversationMotion(JSON.stringify([botId, groupId, taskScope?.taskThreadId]), conversationSwitch);
  const [failedThreadBotId, setFailedThreadBotId] = useState<string | null>(null);
  const [threadLoadAttempt, setThreadLoadAttempt] = useState(0);
  const routerNavigate = useNavigate();
  const navigateRef = useRef(routerNavigate);
  navigateRef.current = routerNavigate;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const navigate = useMemo(
    () =>
      guardShellNavigate(
        () => navigateRef.current,
        () => alive.current,
      ),
    [],
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const activityView = !guestMode && !floatingChat && searchParams.get("view") === "activity";
  useAndroidShortcut(setSearchParams);
  // Mirrors searchParams for effects that only need to read it once on run,
  // not re-run on every unrelated query-param change (e.g. the SSE subscribe
  // effect below, which should only restart when the active bot changes).
  const directAllowed = canUseDirectChat(userId, guestMode);
  const directView = directAllowed && searchParams.get("view") === "direct";
  const directId = directView ? searchParams.get("chat") : null;
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  /** Picking the thread for a bare or stale route keeps an overlay the URL asked for. */
  const redirectKeepingOverlay = useCallback(
    (pathname: string) => {
      if (searchParamsRef.current.get("view") === "direct" && directAllowed) return;
      const search = new URLSearchParams(shellOverlaySearch(searchParamsRef.current));
      if (searchParamsRef.current.get("view") === "activity" || searchParamsRef.current.get("view") === "library" || searchParamsRef.current.get("view") === "memory") {
        for (const key of ["view", "file", "libraryBot", "note", "memory"]) {
          const value = searchParamsRef.current.get(key);
          if (value) search.set(key, value);
        }
      }
      if (searchParamsRef.current.get("dictate") === "1") search.set("dictate", "1");
      const share = searchParamsRef.current.get("share");
      if (share) search.set("share", share);
      return navigate(
        { pathname, search: search.toString() },
        { replace: true },
      );
    },
    [navigate, directAllowed],
  );
  const queries = spaceQueries(userId ?? null, shellSpaceId, taskScope);
  // Space settings are shared by the main chat and every task chat of the Space, so they use
  // the Space-level keys: a project chat's scoped remount then reuses them instead of reading.
  const spaceLevelQueries = spaceQueries(userId ?? null, shellSpaceId);
  const [groups, setGroups] = useState<Group[]>(seed?.groups ?? []);
  const [bots, setBots] = useState<Bot[]>(seed?.bots ?? []);
  const botsRef = useRef(bots);
  botsRef.current = bots;
  const botOrderEpochRef = useRef(0);
  const pendingBotOrderRef = useRef<string[] | null>(null);
  const savingBotOrderRef = useRef(false);
  const [botSections, setBotSections] = useState<BotSection[]>(seed?.botSections ?? []);
  const [spaces, setSpaces] = useState<Space[]>(seed?.spaces ?? []);
  const [sharedSpaces, setSharedSpaces] = useState<SharedSpace[]>(seed?.sharedSpaces ?? []);
  const [archivedBots, setArchivedBots] = useState<Bot[]>(seed?.archivedBots ?? []);
  const [archivedGroups, setArchivedGroups] = useState<Group[]>(seed?.archivedGroups ?? []);
  useEffect(() => {
    setBotsSidebarCollapsed(readBotsSidebarCollapsed(userId));
  }, [userId]);
  const [query, setQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchFilter, setSearchFilter] = useState<SearchFilter>("all");
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(() => {
    const thread = seed?.thread;
    if (!thread || (taskScope && thread.threadId !== taskScope.taskThreadId)) return null;
    return groupId ? thread.groupId === groupId ? thread : null
      : !thread.groupId && thread.botId === (botId ?? startChat?.botId) ? thread : null;
  });
  const snapshotRef = useRef<ThreadSnapshot | null>(snapshot);
  const streamResponses = useSyncExternalStore(
    subscribeResponseStreaming,
    getResponseStreamingEnabled,
    () => true,
  );
  const streamResponsesRef = useRef(streamResponses);
  streamResponsesRef.current = streamResponses;
  const [snapshotPublisher] = useState(() => createFramePublisher<ThreadSnapshot | null>(
    next => setSnapshot(withLiveStreamingProgress(next, streamResponsesRef.current)),
  ));
  useEffect(() => () => snapshotPublisher.cancel(), [snapshotPublisher]);
  const showToolActivity = useSyncExternalStore(
    subscribeToolActivity,
    getToolActivityEnabled,
    () => true,
  );
  const botsSidebarDensity = useSyncExternalStore<BotsSidebarDensity>(
    subscribeBotsSidebarDensity,
    getBotsSidebarDensity,
    () => "comfortable",
  );
  const enterToSend = useSyncExternalStore(
    subscribeComposerEnterToSend,
    getComposerEnterToSend,
    () => false,
  );
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  usePendingAttachmentPreviewCleanup(pendingAttachments);
  const [replyTarget, setReplyTarget] = useState<ThreadMessage | null>(null);
  const [replyQuote, setReplyQuote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [retryingRunId, setRetryingRunId] = useState<string | null>(null);
  const retryInFlight = useRef<string | null>(null);
  const [unretryableRunIds, setUnretryableRunIds] = useState<Set<string>>(() => new Set());
  useEffect(() => () => { retryInFlight.current = null; }, []);
  useEffect(() => {
    setComposerUnsavedWork(sending || pendingAttachments.length > 0);
    return () => setComposerUnsavedWork(false);
  }, [sending, pendingAttachments.length]);
  const sendingRef = useRef(false);
  const composerQuestionAnswers = useRef(new Map<string, (text: string) => Promise<boolean>>());
  const registerComposerQuestion = useCallback((messageId: string, answer: (text: string) => Promise<boolean>) => {
    const handlers = composerQuestionAnswers.current;
    handlers.set(messageId, answer);
    return () => {
      if (handlers.get(messageId) === answer) handlers.delete(messageId);
    };
  }, []);
  // "Answer with the backup this time" for the Mico whose PC is away: this one message only
  // (specs/pc-away-work phase 5). Holds that Mico's id; the ref is what a send reads.
  const [pcAwayBackupBotId, setPcAwayBackupBotIdState] = useState<string | null>(null);
  const pcAwayBackupRef = useRef<string | null>(null);
  const setPcAwayBackupBotId = useCallback((botId: string | null) => {
    pcAwayBackupRef.current = botId;
    setPcAwayBackupBotIdState(botId);
  }, []);
  const [sendError, setSendError] = useState<string | null>(null);
  const [logOutError, setLogOutError] = useState<string | null>(null);
  const { signingOut, logOut } = useSignOut(() => {
    clearSpaceSelection();
    navigate("/");
  }, setLogOutError);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [modelFocusRequest, setModelFocusRequest] = useState(0);
  const [panel, setPanelState] = useState<Panel>(null);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  const [droppedAgent, setDroppedAgent] = useState<AgentImportReader | null>(null);
  // Back returns to the New bot dialog only when the import was opened from it.
  const [importFromDialog, setImportFromDialog] = useState(false);
  const [restoredPanelKey, setRestoredPanelKey] = useState<string | null>(null);
  const panelStorageKeyRef = useRef<string | null>(null);
  const observedPanelKey = useRef<string | null>(null);
  const explicitPanelTarget = useRef<string | null>(null);
  const pendingPanelRestore = useRef<RightPanelState | null>(null);
  const pendingExplicitPanel = useRef(false);
  const panelSearch = useRef({ searchParams, setSearchParams });
  panelSearch.current = { searchParams, setSearchParams };
  const setPanel = useCallback((next: Panel | ((current: Panel) => Panel)) => {
    if (next) reviewWorkspace?.hide();
    // A user navigation wins over a saved routine still waiting for its list.
    pendingPanelRestore.current = null;
    pendingExplicitPanel.current = panelStorageKeyRef.current === null;
    setRestoredPanelKey(panelStorageKeyRef.current);
    setModelFocusRequest(0);
    setPanelState(next);
    const currentSearch = panelSearch.current;
    if (currentSearch.searchParams.has("routine")) {
      const params = new URLSearchParams(currentSearch.searchParams);
      params.delete("routine");
      currentSearch.setSearchParams(params, { replace: true });
    }
  }, []);
  const [peerConversation, setPeerConversation] = usePreloadRecoveryState<{
    peerBotId: string;
    peerBotName: string;
  } | null>("peerConversation", null);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [routinesBotId, setRoutinesBotId] = useState<string | null>(null);
  const [taughtSkills, setTaughtSkills] = useState<TaughtSkill[]>([]);
  const [taughtSkillsBotId, setTaughtSkillsBotId] = useState<string | null>(null);
  const agentSkillsQuery = useQuery({ ...spaceLevelQueries.agentSkills.list.queryOptions(), ...SHELL_METADATA_FRESHNESS });
  // Micos whose work waits for their offline PC: "Needs you" lists that PC after a day
  // (specs/pc-away-work/spec.md). Nothing moves them by itself.
  const homeAlertsQuery = useQuery({
    ...spaceLevelQueries.computer.homeAlerts.queryOptions(),
    enabled: !guestMode && Boolean(userId),
    refetchInterval: 60_000,
    retry: false,
  });
  const [pcFocusRequest, setPcFocusRequest] = useState(0);
  const agentSkills = agentSkillsQuery.data ?? NO_AGENT_SKILLS;
  const setAgentSkills = useCallback(
    (skills: AgentSkillCatalogEntry[]) => {
      void writeSaved(queryClient, spaceLevelQueries.agentSkills.list.queryKey(), () => skills);
      if (queries !== spaceLevelQueries)
        void writeSaved(queryClient, queries.agentSkills.list.queryKey(), () => skills);
    },
    [queries, spaceLevelQueries],
  );
  const [teachBusy, setTeachBusy] = useState(false);
  const [computer, setComputer] = useState<ComputerStatus | null>(null);
  const computerRef = useRef<ComputerStatus | null>(null);
  const threadRefreshEpoch = useRef(0);
  const groupRefreshEpoch = useRef(0);
  const botsRefreshEpoch = useRef(0);
  const botsRefreshApplied = useRef(0);
  const archivedBotsRefreshEpoch = useRef(0);
  const botsRefreshInFlight = useRef(0);
  // A very fast run can finish over SSE while its threads.send response is still
  // returning. Do not let that late receipt resurrect terminal work as queued.
  const terminalRunReceipts = useRef(new Set<string>());
  // Last-known computer/screen per bot, so switching back to an already-seen
  // bot paints its computer pane instantly instead of blanking it while the
  // thread + screen RPCs round-trip again (see refreshThread / refreshComputerScreen).
  const computerCacheRef = useRef(
    new Map<string, { computer: ComputerStatus | null; screenUrl: string | null }>(),
  );
  // Caps computerCacheRef so a long session that opens many distinct bots
  // over time doesn't accumulate one entry per bot forever. Re-inserting on
  // every update keeps Map iteration order as least-recently-used first, so
  // eviction drops the bot that's been out of view longest.
  const COMPUTER_CACHE_LIMIT = 20;

  function cacheComputerFor(
    botId: string,
    patch: Partial<{ computer: ComputerStatus | null; screenUrl: string | null }>,
  ) {
    const cache = computerCacheRef.current;
    const prev = cache.get(botId) ?? { computer: null, screenUrl: null };
    cache.delete(botId);
    cache.set(botId, { ...prev, ...patch });
    if (cache.size > COMPUTER_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function commitSnapshot(next: ThreadSnapshot | null, deferred = false) {
    snapshotRef.current = next;
    snapshotPublisher.publish(next, deferred);
  }

  useEffect(() => {
    snapshotPublisher.publish(snapshotRef.current);
  }, [streamResponses]);

  function commitComputer(next: ComputerStatus | null) {
    if (next?.state !== "running") setScreenUrlLoadedBotId(null);
    computerRef.current = next;
    setComputer(next);
  }

  function updateSnapshot(update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) {
    commitSnapshot(update(snapshotRef.current));
  }

  /**
   * Each chat's last snapshot, so reopening it paints at once. The live load and
   * subscription still run and replace it, so it is only ever a first frame.
   */
  function cachedThreadKey(target: { botId: string } | { groupId: string }) {
    return queries.threads.get.queryKey({ input: target });
  }
  const overlay = readShellOverlay(searchParams);
  // Overlays replace the URL rather than adding history, so opening and closing never race a navigation.
  const setOverlay = useCallback((next: ShellOverlay) => {
    navigate({ search: searchString(withShellOverlay(searchParams, next)) }, { replace: true });
  }, [navigate, searchParams]);
  // The Private Mico to open first after a move; private ids stay out of the URL.
  const [privateMicoFocus, setPrivateMicoFocus] = useState<string>();
  const messagingStatus = useQuery({
    ...spaceLevelQueries.messaging.status.queryOptions(),
    ...SHELL_METADATA_FRESHNESS,
    enabled: Boolean(session.data?.user),
  }).data;
  // A WhatsApp linked device needs no server chat-app provider, only Desktop.
  const messagingSurfaceEnabled = (messagingStatus?.enabled ?? false) || whatsappBridge() !== undefined;
  const messagingProviders = messagingStatus?.providers ?? NO_PROVIDERS;
  const memoryConfigQuery = useQuery({ ...spaceLevelQueries.memory.providerConfig.queryOptions(), ...SHELL_METADATA_FRESHNESS });
  // Undefined while it first loads; null when the space has none or it could not be read.
  const memoryProviderConfig: SpaceMemoryConfig | null | undefined =
    memoryConfigQuery.data !== undefined
      ? memoryConfigQuery.data
      : memoryConfigQuery.isError
        ? null
        : undefined;
  const call = useCallSession();
  /** A phone without a connected voice can still use the chat’s device conversation. */
  const callBot = (bot: Bot) => {
    if (taskScope) return;
    if (!bootstrapMe?.phoneCallsEnabled) return;
    const preferences = getGeneralPreferences();
    if (!voiceStatus?.ready || preferences.speechEngine === "device" ||
        preferences.dictationEngine === "device" || preferences.networkSpeechAccount === userId ||
        preferences.networkTranscriptionAccount === userId) {
      if (active?.id === bot.id && !inGroup && !newConversation) chatTools.onVoice?.();
      else openSettings("voice");
      return;
    }
    startCall({
      botId: bot.id,
      botName: bot.name,
      botColor: bot.color,
      transcribe: voiceStatus ? Boolean(voiceStatus.transcribe) : undefined,
    });
  };
  // Voice readiness belongs to the Space, including when a task chat is open.
  const voiceStatus: VoiceStatus | null =
    useQuery({ ...spaceLevelQueries.voice.status.queryOptions(), ...SHELL_METADATA_FRESHNESS }).data ?? null;
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [dismissedRunErrorIds, setDismissedRunErrorIds] =
    useState<ReadonlySet<string>>(readSeenRunErrorIds);
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextRequest, setContextRequest] = useState<"reset" | "compact" | null>(null);
  const clearContextRequest = useCallback(() => setContextRequest(null), []);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileNavigation] = useState(() => createSheetHandle());
  const shellLayoutRef = useRef<HTMLDivElement>(null);
  const mobileSidebarSwipeRef = useRef<{ startX: number; startY: number } | null>(null);
  const [draggedBotId, setDraggedBotId] = useState<string | null>(null);
  const [rosterDropKey, setRosterDropKey] = useState<string | null>(null);
  const [botsSidebarCollapsed, setBotsSidebarCollapsed] = useState(false);
  const focusPromptAbortRef = useRef<AbortController | null>(null);
  const focusPromptBotIdRef = useRef<string | null>(null);
  const isMobileSidebar = useIsMobile();
  const mobileBrowserTrigger = useRef<HTMLButtonElement>(null);
  const [mobileMessageTool, setMobileMessageTool] = useState<"search" | "pins" | null>(null);
  const { collapsedSidebarSections, toggleSidebarSection } = useSidebarExpansion(userId, isMobileSidebar);
  const miniSidebar = botsSidebarCollapsed && !isMobileSidebar;
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [createBotOpen, setCreateBotOpen] = useState(false);
  const commandPalette = useRef<CommandPaletteHandle>(null);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    function closeMobileSidebar() {
      if (desktop.matches) {
        setMobileSidebarOpen(false);
        if (mobileNavigation.isOpen) mobileNavigation.close();
        shellLayoutRef.current?.removeAttribute("data-mobile-navigation-open");
      }
    }
    closeMobileSidebar();
    desktop.addEventListener("change", closeMobileSidebar);
    return () => desktop.removeEventListener("change", closeMobileSidebar);
  }, [mobileNavigation]);
  const [activityMode, setActivityMode] = useState(readActivityMode);
  const [toolsTarget, setToolsTarget] = useState<string | null>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const [adeWidth, reserveAde] = useState<number | null>(null);
  const adeRail = desktopHidesTitleBar() ? 72 : 52;
  const [activityFilters, setActivityFilters] = useState<ActivityListFilters>(emptyActivityFilters);
  const [activityFiltersExpanded, setActivityFiltersExpanded] = useState(false);
  const activityFiltersId = useId();
  const activityFilterCount =
    Number(activityFilters.status !== "all") +
    Number(Boolean(activityFilters.dateRange.from)) +
    Number(Boolean(activityFilters.dateRange.to));
  const toggleActivityMode = useCallback(() => {
    setQuery("");
    setActivityFilters(emptyActivityFilters());
    setActivityFiltersExpanded(false);
    setActivityMode((on) => {
      const next = !on;
      writeActivityMode(next);
      return next;
    });
  }, []);
  const [botMenu, setBotMenu] = useState<{ kind: "bot" | "group"; id: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Bot | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<Group | null>(null);
  const [deleteSpaceTarget, setDeleteSpaceTarget] = useState<Space | null>(null);
  const [spaceMenu, setSpaceMenu] = useState<{
    id: string;
    position: { x: number; y: number };
    /** Set by the Micos heading: offer a new folder there. */
    newFolder?: boolean;
    /** The heading does not host the Space actions. */
    folderOnly?: boolean;
  } | null>(null);
  const spaceMenuAnchor = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (spaceMenu || !spaceMenuAnchor.current) return;
    spaceMenuAnchor.current.focus();
    spaceMenuAnchor.current = null;
  }, [spaceMenu]);
  const closeSpaceMenu = useCallback(() => setSpaceMenu(null), []);
  const spaceMenuTarget = spaceMenu && !spaceMenu.folderOnly
    ? (spaces.find((space) => space.id === spaceMenu.id) ?? null)
    : null;
  const [clearTarget, setClearTarget] = useState<
    { kind: "bot"; chat: Bot } | { kind: "group"; chat: Group } | null
  >(null);
  const [newSectionTarget, setNewSectionTarget] = useState<
    { kind: "bot"; chat: Bot } | { kind: "group"; chat: Group } | { kind: "folder"; parentId: string | null; spaceId: string } | null
  >(null);
  const [renameSectionTarget, setRenameSectionTarget] = useState<{
    section: BotSection;
    spaceId: string;
  } | null>(null);
  const [deleteSectionTarget, setDeleteSectionTarget] = useState<{
    section: BotSection;
    spaceId: string;
  } | null>(null);
  // The bot whose boot shows progress, and every bot whose boot request is still out.
  const [bootingBotId, setBootingBotId] = useState<string | null>(null);
  const booting = bootingBotId !== null && bootingBotId === computer?.botId;
  const bootsInFlight = useRef(new Map<string, symbol>());
  const [loadingOlderThreadId, setLoadingOlderThreadId] = useState<string | null>(null);
  const olderRequest = useRef<{ epoch: number; threadId: string } | null>(null);
  const [initialBotsLoaded, setInitialBotsLoaded] = useState(Boolean(seed));
  // A failed first load falls back to the shell, whose polling and footer can still recover.
  const [initialLoadFailed, setInitialLoadFailed] = useState(false);
  const [bootstrapMe, setBootstrapMe] = useState<Me | null | undefined>(seed?.me);
  useEffect(() => {
    // A cross-Space task link selects its Space only after the server admits it.
    if (taskScope && shellSpaceId && bootstrapMe?.spaceId === shellSpaceId && selectedSpaceId() !== shellSpaceId)
      selectSpace(shellSpaceId);
  }, [taskScope, shellSpaceId, bootstrapMe?.spaceId]);
  const callsEnabledRef = useRef(false);
  useEffect(() => {
    callsEnabledRef.current = bootstrapMe?.phoneCallsEnabled === true;
  }, [bootstrapMe?.phoneCallsEnabled]);
  const currentSpaceId = shellSpaceId ?? bootstrapMe?.spaceId ?? null;
  const creatingFolder = !!currentSpaceId && currentSpaceId === folderCreationSpace;
  const projectCollection = useProjects(rpc, userId ?? null, currentSpaceId);
  const directList = useQuery({
    queryKey: directListKey(userId ?? "", currentSpaceId ?? ""),
    queryFn: ({ signal }) => rpc.development.directList({}, { signal }),
    enabled: directAllowed && !!currentSpaceId, retry: false,
  });
  const directRows = directAllowed ? directList.data ?? [] : [];
  const looseChats = directRows.filter(row => !row.projectId);
  const directProject = directId ? directRows.find(row => row.id === directId)?.projectId ?? searchParams.get("project") : null;
  function openDirect(id?: string, projectId?: string) {
    hideAside();
    reviewWorkspace?.hide();
    setComputerOpen(false);
    setPanel(null);
    setMobileSidebarOpen(false);
    const params = new URLSearchParams({ view: "direct", chat: id ?? crypto.randomUUID() });
    if (!id) params.set("new", "1");
    if (projectId) params.set("project", projectId);
    navigate({ pathname: "/app", search: params.toString() });
  }
  const activeProject = projectCollection.projects.find(project => project.conversations.some(chat => chat.threadId === taskScope?.taskThreadId));
  // null: settings follow the space the app is showing.
  const settingsSpaceId = overlay?.kind === "settings" ? overlay.spaceId : null;
  // A Space someone else owns opens its channels and members (specs/space-members).
  const sharedSettingsSpace = sharedSpaces.find((space) => space.id === settingsSpaceId);
  const settingsSpace =
    spaces.find((space) => space.id === (settingsSpaceId ?? currentSpaceId)) ??
    (sharedSettingsSpace
      ? { id: sharedSettingsSpace.id, name: sharedSettingsSpace.name, role: sharedSettingsSpace.role }
      : null);
  // Never fall back to another space's settings when the edited space goes away.
  const settingsSpaceGone = initialBotsLoaded && settingsSpaceId !== null && !settingsSpace;
  useEffect(() => {
    if (settingsSpaceGone) setOverlay(null);
  }, [settingsSpaceGone]);
  const [keepComputerRecovery, setKeepComputerRecovery] = useState(false);
  const recoveryHoldTimer = useRef<number | undefined>(undefined);
  const showComputerRecoveryHint =
    computersAreUnavailable(bootstrapMe?.sandboxProvider) || keepComputerRecovery;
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
    if (panel !== "computer") releaseComputerRecovery();
  }, [panel, releaseComputerRecovery]);
  useEffect(() => () => window.clearTimeout(recoveryHoldTimer.current), []);
  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [screenUrlLoadedBotId, setScreenUrlLoadedBotId] = useState<string | null>(null);
  const [computerOpen, setComputerOpen] = useState(false);
  const [computerBotId, setComputerBotId] = useState<string | undefined>();
  const computerOpenRef = useRef(false);
  const computerBotIdRef = useRef<string | undefined>(undefined);
  const computerBootEpoch = useRef(0);
  const openComputerRef = useRef<(botId?: string, takeControl?: boolean, handoffRunId?: string) => Promise<boolean>>(async () => false);
  const [computerViewport, setComputerViewport] = useState<{
    height: number;
    offsetTop: number;
  } | null>(null);
  const [computerError, setComputerError] = useState<string | null>(null);
  // Screen-load failures can sit beside a still-valid embed URL; boot and
  // takeover failures must stay visible even when a URL remains.
  const [computerErrorFromScreen, setComputerErrorFromScreen] = useState(false);
  const computerErrorFromScreenRef = useRef(false);
  computerErrorFromScreenRef.current = computerErrorFromScreen;
  const [screenFrame, setScreenFrame] = useState<HTMLIFrameElement | null>(null);
  const [screenLoadError, setScreenLoadError] = useState<string | null>(null);
  const [screenLowBandwidthBot, setScreenLowBandwidthBot] = useState<string>();
  const screenReconnects = useRef(createScreenReconnects({ retryStartup: true }));
  const [screenFrameKey, setScreenFrameKey] = useState(0);
  // Typing goes back into a reconnected screen that had the keyboard when it dropped.
  const screenRefocus = useRef(createScreenRefocus());
  useEffect(() => {
    screenRefocus.current.forget();
  }, [screenUrl, computerOpen]);
  useEffect(() => {
    if (!screenFrame) return;
    const botId = computerBotIdRef.current;
    setScreenLoadError(null);
    return watchScreenFrame({
      frame: screenFrame,
      url: embeddableScreenUrl(screenUrl),
      reconnect: screenReconnects.current.for(botId ?? ""),
      refocus: screenRefocus.current,
      fallback: t`Could not connect to the computer screen`,
      onError: setScreenLoadError,
      reload: (reduceQuality) => {
        if (reduceQuality) setScreenLowBandwidthBot(botId);
        setScreenFrameKey((key) => key + 1);
      },
      renew: (signal) => botId
        ? refreshComputerScreen(botId, { renewTab: true, signal })
        : Promise.resolve(null),
    });
  }, [screenFrame, screenUrl]);
  useEffect(() => {
    if (!computerOpen) {
      setComputerViewport(null);
      return;
    }
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = () => {
      setComputerViewport({ height: viewport.height, offsetTop: viewport.offsetTop });
    };
    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    return () => {
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
    };
  }, [computerOpen]);
  // Read when Usage opens; a reopened Usage shows the last summary while it refreshes.
  const usageQuery = useQuery({ ...queries.usage.summary.queryOptions(), enabled: false });
  const usage = usageQuery.data ?? null;
  const refetchUsage = usageQuery.refetch;
  const refreshUsage = useCallback(() => void refetchUsage(), [refetchUsage]);
  const autoBooted = useRef<string | null>(null);
  const bootstrappedThread = useRef<ThreadSnapshot | null>(null);
  const expandedHistoryThread = useRef<string | null>(null);
  const historyEpoch = useRef(0);
  const jumpGeneration = useRef(0);
  const [scrollRequest, setScrollRequest] = useState<{
    messageId: string;
    nonce: number;
  } | null>(null);
  const clearScrollRequest = useCallback(() => setScrollRequest(null), []);
  const initiallyScrolledThread = useRef<string | null>(null);
  const messageScroll = useRef<HTMLDivElement>(null);
  const pinnedAroundRef = useRef<{
    botId?: string;
    groupId?: string;
    messageId: string;
    threadId: string;
    messages: ThreadMessage[];
    olderCursor: number | null;
  } | null>(null);
  const manuallyUnread = useRef(new Set<string>());
  const [markedUnread, setMarkedUnread] = useState<{ visit: number; messageId: string } | null>(
    null,
  );
  const readVisibleGroups = useRef(new Set<string>());
  // What the user had read up to when the open chat was opened; the "New" divider
  // follows it until they write in the chat or leave it. Each open of a chat is a new visit.
  const readVisit = useRef<{ chat: string | null; visit: number }>({ chat: null, visit: 0 });
  const [readBoundary, setReadBoundary] = useState<ReadBoundary | null>(null);
  // A chat's markRead calls run one at a time so the request that opened it answers first.
  const [readInOrder] = useState(createChatQueues);
  // A task tab's pinned client refuses writes until the task's own snapshot has loaded, so its
  // automatic read waits for that load instead of failing silently on open.
  const [taskThreadLoaded, setTaskThreadLoaded] = useState(!taskScope);
  const captureReadBoundary = useCallback((visit: number, seq: number | null) => {
    setReadBoundary((current) =>
      settleReadBoundary(current, readVisit.current.visit, { visit, seq }),
    );
  }, []);
  // Writing in the chat means the user has caught up, so the divider goes.
  const clearReadBoundary = useCallback(() => {
    setReadBoundary({ visit: readVisit.current.visit, seq: null });
  }, []);
  const notifiedBrowserEvents = useRef(new Set<string>());
  const pendingBrowserNotifications = useRef(new Map<string, PendingBrowserNotification>());
  const computerVisible = useRef(false);
  computerVisible.current = panel === "computer" || computerOpen;
  const autoSpoken = useRef<string | null>(null);
  const autoSpokenBotId = useRef<string | null>(null);

  const inGroup = Boolean(groupId);
  // Until the route names the chat reopened from cache, that chat stands in for it.
  const routeChat = directView || botId || groupId ? undefined : startChat;
  const active =
    directView || inGroup || routeChat?.groupId
      ? undefined
      : (bots.find((b) => b.id === (botId ?? routeChat?.botId)) ?? bots[0]);
  const userBubble = useMemo(
    () => (active ? chatUserBubbleColors(active.color, active.id) : undefined),
    [active?.color, active?.id],
  );
  // The backup choice belongs to the chat where it was made (specs/pc-away-work phase 5).
  const pcAwayChatKey = `${active?.id ?? ""}:${taskScope?.taskThreadId ?? (newConversation ? "new" : "main")}`;
  useEffect(() => {
    setPcAwayBackupBotId(null);
  }, [pcAwayChatKey, setPcAwayBackupBotId]);
  const computerBot =
    (computerBotId ? bots.find((bot) => bot.id === computerBotId) : undefined) ?? active;
  computerOpenRef.current = computerOpen;
  computerBotIdRef.current = computerBotId ?? active?.id;
  useEffect(() => {
    setScreenLoadError(null);
  }, [computerBot?.id, screenUrl]);
  const activeGroup = groups.find((group) => group.id === groupId);
  const openChat = activityView ? null : groupId ? `group:${groupId}` : active ? `bot:${active.id}` : null;
  if (readVisit.current.chat !== openChat) {
    readVisit.current = { chat: openChat, visit: readVisit.current.visit + 1 };
  }
  const activePendingAttachments = useMemo(
    () => attachmentsForThread(pendingAttachments, inGroup ? groupId : active?.id),
    [active?.id, groupId, inGroup, pendingAttachments],
  );
  // Until this visit's read lands, a bot shows the routines and skills it had last time.
  const activeRoutines =
    inGroup || !active
      ? []
      : routinesBotId === active.id
        ? routines
        : (queryClient.getQueryData(
            queries.routines.list.queryKey({ input: { botId: active.id } }),
          ) ?? []);
  const panelTarget = inGroup ? activeGroup?.id : active?.id;
  const panelStorageKey =
    userId && bootstrapMe?.spaceId && panelTarget
      ? rightPanelStorageKey(userId, bootstrapMe.spaceId, inGroup ? "group" : "bot", panelTarget)
      : null;
  panelStorageKeyRef.current = panelStorageKey;
  const activeTaughtSkills = !active
    ? []
    : taughtSkillsBotId === active.id
      ? taughtSkills
      : (queryClient.getQueryData(queries.skills.list.queryKey({ input: { botId: active.id } })) ??
        []);
  const recordingSkill = activeTaughtSkills.find((skill) => skill.status === "recording") ?? null;
  const routeBotId = useRef<string | undefined>(botId);
  routeBotId.current = botId;
  const routeGroupId = useRef<string | undefined>(groupId);
  routeGroupId.current = groupId;
  const activeBotId = useRef<string | undefined>(inGroup ? undefined : active?.id);
  activeBotId.current = inGroup ? undefined : active?.id;
  const activeGroupId = useRef<string | undefined>(groupId);
  activeGroupId.current = groupId;
  const {
    editorProps: routineEditorProps,
    deleteDialogProps: deleteRoutineDialogProps,
    editingRoutine,
    restoreRoutine,
    startRoutine,
    prepareMorningBriefing,
    resetRoutineTarget,
    leaveRoutine,
    addSkillRoutine,
  } = useRoutineEditor({
    rpc,
    active,
    activeBotId,
    timezone: bootstrapMe?.timezone,
    setBots,
    refreshThread,
    setPanel,
    messageProviders: messagingProviders,
    pcAway: active && computer?.botId === active.id && computer.kind === "desktop" && computer.mode === "dedicated"
      ? { native: Boolean(active.agentEngine && active.agentEngine !== "pi") }
      : null,
    onOpenRoutineRun: target => {
      if (activeBotId.current !== target.botId) return;
      const next = new URLSearchParams(searchParamsRef.current);
      next.delete("routine"); next.delete("m");
      if (target.taskThreadId) next.set("task", target.taskThreadId); else next.delete("task");
      navigate({ pathname: target.groupId ? `/app/g/${encodeURIComponent(target.groupId)}` : `/app/${encodeURIComponent(target.botId)}`, search: next.toString() });
    },
  });
  const screenRequest = useRef(0);
  const contextBot =
    botMenu?.kind === "bot" ? bots.find((bot) => bot.id === botMenu.id) : undefined;
  const contextGroup =
    botMenu?.kind === "group" ? groups.find((group) => group.id === botMenu.id) : undefined;
  const contextChat = contextBot ?? contextGroup;
  const closeBotMenu = useCallback(() => setBotMenu(null), []);
  const updateBotUnread = useCallback((id: string, unread: boolean) => {
    setBots((current) => {
      const bot = current.find((candidate) => candidate.id === id);
      if (!bot || bot.unread === unread) return current;
      return current.map((candidate) =>
        candidate.id === id ? { ...candidate, unread } : candidate,
      );
    });
  }, []);
  // `stillWanted` makes it an automatic read: one that waited in the queue skips once the user
  // has left. Only an explicit read clears a Mark as Unread hold, and it does so up front, so an
  // automatic read answering after the user marked the chat unread can't undo the hold.
  const markBotRead = useCallback(
    async (id: string, stillWanted?: () => boolean) => {
      if (!stillWanted) {
        manuallyUnread.current.delete(id);
        if (readVisit.current.chat === `bot:${id}`) setMarkedUnread(null);
      }
      const answer = await readInOrder(`bot:${id}`, () =>
        !stillWanted || stillWanted() ? rpc.threads.markRead({ botId: id }) : Promise.resolve(null),
      );
      if (!answer) return undefined;
      // A task tab's client reads that task; the Mico's main-chat dot is not this read's to clear.
      if (taskScope?.botId === id) return answer.unreadAfterSeq;
      if (!manuallyUnread.current.has(id)) updateBotUnread(id, false);
      return answer.unreadAfterSeq;
    },
    [readInOrder, taskScope, updateBotUnread],
  );
  const markBotUnread = useCallback(
    async (id: string, messageId?: string) => {
      manuallyUnread.current.add(id);
      const visit = readVisit.current.visit;
      try {
        // Through the chat's read queue, so a read already sent lands first and this one wins.
        await readInOrder(`bot:${id}`, () =>
          rpc.threads.markUnread({ botId: id, ...(messageId ? { messageId } : {}) }),
        );
      } catch (err) {
        manuallyUnread.current.delete(id);
        throw err;
      }
      if (messageId && readVisit.current.visit === visit) setMarkedUnread({ visit, messageId });
      updateBotUnread(id, true);
    },
    [readInOrder, updateBotUnread],
  );
  const markTranscriptMessageUnread = useCallback((message: ThreadMessage) => {
    const groupId = activeGroupId.current;
    if (groupId) {
      manuallyUnread.current.add(groupId);
      const visit = readVisit.current.visit;
      void readInOrder(`group:${groupId}`, () =>
        rpc.threads.markUnread({ groupId, messageId: message.id }),
      )
        .then(() => {
          if (readVisit.current.visit === visit) setMarkedUnread({ visit, messageId: message.id });
          setGroups(current => current.map(group => group.id === groupId ? { ...group, unread: true } : group));
        })
        .catch(() => manuallyUnread.current.delete(groupId));
    } else if (activeBotId.current) {
      void markBotUnread(activeBotId.current, message.id).catch(() => undefined);
    }
  }, [markBotUnread, readInOrder, rpc]);
  // A bot the user marked unread by hand stays unread until they open it again,
  // otherwise the auto-read below would undo the action on the next window focus.
  const markBotReadIfVisible = useCallback(
    (id: string) => {
      if (activityView || manuallyUnread.current.has(id) || newConversation) return;
      if (document.visibilityState === "visible" && document.hasFocus()) {
        const visit = readVisit.current.visit;
        void markBotRead(
          id,
          () =>
            !manuallyUnread.current.has(id) && autoReadStillWanted(readVisit.current.visit, visit),
        )
          .then((seq) => {
            if (seq !== undefined) captureReadBoundary(visit, seq);
          })
          .catch(() => undefined);
      }
    },
    [markBotRead, captureReadBoundary, newConversation, activityView],
  );
  /** The new-messages banner's Mark as read: the divider goes and the open chat counts as read. */
  const markReadFromBanner = useCallback(() => {
    clearReadBoundary();
    if (groupId) {
      manuallyUnread.current.delete(groupId);
      void readInOrder(`group:${groupId}`, () => rpc.threads.markRead({ groupId })).catch(() => undefined);
    } else if (active) void markBotRead(active.id).catch(() => undefined);
  }, [clearReadBoundary, groupId, readInOrder, rpc, active?.id, markBotRead]);
  /** A Mico's Mark as read in the sidebar: its main chat and every open conversation at once. */
  const markMicoAllRead = useCallback(async (bot: Pick<Bot, "id" | "spaceId">) => {
    manuallyUnread.current.delete(bot.id);
    if (readVisit.current.chat === `bot:${bot.id}`) setMarkedUnread(null);
    await readInOrder(`bot:${bot.id}`, () => rpcForSpace(bot.spaceId).threads.markAllRead({ botId: bot.id }));
    setBots(current => current.map(candidate => candidate.id === bot.id ? {
      ...candidate, unread: false, unreadCount: undefined,
      conversations: candidate.conversations ? { ...candidate.conversations, unread: 0 } : candidate.conversations,
    } : candidate));
    writeConversationRows(micoConversationScope(userId, bot.spaceId, bot.id), rows => rows.map(row => row.unread ? { ...row, unread: false } : row));
  }, [readInOrder, userId]);
  /** A Mico's Mark as unread in the sidebar: the newest reply of its main chat reads as new again. */
  const markMicoUnread = useCallback(async (bot: Pick<Bot, "id" | "spaceId">) => {
    manuallyUnread.current.add(bot.id);
    try {
      await readInOrder(`bot:${bot.id}`, () => rpcForSpace(bot.spaceId).threads.markUnread({ botId: bot.id }));
    } catch (error) {
      manuallyUnread.current.delete(bot.id);
      throw error;
    }
    updateBotUnread(bot.id, true);
  }, [readInOrder, updateBotUnread]);
  useEffect(() => userId ? watchNotificationFocus(userId) : undefined, [userId]);
  const replySoundGate = useMemo(() => createReplySoundGate(), [userId, currentSpaceId]);
  const runCueGate = useMemo(() => createRunCueGate(), [userId, currentSpaceId]);
  useEffect(() => {
    if (!userId) return;
    const unlock = () => {
      const { enabled, sound } = notificationPreferences(userId);
      if (enabled && sound) unlockReplySound();
    };
    // Touch pointerdown is not a user activation on mobile.
    window.addEventListener("pointerup", unlock, true);
    window.addEventListener("keydown", unlock, true);
    return () => {
      window.removeEventListener("pointerup", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
  }, [userId]);
  useEffect(() => {
    const notifications = desktopBridge()?.notifications;
    if (!notifications) return;
    void notifications.clear().catch(() => undefined);
    const remove = notifications.onOpen((value) => {
      if (!userId) return;
      const base = new URL(appPath("/app"), location.href).pathname.slice(0, -4);
      const target = notificationTarget(value, location.origin, base);
      if (target) { const url = new URL(target); navigate(url.pathname.slice(base.length) + url.search); }
    });
    return () => { remove(); void notifications.clear().catch(() => undefined); };
  }, [navigate, userId]);
  const deliverBrowserNotification = useCallback((pending: PendingBrowserNotification): boolean => {
    if (usesServerPush()) return true;
    const currentBot = botsRef.current.find((bot) => bot.id === pending.botId);
    if ((!currentBot && !pending.groupId) || !userId || typeof Notification === "undefined") return true;
    const preferences = notificationPreferences(userId ?? "");
    const query = new URLSearchParams();
    if (currentSpaceId) query.set("noticeSpace", currentSpaceId);
    if (pending.taskId) query.set("task", pending.taskId);
    const messageId = pending.event.type === "thread.message.created" ? pending.event.payload.messageId : undefined;
    if (typeof messageId === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(messageId)) query.set("m", messageId);
    const chat = pending.groupId ? `/app/g/${encodeURIComponent(pending.groupId)}`
      : `/app/${encodeURIComponent(pending.botId ?? "")}`;
    const route = query.size ? `${chat}?${query}` : chat;
    const result = deliverNativeBrowserNotification(
      pending.event,
      pending.groupId ? pending.botName : currentBot?.name || pending.botName,
      {
        enabled: preferences.enabled && preferences.mutedUntil <= Date.now() &&
          accountNotificationAllowed(userId, pending.botId, pending.event, Date.now(), { taskConversation: pending.taskConversation }) &&
          Boolean(pending.groupId || currentBot?.notifyOnFinish) &&
          (!preferences.attentionOnly || requiresNotificationAttention(pending.event)),
        preview: preferences.preview && (accountNotificationSettings(userId)?.previews ?? false),
        pageVisible: true,
        windowFocused: hasFocusedNotificationTab(userId),
        permission: Notification.permission,
        notifiedEventIds: notifiedBrowserEvents.current,
        show: (title, body, tag, requestRunId) =>
          showSystemNotification(title, body, `mycellios:${userId}:${tag}`, route, preferences.sound, () => navigate(route), requestRunId),
      },
    );
    return result !== "pending";
  }, [currentSpaceId, navigate, userId]);
  const flushPendingBrowserNotifications = useCallback(() => {
    for (const [threadId, pending] of pendingBrowserNotifications.current) {
      if (deliverBrowserNotification(pending)) {
        pendingBrowserNotifications.current.delete(threadId);
      }
    }
  }, [deliverBrowserNotification]);
  const notifyBrowserForEvent = useCallback(
    (
      event: Pick<ProductEvent, "id" | "type" | "threadId" | "seq" | "botId" | "payload" | "runId">,
      subscribedThreadId: string | undefined,
      initialCursor: number,
      streamReady: boolean,
      botName: string,
      enabled: boolean,
      notificationGroupId?: string,
      notificationTaskId?: string,
      options: BrowserNoticeOptions = {},
    ) => {
      const botId = event.botId;
      if (!userId) return;
      // A question or takeover this tab alerted for was answered: close that alert here too.
      if (event.runId && event.threadId === subscribedThreadId && isRunResumeOrEnd(event) &&
        notifiedBrowserEvents.current.has(`run-attention:${event.runId}`)) {
        void closeRequestNotification(`mycellios:${userId}:${event.threadId}`, event.runId);
      }
      const completedReply = streamReady && replySoundGate(event, subscribedThreadId, initialCursor);
      const runCue = streamReady ? runCueGate(event, subscribedThreadId, initialCursor) : null;
      // Teammate-started completions and held group replies stay silent; unread still counts.
      if (options.quiet || (event.type === "thread.message.created" && event.payload.suggestion === true)) return;
      const preferences = notificationPreferences(userId);
      if (!preferences.enabled || preferences.mutedUntil > Date.now() ||
        !accountNotificationAllowed(userId, botId, event, Date.now(), { taskConversation: options.taskConversation })) return;
      if (typeof botId !== "string" && !notificationGroupId) return;
      if (enabled && preferences.sound && document.visibilityState === "visible" && document.hasFocus()) {
        if (completedReply && !preferences.attentionOnly) playReplySound();
        // Attention cues follow the action-sound material; "If I'm needed" keeps only them.
        if (runCue === "attention" || (runCue && !preferences.attentionOnly)) playActionSound(runCue);
      }
      const eligible = shouldNotifyBrowser(event, {
        subscribedThreadId: subscribedThreadId ?? "",
        initialCursor,
        streamReady,
        pageVisible: true,
        windowFocused: hasFocusedNotificationTab(userId),
        permission: "granted",
        notifiedEventIds: notifiedBrowserEvents.current,
      });
      if (!eligible || !enabled) return;
      const pending = {
        event,
        botId: botId ?? null,
        botName,
        groupId: notificationGroupId,
        taskId: notificationTaskId,
        taskConversation: options.taskConversation,
      } satisfies PendingBrowserNotification;
      if (typeof Notification === "undefined" || Notification.permission === "denied") return;
      if (Notification.permission === "default") {
        pendingBrowserNotifications.current.set(event.threadId, pending);
        return;
      }
      if (deliverBrowserNotification(pending)) {
        pendingBrowserNotifications.current.delete(event.threadId);
      } else {
        pendingBrowserNotifications.current.set(event.threadId, pending);
      }
    },
    [deliverBrowserNotification, replySoundGate, runCueGate, userId],
  );
  useEffect(() => {
    if (!userId || !currentSpaceId || typeof Notification === "undefined") return;
    const client = createSpaceRpc(currentSpaceId);
    const stop = new AbortController();
    let busy = false;
    let after = Date.now();
    const check = async () => {
      const preferences = notificationPreferences(userId);
      if (hasFocusedNotificationTab(userId) || !preferences.enabled ||
        preferences.mutedUntil > Date.now() || Notification.permission !== "granted") {
        after = Date.now();
        return;
      }
      if (busy) return;
      busy = true;
      const before = Date.now();
      try {
        const options = { signal: stop.signal };
        const [activeRuns, recentRuns] = await Promise.all([
          client.runs.list({ filter: "active" }, options),
          client.runs.list({ filter: "recent" }, options),
        ]);
        if (stop.signal.aborted || hasFocusedNotificationTab(userId)) return;
        // A group alerts once per request: only its newest finished turn, once no member works.
        const workingGroups = new Set(activeRuns.runs.filter((run) => run.groupId &&
          (run.status === "queued" || run.status === "leased" || run.status === "running")).map((run) => run.groupId));
        const runs = [...activeRuns.runs, ...(recentRuns?.runs ?? [])].reverse();
        const lastGroupRun = new Map<string, { runId: string; at: number }>();
        for (const run of runs) {
          const at = Date.parse(run.updatedAt);
          const last = run.groupId && run.status === "completed" ? lastGroupRun.get(run.groupId) : undefined;
          if (run.groupId && run.status === "completed" && (!last || at >= last.at)) lastGroupRun.set(run.groupId, { runId: run.runId, at });
        }
        for (const run of runs) {
          const time = Date.parse(run.updatedAt);
          if (!run.notificationsEnabled || run.threadId === snapshotRef.current?.threadId ||
            !Number.isFinite(time) || time < Math.max(after, before - 5 * 60_000)) continue;
          // The activity list has no routine-level notification preference or quiet-result flag.
          if (run.trigger === "routine" && (run.status === "completed" || run.status === "failed")) continue;
          // A turn another Mico started finishes quietly; its failures and questions still alert.
          if ((run.trigger === "bot_message" || run.trigger === "delegated_task") && run.status === "completed") continue;
          if (run.groupId && run.status === "completed" &&
            (workingGroups.has(run.groupId) || lastGroupRun.get(run.groupId)?.runId !== run.runId)) continue;
          const type = run.status === "waiting_input" ? "run.waiting_input"
            : run.status === "waiting_takeover" ? "computer.takeover.requested"
            : run.status === "completed" ? "run.completed"
            : run.status === "failed" ? "run.failed" : null;
          if (!type) continue;
          const bot = botsRef.current.find((item) => item.id === run.botId);
          deliverBrowserNotification({
            event: { id: `notice:${run.runId}:${run.status}:${run.updatedAt}`, type,
              botId: run.botId, runId: run.runId, threadId: run.threadId, payload: { failureKind: run.failureKind } },
            botId: run.botId,
            botName: run.groupName ?? run.botName,
            groupId: run.groupId ?? undefined,
            taskId: !run.groupId && bot && bot.threadId !== run.threadId ? run.threadId : undefined,
            taskConversation: !run.groupId && Boolean(bot && bot.threadId !== run.threadId) && run.trigger !== "routine",
          });
        }
        after = Math.max(after, before);
      } catch {
        // A transient read failure keeps the previous cursor for the next poll.
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => void check(), 12_000);
    const foreground = () => { after = Date.now(); };
    window.addEventListener("focus", foreground);
    return () => {
      stop.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", foreground);
    };
  }, [currentSpaceId, deliverBrowserNotification, userId]);

  const refreshBots = useCallback(
    async (includeArchived = false, replaceBotOrder = false) => {
      markOnce("rk:renderer:bots-request-start");
      const request = ++botsRefreshEpoch.current;
      const botOrderEpoch = botOrderEpochRef.current;
      const preserveBotOrder = savingBotOrderRef.current || pendingBotOrderRef.current !== null;
      const archivedRequest = includeArchived ? ++archivedBotsRefreshEpoch.current : null;
      botsRefreshInFlight.current += 1;
      try {
        const [navigation, archived, archivedGroupList] = await Promise.all([
          rpc.spaces.list(),
          includeArchived ? rpc.bots.listArchived() : Promise.resolve(null),
          includeArchived ? rpc.groups.listArchived() : Promise.resolve(null),
        ]);
        const { bots: list, botSections: sections, groups: groupList } = navigation.current;
        markOnce("rk:renderer:bots-response");
        const botsFresh = request === botsRefreshEpoch.current;
        const archivedFresh =
          archivedRequest != null && archivedRequest === archivedBotsRefreshEpoch.current;
        // A newer non-archived refresh can win the bots epoch while an older
        // includeArchived request still owns archivedBotsRefreshEpoch — apply
        // whichever slices are still current.
        if (!botsFresh && !archivedFresh) return;
        if (archivedFresh && archived) setArchivedBots(archived);
        if (archivedFresh && archivedGroupList) setArchivedGroups(archivedGroupList);
        if (!botsFresh) return;
        if (
          botOrderEpoch === botOrderEpochRef.current &&
          (replaceBotOrder || (!preserveBotOrder && !savingBotOrderRef.current))
        ) {
          setBots(list);
        }
        setBotSections(sections);
        setGroups(groupList);
        setSpaces(navigation.spaces);
        setSharedSpaces(navigation.sharedSpaces ?? []);
        setInitialBotsLoaded(true);
        botsRefreshApplied.current = request;
        const currentGroupId = routeGroupId.current;
        if (currentGroupId) {
          if (!groupList.some((group) => group.id === currentGroupId)) {
            redirectKeepingOverlay(firstThreadRoute(list, groupList));
          }
          return;
        }
        const currentBotId = routeBotId.current;
        if (!currentBotId || !list.some((bot) => bot.id === currentBotId)) {
          redirectKeepingOverlay(firstThreadRoute(list, groupList));
        }
      } finally {
        botsRefreshInFlight.current -= 1;
      }
    },
    [navigate],
  );

  async function refreshGroupThread(id: string, signal?: AbortSignal, history?: "recent") {
    markOnce("rk:renderer:thread-request-start");
    const request = ++groupRefreshEpoch.current;
    const snap = await rpc.threads.get({ groupId: id, history }, signal ? { signal } : undefined);
    markOnce("rk:renderer:thread-response");
    if (activeGroupId.current !== id || request !== groupRefreshEpoch.current) return snap;
    const reconciled = reconcileRefreshedThread(
      snapshotRef.current,
      snap,
      computerRef.current,
      expandedHistoryThread.current === snap.threadId,
    );
    commitSnapshot(reconciled.snapshot);
    if (!computerOpenRef.current) commitComputer(null);
    setRoutines([]);
    setRoutinesBotId(null);
    return snap;
  }

  async function refreshThread(id: string, signal?: AbortSignal, read?: () => Promise<ThreadSnapshot>) {
    markOnce("rk:renderer:thread-request-start");
    const epoch = historyEpoch.current;
    const request = ++threadRefreshEpoch.current;
    // Apply threads.get as soon as it returns so stop/takeover status is not held behind
    // routines/skills/screen fetches (progress can advance the cursor meanwhile).
    const snap = await (read ? read() : rpc.threads.get({ botId: id }, signal ? { signal } : undefined));
    markOnce("rk:renderer:thread-response");
    if (
      signal?.aborted ||
      activeBotId.current !== id ||
      epoch !== historyEpoch.current ||
      request !== threadRefreshEpoch.current
    ) {
      return snap;
    }
    const reconciled = reconcileRefreshedThread(
      snapshotRef.current,
      snap,
      computerRef.current,
      expandedHistoryThread.current === snap.threadId,
    );
    commitSnapshot(reconciled.snapshot);
    if (taskScope) setTaskThreadLoaded(true);
    commitComputer(reconciled.computer);
    cacheComputerFor(id, { computer: reconciled.computer });
    void Promise.all([
      // Runs after routine changes too, so an older read in flight is not reused.
      fetchFresh(queryClient, queries.routines.list.queryOptions({ input: { botId: id } })).catch(
        () => null,
      ),
      fetchFresh(queryClient, queries.skills.list.queryOptions({ input: { botId: id } })).catch(
        () => null,
      ),
      refreshComputerScreen(id).catch(() => null),
    ]).then(([routines, skills]) => {
      if (
        activeBotId.current !== id ||
        epoch !== historyEpoch.current ||
        request !== threadRefreshEpoch.current
      ) {
        return;
      }
      if (routines) {
        setRoutines(routines);
        setRoutinesBotId(id);
      }
      if (skills) {
        setTaughtSkills(skills);
        setTaughtSkillsBotId(id);
      }
    });
    return snap;
  }

  async function refreshComputerScreen(
    id: string,
    { renewTab = false, signal }: { renewTab?: boolean; signal?: AbortSignal } = {},
  ) {
    if (!computerVisible.current || signal?.aborted) return null;
    if (computerRef.current?.botId === id && computerRef.current.kind === "desktop") return null;
    const request = ++screenRequest.current;
    const issuedState = computerRef.current?.botId === id ? computerRef.current.state : undefined;
    return loadComputerScreen({
      load: async () => {
        const view = tabViewRef.current;
        if (view?.botId === id) {
          // Until takeover finishes there is nothing to show; the handoff clears the screen.
          if (!view.ready) return { url: null };
          if (userHoldsComputerControl(computerRef.current, id)) {
            // One stream per handoff: refreshes reuse it until its hour-long seal nears expiry.
            if (!view.pending && !renewTab && view.url && Date.now() - (view.issuedAt ?? 0) < TAB_VIEW_REUSE_MS) {
              return { url: view.url };
            }
            const pending = view.pending ?? rpc.computer.tabViewUrl({ botId: id, runId: view.runId });
            view.pending = pending;
            const tab = await pending.catch((error: unknown) => {
              if (renewTab || view.url) throw error;
              return null;
            }).finally(() => {
              if (view.pending === pending) view.pending = undefined;
            });
            if (tab?.url && tabViewRef.current === view) {
              view.url = tab.url;
              view.issuedAt = Date.now();
              return tab;
            }
          }
          if (renewTab) return { url: null };
          endTabView(view);
        }
        return rpc.computer.screenUrl({ botId: id }, { signal });
      },
      isCurrent: () =>
        !signal?.aborted &&
        request === screenRequest.current &&
        (activeBotId.current === id || computerBotIdRef.current === id) &&
        computerVisible.current,
      commit: (screen) => {
        setScreenUrlLoadedBotId(
          computerRef.current?.botId === id &&
            screenReadLoaded(issuedState, computerRef.current.state)
            ? id
            : null,
        );
        setScreenUrl(screen.url);
        // A screen read replaces only its own error; a failed boot keeps its error and Retry.
        if (screen.error || computerErrorFromScreenRef.current) {
          setComputerError(screen.error);
          setComputerErrorFromScreen(Boolean(screen.error));
        }
        cacheComputerFor(id, { screenUrl: screen.url });
      },
      fallbackError: t`Could not connect to the computer screen`,
    });
  }

  async function loadOlderMessages() {
    const targetBotId = inGroup ? undefined : active?.id;
    const targetGroupId = inGroup ? groupId : undefined;
    const snapshotMatchesTarget = targetGroupId
      ? snapshot?.groupId === targetGroupId
      : snapshot?.botId === targetBotId;
    const epoch = historyEpoch.current;
    if (
      (!targetBotId && !targetGroupId) ||
      !snapshotMatchesTarget ||
      snapshot?.olderCursor == null ||
      (olderRequest.current?.epoch === epoch && olderRequest.current.threadId === snapshot.threadId)
    )
      return;
    pinnedAroundRef.current = null;
    const before = snapshot.olderCursor;
    const request = { epoch, threadId: snapshot.threadId };
    olderRequest.current = request;
    setLoadingOlderThreadId(request.threadId);
    try {
      const page = await rpc.threads.messages({
        ...(targetGroupId ? { groupId: targetGroupId } : { botId: targetBotId! }),
        before,
      });
      if (
        epoch !== historyEpoch.current ||
        activeBotId.current !== targetBotId ||
        activeGroupId.current !== targetGroupId
      )
        return;
      const viewport = messageScroll.current;
      const previousHeight = viewport?.scrollHeight ?? 0;
      const previousTop = viewport?.scrollTop ?? 0;
      expandedHistoryThread.current = page.threadId;
      updateSnapshot((prev) => prependThreadMessagePage(prev, page));
      window.requestAnimationFrame(() => {
        if (!viewport || viewport !== messageScroll.current || epoch !== historyEpoch.current) return;
        // Some browsers already anchor the visible row when history is inserted.
        // Use the old absolute position so the height delta is never added twice.
        if (Math.abs(viewport.scrollTop - previousTop) <= 1) {
          viewport.scrollTop = previousTop + viewport.scrollHeight - previousHeight;
        }
      });
    } finally {
      if (olderRequest.current === request) {
        olderRequest.current = null;
        setLoadingOlderThreadId(null);
      }
    }
  }

  function saveSeed(bootstrap: AppBootstrap, chat?: ChatTarget) {
    // With no space chosen the server picks one, so a shell reopened that way looks there too.
    for (const spaceId of shellSpaceId ? [bootstrap.me.spaceId] : [bootstrap.me.spaceId, null]) {
      queryClient.setQueryData(spaceSeedKey(userId ?? null, spaceId, taskScope), bootstrap);
      if (chat && !taskScope) queryClient.setQueryData(lastChatKey(userId ?? null, spaceId), chat);
    }
  }
  const seedStateRef = useRef<
    | (Omit<AppBootstrap, "thread" | "routines" | "me"> & {
        me?: Me | null;
        chat: ChatTarget | undefined;
      })
    | null
  >(null);
  seedStateRef.current = {
    chat: groupId ? { groupId } : active ? { botId: active.id } : undefined,
    me: bootstrapMe,
    bots,
    groups,
    botSections,
    archivedBots,
    archivedGroups,
    spaces,
  };
  useLayoutEffect(() => {
    if (routeChat) {
      redirectKeepingOverlay(
        routeChat.groupId
          ? searchParamsRef.current.get("dictate") === "1" && bots[0]
            ? `/app/${bots[0].id}` : `/app/g/${routeChat.groupId}`
          : `/app/${routeChat.botId}`,
      );
    }
    // Leaving for another page or space keeps the sidebar and open chat to reopen with.
    return () => {
      const state = seedStateRef.current;
      if (!state?.me) return;
      const { me, chat, ...lists } = state;
      const previous = queryClient.getQueryData(spaceSeedKey(userId ?? null, me.spaceId, taskScope));
      if (!previous) return;
      saveSeed(seedOnLeave(previous, { ...lists, me }, chat, snapshotRef.current), chat);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const appliedAtStart = botsRefreshApplied.current;
    // Tab navigation primes the sidebar and account metadata. The dedicated history
    // request owns the snapshot, so bootstrap would only fetch it a second time.
    const bootstrapRequest = seed && conversationSwitch
      ? undefined
      : taskScope
        ? rpc.bootstrap({ botId: taskScope.botId, history: "recent" })
        : takeInitialBootstrap(botId ?? startChat?.botId);
    void bootstrapRequest
      ?.then((bootstrap) => {
        // Kept for the space it belongs to, so switching back to it can paint at once.
        saveSeed(bootstrap);
        if (cancelled) return;
        const groupList = bootstrap.groups;
        setBootstrapMe(bootstrap.me);
        // First sign-in with no saved timezone: adopt this browser's, once. A choice made
        // in Settings is never overwritten; a failure just leaves bots on UTC.
        if (bootstrap.me.timezone === null) {
          void rpc.preferences
            .adoptTimezone({ timezone: localTimezone() })
            .then((nextMe) => {
              if (!cancelled) {
                setBootstrapMe((current) =>
                  current && current.timezone == null
                    ? { ...current, timezone: nextMe.timezone }
                    : (current ?? nextMe),
                );
              }
            })
            .catch(() => {});
        }
        // Skip list/route writes only if a later refreshBots() successfully
        // committed (failed refreshes bump epoch but not botsRefreshApplied).
        const applyBotLists = appliedAtStart === botsRefreshApplied.current;
        if (applyBotLists) {
          setBots(bootstrap.bots);
          setBotSections(bootstrap.botSections);
          setArchivedBots(bootstrap.archivedBots);
          setArchivedGroups(bootstrap.archivedGroups);
          setGroups(groupList);
          setSpaces(bootstrap.spaces);
          setSharedSpaces(bootstrap.sharedSpaces ?? []);
          setInitialBotsLoaded(true);
        }
        // A seeded shell already loads its chat live; this older copy must not replace it.
        if (!seed && !groupId && bootstrap.thread) {
          bootstrappedThread.current = bootstrap.thread;
          commitSnapshot(bootstrap.thread);
          commitComputer(bootstrap.thread.computer ?? null);
          setRoutines(bootstrap.routines);
          setRoutinesBotId(bootstrap.thread.botId ?? null);
          markOnce("rk:renderer:bots-response");
          markOnce("rk:renderer:thread-response");
        }
        if (!applyBotLists) return;
        // A shell that reopened from cache is already on a chat; it moves only if that chat is gone.
        if (
          seed &&
          (routeGroupId.current
            ? groupList.some((group) => group.id === routeGroupId.current)
            : bootstrap.bots.some((bot) => bot.id === routeBotId.current))
        ) {
          return;
        }
        if (
          searchParamsRef.current.get("view") !== "direct" && !manualMicoSetup && !firstMicoEngine &&
          bootstrap.bots.length === 0 &&
          bootstrap.archivedBots.length === 0 &&
          groupList.length === 0 &&
          bootstrap.archivedGroups.length === 0 &&
          !bootstrap.spaces.some((space) => space.hasContent)
        ) {
          navigate("/onboarding", { replace: true });
          return;
        }
        if (groupId) {
          if (!groupList.some((group) => group.id === groupId)) {
            redirectKeepingOverlay(firstThreadRoute(bootstrap.bots, groupList));
          }
          return;
        }
        const selectedBotId = bootstrap.thread?.botId ?? bootstrap.bots[0]?.id;
        if (selectedBotId && selectedBotId !== botId) {
          redirectKeepingOverlay(`/app/${selectedBotId}`);
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (!seed) setBootstrapMe(null);
        void refreshBots(true).catch(() => {
          if (!cancelled) setInitialLoadFailed(true);
        });
      });
    let refreshTimer: number | undefined;
    let pollStopped = false;
    let poll: number | undefined;
    const refreshVisibleBots = () => {
      if (document.visibilityState !== "visible" && !callsEnabledRef.current) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(
        () =>
          void refreshBots().catch((error) => {
            if (!isRetryableError(error)) {
              pollStopped = true;
              window.clearTimeout(poll);
            }
          }),
        50,
      );
    };
    window.addEventListener("focus", refreshVisibleBots);
    document.addEventListener("visibilitychange", refreshVisibleBots);
    // Poll skips while a refresh is in flight; focus/visibility and event-driven
    // callers still bump botsRefreshEpoch so only the latest response applies.
    // It follows closely while a Mico works and checks less often when all are idle.
    const schedulePoll = () => {
      if (pollStopped || cancelled) return;
      poll = window.setTimeout(() => {
        if (botsRefreshInFlight.current === 0) refreshVisibleBots();
        schedulePoll();
      }, rosterPollInterval(botsRef.current));
    };
    schedulePoll();
    return () => {
      cancelled = true;
      pollStopped = true;
      window.clearTimeout(refreshTimer);
      window.clearTimeout(poll);
      window.removeEventListener("focus", refreshVisibleBots);
      document.removeEventListener("visibilitychange", refreshVisibleBots);
    };
  }, []);

  const refreshAgentSkills = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: spaceLevelQueries.agentSkills.list.queryKey() });
    // Skill screens opened from a task chat read the same list under that chat's scope.
    if (queries !== spaceLevelQueries)
      void queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.queryKey() });
  }, [queries, spaceLevelQueries]);

  useEffect(() => {
    const unsubSpeech = speaker.subscribe((state) => {
      setSpeakingMessageId(state.status === "idle" ? null : (state.messageId ?? null));
    });
    return () => {
      unsubSpeech();
    };
  }, []);

  useEffect(() => {
    if (!active || !snapshot || snapshot.botId !== active.id) return;
    const lastBot = [...snapshot.messages].reverse().find((message) => message.role === "bot");
    if (autoSpokenBotId.current !== active.id) {
      autoSpokenBotId.current = active.id;
      autoSpoken.current = lastBot?.id ?? null;
      return;
    }
    if (call?.botId === active.id || !(active.autoSpeak || getGeneralPreferences().readReplies)) {
      autoSpoken.current = lastBot?.id ?? null;
      return;
    }
    if (snapshot.run && ["running", "queued", "leased"].includes(snapshot.run.status)) return;
    if (!lastBot || lastBot.id === autoSpoken.current) return;
    const text = speechFromBlocks(lastBot.blocks);
    if (!text) return;
    autoSpoken.current = lastBot.id;
    readAloud(text, { botId: active.id, messageId: lastBot.id });
  }, [
    snapshot?.messages,
    snapshot?.run?.status,
    snapshot?.botId,
    active?.autoSpeak,
    active?.id,
    call?.botId,
  ]);

  // In a group, read the first answer to the person's newest message, in its Mico's voice.
  const voiceOpen = Boolean(voiceConversation);
  useEffect(() => {
    if (!activeGroup || !snapshot || snapshot.groupId !== activeGroup.id) return;
    const reply = groupReplyToRead(snapshot.messages, snapshot.members ?? activeGroup.members, snapshot.activeRuns);
    const key = `group:${activeGroup.id}`;
    if (autoSpokenBotId.current !== key) {
      autoSpokenBotId.current = key;
      autoSpoken.current = reply?.id ?? null;
      return;
    }
    if (!reply || reply.id === autoSpoken.current) return;
    autoSpoken.current = reply.id;
    // An open voice conversation owns the speaker and reads its own replies.
    if (voiceOpen || !(getGeneralPreferences().readReplies || bots.some(bot => bot.id === reply.botId && bot.autoSpeak))) return;
    const text = speechFromBlocks(reply.blocks);
    if (text) readAloud(text, { botId: reply.botId, messageId: reply.id });
  }, [snapshot?.messages, snapshot?.activeRuns, snapshot?.groupId, activeGroup, bots, voiceOpen]);

  useEffect(() => {
    // A task conversation is read once its own snapshot loads, like the main chat on open.
    if (activityView || !active || !taskThreadLoaded) return;
    // Opening a bot clears the manual unread flag so it can auto-read again.
    manuallyUnread.current.delete(active.id);
    const markVisibleBotRead = () => {
      markBotReadIfVisible(active.id);
    };
    markVisibleBotRead();
    window.addEventListener("focus", markVisibleBotRead);
    document.addEventListener("visibilitychange", markVisibleBotRead);
    return () => {
      window.removeEventListener("focus", markVisibleBotRead);
      document.removeEventListener("visibilitychange", markVisibleBotRead);
    };
  }, [active?.id, markBotReadIfVisible, taskThreadLoaded, activityView]);

  useEffect(() => {
    if (!active) return;
    const pendingJump = searchParamsRef.current.get("m");
    if (!pendingJump) {
      pinnedAroundRef.current = null;
    }
    screenRequest.current += 1;
    setScreenUrlLoadedBotId(null);
    setComputerError(null);
    setComputerErrorFromScreen(false);
    const cached = computerCacheRef.current.get(active.id);
    if (cached) {
      // Paint the last-known computer instantly; refreshThread/refreshComputerScreen
      // below still run and reconcile with fresh data in the background.
      setScreenUrl(cached.screenUrl);
      commitComputer(cached.computer);
    } else {
      setScreenUrl(null);
    }
    expandedHistoryThread.current = null;
    historyEpoch.current += 1;
    const threadKey = cachedThreadKey({ botId: active.id });
    const cachedThread = pendingJump
      ? undefined
      : (queryClient.getQueryData(threadKey) ??
        (seed?.thread?.botId === active.id ? seed.thread : undefined));
    if (cachedThread && snapshotRef.current?.botId !== active.id) commitSnapshot(cachedThread);
    const sidebarRefresh = createRefreshCoalescer(() => refreshBots());
    const snapshotRefresh = createRefreshCoalescer(() => refreshThread(active.id));
    const teammateRuns = createTeammateRunTracker();
    const routineRuns = new Set<string>();
    const abort = new AbortController();
    const historySignal = () => threadSnapshotSignal(abort.signal, CONVERSATION_HISTORY_TIMEOUT_MS);
    const loadHistory = () =>
      readConversationHistory(userId ?? null, shellSpaceId, active.id, taskScope, FIRST_HISTORY_REUSE_MS);
    setFailedThreadBotId(null);
    setLiveThreadConnection("live");
    void runThreadSubscription({
      signal: abort.signal,
      onConnection: setLiveThreadConnection,
      loadInitial: async () => {
        const primed = bootstrappedThread.current;
        bootstrappedThread.current = null;
        try {
          // Pending search jumps load the around-page separately.
          const initial = await (primed?.botId === active.id ? primed : pendingJump
            ? rpc.threads.get({ botId: active.id }, { signal: historySignal() })
            : refreshThread(active.id, abort.signal, loadHistory));
          if (taskScope && !abort.signal.aborted) setTaskThreadLoaded(true);
          return initial;
        } catch (error) {
          if (!abort.signal.aborted) setFailedThreadBotId(active.id);
          throw error;
        }
      },
      loadHead: () =>
        rpc.threads.head({ botId: active.id }, { signal: threadSnapshotSignal(abort.signal) }),
      refresh: () => refreshThread(active.id, historySignal()),
      currentSnapshot: () => snapshotRef.current,
      subscribe: (cursor, signal) =>
        rpc.threads.subscribe({ botId: active.id, cursor }, { signal }),
      beforeEvent: (event) => {
        if (isRunTerminalEvent(event) && event.runId) {
          terminalRunReceipts.current.add(event.runId);
          if (terminalRunReceipts.current.size > 100) {
            const oldest = terminalRunReceipts.current.values().next().value;
            if (oldest !== undefined) terminalRunReceipts.current.delete(oldest);
          }
        }
      },
      applyEvent: (event) => {
        observePendingSend(event);
        applyThreadEvent(event, commitSnapshot, commitComputer, snapshotRef, computerRef);
      },
      onEvent: (event, initial) => {
        if (isRunTerminalEvent(event) && event.seq > initial.cursor) window.dispatchEvent(new Event("mycellios:wallet-changed"));
        const currentBot = botsRef.current.find((bot) => bot.id === active.id);
        teammateRuns.seed(activeThreadRuns(snapshotRef.current));
        teammateRuns.observe(event);
        if (event.type === "run.started" && event.runId && event.payload.trigger === "routine") routineRuns.add(event.runId);
        notifyBrowserForEvent(
          event,
          initial.threadId,
          initial.cursor,
          true,
          currentBot?.name ?? active.name,
          currentBot?.notifyOnFinish ?? false,
          undefined,
          taskScope?.taskThreadId,
          {
            quiet: teammateRuns.quiet(event),
            taskConversation: Boolean(taskScope?.taskThreadId) && !(event.runId && routineRuns.has(event.runId)),
          },
        );
        if (event.type === "thread.cleared") {
          expandedHistoryThread.current = null;
          pinnedAroundRef.current = null;
          historyEpoch.current += 1;
        }
        if (event.type === "bot.archived") {
          void refreshBots(true).catch(() => undefined);
        } else if (
          event.type === "bot.spawned" ||
          event.type === "bot.deleted" ||
          event.type === "bot.updated" ||
          event.type === "group.created" ||
          event.type === "run.started" ||
          isRunTerminalEvent(event) ||
          event.type === "thread.cleared"
        ) {
          void sidebarRefresh.invalidate().catch(() => undefined);
        }
        if (event.type === "thread.message.created") {
          const blocks = (event.payload.blocks as Array<{ kind?: string }>) ?? [];
          if (blocks.some((block) => block.kind === "child_bot")) {
            void sidebarRefresh.invalidate().catch(() => undefined);
          }
          if (event.payload.role === "bot") markBotReadIfVisible(active.id);
        }
        if (
          isRunTerminalEvent(event) ||
          event.type === "run.waiting_input" ||
          event.type === "skill.teaching.stopped"
        ) {
          // waiting_input: reconcile ask cards if a stale post-send refresh raced SSE.
          void snapshotRefresh.invalidate().catch(() => undefined);
        } else if (isComputerStatusEvent(event)) {
          void refreshComputerScreen(active.id).catch(() => undefined);
        }
      },
    }).then(() => {
      if (!abort.signal.aborted) setFailedThreadBotId(active.id);
    });
    return () => {
      setLiveThreadConnection("live");
      sidebarRefresh.dispose();
      snapshotRefresh.dispose();
      abort.abort();
      const left = snapshotRef.current;
      if (left?.botId === active.id && !left.groupId) queryClient.setQueryData(threadKey, left);
    };
  }, [active?.id, markBotReadIfVisible, notifyBrowserForEvent, threadLoadAttempt]);

  useEffect(() => {
    if (activityView || !groupId || !activeGroup) return;
    manuallyUnread.current.delete(activeGroup.id);
    readVisibleGroups.current.delete(groupId);
    const markVisibleGroupRead = () => {
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        readVisibleGroups.current.has(groupId) ||
        // A group the user marked unread stays unread until they open it again.
        manuallyUnread.current.has(groupId)
      )
        return;
      readVisibleGroups.current.add(groupId);
      const visit = readVisit.current.visit;
      void readInOrder(`group:${groupId}`, () =>
        !manuallyUnread.current.has(groupId) && autoReadStillWanted(readVisit.current.visit, visit)
          ? rpc.threads.markRead({ groupId })
          : Promise.resolve(null),
      )
        .then((answer) => {
          if (!answer) {
            readVisibleGroups.current.delete(groupId);
            return;
          }
          captureReadBoundary(visit, answer.unreadAfterSeq);
          setGroups((current) => {
            const group = current.find((candidate) => candidate.id === groupId);
            if (!group?.unread) return current;
            return current.map((candidate) =>
              candidate.id === groupId ? { ...candidate, unread: false } : candidate,
            );
          });
        })
        .catch(() => {
          readVisibleGroups.current.delete(groupId);
        });
    };
    markVisibleGroupRead();
    window.addEventListener("focus", markVisibleGroupRead);
    document.addEventListener("visibilitychange", markVisibleGroupRead);
    const pendingJump = searchParamsRef.current.get("m");
    if (!pendingJump) {
      pinnedAroundRef.current = null;
      expandedHistoryThread.current = null;
    }
    historyEpoch.current += 1;
    const threadKey = cachedThreadKey({ groupId });
    const cachedThread = pendingJump ? undefined : queryClient.getQueryData(threadKey);
    if (cachedThread && snapshotRef.current?.groupId !== groupId) commitSnapshot(cachedThread);
    const sidebarRefresh = createRefreshCoalescer(() => refreshBots());
    const snapshotRefresh = createRefreshCoalescer(() => refreshGroupThread(groupId));
    const groupNotices = createGroupNoticeGate<ProductEvent>();
    const abort = new AbortController();
    setLiveThreadConnection("live");
    void runThreadSubscription({
      signal: abort.signal,
      onConnection: setLiveThreadConnection,
      loadInitial: () =>
        pendingJump
          ? rpc.threads.get({ groupId }, { signal: threadSnapshotSignal(abort.signal) })
          : refreshGroupThread(groupId, threadSnapshotSignal(abort.signal), cachedThread ? undefined : "recent"),
      loadHead: () => rpc.threads.head({ groupId }, { signal: threadSnapshotSignal(abort.signal) }),
      refresh: () => refreshGroupThread(groupId, threadSnapshotSignal(abort.signal)),
      currentSnapshot: () => snapshotRef.current,
      subscribe: (cursor, signal) => rpc.threads.subscribe({ groupId, cursor }, { signal }),
      applyEvent: (event) => {
        observePendingSend(event);
        applyThreadEvent(
          event,
          commitSnapshot,
          (next) => {
            if (isComputerStatusEvent(event) && event.botId !== computerBotIdRef.current) return;
            commitComputer(next);
          },
          snapshotRef,
          computerRef,
        );
      },
      onEvent: (event, initial) => {
        if (isRunTerminalEvent(event) && event.seq > initial.cursor) window.dispatchEvent(new Event("mycellios:wallet-changed"));
        // Replies wait for the group's last working turn, then the latest one alerts once.
        const gate = groupNotices(event, groupWorkStillRunning(activeThreadRuns(snapshotRef.current), event.runId));
        notifyBrowserForEvent(
          event,
          initial.threadId,
          initial.cursor,
          true,
          activeGroup.name,
          true,
          groupId,
          undefined,
          { quiet: gate.hold },
        );
        if (gate.release) {
          notifyBrowserForEvent(gate.release, initial.threadId, initial.cursor, true, activeGroup.name, true, groupId);
        }
        if (event.type === "thread.message.created" && event.payload.role === "bot") {
          readVisibleGroups.current.delete(groupId);
          markVisibleGroupRead();
        }
        if (
          event.type === "run.started" ||
          event.type === "bot.updated" ||
          event.type === "group.updated" ||
          isRunTerminalEvent(event)
        ) {
          void sidebarRefresh.invalidate().catch(() => undefined);
        }
        if (isRunTerminalEvent(event) || event.type === "run.waiting_input") {
          // waiting_input: reconcile ask cards if a stale post-send refresh raced SSE.
          void snapshotRefresh.invalidate().catch(() => undefined);
        }
      },
    });
    return () => {
      setLiveThreadConnection("live");
      sidebarRefresh.dispose();
      snapshotRefresh.dispose();
      window.removeEventListener("focus", markVisibleGroupRead);
      document.removeEventListener("visibilitychange", markVisibleGroupRead);
      abort.abort();
      const left = snapshotRef.current;
      if (left?.groupId === groupId) queryClient.setQueryData(threadKey, left);
    };
  }, [activeGroup?.id, groupId, notifyBrowserForEvent, activityView]);

  const sidebarSpaces = useMemo(
    () =>
      spaces.length > 0
        ? spaces.map((space) => ({
            ...space,
            name: space.isDefault ? t`Account` : space.name,
            ...(space.id === bootstrapMe?.spaceId ? { bots, groups, botSections } : {}),
          }))
        : bootstrapMe
          ? [
              {
                id: bootstrapMe.spaceId,
                name: t`Account`,
                isDefault: true,
                hasContent: true,
                canRename: false,
                canDelete: false,
                bots,
                groups,
                botSections,
              },
            ]
          : [],
    [bootstrapMe, botSections, bots, groups, spaces, t],
  );
  const warmConversation = useCallback(async (id: string, threadId?: string, pendingQuestion = false, spaceId = shellSpaceId) => {
    if (!userId || document.visibilityState !== "visible") return;
    const scope = threadId ? { botId: id, taskThreadId: threadId } : undefined;
    const key = spaceQueries(userId, spaceId, scope).threads.get.queryKey({ input: { botId: id } });
    const cached = queryClient.getQueryData(key);
    if (cached && (!pendingQuestion || answerableAskMessageIds(cached).size > 0)) return;
    await readConversationHistory(userId, spaceId, id, scope).catch(() => undefined);
  }, [userId, shellSpaceId]);
  // Roster rows warm only the current Space: another Space is an auth boundary
  // whose bootstrap loads first. The cache keys match this shell's own scope.
  const warmRosterChat = useCallback((spaceId: string, id: string, threadId?: string) => {
    if (spaceId === currentSpaceId) void warmConversation(id, threadId);
  }, [currentSpaceId, warmConversation]);
  const preloadRosterChats = useCallback((targets: [string, string | null][]) => {
    let cancelled = false;
    void (async () => {
      // One read at a time, behind the open chat's own history.
      for (const [id, threadId] of targets) {
        if (cancelled || document.visibilityState !== "visible") break;
        await warmConversation(id, threadId ?? undefined);
      }
    })();
    return () => { cancelled = true; };
  }, [warmConversation]);
  const warmProjectConversation = useCallback(async (id: string, threadId: string) => {
    if (currentSpaceId) await warmConversation(id, threadId, false, currentSpaceId);
  }, [currentSpaceId, warmConversation]);
  const waitingChats = JSON.stringify(bots.filter(bot => bot.status === "waiting_input" &&
    (bot.id !== active?.id || bot.waitingTaskThreadId !== taskScope?.taskThreadId))
    .slice(0, 2).map(bot => [bot.id, bot.waitingTaskThreadId ?? null]));
  useEffect(() => {
    // Prefetch only the first few pending questions, without marking them read.
    let cancelled = false;
    void (async () => {
      for (const [id, threadId] of JSON.parse(waitingChats) as [string, string | null][]) {
        if (cancelled) break;
        await warmConversation(id, threadId ?? undefined, true);
      }
    })();
    return () => { cancelled = true; };
  }, [waitingChats, warmConversation]);
  const sidebarGroups = useMemo(
    () =>
      sidebarGroupsForSpaces(query.trim() || miniSidebar || !currentSpaceId
        ? sidebarSpaces
        : sidebarSpaces.filter(item => item.id === currentSpaceId), miniSidebar ? "" : query.trim(), {
        pinned: t`Pinned`,
        unassigned: t`Unassigned`,
        space: t`Project`,
      }),
    [sidebarSpaces, query, miniSidebar, currentSpaceId, t],
  );
  const sidebarFolders = useMemo(() => sidebarSpaces.flatMap(space => sidebarFolderTree(space.botSections)
    .map(folder => ({ id: folder.id, path: sidebarSpaces.length > 1 ? `${space.name} · ${folder.path}` : folder.path }))), [sidebarSpaces]);
  const sidebarHasUnread = sidebarSpaces.some(space => space.groups.some(group => group.unread) ||
    space.bots.some(bot => bot.unread || (bot.conversations?.unread ?? 0) > 0));
  /** Mark all as read: every Space in the sidebar reads its own chats, one request per Space. */
  const markEverythingRead = useCallback(async () => {
    const unreadSpaces = sidebarSpaces.filter(space => space.groups.some(group => group.unread) ||
      space.bots.some(bot => bot.unread || (bot.conversations?.unread ?? 0) > 0));
    const results = await Promise.allSettled(unreadSpaces.map(space => rpcForSpace(space.id).threads.markAllRead({})));
    if (results.some(result => result.status === "rejected")) toast.error(t`Could not mark every chat as read. Try again.`);
    manuallyUnread.current.clear();
    setMarkedUnread(null);
    const read = new Set(unreadSpaces.filter((_, index) => results[index]?.status === "fulfilled").map(space => space.id));
    setBots(current => current.map(bot => read.has(bot.spaceId) ? { ...bot, unread: false, unreadCount: undefined,
      conversations: bot.conversations ? { ...bot.conversations, unread: 0 } : bot.conversations } : bot));
    setGroups(current => current.map(group => read.has(group.spaceId) ? { ...group, unread: false } : group));
    await refreshBots().catch(() => undefined);
  }, [sidebarSpaces, t]);
  // The Dock badge ignores the roster search box: a filter must not hide unread chats.
  const unreadChatCount = useMemo(
    () => countUnreadChats(sidebarGroupsForSpaces(sidebarSpaces, "")),
    [sidebarSpaces],
  );
  useDesktopBadge(userId ? unreadChatCount : 0);

  const spaceSwitchRequest = useRef(0);
  useEffect(
    () => () => {
      // A switch still loading when this shell goes away (another page, or a
      // newer switch) must not pull the user back to its space afterwards.
      spaceSwitchRequest.current += 1;
    },
    [],
  );
  const openSpaceChat = useCallback(
    (spaceId: string, path: string, fromActivity = false) => {
      setMobileSidebarOpen(false);
      const request = ++spaceSwitchRequest.current;
      const previousEffective = selectedSpaceId() ?? bootstrapMe?.spaceId;
      const destination = new URL(path, window.location.origin);
      const target = initialBootstrapTarget(destination.pathname, false);
      const taskThreadId = destination.searchParams.get("task");
      const destinationTask = taskThreadId && target?.botId
        ? { botId: target.botId, taskThreadId } : undefined;
      // Persist the active space (including primary) so voice/RPC headers match the chat.
      if (previousEffective === spaceId) {
        if (!selectSpace(spaceId)) return;
        const state = seedStateRef.current;
        if (state?.me && target?.botId) {
          const { chat: _chat, me, ...lists } = state;
          if (shellSpaceId === null && me.spaceId === spaceId) {
            // An implicit primary Space becomes explicit on the first roster click.
            const input = { botId: target.botId };
            const cached = queryClient.getQueryData(
              spaceQueries(userId ?? null, null, destinationTask).threads.get.queryKey({ input }),
            );
            if (cached) {
              queryClient.setQueryData(
                spaceQueries(userId ?? null, spaceId, destinationTask).threads.get.queryKey({ input }),
                current => current ?? cached,
              );
            }
          }
          primeConversationSeed(userId ?? null, spaceId, { ...lists, me }, target.botId, destinationTask);
          const chatRoute = !["view", "m", "draft", "noticeSpace", "taskSpace"].some(
            (param) => destination.searchParams.has(param),
          );
          if (chatRoute && userId && userId === me.userId && me.spaceId === spaceId) {
            const input = { botId: target.botId };
            const key = spaceQueries(userId, spaceId, destinationTask).threads.get.queryKey({ input });
            if (!queryClient.getQueryData(key)) {
              void readConversationHistory(userId, spaceId, target.botId, destinationTask).catch(() => undefined);
            }
            if (!destinationTask) {
              warmRememberedConversation(userId, spaceId, target.botId);
            }
          }
        }
        navigate(path, { state: { conversationSwitch: true, fromActivity } });
        return;
      }
      const reload = () => {
        if (selectSpace(spaceId)) window.location.assign(appPath(path));
      };
      // Another space is an auth boundary: its bootstrap is loaded first, under that
      // space's header, then the shell remounts so none of this space's state survives.
      // A call in progress, or a page outside the shell, still reloads.
      if (!target || getCallSnapshot()) {
        reload();
        return;
      }
      const startedAt = window.location.pathname;
      const decision = () =>
        spaceSwitchDecision(
          request === spaceSwitchRequest.current,
          startedAt,
          window.location.pathname,
          Boolean(getCallSnapshot()),
        );
      const current = () => decision() !== "abandon";
      // A space visited before opens at once with what it showed then, refreshing behind it.
      const cached = queryClient.getQueryData(spaceSeedKey(userId ?? null, spaceId));
      const primed = primeSpaceBootstrap(spaceId, target.botId, cached);
      const remount = (seed: AppBootstrap) =>
        remountShellForSpace(() => {
          const action = decision();
          if (action !== "commit") {
            discardPrimedBootstrap(primed);
            if (action === "reload") {
              // Leave the view-transition update before starting a full navigation.
              window.setTimeout(() => {
                if (current()) reload();
              }, 0);
            }
            return false;
          }
          if (!selectSpace(spaceId)) {
            discardPrimedBootstrap(primed);
            return false;
          }
          if (destinationTask) {
            primeConversationSeed(userId ?? null, spaceId, seed, destinationTask.botId, destinationTask);
          }
          // Playback belongs to the conversation being left.
          speaker.stop();
          navigate(path, destinationTask ? { state: { conversationSwitch: true } } : undefined);
          return true;
        });
      if (cached) {
        remount(cached);
        return;
      }
      primed.then(
        (bootstrap) => {
          if (!current()) {
            discardPrimedBootstrap(primed);
            return;
          }
          // A call started while the bootstrap loaded belongs to this space.
          if (getCallSnapshot()) {
            discardPrimedBootstrap(primed);
            reload();
            return;
          }
          remount(bootstrap);
        },
        () => {
          discardPrimedBootstrap(primed);
          if (current()) reload();
        },
      );
    },
    [bootstrapMe?.spaceId, navigate, shellSpaceId, userId],
  );
  function startNewChat() {
    setOverlay(null);
    setCreateMenuOpen(false);
    if (directAllowed) return openDirect();
    const target = !inGroup && active?.spaceId === currentSpaceId ? active : bots.find(bot => bot.spaceId === currentSpaceId);
    if (target) openSpaceChat(target.spaceId, `/app/${encodeURIComponent(target.id)}?draft=1`);
    else setCreateBotOpen(true);
  }
  useNewChatHotkey(initialBotsLoaded, startNewChat);
  const flushBotOrder = useCallback(async () => {
    if (savingBotOrderRef.current) return;
    savingBotOrderRef.current = true;
    try {
      while (pendingBotOrderRef.current) {
        const botIds = pendingBotOrderRef.current;
        pendingBotOrderRef.current = null;
        try {
          await rpc.bots.reorder({ botIds });
        } catch {
          // Keep a newer order queued during this failed save; only roll back
          // when nothing else is pending.
          if (pendingBotOrderRef.current === null) {
            await refreshBots(false, true).catch(() => undefined);
          }
        }
      }
    } finally {
      savingBotOrderRef.current = false;
      // A reorder may have arrived while saving=true and returned early.
      if (pendingBotOrderRef.current) {
        void flushBotOrder();
      }
    }
  }, [refreshBots]);
  const reorderRosterBot = useCallback(
    (sourceId: string, targetId: string, groupBotIds: string[]) => {
      if (!groupBotIds.includes(sourceId) || !groupBotIds.includes(targetId)) return;
      const current = botsRef.current;
      const reordered = reorderBotTo(current, sourceId, targetId);
      if (reordered === current) return;
      const next = [...reordered];
      botOrderEpochRef.current += 1;
      botsRef.current = next;
      setBots(next);
      pendingBotOrderRef.current = next.map((bot) => bot.id);
      void flushBotOrder();
    },
    [flushBotOrder],
  );
  // Drags only act on bots of the active space; other spaces are read-only here.
  const draggedBot = draggedBotId ? bots.find((bot) => bot.id === draggedBotId) : undefined;
  const rosterDropAction = useCallback(
    (target: RosterDropTarget, sameList: boolean) =>
      draggedBot ? resolveRosterDrop({ dragged: draggedBot, target, sameList }) : null,
    [draggedBot],
  );
  const applyRosterDrop = useCallback(
    (target: RosterDropTarget, sameList: boolean, groupBotIds: string[]) => {
      const action = rosterDropAction(target, sameList);
      setDraggedBotId(null);
      setRosterDropKey(null);
      if (!action || !draggedBot) return;
      setSendError(null);
      if (action.action === "reorder") {
        reorderRosterBot(draggedBot.id, action.targetBotId, groupBotIds);
        return;
      }
      const request =
        action.action === "move"
          ? rpc.bots.update({ botId: draggedBot.id, sectionId: action.sectionId })
          : rpc.groups.update({
              groupId: action.groupId,
              botIds: action.botIds,
              expectedBotIds: action.botIds.filter((id) => id !== draggedBot.id),
            });
      void request
        .then(async () => {
          await refreshBots();
          if (action.action === "join" && activeGroupId.current === action.groupId) {
            await refreshGroupThread(action.groupId);
          }
        })
        .catch((error) => {
          setSendError(errorText(error, t`Could not save`));
          void refreshBots().catch(() => undefined);
        });
    },
    [draggedBot, refreshBots, reorderRosterBot, rosterDropAction, t],
  );
  const spaceQuery = query.trim();
  const showSpaceSearch = !activityMode && spaceQuery.length > 0;

  useEffect(() => {
    if (!showSpaceSearch) {
      setSearchHits([]);
      setSearchLoading(false);
      return;
    }
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      setSearchLoading(true);
      void rpc.search
        .query({ q: spaceQuery, ...(searchFilter === "all" ? {} : { filter: searchFilter }) })
        .then((result) => {
          if (!abort.signal.aborted) setSearchHits(result.hits);
        })
        .catch(() => {
          if (!abort.signal.aborted) setSearchHits([]);
        })
        .finally(() => {
          if (!abort.signal.aborted) setSearchLoading(false);
        });
    }, 200);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [showSpaceSearch, spaceQuery, searchFilter]);

  const searchSpace = useCallback(
    (q: string, filter: SearchFilter, offset?: number) =>
      rpc.search.query({ q, ...(filter === "all" ? {} : { filter }), ...(offset ? { offset } : {}) }),
    [],
  );
  const globalSearchSettings = useMemo(
    () =>
      ([
        ["general", t`General`],
        ["agents", t`Micos`],
        ["models", t`Models`],
        ["notifications", t`Notifications`],
        ["voice", t`Voice`],
        ["confirmations", t`Approvals`],
        ["space-mcp", "MCP"],
        ["memory", t`Memory`],
        ["profile", t`Profile`],
        ["billing", t`Billing`],
        ["usage", t`Usage`],
        ["api-keys", t`API keys`],
        ["api-plan", t`API subscription`],
        ["api-usage", t`API usage`],
        ["transfer", t`Transfer`],
        ["mobile", t`Mobile connection`],
        ["app-behavior", t`Application behavior`],
        ["dynamic-island", t`Mycellios Island`],
        ["agent-dock", t`Mico dock`],
        ["computer", t`Computer use`],
        ["updates", t`Updates`],
      ] as const).map(([id, label]) => ({ id, label, keywords: settingsKeywords[id] })),
    [t],
  );

  async function jumpToSearchHit(hit: SearchHit) {
    setQuery("");
    setSearchHits([]);
    const params = new URLSearchParams();
    // A message in one of the Mico's side conversations opens that conversation.
    if (hit.botId && hit.taskThreadId) params.set("task", hit.taskThreadId);
    if (hit.messageId) params.set("m", hit.messageId);
    if (hit.routineId) params.set("routine", hit.routineId);
    navigate({
      pathname: hit.groupId ? `/app/g/${hit.groupId}` : `/app/${hit.botId}`,
      search: params.toString() ? `?${params.toString()}` : undefined,
    });
  }

  /** "missing" when the conversation no longer has the message; "stale" when a newer jump or switch won. */
  async function jumpToMessage(target: { botId?: string; groupId?: string; messageId: string }): Promise<"found" | "missing" | "stale"> {
    const threadTarget = searchHitThreadTarget(target);
    const epoch = historyEpoch.current;
    jumpGeneration.current += 1;
    const jumpId = jumpGeneration.current;
    const [snap, page] = await Promise.all([
      rpc.threads.get(threadTarget),
      rpc.threads.messages({ ...threadTarget, around: { messageId: target.messageId } }),
    ]);
    // The epoch check drops a jump that raced a conversation clear (or a bot switch): applying
    // the fetched page would pin deleted messages that every later refresh keeps restoring.
    // jumpId drops an older jump that finished after a newer click.
    if (epoch !== historyEpoch.current || jumpId !== jumpGeneration.current) return "stale";
    if (target.groupId && activeGroupId.current !== target.groupId) return "stale";
    if (target.botId && activeBotId.current !== target.botId) return "stale";
    // A reply folded under its peer marker counts: the transcript expands the marker to show it.
    const pageTranscript = foldPeerReplies(page.messages, { includePeerReceipts: true });
    // A relay's dropped marker (e.g. a search hit) lands on its "Messaged X" receipt.
    const messageId = jumpTargetId(pageTranscript, target.messageId);
    const targetInPage =
      pageTranscript.markerOf.has(messageId) ||
      pageTranscript.messages.some((message) => message.id === messageId);
    expandedHistoryThread.current = targetInPage ? page.threadId : null;
    pinnedAroundRef.current = targetInPage
      ? {
          ...threadTarget,
          messageId,
          threadId: page.threadId,
          messages: page.messages,
          olderCursor: page.olderCursor,
        }
      : null;
    if (targetInPage) initiallyScrolledThread.current = page.threadId;
    commitSnapshot({
      ...snap,
      messages: targetInPage ? page.messages : snap.messages,
      olderCursor: targetInPage ? page.olderCursor : snap.olderCursor,
    });
    if (threadTarget.botId) {
      commitComputer(snap.computer ?? null);
      // Don't block parent-scroll on routines metadata; a list failure must not abort the jump.
      void fetchFresh(
        queryClient,
        queries.routines.list.queryOptions({ input: { botId: threadTarget.botId } }),
      )
        .then((routines) => {
          if (epoch !== historyEpoch.current || jumpId !== jumpGeneration.current) return;
          if (activeBotId.current !== threadTarget.botId) return;
          setRoutines(routines);
          setRoutinesBotId(threadTarget.botId);
        })
        .catch(() => undefined);
    } else {
      commitComputer(null);
      setRoutines([]);
      setRoutinesBotId(null);
    }
    if (targetInPage) {
      // The transcript owns the scroll: it retries until the pinned row is
      // mounted and unfollows the tail, so live commits cannot cancel it.
      setScrollRequest({ messageId, nonce: jumpId });
    } else {
      window.requestAnimationFrame(() => {
        if (epoch !== historyEpoch.current || jumpId !== jumpGeneration.current) return;
        const element = messageScroll.current;
        if (element) {
          element.scrollTop = element.scrollHeight;
          initiallyScrolledThread.current = page.threadId;
        }
      });
    }
    return targetInPage ? "found" : "missing";
  }
  /** A jump from a link (search, pin, notification) says so when the message is gone. */
  const reportMissingJump = (result: "found" | "missing" | "stale") => {
    if (result === "missing") toast.error(t`That message is no longer in this conversation.`);
  };

  // The routine panel copies a routine's data into local draft state at click time
  // rather than deriving it from `active`, so it goes stale across a bot switch —
  // without this, Save on bot B could silently update bot A's routine.
  useEffect(() => {
    resetRoutineTarget();
    setPanelState((current) => (current === "routine" ? null : current));
  }, [active?.id]);

  useEffect(() => {
    const messageId = searchParams.get("m");
    const routineId = searchParams.get("routine");
    if (inGroup && groupId && messageId) {
      void jumpToMessage({ groupId, messageId }).then(reportMissingJump, () => reportMissingJump("missing")).finally(() => {
        // Keep expandedHistoryThread; only strip the jump URL so refresh does not remount.
        const next = new URLSearchParams(searchParams);
        next.delete("m");
        setSearchParams(next, { replace: true });
      });
      return;
    }
    if (!active) return;
    const routineLink = routineId
      ? routineLinkTarget(routineId, routinesBotId === active.id ? routines : null)
      : null;
    if (routineLink) {
      // Calendar and search links open the same editor as the computer panel and Routines page.
      if (routineLink === "missing") setPanel("computer");
      else startRoutine(routineLink.routine);
      const next = new URLSearchParams(searchParams);
      next.delete("routine");
      setSearchParams(next, { replace: true });
    }
    if (messageId) {
      void jumpToMessage({ botId: active.id, messageId }).then(reportMissingJump, () => reportMissingJump("missing")).finally(() => {
        const next = new URLSearchParams(searchParams);
        next.delete("m");
        setSearchParams(next, { replace: true });
      });
    }
  }, [active?.id, groupId, inGroup, routines, routinesBotId, searchParams, setSearchParams]);
  const activeSnapshot = inGroup
    ? snapshot?.groupId === groupId
      ? snapshot
      : null
    : snapshot?.botId === active?.id && (!taskScope || snapshot?.threadId === taskScope.taskThreadId)
      ? snapshot
      : active && !searchParams.has("m")
        ? queryClient.getQueryData(cachedThreadKey({ botId: active.id })) ?? null
        : null;
  // Desktop keeps the recent text of side conversations opened in the account's default Space
  // (never a shared Space, where membership can end) to paint them while their history loads.
  const desktopHistorySaved = useRef<string | undefined>(undefined);
  const currentAccountSpaceId = currentSpaceId && spaces.some(space => space.id === currentSpaceId && space.isDefault)
    ? currentSpaceId : null;
  const desktopHistoryScope = useMemo(() => userId && bootstrapMe?.userId === userId && currentAccountSpaceId &&
    taskScope && !guestMode && desktopBridge()?.conversationHistory
    ? { userId, spaceId: currentAccountSpaceId, botId: taskScope.botId, threadId: taskScope.taskThreadId } : null,
  [bootstrapMe?.userId, currentAccountSpaceId, guestMode, taskScope, userId]);
  const desktopHistoryRunActive = Boolean(activeSnapshot?.run &&
    !["completed", "failed", "cancelled"].includes(activeSnapshot.run.status));
  useEffect(() => {
    const scope = desktopHistoryScope;
    const history = desktopBridge()?.conversationHistory;
    if (!scope || !history || searchParams.has("m") || activeSnapshot?.threadId !== scope.threadId ||
      activeSnapshot.botId !== scope.botId || activeSnapshot.groupId) return;
    // The authorized snapshot has arrived: it replaces any saved text on screen.
    clearLocalConversationText(scope);
    // Save settled text only, never every streamed delta.
    if (desktopHistoryRunActive) return;
    const recent = recentConversationText(activeSnapshot.messages);
    const serialized = JSON.stringify([scope, recent]);
    if (serialized === desktopHistorySaved.current) return;
    const timer = window.setTimeout(() => {
      desktopHistorySaved.current = serialized;
      void history.save(scope, recent).catch(() => {
        if (desktopHistorySaved.current === serialized) desktopHistorySaved.current = undefined;
      });
    }, 1_000);
    return () => window.clearTimeout(timer);
  }, [activeSnapshot, desktopHistoryRunActive, desktopHistoryScope, searchParams]);
  const localConversationText = useLocalConversationText(
    !activeSnapshot && !searchParams.has("m") ? desktopHistoryScope : null,
  );
  // A group's voice conversation opens on its lead; each member that answers then speaks.
  const groupVoiceTarget = useMemo(() => {
    if (!activeGroup) return null;
    const members = activeSnapshot?.members?.length ? activeSnapshot.members : activeGroup.members;
    const lead = groupVoiceMember(members, activeGroup.leadBotId);
    return lead ? { id: lead.botId, name: lead.name, color: lead.color,
      group: { id: activeGroup.id, name: activeGroup.name, members, leadBotId: activeGroup.leadBotId } } : null;
  }, [activeGroup, activeSnapshot?.members]);
  const readingFirstHistory = !newConversation && !searchParams.has("view") && !activeSnapshot && Boolean(
    inGroup ? activeGroup : active && failedThreadBotId !== active.id,
  );
  useLayoutEffect(() => {
    if (readingFirstHistory) return prioritizeChatHistory();
  }, [readingFirstHistory, active?.id, groupId, taskScope?.taskThreadId]);
  const pendingSendScope = JSON.stringify([userId, currentSpaceId]);
  const {
    visible: pendingMessages, all: allPendingSends, begin: beginPendingSend, accept: acceptPendingSend,
    observe: observePendingSend, remove: removePendingSend, sendMotion,
  } = usePendingThreadSends(pendingSendScope, activeSnapshot);
  // A new conversation's first message, shown while the conversation is created.
  const [draftSend, setDraftSend] = useState<{ scope: string; botId: string; nonce: string; text: string; attachments: string[]; startedAt: number; origin?: SendOrigin } | null>(null);
  // ...and once it exists, while its history loads.
  const loadingTaskSends = useMemo(() => taskScope
    ? allPendingSends.filter(send => send.scope === pendingSendScope && send.threadId === taskScope.taskThreadId)
    : [], [allPendingSends, pendingSendScope, taskScope]);
  // Keep the armed reply even when its parent leaves the loaded page: the
  // server resolves a paged-out target and degrades a deleted one to a plain
  // reply instead of failing the send.
  const activeReplyTarget = replyTarget;
  const activeReplyQuote = replyTarget ? replyQuote : null;
  const clearReply = useCallback(() => {
    setReplyTarget(null);
    setReplyQuote(null);
  }, []);
  const messageToolThreadId = activeSnapshot?.threadId;
  useEffect(() => setMobileMessageTool(null), [messageToolThreadId, isMobileSidebar]);
  const pinTarget = useMemo(() => inGroup && groupId ? {groupId}
    : active ? {botId:active.id,...(taskScope?.taskThreadId?{taskThreadId:taskScope.taskThreadId}:{})} : null,
    [inGroup,groupId,active?.id,taskScope?.taskThreadId]);
  const messagePins = useMessagePins(rpc,JSON.stringify([userId,shellSpaceId,pinTarget]),pinTarget,
    taskScope && activeSnapshot?.threadId!==taskScope.taskThreadId ? undefined : activeSnapshot?.threadId);
  /** A pin from another of this Mico's conversations: restore it if archived, open it, then jump. */
  const openPinnedConversation = useCallback(async (pin: MicoMessagePin) => {
    const botId = activeBotId.current;
    if (!botId) return;
    try {
      if (pin.taskThreadId && pin.archived) await rpc.development.restore({ botId, taskThreadId: pin.taskThreadId });
    } catch (error) {
      toast.error(errorText(error, t`The pinned message could not be opened.`));
      return;
    }
    const params = new URLSearchParams();
    if (pin.taskThreadId) params.set("task", pin.taskThreadId);
    params.set("m", pin.messageId);
    setMobileSidebarOpen(false);
    navigate({ pathname: `/app/${encodeURIComponent(botId)}`, search: `?${params}` });
  }, [navigate, rpc, t]);
  const currentRuns = activeThreadRuns(activeSnapshot);
  const waitingForAnswer = currentRuns.some(run => run.status === "waiting_input");
  const answerableAskIds = useMemo(() => answerableAskMessageIds(activeSnapshot), [activeSnapshot]);
  const composerQuestionId = activeSnapshot?.messages.findLast(message => answerableAskIds.has(message.id))?.id;
  // A pending answer focus belongs to one chat only.
  const cancelAnswerFocus = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelAnswerFocus.current?.(), [pcAwayChatKey, groupId]);
  // A stale Activity link must not jump to a later request after the user has moved on.
  useEffect(() => {
    if (!activityIntent(searchParams)) return;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      next.delete("respond");
      next.delete("run");
      setSearchParams(next, { replace: true, state: locationState });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [searchParams, setSearchParams, locationState]);
  useEffect(() => {
    const intent = activityIntent(searchParams);
    // Never act on another Mico's chat while the route's own one is not there.
    if (!intent || inGroup || !activeSnapshot || (botId && active?.id !== botId)) return;
    const target = activityTarget(activeSnapshot, intent, answerableAskIds);
    // Wait for the pending card to arrive if a roster refresh preceded its message.
    if (target.type === "wait") return;
    const next = new URLSearchParams(searchParams);
    next.delete("respond");
    next.delete("run");
    if (target.type === "message") {
      // The card is already in this transcript. An around-page jump would fetch
      // the same history again and could block scrolling to the pending question.
      const rowId = jumpTargetId(transcriptRef.current, target.messageId);
      // A cached question can render before the initial scroll to the latest message.
      initiallyScrolledThread.current = activeSnapshot.threadId;
      setScrollRequest({ messageId: rowId, nonce: ++jumpGeneration.current });
      if (target.answer) {
        cancelAnswerFocus.current?.();
        // The composer answers only the latest question, so it stands in for that one alone.
        cancelAnswerFocus.current = focusAnswerWhenReady(rowId,
          target.messageId === composerQuestionId ? '[data-testid="composer-bar"] textarea' : null);
      }
    }
    setSearchParams(next, { replace: true, state: locationState });
  }, [searchParams, inGroup, botId, active?.id, activeSnapshot, answerableAskIds, composerQuestionId, setSearchParams, locationState]);
  const dismissableAskIds = useMemo(
    () => dismissableAskMessageIds(activeSnapshot, userId),
    [activeSnapshot, userId],
  );
  const workingRuns = currentRuns.filter((run) => isRunWorking(run.status));
  const transcriptRunning = workingRuns.length > 0;
  // "Working in another conversation" explains a wait here only: once this conversation has its
  // answer, the Mico's other work (a routine, another conversation) is shown by the sidebar.
  const awaitingReply = useMemo(() => {
    const messages = activeSnapshot?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const role = messages[index]!.role;
      if (role === "user") return true;
      if (role === "bot") return false;
    }
    return pendingMessages.length > 0;
  }, [activeSnapshot?.messages, pendingMessages.length]);
  const composerRunning = currentRuns.some((run) => isActive(run.status));
  const suggestNext = useNextPromptPreference(userId);
  const promptRequest = suggestNext && !guestMode && !newConversation &&
    !composerRunning && !waitingForAnswer && !answerableAskIds.size && !pendingMessages.length
    ? nextPromptRequest(activeSnapshot, pendingSendScope,
        groupId ? { groupId } : active ? { botId: active.id } : null, taskScope?.taskThreadId)
    : null;
  const runError = threadRunError(activeSnapshot, dismissedRunErrorIds);
  const displayedRunError = !sendError ? runError : null;
  const displayedRunErrorId = displayedRunError ? (activeSnapshot?.run?.id ?? null) : null;
  const failedRunMessage = displayedRunErrorId
    ? activeSnapshot?.messages.find((message) => message.role === "user" && message.runId === displayedRunErrorId)
    : undefined;
  // A deploy drains the backend mid-turn. Retry the same saved turn a few
  // times with backoff instead of leaving a permanent error; the API still
  // refuses a retry once the turn produced output or actions.
  const retryFailedRunRef = useRef<(options?: { silent?: boolean }) => Promise<void>>(
    async () => undefined,
  );
  useEffect(() => {
    if (!displayedRunErrorId || !displayedRunError) return;
    if (normalizeRunError(displayedRunError).kind !== "maintenance") return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (cancelled || attempt >= 3) return;
      const delay = [10_000, 30_000, 60_000][attempt] ?? 60_000;
      timer = setTimeout(async () => {
        if (cancelled) return;
        attempt += 1;
        await retryFailedRunRef.current({ silent: true });
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [displayedRunError, displayedRunErrorId]);
  const failedRun = displayedRunErrorId ? activeSnapshot?.run : null;
  const ownedFailedRun = failedRun && (!failedRun.userId || failedRun.userId === userId) &&
    (!taskScope || failedRun.threadId === taskScope.taskThreadId);
  const failedBot = ownedFailedRun
    ? (inGroup ? bots.find(bot => bot.id === failedRun.botId) : active?.id === failedRun.botId ? active : undefined)
    : undefined;
  const canChangeFailedModel = failedBot && (!failedBot.agentEngine || failedBot.agentEngine === "pi");
  const failedRunCredentials = useQuery({
    ...queries.models.credentials.queryOptions(),
    enabled: Boolean(canChangeFailedModel && failedRun?.modelProvider && failedRun.modelId),
  });
  const matchingConnections = failedRun && failedBot
    ? failedRunCredentials.data?.filter(credential =>
        credential.provider === failedRun.modelProvider &&
        (credential.modelId === failedRun.modelId ||
          (failedRun.modelId && credential.enabledModelIds?.includes(failedRun.modelId))),
      )
    : undefined;
  const failedProviderLabel = matchingConnections?.length === 1 ? matchingConnections[0]?.label : undefined;
  async function saveChatModel(botId: string, patch: ChatModelPatch) {
    const updated = await rpc.bots.update({ botId, ...patch });
    setBots(current => current.map(bot => bot.id === updated.id ? updated : bot));
    await refreshBots().catch(() => undefined);
  }
  const handleRunErrorPresented = useCallback((runId: string) => {
    rememberSeenRunErrorId(runId);
  }, []);
  const transcript = useMemo(
    () => foldPeerReplies(activeSnapshot?.messages ?? [], { includePeerReceipts: true }),
    [activeSnapshot?.messages],
  );
  const transcriptRef = useRef(transcript);
  useLayoutEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);
  const lead = currentAccountSpaceId ? defaultTeamLead(bots) : undefined;
  const waitingForModel = Boolean(bootstrapMe?.needsModel && !guestMode && !inGroup && active && usesMainModel(active));
  const pendingTeam = waitingForModel && bootstrapMe && active && userId === bootstrapMe.userId &&
    currentSpaceId === bootstrapMe.spaceId && active.spaceId === currentSpaceId
    ? { userId, spaceId: bootstrapMe.spaceId, leadId: lead?.id ?? active.id } : null;
  const onFreeSetupReady = useCallback((me: Me) => {
    setBootstrapMe(current => current?.userId === me.userId && current.spaceId === me.spaceId ? me : current);
    queryClient.setQueryData(queries.me.queryKey(), me);
    void queryClient.invalidateQueries({ queryKey: queries.models.credentials.queryKey() });
  }, [queries]);
  const connectedFailure = Boolean(!newConversation && !inGroup && !guestMode && !taskScope && failedBot &&
    failedRun?.trigger !== "routine" && failedFreeModel(failedBot, bootstrapMe?.defaultModel, failedRun?.modelId));
  const deviceSetup = useDeviceSetup(rpc, bootstrapMe,
    (pendingTeam || connectedFailure) && !taskScope && !guestMode && !inGroup && active && !active.archivedAt &&
    active.spaceId === bootstrapMe?.spaceId && userId === bootstrapMe?.userId && overlay?.kind !== "settings" ? active : null,
    saveChatModel);
  const freeSetup = useFreeSetup(rpc, pendingTeam, deviceSetup.busy || overlay?.kind === "settings", onFreeSetupReady, Boolean(lead && !taskScope), bootstrapMe);
  useChatWelcome(rpc, bootstrapMe, active, Boolean(
    !inGroup && !taskScope && active && !active.archivedAt && activeSnapshot && !activeSnapshot.run &&
    activeSnapshot.olderCursor == null && pendingMessages.length === 0 &&
    !activeSnapshot.messages.some((message) => message.role === "user" || message.role === "bot")
  ), refreshBots);
  const transcriptArtifactTarget = useMemo<ArtifactTarget>(
    () => (inGroup ? { groupId: groupId ?? "" } : { botId: active?.id ?? "" }),
    [active?.id, groupId, inGroup],
  );
  const transcriptMembers = activeSnapshot?.members ?? activeGroup?.members;
  const resolveTranscriptBot = useCallback(
    (botId: string) => {
      const bot = bots.find((candidate) => candidate.id === botId);
      if (bot) return bot;
      return transcriptMembers?.find((member) => member.botId === botId);
    },
    [bots, transcriptMembers],
  );
  const workingBots: GroupAvatarMember[] = workingRuns.map((run) => {
    const bot = resolveTranscriptBot(run.botId);
    return {
      botId: run.botId,
      color: bot?.color ?? FALLBACK_BOT_COLOR,
      name: bot?.name,
      status: run.status,
    };
  });
  const resolveTranscriptMemberName = useCallback(
    (botId: string | undefined) => memberName(transcriptMembers, botId),
    [transcriptMembers],
  );
  const replyTargetName = activeReplyTarget
    ? activeReplyTarget.role === "user"
      ? t`You`
      : (resolveTranscriptMemberName(activeReplyTarget.botId) ?? active?.name ?? t`Bot`)
    : undefined;
  const routineMentions = useMemo(
    () => routineMentionOptions(userId ?? null, shellSpaceId),
    [userId, shellSpaceId],
  );
  const { data: routineRows } = useQuery({ ...routineMentions, enabled: false });
  const loadMentionRoutines = useCallback(() => {
    if (userId && !newConversation) void queryClient.fetchQuery(routineMentions).catch(() => undefined);
  }, [userId, newConversation, routineMentions]);
  const mentionRoutines = useMemo(
    () => {
      const names = new Map(bots.map(bot => [bot.id, bot.name]));
      return (routineRows ?? []).flatMap(routine => {
        const botName = names.get(routine.botId);
        return botName === undefined ? [] : [{ ...routine, botName }];
      });
    },
    [bots, routineRows],
  );
  const composerConnections = useQuery({
    queryKey: [...queries.connections.catalog.queryKey({ input: {} }), "with-connections"],
    // The catalog call reconciles connection rows, so list them after it.
    queryFn: async () => {
      const catalog = await rpc.connections.catalog({}).catch(() => null);
      const connections = await rpc.connections.list().catch(() => null);
      return { catalog, connections };
    },
    enabled: initialBotsLoaded,
  });
  // Apps can change in the integrations overlay; leaving it refreshes what the composer offers.
  const integrationsOpen = overlay?.kind === "integrations";
  const wasIntegrationsOpen = useRef(integrationsOpen);
  useEffect(() => {
    if (wasIntegrationsOpen.current && !integrationsOpen) {
      void queryClient.invalidateQueries({ queryKey: queries.connections.key() });
    }
    wasIntegrationsOpen.current = integrationsOpen;
  }, [integrationsOpen, queries]);
  // A changed roster refreshes connection data too, as it did before it was cached.
  const mentionBotsKey = useMemo(
    () => bots.map((bot) => `${bot.id}:${bot.name}`).join(","),
    [bots],
  );
  // Once per account and Space on this PC: idle This PC Micos move once to a CLI signed in here.
  const localEngineAdoption = useRef<string | null>(null);
  useEffect(() => {
    const scope = initialBotsLoaded && userId && bootstrapMe?.spaceId ? `${userId}:${bootstrapMe.spaceId}` : null;
    if (!scope || !desktopBridge() || localEngineAdoption.current === scope) return;
    localEngineAdoption.current = scope;
    // An older server has no such call; nothing moves then.
    void Promise.resolve().then(() => rpc.bots.adoptLocalEngine())
      .then(({ adopted }) => adopted.length ? refreshBots() : undefined)
      .catch(() => undefined);
  }, [initialBotsLoaded, userId, bootstrapMe?.spaceId, rpc, refreshBots]);
  const connectionsRoster = useRef<string | null>(null);
  useEffect(() => {
    if (!initialBotsLoaded) return;
    const previous = connectionsRoster.current;
    connectionsRoster.current = mentionBotsKey;
    if (previous !== null && previous !== mentionBotsKey) void composerConnections.refetch();
  }, [initialBotsLoaded, mentionBotsKey]);
  const [footerLogos, setFooterLogos] = useState(() =>
    connectedAppMarksOf(composerConnections.data),
  );
  useEffect(() => {
    if (composerConnections.data?.catalog && composerConnections.data.connections) {
      setFooterLogos(connectedAppMarksOf(composerConnections.data));
    }
  }, [composerConnections.data]);
  const mentionConnectors = useMemo(() => {
    const { catalog, connections } = composerConnections.data ?? {};
    if (bots.length === 0) return [];
    const connected = connections?.filter((row) => row.status === "connected") ?? [];
    const options: Array<{
      id: string;
      name: string;
      authStatus: "connected" | "needs_auth";
      connectionId?: string;
    }> = connected.map((row) => ({
      id: row.id,
      name: row.displayName,
      authStatus: "connected" as const,
      connectionId: row.id,
    }));
    for (const item of catalog ?? []) {
      if (item.connected || item.noAuth) continue;
      if (
        connected.some(
          (row) =>
            row.provider.toLowerCase() === item.slug.toLowerCase() ||
            row.displayName.toLowerCase() === item.name.toLowerCase(),
        )
      ) {
        continue;
      }
      options.push({
        id: `catalog:${item.connectorId}:${item.slug}`,
        name: item.name,
        authStatus: "needs_auth",
      });
    }
    return options;
  }, [bots.length, composerConnections.data]);
  const conversationScope = active && !inGroup ? JSON.stringify([userId, shellSpaceId, active.id]) : undefined;
  const conversationRows = useConversationRows(conversationScope);
  const conversationTabState = useConversationTabs(conversationScope ?? "");
  const besideConversations = useBeside(conversationScope);
  // The Mico's tabs keep its list fresh; until it loads, the roster's summary stands in.
  const conversationsWaiting = !active || inGroup ? 0
    : conversationRows.length ? waitingConversations(conversationRows) : (active.conversations?.waiting ?? 0);
  // A conversation opened in the chat, archived or deleted leaves the side panel.
  useEffect(() => {
    if (!conversationScope || !conversationRows.length) return;
    updateBeside(conversationScope, state => pruneBeside(state, id => id !== taskScope?.taskThreadId &&
      conversationRows.some(row => row.threadId === id && !isClosedConversation(row) && !row.deleteAfter)));
  }, [conversationScope, conversationRows, taskScope?.taskThreadId]);
  const besideClients = useRef(new Map<string, RpcClient>());
  /** One immutable client per conversation beside the chat, bound to it alone. */
  const besideClient = useCallback((botId: string, threadId: string) => {
    const key = JSON.stringify([shellSpaceId, botId, threadId]);
    let client = besideClients.current.get(key);
    if (!client) {
      client = createSpaceRpc(shellSpaceId, { botId, taskThreadId: threadId });
      besideClients.current.set(key, client);
    }
    return client;
  }, [shellSpaceId]);
  const currentConversation = taskScope ? conversationRows.find(row => row.threadId === taskScope.taskThreadId) : undefined;
  const mentionThreads = useMemo(() => active && !inGroup ? conversationRows
    .filter(row => row.title && row.threadId !== taskScope?.taskThreadId && !isClosedConversation(row) &&
      (!row.kind || row.kind === "conversation" || row.startedBy === "agent"))
    .map(row => ({ id: row.threadId, name: row.title, botId: active.id })) : [], [active?.id, inGroup, conversationRows, taskScope?.taskThreadId]);
  const composerMentionTargets = useMemo(
    () =>
      buildComposerMentionOptions({
        query: "",
        includeEveryone: inGroup,
        currentGroupId: groupId,
        bots: bots.map((bot) => ({ id: bot.id, name: bot.name, color: bot.color })),
        groups: groups.map((group) => ({ id: group.id, name: group.name })),
        routines: mentionRoutines.map((routine) => ({
          id: routine.id,
          name: routine.name,
          crons: routine.crons,
          botId: routine.botId,
          botName: routine.botName,
        })),
        connectors: mentionConnectors,
        threads: mentionThreads,
      }).filter(mention => !newConversation || (mention.kind !== "group" && mention.kind !== "routine")),
    [bots, groupId, groups, inGroup, mentionConnectors, mentionRoutines, mentionThreads, newConversation],
  );
  const micoName = active?.name ?? "";
  const composerPlaceholder = !inGroup && micoName
    ? newConversation ? t`Start a new conversation with ${micoName}` : taskScope ? t`Message ${micoName} in this conversation` : undefined
    : undefined;
  const conversationBanner = useMemo(() => currentConversation?.startedBy === "agent" && micoName
    ? <MicoStartedBanner name={micoName} /> : null, [currentConversation?.startedBy, micoName]);
  // The thread keeps its last failure until its next turn; the composer already shows a fresh run error.
  const conversationFailure = useMemo(() => currentConversation?.outcome === "failed" && !displayedRunError &&
    currentConversation.state !== "running" && currentConversation.state !== "queued"
    ? <ConversationFailureCard error={currentConversation.lastError} onOpenComputerSettings={() => openSettings("computer")} onOpenModels={() => openSettings("models")} /> : null,
  [currentConversation?.outcome, currentConversation?.state, currentConversation?.lastError, displayedRunError, openSettings]);
  const mainChatBotId = active && !inGroup && !taskScope && !newConversation ? active.id : undefined;
  // Requests the Mico parked here with await_event: the main chat or the open side conversation.
  const waitsBotId = active && !inGroup && !newConversation ? active.id : undefined;
  const waitsThreadId = waitsBotId && activeSnapshot?.threadId &&
    (!taskScope || activeSnapshot.threadId === taskScope.taskThreadId) ? activeSnapshot.threadId : undefined;
  const waitsRefresh = `${activeSnapshot?.run?.id ?? ""}:${activeSnapshot?.run?.status ?? ""}`;
  const openWaits = useMemo(() => waitsBotId && waitsThreadId
    ? <OpenWaits rpc={rpc} botId={waitsBotId} threadId={waitsThreadId} refreshKey={waitsRefresh} /> : null,
  [rpc, waitsBotId, waitsThreadId, waitsRefresh]);
  // "Send to group" on a message of a Mico chat opens the group with that text in its composer.
  const sendToGroup = useMemo(() => {
    if (inGroup || !active || floatingChat) return null;
    const targets = groups
      .filter((group) => !group.archivedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((group) => ({ id: group.id, name: group.name }));
    if (!targets.length) return null;
    return {
      groups: targets,
      send: (groupId: string, text: string) => {
        writeComposerDraft(`group:${groupId}`, text);
        navigate(`/app/g/${encodeURIComponent(groupId)}`);
      },
    };
  }, [inGroup, active, floatingChat, groups, navigate]);
  // Teammates the Mico's requests still wait on, above the main chat's composer.
  const lastMessageId = activeSnapshot?.messages.at(-1)?.id ?? "";
  const awaitingRefresh = `${waitsRefresh}:${lastMessageId}`;
  const reassignBots = useMemo(() => bots.filter((bot) => !bot.archivedAt).map((bot) => ({ id: bot.id, name: bot.name, color: bot.color })), [bots]);
  const awaitingReplies = useMemo<RenderAwaitingReplies | undefined>(() => mainChatBotId
    ? (queue) => <AwaitingReplies key={mainChatBotId} rpc={rpc} botId={mainChatBotId} bots={reassignBots}
        refreshKey={awaitingRefresh} mobileQueue={queue} conversations={isMobileSidebar ? undefined : conversationRows} /> : undefined,
  [rpc, mainChatBotId, reassignBots, awaitingRefresh, isMobileSidebar, conversationRows]);
  const transcriptFooter = useMemo(() => openWaits ? <>{conversationFailure}{openWaits}</> : conversationFailure,
    [conversationFailure, openWaits]);
  const shellReady =
    initialBotsLoaded &&
    (inGroup
      ? Boolean(activeGroup && activeSnapshot)
      : bots.length === 0 || Boolean(active && activeSnapshot));
  const refreshThreadRef = useRef(refreshThread);
  refreshThreadRef.current = refreshThread;
  const refreshGroupThreadRef = useRef(refreshGroupThread);
  refreshGroupThreadRef.current = refreshGroupThread;
  const loadOlderMessagesRef = useRef(loadOlderMessages);
  loadOlderMessagesRef.current = loadOlderMessages;
  const jumpToMessageRef = useRef(jumpToMessage);
  jumpToMessageRef.current = jumpToMessage;

  useLayoutEffect(() => {
    if (initialBotsLoaded) {
      markOnce("rk:renderer:bots-committed");
      markAfterPaint("rk:renderer:bots-painted");
    }
    if (active && snapshot?.botId === active.id) {
      markOnce("rk:renderer:thread-committed");
      markAfterPaint("rk:renderer:thread-painted");
    }
    if (shellReady) {
      markShellReady();
      markOnce("rk:renderer:shell-ready");
      markAfterPaint("rk:renderer:shell-painted");
    }
  }, [active, initialBotsLoaded, shellReady, snapshot?.botId]);

  useEffect(() => {
    if (!shellReady || floatingChat || guestMode) return;
    const warmSettings = () => {
      if (desktopBridge()) {
        void SettingsOverlay.preload().catch(() => undefined);
        return;
      }
      const url = document.querySelector<HTMLMetaElement>('meta[name="mycellios-settings-module"]')?.content;
      if (!url || document.querySelector("link[data-settings-preload]")) return;
      // A background preload must not invoke recovery if a deployment has retired the chunk.
      const link = document.createElement("link");
      link.rel = "modulepreload";
      link.href = url;
      link.dataset.settingsPreload = "";
      document.head.append(link);
    };
    let cancelWarmup: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      if (window.requestIdleCallback) {
        const idle = window.requestIdleCallback(warmSettings);
        cancelWarmup = () => window.cancelIdleCallback(idle);
      } else {
        const timer = window.setTimeout(warmSettings, 500);
        cancelWarmup = () => window.clearTimeout(timer);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelWarmup?.();
    };
  }, [floatingChat, guestMode, shellReady]);

  useLayoutEffect(() => {
    const pin = pinnedAroundRef.current;
    if (inGroup) {
      if (!groupId || !snapshot || snapshot.groupId !== groupId) return;
      if (initiallyScrolledThread.current === snapshot.threadId) return;
      if (expandedHistoryThread.current === snapshot.threadId) return;
      if (pin?.groupId === groupId) return;
    } else {
      if (!active || !snapshot || snapshot.botId !== active.id) return;
      if (initiallyScrolledThread.current === snapshot.threadId) return;
      if (expandedHistoryThread.current === snapshot.threadId) return;
      if (pin?.botId === active.id) return;
    }
    const element = messageScroll.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    initiallyScrolledThread.current = snapshot.threadId;
  }, [active, groupId, inGroup, snapshot?.botId, snapshot?.groupId, snapshot?.threadId]);

  const showBot = useCallback((id: string) => navigate(`/app/${id}`), [navigate]);
  const replyToMessage = useCallback((message: ThreadMessage) => {
    setReplyTarget(message);
    setReplyQuote(null);
  }, []);
  const quoteMessage = useCallback((message: ThreadMessage, quote: string) => {
    setReplyTarget(message);
    setReplyQuote(quote);
  }, []);
  const openPeerMessages = useCallback((peer: { peerBotId: string; peerBotName: string }) => {
    setPeerConversation(peer);
  }, []);
  const loadOlder = useCallback(() => loadOlderMessagesRef.current(), []);
  const jumpToReplyMessage = useCallback((replyId: string) => {
    const loaded = transcriptRef.current;
    const messageId = jumpTargetId(loaded, replyId);
    const inTranscript =
      loaded.markerOf.has(messageId) ||
      messageScroll.current?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`) ||
      loaded.messages.some(message => message.id === messageId &&
        message.blocks.some(block => block.kind === "routine_run"));
    if (inTranscript) {
      // Cancel any in-flight around-fetch so it cannot overwrite this scroll.
      jumpGeneration.current += 1;
      setScrollRequest({ messageId, nonce: jumpGeneration.current });
      return;
    }
    const groupId = activeGroupId.current;
    if (groupId) {
      void jumpToMessageRef.current({ groupId, messageId }).catch(() => undefined);
      return;
    }
    const botId = activeBotId.current;
    if (botId) void jumpToMessageRef.current({ botId, messageId }).catch(() => undefined);
  }, []);
  const answerMessage = useCallback(
    async (message: ThreadMessage, text: string, username?: string, dismiss?: boolean) => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return;
      clearReadBoundary();
      await rpc.threads.answer({
        ...(groupId ? { groupId } : { botId: botId! }),
        runId: message.runId ?? "",
        messageId: message.id,
        answer: text,
        ...(username ? { username } : {}),
        ...(dismiss ? { dismiss: true as const } : {}),
      });
      // The answer is saved; live events can reconcile a failed refresh.
      try {
        if (groupId && activeGroupId.current === groupId) {
          await refreshGroupThreadRef.current(groupId);
        } else if (botId && activeBotId.current === botId) {
          await refreshThreadRef.current(botId);
        }
      } catch {}
    },
    [],
  );
  const reactToMessage = useCallback(
    async (message: ThreadMessage, reaction: MessageReaction) => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return;
      try {
        const result = await rpc.threads.react({
          ...(groupId ? { groupId } : { botId: botId! }),
          messageId: message.id,
          reaction,
          clientNonce: newClientId(),
        });
        if (result.runIds?.length) {
          // The reaction is saved; a failed refresh is caught up by live events.
          try {
            if (groupId && activeGroupId.current === groupId) {
              await refreshGroupThreadRef.current(groupId);
            } else if (botId && activeBotId.current === botId) {
              await refreshThreadRef.current(botId);
            }
          } catch {}
        }
      } catch (error) {
        const stillHere = groupId
          ? activeGroupId.current === groupId
          : activeBotId.current === botId;
        if (!stillHere) return;
        setSendError(errorText(error, t`Could not update reaction`));
      }
    },
    [t],
  );
  const onAttachmentPick = useCallback(
    // `target` names another Mico's main chat, for content shared from the phone.
    (files: FileList | readonly File[] | null, target?: string) => {
      const threadKey = target ?? activeGroupId.current ?? activeBotId.current;
      if (!threadKey || !files?.length) return false;
      const existing = attachmentsForThread(pendingAttachments, threadKey);
      const next: PendingAttachment[] = [];
      const skipped: string[] = [];
      for (const file of Array.from(files)) {
        if (existing.length + next.length >= ATTACHMENT_MAX_COUNT) {
          skipped.push(t`${file.name} (max ${ATTACHMENT_MAX_COUNT} attachments)`);
          continue;
        }
        // Raster photos get a chance to shrink before server-side size validation.
        if (file.size > attachmentMaxBytes(bootstrapMe) && !canPrepareImage(file)) {
          skipped.push(
            t`${file.name} (over ${attachmentSizeLabel(attachmentMaxBytes(bootstrapMe))})`,
          );
          continue;
        }
        const mimeType = inferAttachmentMimeType(file.name, file.type);
        if (!mimeType) {
          skipped.push(file.name);
          continue;
        }
        next.push({
          id: `${file.name}-${file.size}-${file.lastModified}-${next.length}`,
          threadKey,
          file,
          previewUrl: mimeType.startsWith("image/") ? URL.createObjectURL(file) : undefined,
        });
      }
      if (next.length) setPendingAttachments((current) => [...current, ...next]);
      setAttachmentNotice(skipped.length ? t`Skipped ${skipped.join(", ")}` : null);
      if (skipped.length) playActionSound("error");
      else if (next.length) playActionSound("success", { emphasis: "subtle" });
      if (fileInputRef.current) fileInputRef.current.value = "";
      return next.length > 0;
    },
    [pendingAttachments, bootstrapMe, t],
  );
  const sharedContent = useSharedContent(searchParams, setSearchParams);
  const shareBots = useMemo(
    () => bots.filter((bot) => !currentSpaceId || bot.spaceId === currentSpaceId),
    [bots, currentSpaceId],
  );
  const deliverSharedContent = (botId: string) => {
    const content = sharedContent.content;
    sharedContent.clear();
    if (!content) return;
    // Draft and pending files only: the person reviews them and presses Send.
    appendComposerDraft(`bot:${botId}`, sharedDraftText(content));
    if (content.files.length) onAttachmentPick(content.files, botId);
    navigate(`/app/${encodeURIComponent(botId)}`);
  };
  const removeAttachment = useCallback((attachment: PendingAttachment) => {
    revokePendingAttachmentPreviews([attachment]);
    setPendingAttachments((current) => current.filter((item) => item.id !== attachment.id));
  }, []);
  const sendMessage = useCallback(
    async (text: string, mentions: ComposerMention[], clientNonce: string, delivery?: "queue" | "steer", origin?: SendOrigin) => {
      const initialBotTarget = activeBotId.current;
      const initialGroupTarget = activeGroupId.current;
      if (waitingForModel || (!initialBotTarget && !initialGroupTarget) || sendingRef.current ||
        (taskScope && activeSnapshot?.threadId !== taskScope.taskThreadId)) return false;
      const originThreadKey = initialGroupTarget ?? initialBotTarget;
      const attachments = attachmentsForThread(pendingAttachments, originThreadKey);
      const plan = resolveComposerSendPlan({
        text,
        mentions,
        hasAttachments: attachments.length > 0,
      });
      if (plan.isNoOp) return false;
      const respond = composerQuestionId && composerQuestionAnswers.current.get(composerQuestionId);
      if (respond && !delivery && !activeReplyTarget && !mentions.length && !attachments.length && plan.trimmed &&
        !(initialBotTarget && pcAwayBackupRef.current === initialBotTarget)) {
        sendingRef.current = true;
        setSending(true);
        setSendError(null);
        try {
          const accepted = await respond(plan.trimmed);
          if (!accepted) setSendError(t`Could not submit this answer`);
          return accepted;
        } finally {
          sendingRef.current = false;
          setSending(false);
        }
      }
      const reroutedToGroup = Boolean(
        plan.rerouteGroupId && plan.rerouteGroupId !== initialGroupTarget,
      );
      const groupTarget = plan.rerouteGroupId ?? initialGroupTarget;
      const botTarget = reroutedToGroup ? undefined : initialBotTarget;
      if (
        plan.shouldSend && !(pushPublicKey && isInstalledWebApp() && pushSupported()) &&
        notificationPreferences(userId ?? "").enabled &&
        (groupTarget || botsRef.current.find((bot) => bot.id === botTarget)?.notifyOnFinish)
      ) {
        const permissionRequest = requestBrowserNotificationPermission();
        if (permissionRequest) void permissionRequest.then(flushPendingBrowserNotifications);
      }
      const trimmed = plan.trimmed;
      sendingRef.current = true;
      setSending(true);
      setSendError(null);
      clearReadBoundary();
      const pendingReceipt = plan.shouldSend && activeSnapshot && !reroutedToGroup
        ? beginPendingSend({
          scope: pendingSendScope, threadId: activeSnapshot.threadId, nonce: clientNonce,
          text: trimmed, attachments: attachments.map(attachment => attachment.file.name), startedAt: performance.now(), origin,
        })
        : undefined;
      const dropDelayedSetup = () => {
        // Only after successful engagement so a failed upload/send keeps the setup card.
        if (initialBotTarget && focusPromptBotIdRef.current === initialBotTarget) {
          cancelFocusPrompt();
        }
      };
      // Keep the draft cleared once any part of the submission is confirmed accepted.
      let accepted = false;
      let messageAccepted = false;
      let messageDispatched = false;
      try {
        if (plan.shouldRunRoutines) {
          // Settle every run first so one that was accepted is never repeated.
          const runs = await Promise.allSettled(
            plan.routineIds.map((routineId) =>
              rpc.routines.testRun({
                routineId,
                clientNonce: `routine-mention:${clientNonce}:${routineId}`,
              }),
            ),
          );
          accepted = runs.some((run) => run.status === "fulfilled");
          for (const run of runs) if (run.status === "rejected") throw run.reason;
        }
        if (!plan.shouldSend) {
          dropDelayedSetup();
          clearReply();
          revokePendingAttachmentPreviews(attachments);
          setPendingAttachments((current) =>
            current.filter((attachment) => attachment.threadKey !== originThreadKey),
          );
          setAttachmentNotice(null);
          if (reroutedToGroup && groupTarget) {
            navigate(`/app/g/${groupTarget}`);
            return true;
          }
          if (groupTarget && activeGroupId.current === groupTarget) {
            await refreshGroupThreadRef.current(groupTarget);
          } else if (botTarget && activeBotId.current === botTarget) {
            await refreshThreadRef.current(botTarget);
          }
          return true;
        }
        const artifactIds: string[] = [];
        for (const pending of attachments) {
          const mimeType = inferAttachmentMimeType(pending.file.name, pending.file.type);
          if (!mimeType) {
            throw new Error(t`Unsupported file type: ${pending.file.name}`);
          }
          const file = await prepareImage(pending.file);
          const contentBase64 = await readFileAsBase64(file);
          const artifact = await rpc.artifacts.create(
            groupTarget
              ? { groupId: groupTarget, name: pending.file.name, mimeType, contentBase64 }
              : { botId: botTarget!, name: pending.file.name, mimeType, contentBase64 },
          );
          artifactIds.push(artifact.id);
        }
        messageDispatched = true;
        const pcAwayBackup = !groupTarget && botTarget && pcAwayBackupRef.current === botTarget;
        const sent = await rpc.threads.send({
          ...(groupTarget ? { groupId: groupTarget } : { botId: botTarget! }),
          clientNonce,
          delivery,
          ...(pcAwayBackup ? { pcAway: "backup" as const } : {}),
          ...(suggestNext && !groupTarget ? { suggestNextPrompt: true as const } : {}),
          text: trimmed || undefined,
          mentions: plan.mentionPayload.length ? plan.mentionPayload : undefined,
          artifactIds: artifactIds.length ? artifactIds : undefined,
          replyToMessageId: reroutedToGroup ? undefined : activeReplyTarget?.id,
          replyQuote: reroutedToGroup ? undefined : (activeReplyQuote ?? undefined),
        }).catch((error: unknown) => {
          // A matching durable event can arrive before the HTTP response fails.
          if (pendingReceipt?.confirmed) return null;
          throw error;
        });
        accepted = true;
        messageAccepted = true;
        if (pcAwayBackup && pcAwayBackupRef.current === botTarget) setPcAwayBackupBotId(null);
        acceptPendingSend(clientNonce, sent?.messageId);
        if (sent && !groupTarget && botTarget && activeBotId.current === botTarget) {
          updateSnapshot((current) =>
            applyThreadSendReceipt(
              current,
              { botId: botTarget, runId: sent.runId, taskId: sent.taskId },
              terminalRunReceipts.current,
            ),
          );
        }
        dropDelayedSetup();
        clearReply();
        revokePendingAttachmentPreviews(attachments);
        setPendingAttachments((current) =>
          current.filter((attachment) => attachment.threadKey !== originThreadKey),
        );
        // Refresh sidebar status even when a bot→group reroute navigates away below.
        void refreshBots().catch(() => undefined);
        if (reroutedToGroup && groupTarget) {
          navigate(`/app/g/${groupTarget}`);
          return true;
        }
        if (groupTarget && activeGroupId.current === groupTarget) setAttachmentNotice(null);
        if (botTarget && activeBotId.current === botTarget) setAttachmentNotice(null);
        if (groupTarget) void refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        else if (botTarget) void refreshThreadRef.current(botTarget).catch(() => undefined);
        return true;
      } catch (error) {
        const showingTarget = groupTarget
          ? reroutedToGroup || activeGroupId.current === groupTarget
          : botTarget && activeBotId.current === botTarget;
        if (showingTarget) {
          const status = errorStatus(error);
          setSendError(messageDispatched && !messageAccepted && (status == null || status === 408 || status >= 500)
            ? t`We could not confirm delivery. Check the conversation before sending the message again.`
            : errorText(error, t`Failed to send message`));
        }
        return accepted;
      } finally {
        if (!messageAccepted) removePendingSend(clientNonce);
        sendingRef.current = false;
        setSending(false);
      }
    },
    [
      activeReplyTarget?.id,
      activeReplyQuote,
      activeSnapshot?.threadId,
      composerQuestionId,
      pendingSendScope,
      beginPendingSend,
      acceptPendingSend,
      removePendingSend,
      taskScope,
      clearReply,
      flushPendingBrowserNotifications,
      pushPublicKey,
      navigate,
      pendingAttachments,
      waitingForModel,
      sending,
      suggestNext,
      isMobileSidebar,
      setPcAwayBackupBotId,
      t,
    ],
  );
  /**
   * The first message of a draft tab: the conversation is created with the draft's request key
   * and the message goes through a client bound to that thread alone; the main chat's client
   * never carries it. When the message may have arrived, its text moves to the new
   * conversation's composer; when nothing was written, the draft keeps it.
   */
  const sendNewConversation = useCallback(
    async (text: string, mentions: ComposerMention[], clientNonce: string, _delivery?: "queue" | "steer", origin?: SendOrigin) => {
      const botTarget = activeBotId.current;
      if (waitingForModel || !newConversation || !botTarget || activeGroupId.current || sendingRef.current || !conversationScope) return false;
      const attachments = attachmentsForThread(pendingAttachments, botTarget);
      const plan = resolveComposerSendPlan({ text, mentions, hasAttachments: attachments.length > 0 });
      if (!plan.shouldSend) return false;
      sendingRef.current = true;
      setSending(true);
      setSendError(null);
      const shownSend = { scope: pendingSendScope, nonce: clientNonce, text: plan.trimmed,
        attachments: attachments.map(attachment => attachment.file.name), startedAt: performance.now(), origin };
      setDraftSend({ ...shownSend, botId: botTarget });
      try {
        const artifactIds: string[] = [];
        for (const pending of attachments) {
          const mimeType = inferAttachmentMimeType(pending.file.name, pending.file.type);
          if (!mimeType) throw new Error(t`Unsupported file type: ${pending.file.name}`);
          const file = await prepareImage(pending.file);
          const artifact = await rpc.artifacts.create({ botId: botTarget, name: pending.file.name, mimeType, contentBase64: await readFileAsBase64(file) });
          artifactIds.push(artifact.id);
        }
        const pcAwayBackup = pcAwayBackupRef.current === botTarget;
        const result = await sendFirstMessage({
          botId: botTarget,
          requestKey: newConversationRequest(conversationScope, botTarget),
          rpc,
          bind: threadId => createSpaceRpc(shellSpaceId, { botId: botTarget, taskThreadId: threadId }),
          message: {
            clientNonce,
            ...(suggestNext ? { suggestNextPrompt: true as const } : {}),
            text: plan.trimmed || undefined,
            mentions: plan.mentionPayload.length ? plan.mentionPayload : undefined,
            artifactIds: artifactIds.length ? artifactIds : undefined,
            ...(pcAwayBackup ? { pcAway: "backup" as const } : {}),
          },
        });
        if (result.status !== "failed" && pcAwayBackup && pcAwayBackupRef.current === botTarget) setPcAwayBackupBotId(null);
        if (result.status === "failed") {
          if (!result.keepRequest) forgetNewConversationRequest(conversationScope);
          if (activeBotId.current === botTarget) setSendError(errorText(result.error, t`Could not start the conversation. Try again.`));
          return false;
        }
        forgetNewConversationRequest(conversationScope);
        revokePendingAttachmentPreviews(attachments);
        setPendingAttachments(current => current.filter(attachment => attachment.threadKey !== botTarget));
        if (result.status === "unconfirmed") {
          writeComposerDraft(`${floatingChat ? "floating:" : ""}bot:${botTarget}:task:${result.threadId}`, text);
          toast.error(t`Could not confirm the first message. Check the new conversation and send it again if it is missing.`);
        }
        if (result.status === "sent") {
          const accepted = { ...shownSend, threadId: result.threadId, messageId: result.messageId };
          carryPendingSend(accepted);
          beginPendingSend(accepted);
        }
        updateConversationTabs(conversationScope, state => adoptNewConversation(state, result.threadId));
        void refreshBots().catch(() => undefined);
        if (activeBotId.current === botTarget) selectConversationRef.current(result.threadId);
        return true;
      } catch (error) {
        if (activeBotId.current === botTarget) setSendError(errorText(error, t`Failed to send message`));
        return false;
      } finally {
        setDraftSend(current => current?.nonce === clientNonce ? null : current);
        sendingRef.current = false;
        setSending(false);
      }
    },
    [waitingForModel, newConversation, conversationScope, pendingAttachments, rpc, shellSpaceId, floatingChat, t, pendingSendScope, beginPendingSend, suggestNext, isMobileSidebar, setPcAwayBackupBotId],
  );
  const stopRun = useCallback(async () => {
    if (sending) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const botTarget = activeBotId.current;
      const groupTarget = activeGroupId.current;
      if (groupTarget) {
        setSendError(null);
        try {
          await rpc.threads.stop({ groupId: groupTarget });
        } catch (error) {
          if (activeGroupId.current === groupTarget) {
            setSendError(errorText(error, t`Failed to stop`));
          }
          return;
        }
        // Clear run UI ahead of the run.cancelled event so refresh races with in-flight gets.
        if (activeGroupId.current === groupTarget) {
          updateSnapshot((prev) =>
            prev && prev.groupId === groupTarget ? clearActiveThreadRuns(prev) : prev,
          );
        }
        await refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        return;
      }
      if (!botTarget) return;
      setSendError(null);
      try {
        await rpc.threads.stop({ botId: botTarget });
      } catch (error) {
        if (activeBotId.current === botTarget) {
          setSendError(errorText(error, t`Failed to stop`));
        }
        return;
      }
      // Clear local run/busy immediately rather than waiting for run.cancelled so a
      // superseded in-flight refresh (older cursor) cannot leave Stop enabled / Take control
      // blocked while the API is already idle.
      if (activeBotId.current === botTarget) {
        updateSnapshot((prev) =>
          !prev || (prev.botId !== botTarget && prev.botId) ? prev : clearActiveThreadRuns(prev),
        );
        const currentComputer = computerRef.current;
        if (currentComputer?.busyBotName) {
          commitComputer({ ...currentComputer, busyBotName: null });
        }
      }
      await refreshThreadRef.current(botTarget).catch(() => undefined);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [sending, t]);
  const stopTeaching = useCallback(async () => {
    const id = activeBotId.current;
    if (!id || teachBusy) return;
    const recording = taughtSkills.find(
      (skill) => skill.status === "recording" && taughtSkillsBotId === id,
    );
    if (!recording) return;
    setTeachBusy(true);
    try {
      await rpc.skills.stop({ skillId: recording.id });
      await refreshThreadRef.current(id);
      setComputerOpen(false);
    } finally {
      setTeachBusy(false);
    }
  }, [teachBusy, taughtSkills, taughtSkillsBotId]);
  // Transcript and MessageView are memoized; these must stay referentially stable or every
  // Shell state change re-renders the whole transcript.
  const refreshActiveThread = useCallback(async () => {
    const groupId = activeGroupId.current;
    if (groupId) {
      await refreshGroupThreadRef.current(groupId);
      return;
    }
    const id = activeBotId.current;
    if (!id) return;
    await refreshThreadRef.current(id);
  }, []);
  // An import's setup checklist re-checks on each thread refresh, so refresh once setup closes.
  const importSetupOpen = useRef(false);
  useEffect(() => {
    if (!importSetupOpen.current || overlay || searchParams.has("routine")) return;
    importSetupOpen.current = false;
    void refreshActiveThread();
  }, [overlay, searchParams, refreshActiveThread]);
  // Teach chrome needs skills applied before this resolves — refreshThread only
  // kicks skills.list off in the background, so Stop teaching would never mount
  // if that background call failed or lagged behind local recovery.
  const refreshActiveTeaching = useCallback(async () => {
    const id = activeBotId.current;
    if (!id) return;
    await refreshThreadRef.current(id);
    const skills = await fetchFresh(
      queryClient,
      queries.skills.list.queryOptions({ input: { botId: id } }),
    );
    if (activeBotId.current !== id) return;
    setTaughtSkills(skills);
    setTaughtSkillsBotId(id);
  }, []);
  const speakingMessageIdRef = useRef(speakingMessageId);
  speakingMessageIdRef.current = speakingMessageId;
  const speakMessage = useCallback(
    (message: ThreadMessage) => {
      if (speakingMessageIdRef.current === message.id) {
        speaker.stop();
        return;
      }
      const text = speechFromBlocks(message.blocks);
      const id = message.botId ?? activeBotId.current;
      if (text && id)
        readAloud(text, { botId: id, messageId: message.id, browser: !voiceStatus?.ready });
    },
    [voiceStatus?.ready],
  );

  async function createGroup(input: { name: string; botIds: string[]; purpose?: string; leadBotId?: string }) {
    const group = await rpc.groups.create(input);
    setGroups((current) =>
      current.some((item) => item.id === group.id) ? current : [group, ...current],
    );
    navigate(`/app/g/${group.id}`);
    setPanel(null);
    await refreshBots().catch(() => undefined);
  }

  function cancelFocusPrompt() {
    focusPromptAbortRef.current?.abort();
    focusPromptAbortRef.current = null;
    focusPromptBotIdRef.current = null;
  }

  function setBotsSidebarCollapsedPref(collapsed: boolean) {
    setBotsSidebarCollapsed(collapsed);
    writeBotsSidebarCollapsed(userId, collapsed);
  }

  /** Opens a Mico's settings at its PC choice, where a Mico waiting for its PC is moved. */
  function openMicoPc(spaceId: string, botId: string) {
    if (!userId) return;
    writeRightPanelState(rightPanelStorageKey(userId, spaceId, "bot", botId), "settings");
    setPcFocusRequest(Date.now());
    if (active?.id === botId) setPanel("settings");
    openSpaceChat(spaceId, `/app/${botId}`);
  }

  function openSettings(section: SettingsSection = "general", spaceId: string | null = null) {
    const account = spaces.find(item => item.isDefault);
    setOverlay({ kind: "settings", section, spaceId: spaceId ?? (section === "space-mcp" ? account?.id ?? null : null) });
  }

  // Space-scoped sections bind their own rpc client to this space, so another
  // space's settings open in place without switching the app or reloading.
  function openSpaceSettings(spaceId: string) {
    openSettings("space", spaceId);
  }

  async function renameSpace(spaceId: string, name: string) {
    await commitSpaceRename({
      rename: async () => {
        await rpc.spaces.rename({ spaceId, name });
      },
      apply: () => {
        setSpaces((current) =>
          current.map((space) => (space.id === spaceId ? { ...space, name } : space)),
        );
      },
      refresh: () => refreshBots(),
    });
  }

  async function removeSpace(spaceId: string) {
    const result = await rpc.spaces.remove({ spaceId });
    if (!alive.current) return;
    setPanel(null);
    const effectiveSpaceId = selectedSpaceId() ?? bootstrapMe?.spaceId;
    if (effectiveSpaceId === spaceId) {
      // The auth boundary changed, so reload like a space switch.
      if (selectSpace(result.activeSpaceId)) {
        window.location.assign(appPath("/app"));
        return;
      }
    }
    await refreshBots(true);
  }

  function openChatSettings(kind: "bot" | "group", id: string) {
    const destKey =
      userId && bootstrapMe?.spaceId
        ? rightPanelStorageKey(userId, bootstrapMe.spaceId, kind, id)
        : null;
    explicitPanelTarget.current = destKey;
    pendingPanelRestore.current = null;
    navigate(kind === "bot" ? `/app/${id}` : `/app/g/${id}`);
    // Mark the destination key restored so we do not write settings onto the source chat.
    setPanelState(kind === "bot" ? "settings" : "group-settings");
    setRestoredPanelKey(destKey);
  }

  function openCreatedBot(bot: Bot) {
    // A roster requested before creation may omit this bot and redirect its new chat.
    botsRefreshEpoch.current += 1;
    setBots((current) =>
      current.some((item) => item.id === bot.id) ? current : [bot, ...current],
    );
    navigate(`/app/${bot.id}`);
    setPanel(null);
  }

  async function createBot(input: CreateBotDialogInput, first = false) {
    const isFirstBot = botsRef.current.length === 0;
    const profile = {
      ...input,
      computerMode: defaultComputerMode(desktopBridge(), Boolean(first && isFirstBot && firstMicoEngine)),
      notifyOnFinish: true,
      ...(first ? {
        color: input.color ?? MICO_PRIMARY_AVATAR,
        spawnKey: FIRST_MICO_SPAWN_KEY,
        agentEngine: firstMicoEngine,
      } : {}),
    };
    if (first && !bootstrapMe?.userId) throw new Error("Reload setup before creating profiles");
    const bot = first
      ? await rpc.bots.createProfile({ ...profile, expectedUserId: bootstrapMe!.userId })
      : await rpc.bots.create(profile);
    // A roster requested before creation may omit this bot and redirect its new chat.
    botsRefreshEpoch.current += 1;
    setBots((current) =>
      current.some((item) => item.id === bot.id) ? current : [bot, ...current],
    );
    navigate(`/app/${bot.id}`);
    setPanel(null);
    setCreateBotOpen(false);
    // Register cancellation before awaiting start so leaving the bot during
    // startup cannot miss the abort and still schedule a late focus card.
    cancelFocusPrompt();
    if (first || input.instructions) return;
    const controller = new AbortController();
    focusPromptAbortRef.current = controller;
    focusPromptBotIdRef.current = bot.id;
    const started = await rpc.onboarding
      .start({ botId: bot.id })
      .then(() => true)
      .catch(() => false);
    if (!started || controller.signal.aborted || focusPromptBotIdRef.current !== bot.id) {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
      await refreshBots().catch(() => undefined);
      return;
    }
    void scheduleFocusPrompt({
      immediate: isFirstBot,
      signal: controller.signal,
      shouldSkip: () => sendingRef.current,
      prompt: async () => {
        if (focusPromptBotIdRef.current !== bot.id || activeBotId.current !== bot.id) return;
        await rpc.onboarding.promptFocus({ botId: bot.id }).catch(() => undefined);
      },
    }).finally(() => {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
    });
    await refreshBots().catch(() => undefined);
  }

  async function bootComputer({
    botId: targetBotId,
    takeControl,
    showProgress,
    force = false,
    handoffRunId,
  }: {
    botId: string;
    takeControl: boolean;
    showProgress: boolean;
    force?: boolean;
    handoffRunId?: string;
  }) {
    const epoch = ++computerBootEpoch.current;
    const stillThisBoot = () => computerBootEpoch.current === epoch;
    const stillThisBot = () =>
      computerBotIdRef.current === targetBotId || activeBotId.current === targetBotId;
    const cached = computerCacheRef.current.get(targetBotId);
    const targetComputer = computer?.botId === targetBotId ? computer : (cached?.computer ?? null);
    const targetScreen = computer?.botId === targetBotId ? screenUrl : (cached?.screenUrl ?? null);
    const needsBoot = !handoffRunId &&
      (force || targetComputer?.state !== "running" || (!targetScreen && targetComputer.kind !== "desktop"));
    if (showProgress && needsBoot) setBootingBotId(targetBotId);
    setComputerError(null);
    setComputerErrorFromScreen(false);
    try {
      if (needsBoot) {
        const status = await bootComputerOnce(bootsInFlight.current, targetBotId, () =>
          rpc.computer.boot({ botId: targetBotId }),
        );
        if (!stillThisBoot() || !stillThisBot()) return;
        if (status) {
          commitComputer(status);
          cacheComputerFor(targetBotId, { computer: status });
        }
      }
      if (takeControl) {
        await rpc.computer.takeover({ botId: targetBotId, ...(handoffRunId ? { runId: handoffRunId } : {}) });
        if (!stillThisBoot() || !stillThisBot()) return;
        const tabView = tabViewRef.current;
        if (handoffRunId && tabView?.botId === targetBotId && tabView.runId === handoffRunId) {
          tabView.ready = true;
        }
      }
      await refreshComputerFor(targetBotId);
    } catch (error) {
      if (!stillThisBoot() || !stillThisBot()) return;
      setComputerError(errorText(error, t`Could not take control`));
      setComputerErrorFromScreen(false);
      throw error;
    } finally {
      if (stillThisBoot()) setBootingBotId(null);
    }
  }

  async function refreshComputerFor(targetBotId: string) {
    if (activeBotId.current === targetBotId) {
      await refreshThread(targetBotId);
      return;
    }
    if (computerBotIdRef.current !== targetBotId) return;
    const status = await rpc.computer.status({ botId: targetBotId });
    if (computerBotIdRef.current !== targetBotId) return;
    commitComputer(status);
    cacheComputerFor(targetBotId, { computer: status });
    await refreshComputerScreen(targetBotId);
  }

  useEffect(() => {
    if (panel !== "computer") {
      autoBooted.current = null;
      return;
    }
    if (!active) return;
    const botId = active.id;
    let cancelled = false;
    void (async () => {
      // Refresh from the server first. A stale SSE "booting" snapshot used to
      // skip this effect, so an RPC takeover never showed "You have control".
      const snap = await refreshThread(botId).catch(() => null);
      if (cancelled || activeBotId.current !== botId) return;
      const state = snap?.computer?.state;
      if (snap?.computer?.kind === "desktop" && state === "running") return;
      const screen = state === "running" ? await refreshComputerScreen(botId) : null;
      if (cancelled || activeBotId.current !== botId) return;
      if (!computerPanelNeedsScreen(state, screen) || autoBooted.current === botId) return;
      autoBooted.current = botId;
      await bootComputer({
        botId,
        takeControl: false,
        showProgress: false,
        force: true,
      }).catch(() => undefined);
    })();
    return () => {
      cancelled = true;
    };
  }, [panel, active?.id]);

  useEffect(() => {
    setComputerOpen(false);
    setComputerError(null);
    setComputerErrorFromScreen(false);
    setComputerBotId(active?.id);
  }, [active?.id]);

  useEffect(() => {
    if (focusPromptBotIdRef.current && focusPromptBotIdRef.current !== active?.id) {
      cancelFocusPrompt();
    }
  }, [active?.id]);

  useEffect(() => () => cancelFocusPrompt(), []);

  useEffect(() => {
    if (!computer?.busyBotName) {
      setComputerError(null);
      setComputerErrorFromScreen(false);
    }
  }, [computer?.busyBotName]);

  // Opening the computer while its bot was running was refused as busy; boot it once the run
  // ends, or the open window is left on a stopped computer with nothing to press.
  const computerBlockedByRun = computerTakeoverBlocked(computer, snapshot?.run?.status);
  useEffect(() => {
    if (computerBlockedByRun) return;
    const botId = computer?.botId;
    if (!botId || !computerOpenRef.current || computerBotIdRef.current !== botId) return;
    if (activeBotId.current !== botId) return;
    if (computer.state !== "stopped" && computer.state !== "suspended") return;
    void bootComputer({
      botId,
      takeControl: false,
      showProgress: true,
      force: true,
    }).catch(() => undefined);
  }, [computerBlockedByRun]);

  useEffect(() => {
    if (panel !== "routine") {
      leaveRoutine();
    }
  }, [panel]);

  useEffect(() => {
    if (!panelStorageKey) return;
    if (observedPanelKey.current !== panelStorageKey) {
      observedPanelKey.current = panelStorageKey;
      if (pendingExplicitPanel.current || explicitPanelTarget.current === panelStorageKey) {
        pendingExplicitPanel.current = false;
        explicitPanelTarget.current = null;
        pendingPanelRestore.current = null;
        setRestoredPanelKey(panelStorageKey);
        return;
      }
      explicitPanelTarget.current = null;
      // Reload starts with panel=null so storage restores. In-session chat switches used to
      // keep computer/settings open; only routine was cleared (handled above). Carry is
      // session-only — do not write the carried panel onto the destination's saved prefs.
      if (panel === "conversations") {
        // The pane follows the person from Mico to Mico; a group has no conversations.
        pendingPanelRestore.current = null;
        if (inGroup) setPanelState(null);
        setRestoredPanelKey(null);
        return;
      }
      if (panel === "computer" || panel === "settings" || panel === "group-settings") {
        const carried = panel === "computer" ? "computer" : inGroup ? "group-settings" : "settings";
        pendingPanelRestore.current = null;
        if (carried !== panel) setPanelState(carried);
        setRestoredPanelKey(null);
        return;
      }
      pendingPanelRestore.current = readRightPanelState(panelStorageKey);
    }
    const saved = pendingPanelRestore.current;
    if (!saved) return;
    // Explicit routine links take precedence over a local layout preference.
    if (searchParams.has("routine")) {
      pendingPanelRestore.current = null;
      return;
    }
    if (saved.panel === "routine" && saved.routineId && routinesBotId !== active?.id) return;
    let next = saved.panel;
    if (next === "routine") {
      const routine = saved.routineId
        ? routines.find((item) => item.id === saved.routineId)
        : undefined;
      if (saved.routineId && !routine) next = "computer";
      restoreRoutine(routine ?? null);
    }
    pendingPanelRestore.current = null;
    setPanelState(next);
    setRestoredPanelKey(panelStorageKey);
  }, [panelStorageKey, active?.id, inGroup, panel, routinesBotId, routines, searchParams]);

  useEffect(() => {
    // Do not gate writes on ?routine= staying in the URL — a stuck/failed routine
    // list would freeze layout prefs. Deep-link handling uses setPanelState for the
    // bot-switch close so restoredPanelKey stays unset until an intentional setPanel.
    if (!panelStorageKey || restoredPanelKey !== panelStorageKey || pendingPanelRestore.current)
      return;
    writeRightPanelState(panelStorageKey, panel, editingRoutine?.id);
  }, [panelStorageKey, restoredPanelKey, panel, editingRoutine?.id]);

  useEffect(() => {
    const threadKey = inGroup ? groupId : active?.id;
    setPendingAttachments((current) => {
      const stale = current.filter((attachment) => attachment.threadKey !== threadKey);
      revokePendingAttachmentPreviews(stale);
      return attachmentsForThread(current, threadKey);
    });
    clearReply();
    setAttachmentNotice(null);
    setSendError(null);
  }, [active?.id, clearReply, groupId, inGroup]);

  useEffect(() => {
    if (!computerOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setComputerOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [computerOpen]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!isCommandPaletteHotkey(event)) return;
      event.preventDefault();
      commandPalette.current?.toggle();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const heartbeatBotId = computerBot?.id ?? active?.id;
    if ((panel !== "computer" && !computerOpen) || !heartbeatBotId || computer?.state !== "running")
      return;
    // A computer panel left open in a hidden window must not keep the computer awake.
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      void rpc.computer.heartbeat({ botId: heartbeatBotId }).catch((error) => {
        if (!isRetryableError(error)) window.clearInterval(timer);
      });
    };
    const timer = window.setInterval(ping, 60_000);
    ping();
    return () => window.clearInterval(timer);
  }, [panel, computerOpen, computerBot?.id, active?.id, computer?.state]);

  /** Open the computer view. Only an explicit Take control asks for the lease. */
  async function openComputer(botId?: string, takeControl = false, handoffRunId?: string) {
    const id = botId ?? active?.id;
    if (!id) return false;
    const bot = botsRef.current.find((candidate) => candidate.id === id);
    if (!bot) return false;
    computerBotIdRef.current = id;
    setComputerBotId(id);
    const cached = computerCacheRef.current.get(id);
    const targetComputer = computer?.botId === id ? computer : (cached?.computer ?? null);
    const targetScreen = computer?.botId === id ? screenUrl : (cached?.screenUrl ?? null);
    if (computer?.botId !== id) {
      commitComputer(targetComputer);
      setScreenUrl(targetScreen);
    }
    if (handoffRunId) setScreenUrl(null);
    // Reopening during a boot shows it; a second boot would be refused as busy.
    const bootInFlight = bootsInFlight.current.has(id) || targetComputer?.state === "booting";
    setComputerOpen(true);
    computerVisible.current = true;
    if (bootInFlight && !takeControl) {
      // An external boot may have finished since this snapshot was cached.
      if (!bootsInFlight.current.has(id)) await refreshComputerFor(id).catch(() => undefined);
      return true;
    }
    const needsTakeover = takeControl && (Boolean(handoffRunId) || !userHoldsComputerControl(targetComputer, id));
    const blocked = !handoffRunId && computerTakeoverBlocked(targetComputer, snapshot?.run?.status);
    try {
      await bootComputer({
        botId: id,
        takeControl: needsTakeover && !blocked,
        showProgress: (needsTakeover && !blocked) || targetComputer?.state !== "running",
        force: targetComputer?.state !== "running",
        handoffRunId,
      });
      return true;
    } catch {
      // computerError already set in bootComputer
      return false;
    }
  }
  openComputerRef.current = openComputer;
  const browserHandoffPending = useRef(false);
  const tabViewRef = useRef<TabView | null>(null);
  const [tabViewBotId, setTabViewBotId] = useState<string | null>(null);
  function endTabView(view: TabView) {
    if (tabViewRef.current !== view) return;
    tabViewRef.current = null;
    setTabViewBotId(null);
  }
  const onOpenComputer = useCallback((id?: string, runId?: string) => {
    if (!runId) {
      void openComputerRef.current(id);
      return;
    }
    const targetBotId = id ?? activeBotId.current;
    if (!targetBotId || browserHandoffPending.current) return;
    const chat = readVisit.current.visit;
    browserHandoffPending.current = true;
    void rpc.computer.focusBrowserTab({ botId: targetBotId, runId })
      .catch((error: unknown) => ({ state: errorStatus(error) === 404 ? "unsupported" : "unavailable" } as const))
      .then(async ({ state }) => {
        if (!alive.current || readVisit.current.visit !== chat) return;
        if (state === "focused") {
          // Show only the conversation's tab once control is the user's.
          const view: TabView = { botId: targetBotId, runId, ready: false };
          tabViewRef.current = view;
          setTabViewBotId(targetBotId);
          const opened = await openComputerRef.current(targetBotId, true, runId);
          if (!opened || !view.ready) endTabView(view);
          return;
        }
        if (state === "unsupported") {
          await openComputerRef.current(targetBotId);
          return;
        }
        toast.error(t`Could not open this conversation’s browser tab.`);
        // The request still waits for the person: show the computer so they can still help.
        await openComputerRef.current(targetBotId);
      })
      .finally(() => { browserHandoffPending.current = false; });
  }, [rpc, t]);

  async function releaseComputer(reason?: ComputerReleaseReason) {
    const botId = computerBotIdRef.current ?? activeBotId.current;
    if (!botId) return;
    if (tabViewRef.current?.botId === botId) endTabView(tabViewRef.current);
    try {
      await rpc.computer.release({ botId, reason });
      if (computerBotIdRef.current !== botId && activeBotId.current !== botId) return;
      await refreshComputerFor(botId).catch(() => undefined);
      const groupId = activeGroupId.current;
      if (groupId) {
        await refreshGroupThreadRef.current(groupId).catch(() => undefined);
      }
    } catch {
      if (computerBotIdRef.current !== botId && activeBotId.current !== botId) return;
      setComputerError(t`Could not continue`);
      setComputerErrorFromScreen(false);
    }
  }

  function dismissComposerError() {
    // The strip shows one message at a time, so only dismiss the run failure when it is the
    // one on screen; otherwise a live run would be silenced before it has even failed.
    const failedRunId = displayedRunErrorId;
    setSendError(null);
    if (failedRunId) {
      rememberSeenRunErrorId(failedRunId);
      setDismissedRunErrorIds((current) => new Set(current).add(failedRunId));
    }
  }

  retryFailedRunRef.current = retryFailedRun;
  async function retryFailedRun(options?: { silent?: boolean }) {
    const runId = displayedRunErrorId;
    if (!runId || retryInFlight.current || !activeSnapshot) return;
    const target: { groupId: string } | { botId: string } = inGroup
      ? { groupId: groupId! } : { botId: active!.id };
    const epoch = historyEpoch.current;
    const isCurrent = () => retryInFlight.current === runId && epoch === historyEpoch.current &&
      ("groupId" in target ? activeGroupId.current === target.groupId : activeBotId.current === target.botId);
    const refresh = () => "groupId" in target ? refreshGroupThread(target.groupId) : refreshThread(target.botId);
    retryInFlight.current = runId;
    setRetryingRunId(runId);
    try {
      const outcome = await retryOriginalThreadRun({runId, threadId: activeSnapshot.threadId,
        refresh, retry: () => rpc.threads.retry({ ...target, runId }), isCurrent});
      if (!isCurrent() || outcome === "inactive") return;
      if (outcome === "not_retryable" || outcome === "unsafe") {
        setUnretryableRunIds(current => new Set(current).add(runId));
      }
      if (outcome === "unsafe") {
        toast.info(unsafeRunRetryText());
        return;
      }
      if (outcome === "retried") {
        setSendError(null);
        setDismissedRunErrorIds(current => new Set(current).add(runId));
      } else if (outcome === "not_retryable") {
        setSendError(t`This task cannot be retried. Continue in the chat.`);
      } else if (outcome === "changed") {
        setSendError(null);
        toast.info(t`The task state changed. The chat has been refreshed.`);
      } else {
        setSendError(t`Wait for the current task to finish before retrying.`);
      }
    } catch (error) {
      // The automatic maintenance retry keeps the original error visible and
      // tries again with backoff; only an explicit retry surfaces its failure.
      if (isCurrent() && !options?.silent) setSendError(errorText(error, t`Could not continue`));
    } finally {
      if (retryInFlight.current === runId) {
        retryInFlight.current = null;
        setRetryingRunId(null);
      }
    }
  }

  const normalScreenUrl = embeddableScreenUrl(screenUrl);
  const embeddedScreenUrl =
    screenLowBandwidthBot && screenLowBandwidthBot === computerBot?.id
      ? reducedVncScreenUrl(normalScreenUrl) ?? normalScreenUrl
      : normalScreenUrl;
  const hasControl = userHoldsComputerControl(computer, computerBot?.id);
  const screenFailure =
    Boolean(screenLoadError) ||
    Boolean(computerError && computerErrorFromScreen && !screenUrl) ||
    screenMissing({
      state: computer?.state,
      kind: computer?.kind,
      booting,
      screenUrlLoaded: Boolean(computerBot?.id && screenUrlLoadedBotId === computerBot.id),
      embeddedUrl: embeddedScreenUrl,
    });
  const hideScreenLoadError = computerErrorFromScreen && Boolean(embeddedScreenUrl);
  const computerFailure =
    computerError && !hideScreenLoadError
      ? computerError
      : screenFailure
        ? (screenLoadError ?? t`Could not connect to the computer screen`)
        : !booting && computer?.state === "error"
          ? t`Computer failed to boot`
          : null;
  const computerScreenError = computerFailure ? (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 text-center text-sm">
      {screenFailure ? (
        <p>
          <Trans>Screen not connected</Trans>
        </p>
      ) : null}
      <p className="text-destructive">{computerFailure}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          if (!computerBot) return;
          setScreenLoadError(null);
          if (computer?.state === "running") {
            // An explicit retry clears any error; background screen reads clear only their own.
            setComputerError(null);
            setComputerErrorFromScreen(false);
            setScreenUrl(null);
            setScreenUrlLoadedBotId(null);
            void refreshComputerScreen(computerBot.id, { renewTab: true });
          } else
            void bootComputer({
              botId: computerBot.id,
              takeControl: false,
              showProgress: true,
              force: true,
            }).catch(() => undefined);
        }}
      >
        <Trans>Retry screen</Trans>
      </Button>
      {screenFailure && computer?.state === "running" && computerBot ? (
        <ComputerMaintenanceActions
          visibleRecover
          botId={computerBot.id}
          computer={computer}
          onChanged={async () => {
            await refreshComputerFor(computerBot.id);
          }}
        />
      ) : null}
    </div>
  ) : null;
  // Booting shows inline with the screen's own Close; leaving it lets the boot finish.
  const computerBooting =
    booting || computer?.state === "booting" ? (
      <span className="flex flex-col items-center gap-3">
        <Spinner aria-hidden className="size-5 motion-reduce:animate-none" />
        {t`Booting live desktop…`}
      </span>
    ) : null;
  const computerPreviewScreen =
    !computerOpen &&
    computer?.kind !== "desktop" &&
    computer?.state === "running" &&
    Boolean(embeddedScreenUrl) &&
    !computerScreenError;
  const showingRecoveryHint =
    !computerOpen &&
    computer?.kind !== "desktop" &&
    !computerPreviewScreen &&
    !computerScreenError &&
    showComputerRecoveryHint;

  const { label: name, initial: initials } = accountDisplay(session.data?.user ?? {}, t`You`);

  const botMenuContent = contextChat ? (
    <BotContextMenu
      bot={contextChat}
      onClose={closeBotMenu}
      sections={botSections}
      onTogglePinned={() => {
        setBotMenu(null);
        const request = contextBot
          ? rpc.bots.update({ botId: contextBot.id, pinned: !contextBot.pinned })
          : rpc.groups.update({
              groupId: contextGroup!.id,
              pinned: !contextGroup!.pinned,
            });
        void request.then(() => refreshBots());
      }}
      onToggleUnread={() => {
        const unread = !contextChat.unread;
        setBotMenu(null);
        if (contextBot) {
          // From the sidebar: Mark as Read reads the conversations too; Mark as Unread marks the newest reply.
          const request = unread ? markMicoUnread(contextBot) : markMicoAllRead(contextBot);
          void request.catch(() => undefined);
        } else {
          const groupId = contextGroup!.id;
          if (unread) manuallyUnread.current.add(groupId);
          else {
            manuallyUnread.current.delete(groupId);
            if (readVisit.current.chat === `group:${groupId}`) setMarkedUnread(null);
          }
          const request = readInOrder(`group:${groupId}`, () =>
            unread ? rpc.threads.markUnread({ groupId }) : rpc.threads.markRead({ groupId }),
          );
          void request
            .then(() =>
              setGroups((current) =>
                current.map((group) =>
                  group.id === contextGroup!.id ? { ...group, unread } : group,
                ),
              ),
            )
            .catch(() => {
              // A failed Mark as Unread leaves the group as it was, readable again.
              if (unread) manuallyUnread.current.delete(groupId);
            });
        }
      }}
      onMoveToSection={(sectionId) => {
        setBotMenu(null);
        if (sectionId === contextChat.sectionId) return;
        const request = contextBot
          ? rpc.bots.update({ botId: contextBot.id, sectionId })
          : rpc.groups.update({ groupId: contextGroup!.id, sectionId });
        void request.then(() => { revealFolderOrder(); return refreshBots(); });
      }}
      onCreateSection={() => {
        setNewSectionTarget(
          contextBot ? { kind: "bot", chat: contextBot } : { kind: "group", chat: contextGroup! },
        );
        setBotMenu(null);
      }}
      onRenameSection={(sectionId) => {
        const section = botSections.find((item) => item.id === sectionId);
        const spaceId = bootstrapMe?.spaceId;
        if (section && spaceId) setRenameSectionTarget({ section, spaceId });
        setBotMenu(null);
      }}
      onEdit={() => {
        openChatSettings(contextBot ? "bot" : "group", contextChat.id);
        setBotMenu(null);
      }}
      onDuplicate={() => {
        setBotMenu(null);
        const request = contextBot
          ? rpc.bots.duplicate({ botId: contextBot.id })
          : rpc.groups.duplicate({ groupId: contextGroup!.id });
        void request.then(async (chat) => {
          await refreshBots();
          navigate(contextBot ? `/app/${chat.id}` : `/app/g/${chat.id}`);
        });
      }}
      onClear={() => {
        setClearTarget(
          contextBot ? { kind: "bot", chat: contextBot } : { kind: "group", chat: contextGroup! },
        );
        setBotMenu(null);
      }}
      onArchive={() => {
        setBotMenu(null);
        const request = contextBot
          ? rpc.bots.archive({ botId: contextBot.id })
          : rpc.groups.archive({ groupId: contextGroup!.id });
        void request.then(() => refreshBots(true));
      }}
      onDelete={() => {
        if (contextBot) setDeleteTarget(contextBot);
        else setDeleteGroupTarget(contextGroup!);
        setBotMenu(null);
      }}
      onNewConversation={contextBot ? () => {
        setBotMenu(null);
        openSpaceChat(contextBot.spaceId, `/app/${encodeURIComponent(contextBot.id)}?draft=1`);
      } : undefined}
      conversationsUnread={(contextBot?.conversations?.unread ?? 0) > 0}
      onMarkAllRead={contextBot ? () => {
        setBotMenu(null);
        void markMicoAllRead(contextBot).catch(() => toast.error(t`Could not mark the chats as read. Try again.`));
      } : undefined}
    />
  ) : null;
  const asideKey = JSON.stringify([userId, currentSpaceId, active?.id, taskScope?.taskThreadId]);
  const asideVisible = !inGroup && Boolean(sideQuestionTargets[asideKey]?.visible);
  function hideAside() {
    setSideQuestionTargets(current => current[asideKey] ? { ...current, [asideKey]: { ...current[asideKey], visible: false } } : current);
  }
  function closeAside(key = asideKey) {
    setSideQuestionTargets(current => { const next = { ...current }; delete next[key]; return next; });
  }
  function openAside(text = "") {
    if (!active || inGroup || !userId || !currentSpaceId) return;
    const append = { id: newClientId(), text };
    reviewWorkspace?.hide(); setPanel(null); setComputerOpen(false);
    setSideQuestionTargets(current => ({ ...current, [asideKey]: {
      ...current[asideKey], botId: active.id, name: active.name, color: active.color,
      rpc: current[asideKey]?.rpc ?? rpc, taskThreadId: taskScope?.taskThreadId, visible: true, append,
    } }));
  }
  const canMeet = Boolean(active && !inGroup && !guestMode && userId && currentSpaceId &&
    !sharedSpaces.some(space=>space.id===currentSpaceId) && desktopBridge()?.meeting && desktopBridge()?.localVoice);
  const chatTools = {
    onMeeting: canMeet ? () => { hideAside(); setPanel(null); setMeetingKey(asideKey); } : undefined,
    onBrowser: () => { hideAside(); setPanel(null); reviewWorkspace?.show(); },
    onFiles: () => showLibrary(),
    onSettings: () => { hideAside(); reviewWorkspace?.hide(); setPanel(inGroup ? "group-settings" : "settings"); },
    onVoice: inGroup ? (groupVoiceTarget ? () => { hideAside(); reviewWorkspace?.hide(); setPanel(null); setVoiceConversation({ ...groupVoiceTarget, rpc, spaceId: currentSpaceId }); } : undefined)
      : active ? () => { hideAside(); reviewWorkspace?.hide(); setPanel(null); setVoiceConversation({ id: active.id, name: active.name, color: active.color, busyMessageMode: active.busyMessageMode, rpc, spaceId: currentSpaceId, taskThreadId: taskScope?.taskThreadId }); } : undefined,
  };
  const openComputerWorkspace = () => {
    hideAside(); reviewWorkspace?.hide(); setPanel("computer");
    if (active) void refreshThread(active.id).catch(() => undefined);
  };
  const workAreaHeader = (mode: "browser" | "computer") => <WorkAreaHeader active={mode} onBrowser={chatTools.onBrowser}
    onComputer={!inGroup && active ? openComputerWorkspace : undefined} onFiles={chatTools.onFiles} onSettings={chatTools.onSettings} onVoice={chatTools.onVoice}
    onComputerSettings={!inGroup && active ? () => openSettings("computer") : undefined}
    onClose={() => { reviewWorkspace?.hide(); setPanel(null); }}
    maintenance={mode === "computer" && active && !computerOpen && computerPanelNeedsMaintenance(computer?.state, booting) ? <ComputerMaintenanceActions botId={active.id} computer={computer} onChanged={async()=>{await refreshThread(active.id);}}/> : undefined} />;
  const marketplaceView = searchParams.get("view") === "marketplace" || overlay?.kind === "integrations";
  const libraryView = searchParams.get("view") === "library";
  const memoryView = searchParams.get("view") === "memory";
  const networkView = searchParams.get("view") === "network";
  const openMemoryNote = (noteId: string) => showMemory(noteId);
  function showMemory(noteId?: string) {
    if (activityMode) toggleActivityMode();
    reviewWorkspace?.hide();
    setPanel(null);
    setComputerOpen(false);
    setMobileSidebarOpen(false);
    const next = withShellOverlay(searchParams, null);
    next.set("view", "memory");
    if (noteId) { next.set("note", noteId); next.delete("memory"); }
    next.delete("task");
    next.delete("file");
    next.delete("libraryBot");
    setSearchParams(next);
  }
  function showNetworkStats() {
    if (activityMode) toggleActivityMode();
    reviewWorkspace?.hide();
    setPanel(null);
    setComputerOpen(false);
    setMobileSidebarOpen(false);
    const next = withShellOverlay(searchParams, null);
    next.set("view", "network");
    next.delete("task");
    setSearchParams(next);
  }
  function showLibrary(botId?: string) {
    if (activityMode) toggleActivityMode();
    reviewWorkspace?.hide();
    setPanel(null);
    setComputerOpen(false);
    setMobileSidebarOpen(false);
    const next = withShellOverlay(searchParams, null);
    next.set("view", "library");
    next.delete("task");
    next.delete("file");
    if (botId) next.set("libraryBot", botId);
    else next.delete("libraryBot");
    setSearchParams(next);
  }
  const firstMicoSetup = initialBotsLoaded && Boolean(bootstrapMe) &&
    bots.length === 0 && groups.length === 0 && archivedBots.length === 0 && archivedGroups.length === 0;
  function showBotImport(fromDialog: boolean) {
    setCreateBotOpen(false);
    setDroppedAgent(null);
    setImportFromDialog(fromDialog);
    setPanel("import-agent");
  }
  const openTranscriptImport = useCallback(() => {
    setDroppedAgent(null);
    setImportFromDialog(false);
    setPanel("import-agent");
  }, []);
  const openTranscriptImportSetup = useCallback((target: import("./shell/import-setup-card").ImportSetupTarget) => {
    importSetupOpen.current = true;
    if (target.kind === "models") setOverlay({ kind: "settings", section: "models", spaceId: null });
    else if (target.kind === "mcp") setOverlay({ kind: "mcp", serverId: target.serverId });
    else {
      const next = new URLSearchParams(searchParams);
      next.set("routine", target.routineId);
      setSearchParams(next);
    }
  }, [searchParams, setOverlay, setSearchParams]);
  const storeAvailable = hifaStoreEnabled();
  const appsEnabled = storeAvailable && videoStudioEnabled(import.meta.env.VITE_MYCELLIOS_VIDEO_STUDIO);
  const requestedMarketplaceTab = marketplaceTab(searchParams.get("market"));
  const activeMarketplaceTab = requestedMarketplaceTab;
  const appsOpen = marketplaceView && activeMarketplaceTab === "mycellios-apps";
  const openApps = () => { if (storeAvailable) showMarketplace("mycellios-apps"); };
  function showMarketplace(tab:MarketplaceTab="apps") {
    if(activityMode) toggleActivityMode(); reviewWorkspace?.hide();setPanel(null);setComputerOpen(false);
    const next=withShellOverlay(searchParams,null);next.set("view","marketplace");next.set("market",tab);next.delete("task");next.delete("routine");setSearchParams(next);setMobileSidebarOpen(false);
  }
  useEffect(()=>{if(searchParams.has("integrations")){const next=withShellOverlay(searchParams,null);next.set("view","marketplace");next.set("market","apps");setSearchParams(next,{replace:true});}},[searchParams,setSearchParams]);
  const workflowView = searchParams.get("view") === "workflows";
  const usageView = searchParams.get("view") === "usage";
  const usageBotId = searchParams.get("usageBot") ?? undefined;
  const showUsage = () => openUsage();
  function openUsage(botId?: string) {
    if (activityMode) toggleActivityMode();
    reviewWorkspace?.hide();
    setPanel(null);
    setComputerOpen(false);
    const next = new URLSearchParams(searchParams);
    next.set("view", "usage");
    next.delete("task");
    next.delete("routine");
    if (botId) next.set("usageBot", botId);
    else next.delete("usageBot");
    setSearchParams(next);
    setMobileSidebarOpen(false);
  }
  const scheduleView = searchParams.get("view") === "schedule";
  const showSchedule = () => { if (activityMode) toggleActivityMode(); reviewWorkspace?.hide(); setPanel(null); setComputerOpen(false); const next = new URLSearchParams(searchParams); next.set("view", "schedule"); next.delete("task"); next.delete("routine"); setSearchParams(next); setMobileSidebarOpen(false); };
  const taskView = searchParams.get("view") === "tasks";
  const showTasks = () => { if (activityMode) toggleActivityMode(); reviewWorkspace?.hide(); setPanel(null); setComputerOpen(false); const next = new URLSearchParams(searchParams); next.set("view", "tasks"); next.delete("task"); setSearchParams(next); setMobileSidebarOpen(false); };
  const showWorkflows = () => { if (activityMode) toggleActivityMode(); reviewWorkspace?.hide(); setPanel(null); setComputerOpen(false); const next = new URLSearchParams(searchParams); next.set("view", "workflows"); next.delete("flow"); setSearchParams(next); };
  const routineView = searchParams.get("view") === "routines";
  const exitRoutineView = () => {
    const next = new URLSearchParams(searchParams); next.delete("view"); next.delete("flow"); next.delete("task"); next.delete("usageBot");
    next.delete("file"); next.delete("libraryBot"); next.delete("note"); next.delete("memory");
    next.delete("workflow"); next.delete("execution");
    setSearchParams(next); setPanel(null);
  };
  const showRoutines = () => {
    if (!routinesAvailable()) {
      const next = new URLSearchParams(searchParams); next.set("view", "routines");
      setPanel(null); setSearchParams(next); return;
    }
    if (activityMode) toggleActivityMode();
    reviewWorkspace?.hide(); setPanel(null);
    if (inGroup || !active) {
      const first = bots[0];
      if (first) navigate(`/app/${first.id}?view=routines`);
      else setCreateBotOpen(true);
    } else {
      const next = new URLSearchParams(searchParams); next.set("view", "routines"); next.delete("m"); next.delete("routine");
      setSearchParams(next);
    }
  };
  const openRosterChat = (spaceId: string, path: string) => openSpaceChat(spaceId, routineView && /^\/app\/[^/]+$/.test(path) ? `${path}?view=routines` : path);
  const conversationSelection = useRef(0);
  function selectConversation(target?: string) {
    clearLocalConversationText();
    const selection = ++conversationSelection.current;
    const draft = target === NEW_CONVERSATION_TAB;
    const threadId = draft ? undefined : target;
    if (!active || (draft ? newConversation : !newConversation && threadId === taskScope?.taskThreadId)) return;
    if (!draft) void warmConversation(active.id, threadId);
    const state = seedStateRef.current;
    const destinationTask = threadId ? { botId: active.id, taskThreadId: threadId } : undefined;
    if (state?.me) {
      const { chat: _chat, me, ...lists } = state;
      primeConversationSeed(userId ?? null, shellSpaceId, { ...lists, me }, active.id, destinationTask);
    }
    const next = new URLSearchParams(searchParamsRef.current);
    next.delete("m");
    next.delete("draft");
    if (threadId) next.set("task", threadId); else next.delete("task");
    if (draft) next.set("draft", "1");
    // Without a snapshot in memory, Desktop paints the conversation's saved text (if any) while
    // the authorized read started above is pending. Navigation never waits for it.
    const history = desktopBridge()?.conversationHistory;
    const destinationKey = destinationTask &&
      spaceQueries(userId ?? null, shellSpaceId, destinationTask).threads.get.queryKey({ input: { botId: active.id } });
    if (threadId && destinationKey && userId && state?.me?.userId === userId && currentAccountSpaceId && history &&
      !guestMode && !queryClient.getQueryData(destinationKey)) {
      const scope = { userId, spaceId: currentAccountSpaceId, botId: active.id, threadId };
      void history.read(scope).then(recent => {
        if (selection === conversationSelection.current && !queryClient.getQueryData(destinationKey)) {
          showLocalConversationText(scope, recent);
        }
      }, () => undefined);
    }
    navigate({ pathname: `/app/${encodeURIComponent(active.id)}`, search: next.toString() },
      { state: { conversationSwitch: !draft } });
  }
  /** Opens a conversation, the draft or the main chat in the chat itself, keeping its tab. */
  function openConversationInChat(target?: string) {
    if (target && target !== NEW_CONVERSATION_TAB && conversationScope) updateConversationTabs(conversationScope, state => openTab(state, target));
    selectConversation(target);
  }
  const selectConversationRef = useRef(openConversationInChat);
  selectConversationRef.current = openConversationInChat;
  const activeChatRef = useRef<{ botId?: string; group: boolean }>({ group: false });
  activeChatRef.current = { botId: active?.id, group: inGroup };
  /** Links in the transcript open this Mico's conversations as its tabs do, without a reload. */
  const openConversationLink = useCallback((botId: string, threadId: string) => {
    const chat = activeChatRef.current;
    if (chat.group || chat.botId !== botId) return false;
    selectConversationRef.current(threadId);
    return true;
  }, []);
  /** Copies the turn that ends with this Mico message into a new conversation and opens it next to this tab. */
  const branching = useRef(false);
  const [messageDelete, setMessageDelete] = useState<{ scope: string; taskId?: string; id: string } | null>(null);
  const deletingMessage = messageDelete?.scope === conversationScope && messageDelete?.taskId === taskScope?.taskThreadId ? messageDelete : null;
  const requestMessageDeletion = useCallback((message: ThreadMessage) => {
    if (conversationScope) setMessageDelete({ scope: conversationScope, taskId: taskScope?.taskThreadId, id: message.id });
  }, [conversationScope, taskScope?.taskThreadId]);
  async function confirmMessageDeletion() {
    setMessageDelete(null);
    if (!active || !deletingMessage) return;
    try {
      await rpc.threads.deleteOwnMessage({ botId: active.id, taskThreadId: taskScope?.taskThreadId, messageId: deletingMessage.id });
    } catch (cause) {
      toast.error(errorText(cause, t`Could not delete the message. Try again.`));
    }
  }
  async function branchFromMessage(message: ThreadMessage) {
    if (!active || inGroup || activeProject || !conversationScope || branching.current) return;
    branching.current = true;
    try {
      const branch = await branchConversation({ rpc, scope: conversationScope, botId: active.id,
        source: taskScope?.taskThreadId, messageId: message.id });
      selectConversation(branch.threadId);
    } catch (cause) {
      toast.error(errorText(cause, t`Could not branch the conversation. Try again.`));
    } finally { branching.current = false; }
  }
  const branchFromMessageRef = useRef(branchFromMessage);
  branchFromMessageRef.current = branchFromMessage;
  const onBranchMessage = useCallback((message: ThreadMessage) => { void branchFromMessageRef.current(message); }, []);
  /** The branch divider opens its source at the turn it was copied from. */
  function openBranchSource(block: BranchOriginBlock) {
    if (!active) return;
    const params = new URLSearchParams();
    if (!block.main) {
      params.set("task", block.threadId);
      if (conversationScope) updateConversationTabs(conversationScope, state => openTab(state, block.threadId));
    }
    params.set("m", block.messageId);
    navigate({ pathname: `/app/${encodeURIComponent(active.id)}`, search: `?${params}` });
  }
  const renderBranchOrigin = (message: ThreadMessage, block: BranchOriginBlock) => {
    const source = branchSource(block, conversationRows, currentConversation);
    return <BranchOriginDivider messageId={message.id} source={source}
      onOpen={source.kind === "deleted" ? undefined : () => openBranchSource(block)} />;
  };
  // Branching is a desktop and web action: not on phones, in groups, projects or floating chats.
  const branchingOffered = Boolean(active && !inGroup && !activeProject && !newConversation && !isMobileSidebar && !floatingChat);
  const renderTaskTabs = (close?: () => void, inMenu = isMobileSidebar) => (
    <>
    {active && !inGroup && !activeProject ? <MicoTaskTabs
      inMenu={inMenu}
      key={JSON.stringify([userId, shellSpaceId, active.id])}
      scope={JSON.stringify([userId, shellSpaceId, active.id])}
      botId={active.id} taskThreadId={taskScope?.taskThreadId} newConversationOpen={newConversation} rpc={rpc}
      confirmDelete={isMobileSidebar}
      messageCount={activeSnapshot?.messages.length ?? 0}
      refreshKey={active.conversations?.revision}
      onConversationsChanged={() => void refreshBots().catch(() => undefined)}
      onWarm={warmConversation}
      onSelect={threadId => {
        close?.();
        selectConversation(threadId);
      }}
    /> : null}
    </>
  );
  const canCompactActive = Boolean(active && !activeProject && !active.archivedAt && (!active.agentEngine || active.agentEngine === "pi"));
  const renderToolsExtras = (dismiss: () => void) => {
          const closeTools = () => { dismiss(); };
          return <>
            {active && !inGroup && !desktopBridge()?.chatWindow ? <FloatingChatButton userId={userId} spaceId={currentSpaceId} botId={active.id} inMenu onOpened={closeTools} /> : null}
            {active && !inGroup && !taskScope && !activeProject ? <OpenMycelliosDev key={`dev:${userId}:${shellSpaceId}:${active.id}`} botId={active.id} /> : null}
            {isMobileSidebar && active && !inGroup ? <ChatHeaderModel key={`menu-model:${active.id}`} inMenu bot={active} me={bootstrapMe}
              onConnections={() => { closeTools(); openSettings("models"); }} onSave={patch => saveChatModel(active.id, patch)} /> : null}
            {isMobileSidebar ? renderTaskTabs(closeTools) : null}
            {isMobileSidebar && activeSnapshot && !newConversation ? <>
              {pinTarget ? <Button variant="ghost" data-mobile-chat-action onClick={() => { closeTools(); setMobileMessageTool("search"); }}>
                <Search size={16} aria-hidden />{t`Search messages`}
              </Button> : null}
              {active || activeGroup ? <Button variant="ghost" data-mobile-chat-action onClick={() => { closeTools(); setMobileMessageTool("pins"); }}>
                <Pin size={16} aria-hidden />{t`Pinned messages`}
              </Button> : null}
            </> : null}
            {active && !inGroup && !activeProject ? <LocalProject key={JSON.stringify([userId, shellSpaceId, active.id])} botId={active.id} rpc={rpc} inMenu
              onTask={threadId => { closeTools(); projectCollection.refresh(); navigate({ pathname: `/app/${encodeURIComponent(active.id)}`, search: `task=${encodeURIComponent(threadId)}` }); }} /> : null}
            {!inGroup && active && !taskScope && (bootstrapMe?.phoneCallsEnabled || call?.botId === active.id) ? <Button variant="ghost" data-mobile-chat-action
              data-testid="call-button" aria-label={call?.botId === active.id ? t`Open call` : t`Call`}
              onClick={() => { closeTools(); if (call?.botId === active.id) setCallMinimized(false); else callBot(active); }}>
              <Phone size={16} aria-hidden />{call?.botId === active.id ? t`Open call` : t`Call`}
            </Button> : null}
            {!taskScope ? <InviteFriends key={userId} userId={userId} inMenu /> : null}
            {active && !inGroup && activeSnapshot && !newConversation && canCompactActive ? <Button variant="ghost" data-mobile-chat-action
              onClick={() => { closeTools(); setContextRequest("compact"); }}><Minimize2 size={16} aria-hidden />{t`Compact now…`}</Button> : null}
            {active && !inGroup && activeSnapshot && !newConversation && !taskScope ? <Button variant="ghost" data-mobile-chat-action
              onClick={() => { closeTools(); setContextRequest("reset"); }}><RotateCcw size={16} aria-hidden />{t`Reset context…`}</Button> : null}
          </>;
        };
  const toolsScope = JSON.stringify([userId, currentSpaceId, active?.id, taskScope?.taskThreadId]);
  const canShowTools = !guestMode && !isMobileSidebar && userId && currentSpaceId && active &&
    !floatingChat && !inGroup && !activityView && !networkView && !libraryView && !memoryView && !marketplaceView && !workflowView && !scheduleView && !usageView && !taskView && !routineView;
  const parallelEnabled = Boolean(userId && currentSpaceId && (canShowTools || (directView && !isMobileSidebar && !floatingChat)));
  const toolsOpen = !!canShowTools && toolsTarget === toolsScope;
  const toolsVisible = toolsOpen && !panel && adeWidth !== 0;
  const closeDevelopmentTools = () => {
    setToolsTarget(null);
    toolsTrigger.current?.focus({ preventScroll: true });
  };
  const renderHeaderActions = (close?: () => void) => (
    <>
    {!guestMode && active && currentSpaceId && !inGroup && !taskScope && !call && !voiceConversation && !desktopBridge() ?
      <Dive key={JSON.stringify([userId, currentSpaceId, active.id])} bot={active} space={currentSpaceId} /> : null}
    {active && !inGroup ? <NewChatControl key={`context-actions:${active.id}`} botId={active.id} name={active.name} color={active.color}
      canCompact={canCompactActive} request={contextRequest} onRequestHandled={clearContextRequest}
      onStarted={() => { closeAside(); void refreshThread(active.id).catch(() => undefined); }} /> : null}
    {/* Mobile opens search and pins from Chat tools. Desktop keeps its header and shortcut. */}
    {!inGroup && active && desktopBridge()?.chatWindow ? <FloatingChatButton userId={userId} spaceId={currentSpaceId} botId={active.id} /> : null}
      {!inGroup && active && !isMobileSidebar ? <ChatHeaderModel key={`model:${active.id}`} bot={active} me={bootstrapMe} onConnections={() => openSettings("models")} onSave={patch => saveChatModel(active.id, patch)} /> : null}
      {!inGroup && active && activeSnapshot && !newConversation ? <span className="contents @max-[28rem]:hidden"><ConversationContextMeter key={`context:${activeSnapshot.threadId}`} rpc={rpc}
        scope={JSON.stringify([userId, shellSpaceId])} botId={active.id} taskThreadId={taskScope?.taskThreadId}
        refreshKey={contextRefreshKey(activeSnapshot.run)} /></span> : null}
      {pinTarget && activeSnapshot && !newConversation ? <span className={isMobileSidebar ? "contents" : "contents @max-[28rem]:hidden"}><ChatSearchButton keyboardOnly={!isMobileSidebar}
        mobile={isMobileSidebar ? { anchor: mobileBrowserTrigger, open: mobileMessageTool === "search", onClose: () => setMobileMessageTool(null) } : undefined} key={`search:${activeSnapshot.threadId}`} rpc={rpc}
        scope={JSON.stringify([userId, shellSpaceId, pinTarget])} target={pinTarget} threadId={activeSnapshot.threadId} onJump={jumpToReplyMessage} /></span> : null}
      {(active || activeGroup) && activeSnapshot && !newConversation ? <span className={isMobileSidebar ? "contents" : "contents @max-[28rem]:hidden"}><PinnedMessagesButton
        mobile={isMobileSidebar ? { anchor: mobileBrowserTrigger, open: mobileMessageTool === "pins", onClose: () => setMobileMessageTool(null) } : undefined} key={`pins:${activeSnapshot.threadId}`} state={messagePins} onJump={jumpToReplyMessage}
        mico={!inGroup && active ? { rpc, scope: JSON.stringify([userId, shellSpaceId]), botId: active.id, name: active.name,
          threadId: activeSnapshot.threadId, onOpen: pin => void openPinnedConversation(pin) } : undefined} /></span> : null}
      {canShowTools && <SplitButton />}
      {canShowTools && <Button ref={toolsTrigger} variant="ghost" size="icon-sm"
        aria-label={t`Development tools`} title={t`Development tools`} aria-expanded={toolsVisible}
        onClick={() => {
          if (toolsVisible) return closeDevelopmentTools();
          hideAside();
          setComputerOpen(false);
          setPanel(null);
          if (reviewWorkspace?.open) reviewWorkspace.hide();
          setToolsTarget(toolsScope);
        }}><Code2 size={16} /></Button>}
      {(active || activeGroup) ? <ChatHeaderTools triggerRef={mobileBrowserTrigger}
        attention={conversationsWaiting > 0 && panel !== "conversations"}
        open={panel === "tools"} onToggle={() => {
          close?.();
          if (panel === "tools") setPanel(null);
          else { hideAside(); reviewWorkspace?.hide(); setComputerOpen(false); setPanel("tools"); }
        }} /> : null}
    </>
  );
  const sidebarSearch = miniSidebar ? null : !activityMode ? (
    <button
      type="button"
      data-testid="sidebar-search"
      aria-haspopup="dialog"
      onClick={() => commandPalette.current?.open()}
      className={isMobileSidebar
        ? "rk-sidebar-search mx-4 mb-[max(1rem,env(safe-area-inset-bottom))] mt-2 flex min-h-12 w-auto shrink-0 items-center gap-2 rounded-full border border-border px-3 text-start text-muted-foreground"
        : "rk-sidebar-search flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-full px-3 text-start text-sm text-muted-foreground"}
    >
      <Search size={16} strokeWidth={1.8} aria-hidden="true" />
      <span className="truncate">{t`Search`}</span>
    </button>
  ) : (
    <InputGroup
      data-testid="sidebar-search"
      className={isMobileSidebar
        ? "rk-sidebar-search mx-4 mb-[max(1rem,env(safe-area-inset-bottom))] mt-2 min-h-12 w-auto shrink-0 rounded-full border border-border text-muted-foreground"
        : "rk-sidebar-search h-[34px] min-w-0 flex-1 rounded-full text-muted-foreground"}
    >
      <InputGroupAddon>
        <Search size={16} strokeWidth={1.8} aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        value={activityMode ? activityFilters.query : query}
        onChange={(e) => {
          if (activityMode) setActivityFilters({ ...activityFilters, query: e.target.value });
          else setQuery(e.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (activityMode) {
            setActivityFilters({ ...activityFilters, query: "" });
            return;
          }
          setQuery("");
        }}
        placeholder={activityMode ? t`Search runs` : t`Search`}
        aria-label={activityMode ? t`Search runs` : t`Search`}
        autoComplete="off"
        name="sidebar-search"
      />
      {activityMode ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-sm"
            aria-label={t`Filters`}
            aria-expanded={activityFiltersExpanded}
            aria-controls={activityFiltersId}
            onClick={() => setActivityFiltersExpanded((expanded) => !expanded)}
            className="relative rounded-lg"
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            {activityFilterCount > 0 ? (
              <span
                data-testid="activity-filter-indicator"
                aria-hidden="true"
                className="absolute end-1 top-1 size-1.5 rounded-full bg-primary"
              />
            ) : null}
          </InputGroupButton>
        </InputGroupAddon>
      ) : (
        <InputGroupAddon align="inline-end">
          <SidebarViewMenu folders={sidebarFolders} hasUnread={sidebarHasUnread} onMarkAllRead={markEverythingRead} mobile={isMobileSidebar} />
        </InputGroupAddon>
      )}
    </InputGroup>
  );
  const personalSpace = sidebarSpaces.find(space => space.isDefault);
  const accountActions = (close?: () => void) => {
    if (!personalSpace || guestMode) return null;
    const label = t`Account`;
    const dismiss = () => { close?.(); setMenuOpen(false); };
    return <>
      {personalSpace.id !== currentSpaceId && (
        <Button variant="ghost" data-testid="return-to-account" data-destination={personalSpace.id}
          className="h-9 w-full justify-start gap-2.5 font-normal"
          onClick={() => {
            dismiss();
            const bot = personalSpace.bots[0];
            const group = personalSpace.groups[0];
            openRosterChat(personalSpace.id, bot ? `/app/${bot.id}` : group ? `/app/g/${group.id}` : "/app");
          }}>
          <UserRound aria-hidden />{label}
        </Button>
      )}
      <Button variant="ghost" data-testid="personal-space-settings"
        className="h-9 w-full justify-start gap-2.5 font-normal"
        onClick={() => { dismiss(); openSpaceSettings(personalSpace.id); }}>
        <Settings aria-hidden />{t`Settings for ${label}`}
      </Button>
      <ArchivedChats
        archivedBots={archivedBots}
        archivedGroups={archivedGroups}
        rpc={rpc}
        refreshBots={refreshBots}
        spaceName={personalSpace.id === currentSpaceId ? undefined : sidebarSpaces.find(space => space.id === currentSpaceId)?.name}
        setDeleteTarget={bot => { dismiss(); setDeleteTarget(bot); }}
        setDeleteGroupTarget={group => { dismiss(); setDeleteGroupTarget(group); }}
      />
    </>;
  };
  const profileMenu = !guestMode && personalSpace ? (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger className="app-no-drag rk-rail-button" data-testid="profile-menu-trigger"
        title={t`Profile`} aria-label={t`Account menu for ${name}`}>
        <UserRound size={19} strokeWidth={1.6} aria-hidden />
      </PopoverTrigger>
      <PopoverContent side="inline-end" align="end" className="app-no-drag max-h-[75dvh] w-72 gap-0 overflow-y-auto p-1">
        <Button variant="ghost" className="h-9 w-full justify-start font-medium"
          onClick={() => { setMenuOpen(false); openSettings("profile"); }}>
          <span className="truncate">{name}</span>
        </Button>
        {accountActions()}
      </PopoverContent>
    </Popover>
  ) : undefined;
  const sidebarFooter = (close?: () => void, rail = false) => (
    <SidebarFooter
      accountActions={accountActions(close)}
      onWhatsNew={() => { close?.(); setReleaseNotesOpen(true); }}
      showUpdates={false}
      mini={miniSidebar}
      rail={rail}
      logos={footerLogos}
      name={name}
      initials={initials}
      image={session.data?.user.image}
      email={session.data?.user.email}
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (!open) setLogOutError(null);
      }}
      onIntegrations={() => {
        close?.();
        setMenuOpen(false);
        setOverlay({ kind: "integrations" });
      }}
      onBoard={
        bootstrapMe?.ticketBoardEnabled
          ? () => {
              close?.();
              setMenuOpen(false);
              setMobileSidebarOpen(false);
              navigate("/app/board");
            }
          : undefined
      }
      onArtifacts={() => {
        close?.();
        setMenuOpen(false);
        showLibrary();
      }}
      onSettings={() => {
        close?.();
        setMenuOpen(false);
        openSettings("general");
      }}
      onUsage={() => {
        close?.();
        setMenuOpen(false);
        openSettings("usage");
      }}
      onLogOut={() => {
        setLogOutError(null);
        void logOut();
      }}
      signingOut={signingOut}
      logOutError={logOutError}
    />
  );
  const chromeCardMico = active ?? bots[0];
  const sidebarCredits = (
    <>
    {guestMode ? <GuestSidebarCard /> : null}
    <ChromeExtensionCard mico={chromeCardMico ? { id: chromeCardMico.id, color: chromeCardMico.color } : undefined} />
    <SidebarCredits key={userId} ownerId={userId ?? ""} onConnect={() => openSettings("models")} />
    </>
  );
  const mobileRosterMenu = (
    <MobileChatActions label={t`More`} onDismiss={() => setMenuOpen(false)}>
      {close => (
        <>
          <Button variant="ghost" data-mobile-chat-action disabled={!storeAvailable} onClick={() => { close(); openApps(); }}><LayoutGrid />Hifa Store{!storeAvailable ? <span className="ms-auto text-xs font-normal text-muted-foreground">{t`Coming soon`}</span> : null}</Button>
          <Button variant="ghost" data-mobile-chat-action onClick={() => { close(); showLibrary(); }}>
            <Archive />{t`Library`}
          </Button>
          <Button variant="ghost" data-mobile-chat-action aria-pressed={activityMode} onClick={() => { close(); toggleActivityMode(); }}>
            <Bell />{t`Run history`}
          </Button>
          <ProviderQuota scope={JSON.stringify([userId, currentSpaceId])} onModels={() => { close(); openSettings("models"); }} onUsage={() => { close(); showUsage(); }} compact={false} />
          <HelpMenu compact={false} onWhatsNew={() => { close(); setReleaseNotesOpen(true); }} />
          <PasskeyOffer />
          {sidebarCredits}
          {sidebarFooter(close)}
        </>
      )}
    </MobileChatActions>
  );
  const workspaceNavigation = (mobile = false) => <WorkspaceRail
    mobile={mobile}
    header={mobile ? <div className="mb-5 flex items-start justify-between gap-2">
      <div className="min-w-0"><SheetTitle className="text-2xl font-semibold">Mycellios</SheetTitle>
        <p className="mt-1 truncate text-sm text-muted-foreground">{spaces.find(space => space.id === currentSpaceId)?.name}</p></div>
      <Button variant="ghost" size="icon-lg" className="-me-2 -mt-1 size-11 shrink-0" aria-label={t`Close navigation`} onClick={() => mobileNavigation.close()}><X aria-hidden /></Button>
    </div> : undefined}
    footer={mobile ? sidebarFooter(() => mobileNavigation.close()) : !isMobileSidebar ? profileMenu : undefined}
    invite={!mobile && userId ? <InviteFriends key={userId} userId={userId} className="rk-rail-button" /> : undefined}
    onNavigate={mobile ? () => mobileNavigation.close() : undefined}
    apps={appsOpen} library={libraryView} memory={memoryView} onMemory={() => showMemory()} onApps={openApps} integrations={marketplaceView && activeMarketplaceTab === "apps"} onMarketIntegrations={() => showMarketplace("apps")} networkStats={networkView} onNetworkStats={showNetworkStats}
    marketplace={marketplaceView && !appsOpen} scope={JSON.stringify([userId, currentSpaceId])}
    activeBotId={inGroup ? undefined : active?.id}
    usage={usageView} schedule={scheduleView} onSchedule={showSchedule}
    tasks={taskView} onTasks={showTasks} activity={activityMode}
    workflows={workflowView} onWorkflows={showWorkflows} routines={routineView} onRoutines={showRoutines}
    onChats={() => { exitRoutineView(); if (activityMode) toggleActivityMode(); setBotsSidebarCollapsedPref(false); if (mobile) setMobileSidebarOpen(true); }}
    onActivity={() => { exitRoutineView(); if (!activityMode) toggleActivityMode(); setBotsSidebarCollapsedPref(false); if (mobile) setMobileSidebarOpen(true); }}
    onArtifacts={() => showLibrary()} onIntegrations={() => setOverlay({ kind: "integrations" })}
    onUsage={showUsage} onSettings={() => openSettings("general")}
    onModels={isMobileSidebar ? undefined : () => openSettings("models")}
    onWhatsNew={() => setReleaseNotesOpen(true)}
    onPrivate={privateMicosBridge() ? () => setOverlay({ kind: "private" }) : undefined}
    onBoard={bootstrapMe?.ticketBoardEnabled ? () => navigate("/app/board") : undefined}
  />;
  const activitySpace = !guestMode && !floatingChat && userId ? currentSpaceId : null;
  const [decisionSpace, setDecisionSpace] = useState<string | null>(null);
  const decisionPanelOpen = !!activitySpace && decisionSpace === activitySpace;
  useEffect(() => {
    if (!decisionPanelOpen || panel || toolsOpen || computerOpen || reviewWorkspace?.open || asideVisible) setDecisionSpace(null);
  }, [decisionPanelOpen, panel, toolsOpen, computerOpen, reviewWorkspace?.open, asideVisible]);
  const [pendingSpace, setPendingSpace] = useState<string | null>(null);
  const [selection, setSelectionKey] = useState<string | null>(null);
  const canFilterPending = !!activitySpace && !miniSidebar && !isMobileSidebar && !activityMode;
  const filteringPending = canFilterPending && pendingSpace === activitySpace;
  const needsDetails = filteringPending || decisionPanelOpen;
  useEffect(() => {
    if (!filteringPending) setPendingSpace(null);
  }, [filteringPending]);
  const activityTasks = useQuery({
    ...spaceQueries(userId ?? null, activitySpace).taskInbox.list.queryOptions(),
    enabled: Boolean(activitySpace && needsDetails),
    staleTime: 0, // Reopening after reading a task must refresh its unread flag.
    refetchInterval: query => needsYouUnavailable(query.state.error) ? false : 30_000,
    retry: false,
  });
  const activity = useActivityFeed(activitySpace ? rpcForSpace(activitySpace) : rpc, {
    spaceId: activitySpace ?? "", bots, groups, homeAlerts: homeAlertsQuery.data?.blocked, dismissedRunErrorIds,
    tasks: needsDetails && !needsYouUnavailable(activityTasks.error) ? activityTasks.data : undefined,
  }, needsDetails);
  const decisionProps = {
    state: activity, mobile: isMobileSidebar, openMicoPc, openModels: () => openSettings("models"),
    tasksLoading: activityTasks.isLoading, tasksError: activityTasks.isError && !needsYouUnavailable(activityTasks.error),
    dismissRunErrors: (runIds: readonly string[]) => {
      for (const id of runIds) rememberSeenRunErrorId(id);
      setDismissedRunErrorIds(current => new Set([...current, ...runIds]));
    },
    openChat: (path: string) => {
      setDecisionSpace(null);
      if (activitySpace) openSpaceChat(activitySpace, path, isMobileSidebar);
    },
  };
  function showDecisions(key: string | null = null) {
    setSelectionKey(key);
    hideAside();
    setToolsTarget(null);
    reviewWorkspace?.hide();
    setPanel(null);
    setComputerOpen(false);
    setMobileSidebarOpen(false);
    setDecisionSpace(activitySpace);
  }
  useEffect(() => {
    if (!activityView || !activitySpace) return;
    const next = new URLSearchParams(searchParams);
    next.delete("view");
    setSearchParams(next, { replace: true });
    showDecisions();
  }, [activityView, activitySpace]);
  const shell = (
    <>
    <ServerConnectionDialogs ownerId={userId ?? null} />
    {userId && !guestMode && !floatingChat && <SuggestionToasts key={userId} userId={userId} bots={bots}
      open={spaceId => setOverlay({ kind: "settings", section: "proactivity", spaceId, followUps: true })} />}
    <EngineUpdateToasts bot={inGroup ? null : active} />
    <DesktopCompanions bots={bots} spaceId={currentSpaceId} scope={userId ? JSON.stringify([userId, currentSpaceId]) : ""} onOpen={openSpaceChat} />
    {userId && currentSpaceId ? <MicoEdgeDock key={JSON.stringify([userId, currentSpaceId])}
      bots={bots} spaceId={currentSpaceId} scope={JSON.stringify([userId, currentSpaceId])} activeId={active?.id}
      onOpen={id => openSpaceChat(currentSpaceId, `/app/${encodeURIComponent(id)}`)} onCreate={() => setCreateBotOpen(true)} /> : null}
    <ReleaseNotes open={releaseNotesOpen} onOpenChange={setReleaseNotesOpen}
      allowAutomatic={shellReady && !floatingChat && !guestMode} />
    {userId && shellReady && !floatingChat && !isMobileSidebar ? <GitHubStarPrompt /> : null}
    {isMobileSidebar && !floatingChat ? <Sheet handle={mobileNavigation} onOpenChange={open => {
      // The roster moves without rerendering the conversation when the drawer toggles.
      shellLayoutRef.current?.toggleAttribute("data-mobile-navigation-open", open);
    }}>
      <SheetContent side={document.documentElement.dir === "rtl" ? "right" : "left"}
        showCloseButton={false} className="rk-mobile-navigation" aria-describedby={undefined}>
        {workspaceNavigation(true)}
      </SheetContent>
    </Sheet> : null}
    <BotsSidebarLayout
      ref={shellLayoutRef}
      userId={userId}
      collapsed={botsSidebarCollapsed}
      onCollapsedChange={setBotsSidebarCollapsedPref}
      onClickCapture={event => {
        if (!desktopBridge()?.preview || !reviewWorkspace || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
        const destination = link instanceof HTMLAnchorElement ? localProjectLink(link.href, location.origin) : null;
        if (!destination) return;
        event.preventDefault(); event.stopPropagation();
        setPanel(null);
        reviewWorkspace.add({ id: crypto.randomUUID(), url: destination, name: new URL(destination).host, mimeType: "text/uri-list" });
      }}
      onPreviewCollapsedChange={setBotsSidebarCollapsed}
      computerOpen={floatingChat || computerOpen || networkView || libraryView || memoryView || marketplaceView || workflowView || scheduleView || usageView || (taskView && !taskAgentsOpen)}
      data-floating-chat={floatingChat || undefined}
      data-workspace-chrome="compact"
      data-task-desktop={Boolean(desktopBridge())}
      data-window-buttons={desktopHidesTitleBar() ? "darwin" : undefined}
      data-testid="shell-root"
      data-qa="app-shell"
      data-ready={shellReady}
      className={`${marketplaceView ? "rk-task-shell rk-market-shell" : usageView ? "rk-task-shell rk-usage-shell" : scheduleView ? "rk-task-shell rk-schedule-shell" : taskView ? "rk-task-shell" : ""} relative flex h-full min-h-0 min-w-0 overflow-clip bg-background text-foreground/90 [&[data-resizing-sidebar]_*[data-slot=sidebar-gap]]:transition-none [&[data-resizing-sidebar]_*[data-slot=sidebar-container]]:transition-none`}
      onTouchStartCapture={(event) => {
        if (
          mobileSidebarOpen ||
          event.touches.length !== 1 ||
          window.matchMedia("(min-width: 768px)").matches
        ) {
          mobileSidebarSwipeRef.current = null;
          return;
        }
        const touch = event.touches[0];
        if (!touch) return;
        const rtl = document.documentElement.getAttribute("dir") === "rtl";
        const startsAtEdge = rtl
          ? touch.clientX >= window.innerWidth - MOBILE_SIDEBAR_SWIPE_EDGE_PX
          : touch.clientX <= MOBILE_SIDEBAR_SWIPE_EDGE_PX;
        mobileSidebarSwipeRef.current = startsAtEdge
          ? { startX: touch.clientX, startY: touch.clientY }
          : null;
      }}
      onTouchEndCapture={(event) => {
        const swipe = mobileSidebarSwipeRef.current;
        mobileSidebarSwipeRef.current = null;
        const touch = event.changedTouches[0];
        if (
          !swipe ||
          !touch ||
          mobileSidebarOpen ||
          window.matchMedia("(min-width: 768px)").matches
        ) {
          return;
        }
        const rtl = document.documentElement.getAttribute("dir") === "rtl";
        const horizontal = rtl ? swipe.startX - touch.clientX : touch.clientX - swipe.startX;
        const vertical = Math.abs(touch.clientY - swipe.startY);
        if (horizontal >= MOBILE_SIDEBAR_SWIPE_DISTANCE_PX && horizontal > vertical * 1.25) {
          setMobileSidebarOpen(true);
        }
      }}
      onTouchCancelCapture={() => {
        mobileSidebarSwipeRef.current = null;
      }}
    >
      <ComputerUpdateProgress
        onCompleted={() => {
          if (active) void refreshThread(active.id);
        }}
      />
      {bootstrapMe !== undefined ? (
        <HostComputerPrompt initialMe={bootstrapMe ?? undefined} onMeUpdated={setBootstrapMe} />
      ) : null}
      {!floatingChat && workspaceNavigation()}
      <FrozenWhileCovered covered={overlay?.kind === "settings"}>
      {!floatingChat && ((!networkView && !libraryView && !memoryView && !marketplaceView && !workflowView && !scheduleView && !usageView && (!taskView || taskAgentsOpen)) || mobileSidebarOpen) ? <Sidebar
        collapsible={isMobileSidebar ? "none" : "icon"}
        side={document.documentElement.dir === "rtl" ? "right" : "left"}
        data-testid="bots-sidebar"
        data-space-switch="sidebar"
        inert={isMobileSidebar && !mobileSidebarOpen ? true : undefined}
        aria-hidden={isMobileSidebar && !mobileSidebarOpen ? true : undefined}
        data-bots-sidebar-density={isMobileSidebar ? "comfortable" : botsSidebarDensity}
        data-collapsed={miniSidebar ? "true" : "false"}
        className={
          isMobileSidebar
            ? `absolute inset-0 z-40 flex w-full max-w-none shrink-0 flex-col bg-background transition-transform duration-150 ease-out motion-reduce:transition-none ${mobileSidebarOpen ? "translate-x-0" : "-translate-x-full rtl:translate-x-full"}`
            : "h-full overflow-hidden border-sidebar-border"
        }
      >
        <SidebarHeader
          history={chatHistory} onRoutines={showRoutines} onWorkflows={showWorkflows}
          onTasks={showTasks} onSchedule={showSchedule} onUsage={showUsage}
          mini={miniSidebar}
          mobileMenu={isMobileSidebar ? mobileRosterMenu : undefined}
          onOpenNavigation={isMobileSidebar && !floatingChat ? () => mobileNavigation.open(null) : undefined}
          search={!isMobileSidebar ? sidebarSearch : undefined}
          pendingFilter={canFilterPending ? {
            active: filteringPending, count: pendingCount(activity), partial: Boolean(activity.incomplete || activity.cursor),
            onChange: active => {
              setPendingSpace(active ? activitySpace : null);
              setDecisionSpace(null);
            },
          } : undefined}
          statusFilter={!guestMode && !isMobileSidebar && !activityMode && userId && currentSpaceId ?
            <AdeSearch key={JSON.stringify([userId, currentSpaceId])} userId={userId} spaceId={currentSpaceId}
              spaceName={sidebarSpaces.find(space => space.id === currentSpaceId)?.name}
              bots={bots} projects={projectCollection.projects} onOpen={openSpaceChat}
              activeBotId={newConversation || activityView || routineView || taskView || inGroup ? undefined : active?.id}
              activeThreadId={taskScope?.taskThreadId} /> : undefined}
          onNewChat={startNewChat}
          createMenuOpen={createMenuOpen}
          setCreateMenuOpen={setCreateMenuOpen}
          activityMode={activityMode}
          toggleActivityMode={() => {
            if (miniSidebar) setBotsSidebarCollapsedPref(false);
            toggleActivityMode();
          }}
          onSearch={
            isMobileSidebar
              ? undefined
              : () => commandPalette.current?.open()
          }
          setBotsSidebarCollapsedPref={setBotsSidebarCollapsedPref}
          setMobileSidebarOpen={setMobileSidebarOpen}
          setPanel={setPanel}
          setCreateBotOpen={setCreateBotOpen}
          onCreateProject={() => { setBotsSidebarCollapsedPref(false); setQuery(""); if (activityMode) toggleActivityMode(); setNewSpaceOpen(true); }}
        />
        <div className={`rk-scroll flex min-h-0 flex-1 flex-col overflow-y-auto ${isMobileSidebar ? "gap-1 px-3 pb-4" : "scroll-fade-y scroll-fade-12 gap-0.5 px-2.5 pb-2.5"}`}>
          {showSpaceSearch && !miniSidebar ? (
            <SpaceSearchResults
              hits={searchHits}
              loading={searchLoading}
              filter={searchFilter}
              onFilter={setSearchFilter}
              query={query}
              botColor={(botId) => bots.find((bot) => bot.id === botId)?.color}
              onSelect={(hit) => void jumpToSearchHit(hit)}
            />
          ) : filteringPending ? (
            <DecisionList key={activitySpace} {...decisionProps} onSelect={showDecisions} />
          ) : (
            <>
              {activityMode && !miniSidebar ? (
                <ActivityList
                  filters={activityFilters}
                  onFiltersChange={setActivityFilters}
                  filtersExpanded={activityFiltersExpanded}
                  filtersId={activityFiltersId}
                  onOpenRun={(run) => {
                    setMobileSidebarOpen(false);
                    if (run.groupId) navigate(`/app/g/${run.groupId}`);
                    else navigate(`/app/${run.botId}`);
                  }}
                />
              ) : null}
              {(miniSidebar || isMobileSidebar) && !activityMode && !showSpaceSearch && activitySpace ?
                <SidebarDecisions mini={miniSidebar} state={activity} open={decisionPanelOpen} onOpen={decisionPanelOpen ? () => setDecisionSpace(null) : () => showDecisions()} /> : null}
              <SidebarRoster
                onTogglePin={(botId, pinned) => {
                  void rpc.bots.update({ botId, pinned }).then(() => refreshBots())
                    .catch(error => toast.error(errorText(error, t`Could not update`)));
                }}
                parallelEnabled={parallelEnabled}
                directChats={!activityMode && looseChats.length > 0 ? looseChats.map(row =>
                  <ParallelRow key={row.id} target={parallelEnabled && directId !== row.id ? {directId:row.id}:undefined}>
                  <Button variant="ghost" size="sm" aria-current={directId === row.id ? "page" : undefined}
                    className="w-full justify-start aria-[current=page]:bg-sidebar-accent" onClick={() => openDirect(row.id)}>
                    <MessageSquare size={15}/><span className="truncate">{row.title}</span>
                  </Button></ParallelRow>) : null}
                creatingFolder={creatingFolder}
                chatFolders={!miniSidebar && !activityMode && <SidebarProjects embedded parallelEnabled={parallelEnabled} key={JSON.stringify([userId, currentSpaceId])} projects={projectCollection.projects} rpc={rpc} bots={bots}
                    directRows={directRows} directId={directId} directProject={directProject}
                    onDirect={directAllowed ? openDirect : undefined}
                    historyPreferenceKey={userId && currentSpaceId ? projectHistoryPreferenceKey(userId, currentSpaceId) : undefined}
                    activeThread={taskScope?.taskThreadId} creating={creatingFolder} onCreating={value => setFolderCreationSpace(value ? currentSpaceId : null)} onRefresh={() => { projectCollection.refresh(); void directList.refetch(); }} failed={projectCollection.error}
                    onWarm={readingFirstHistory ? undefined : warmProjectConversation}
                    onSelect={(botId, threadId) => {
                      if (currentSpaceId) openSpaceChat(currentSpaceId, `/app/${encodeURIComponent(botId)}?task=${encodeURIComponent(threadId)}`);
                    }} />}
                projects={!activityMode && !showSpaceSearch && currentSpaceId ? (
                    <AccountProjects
                      spaces={sidebarSpaces}
                      currentId={currentSpaceId}
                      shared={bootstrapMe?.spaceMembersEnabled ? sharedSpaces : []}
                      onOpen={openRosterChat}
                      onShared={id => openSettings("space-channels", id)}
                      onSettings={openSpaceSettings}
                    />
                ) : null}
                mini={miniSidebar}
                mobile={isMobileSidebar}
                activeSpaceId={currentSpaceId}
                sidebarGroups={sidebarGroups}
                collapsedSidebarSections={collapsedSidebarSections}
                bootstrapMe={bootstrapMe}
                botSections={botSections}
                spaces={spaces}
                rosterDropKey={rosterDropKey}
                setRosterDropKey={setRosterDropKey}
                rosterDropAction={rosterDropAction}
                applyRosterDrop={applyRosterDrop}
                openSpaceChat={openSpaceChat}
                spaceMenuAnchor={spaceMenuAnchor}
                setSpaceMenu={setSpaceMenu}
                setRenameSectionTarget={setRenameSectionTarget}
                setDeleteSectionTarget={setDeleteSectionTarget}
                onCreateFolder={(parentId, spaceId) => setNewSectionTarget({ kind: "folder", parentId, spaceId })}
                onMoveFolder={(folder, parentId, spaceId) => {
                  if ((folder.parentId ?? null) === parentId) return;
                  void rpc.botSections.update({ sectionId: folder.id, parentId }, { context: { spaceId } })
                    .then(() => refreshBots()).catch(error => toast.error(errorText(error, t`Could not move folder`)));
                }}
                toggleSidebarSection={toggleSidebarSection}
                inGroup={inGroup}
                active={activityView ? undefined : active}
                activeGroup={activityView ? undefined : activeGroup}
                botsSidebarDensity={botsSidebarDensity}
                dismissedRunErrorIds={dismissedRunErrorIds}
                displayedRunError={displayedRunError}
                draggedBotId={draggedBotId}
                setDraggedBotId={setDraggedBotId}
                botMenu={botMenu}
                setBotMenu={setBotMenu}
                reorderRosterBot={reorderRosterBot}
                activeSnapshot={activeSnapshot}
                botMenuContent={botMenuContent}
                userId={userId}
                activeThreadId={taskScope?.taskThreadId}
                onOpenConversation={(spaceId, botId, threadId) => openSpaceChat(spaceId,
                  `/app/${encodeURIComponent(botId)}?task=${encodeURIComponent(threadId)}&taskSpace=${encodeURIComponent(spaceId)}`)}
                onWarmChat={readingFirstHistory ? undefined : warmRosterChat}
                onPreloadChats={readingFirstHistory || isMobileSidebar ? undefined : preloadRosterChats}
              />
              {!activityMode ? (
                <PrivateMicosRoster mini={miniSidebar} onOpen={(privateId) => {
                  // The id stays in memory: the overlay key is the only thing in the URL.
                  setMobileSidebarOpen(false);
                  setPrivateMicoFocus(privateId);
                  setOverlay({ kind: "private" });
                }} />
              ) : null}
            </>
          )}
        </div>
        {!isMobileSidebar ? <>
          <div className={miniSidebar ? "hidden" : "contents"}><PasskeyOffer /></div>
          {!miniSidebar ? <><WebUpdateSlot /><DesktopSidebarUpdate /></> : null}
          {miniSidebar ? <SidebarContribution mini /> : sidebarCredits}
        </> : mobileSidebarOpen ? <><WebUpdateSlot /><DesktopSidebarUpdate /></> : null}
        {isMobileSidebar && guestMode ? <GuestSidebarCard /> : null}
        {isMobileSidebar ? sidebarSearch : null}
      </Sidebar> : null}

      {/* Keep the composer's z-index inside the chat so phone overlays like the side panel cover it. */}
      <main
        ref={conversationElement}
        data-space-switch="main"
        aria-hidden={(mobileSidebarOpen || (isMobileSidebar && reviewWorkspace?.open)) || undefined}
        inert={mobileSidebarOpen || (isMobileSidebar && reviewWorkspace?.open)}
        className="rk-chat-canvas isolate flex min-w-0 flex-1 flex-col bg-background"
      >
        {/* Inside main so the composer and its menus stay above it. */}
        {!mobileSidebarOpen ? (
          <div
            data-testid="mobile-sidebar-swipe-edge"
            aria-hidden="true"
            className="absolute bottom-20 start-0 top-16 z-20 w-8 touch-none md:hidden"
          />
        ) : null}
        <CallReturnBar />
        {directView && directId && userId && currentSpaceId ? (
          <DirectChat key={JSON.stringify([userId, currentSpaceId, directId])} user={userId} space={currentSpaceId}
            headerAction={!isMobileSidebar && !floatingChat ? <SplitButton /> : undefined}
            id={directId} draft={searchParams.get("new") === "1"} projectId={searchParams.get("project")} rpc={rpc}
            onMenu={() => setMobileSidebarOpen(true)} onConnect={() => openSettings("models")} settingsOpen={overlay?.kind === "settings"}
            onSaved={() => setSearchParams({ view: "direct", chat: directId }, { replace: true })} />
        ) : networkView ? <NetworkStatsPage onExit={exitRoutineView} /> : libraryView ? <ArtifactsPage workspaceBots={bots} onOpenNavigation={() => setMobileSidebarOpen(true)} /> : memoryView ? <MemoryWorkspace key={JSON.stringify([userId, currentSpaceId])} bots={bots.filter(bot => !currentSpaceId || bot.spaceId === currentSpaceId)} onOpenNavigation={() => setMobileSidebarOpen(true)} onOpenConversation={(source) => { if (source.kind === "group" && source.groupId) navigate(`/app/g/${encodeURIComponent(source.groupId)}`); else if (source.botId) navigate(source.kind === "main" ? `/app/${encodeURIComponent(source.botId)}` : `/app/${encodeURIComponent(source.botId)}?task=${encodeURIComponent(source.threadId)}`); }} /> : marketplaceView ? <MarketplaceWorkspace onConnectedAppsChange={setFooterLogos} initialIntegration={searchParams.get("integration") ?? undefined} onInitialIntegrationOpened={() => { const next = new URLSearchParams(searchParams); next.delete("integration"); setSearchParams(next, { replace: true }); }} spaceId={currentSpaceId} key={JSON.stringify([userId,currentSpaceId])} tab={activeMarketplaceTab} onTab={showMarketplace} onOpenStudio={appsEnabled ? () => setOverlay({kind:"apps"}) : undefined} scope={JSON.stringify([userId,currentSpaceId])} bots={bots.filter(bot=>!currentSpaceId||bot.spaceId===currentSpaceId)} activeBotId={active?.id} onExit={exitRoutineView} onMcp={()=>setOverlay({kind:"mcp"})} onWhatsAppLink={()=>setOverlay({kind:"messaging"})} onStartChat={active ? prompt => { appendComposerDraft(`bot:${active.id}:new-conversation`, prompt); openSpaceChat(active.spaceId, `/app/${encodeURIComponent(active.id)}?draft=1`); } : undefined} onShowBot={id=>navigate(`/app/${id}`)} onCreateBot={()=>setCreateBotOpen(true)} onBotsChanged={refreshBots} onCreated={bot=>{botsRefreshEpoch.current+=1;setBots(current=>current.some(item=>item.id===bot.id)?current:[bot,...current]);navigate(`/app/${bot.id}`);setPanel(null);}}/> : usageView ? <UsageWorkspace key={JSON.stringify([userId, currentSpaceId, usageBotId])} initialBotId={usageBotId} client={rpc} scope={JSON.stringify([userId, currentSpaceId])} bots={bots} spaces={spaces} spaceId={currentSpaceId} onSpace={openSpaceChat} onExit={exitRoutineView} onPreferences={() => openSettings("usage")} /> : scheduleView ? <ScheduleWorkspace key={JSON.stringify([userId, currentSpaceId])} client={rpc} scope={JSON.stringify([userId, currentSpaceId])} bots={bots} spaces={spaces} spaceId={currentSpaceId} onSpace={openSpaceChat} onExit={exitRoutineView} onOpenRoutine={routine => navigate(`/app/${routine.botId}?view=schedule&routine=${routine.id}`)} onShowBot={id => navigate(`/app/${id}`)} onCreateRoutine={id => navigate(`/app/${id}?view=schedule&routine=${NEW_ROUTINE_LINK}`)} /> : taskView ? <TasksWorkspace key={JSON.stringify([userId, currentSpaceId])} client={rpc} scope={JSON.stringify([userId, currentSpaceId])} bots={bots} spaces={spaces} spaceId={currentSpaceId} onSpace={openSpaceChat} initialBotId={active?.id ?? bots[0]?.id ?? ""} onOpenConversation={(item, messageId) => navigate(`/app/${encodeURIComponent(item.botId)}?task=${encodeURIComponent(item.threadId)}${messageId ? `&m=${encodeURIComponent(messageId)}` : ""}`)} selectedId={searchParams.get("inbox")} onSelect={id => { const next = new URLSearchParams(searchParams); if (id) next.set("inbox", id); else next.delete("inbox"); setSearchParams(next, { replace: true }); }} onExit={exitRoutineView} agentsOpen={taskAgentsOpen || mobileSidebarOpen} onToggleAgents={() => { if (window.matchMedia("(max-width: 767px)").matches) setMobileSidebarOpen(value => !value); else setTaskAgentsOpen(value => !value); }} transcribe={voiceStatus?.transcribe} /> : workflowView ? <WorkflowsAvailability onExit={exitRoutineView} onNavigation={() => setMobileSidebarOpen(true)}><WorkflowWorkspace key={JSON.stringify([userId, currentSpaceId])} client={rpc} scope={JSON.stringify([userId, currentSpaceId])} bots={bots} spaces={spaces} spaceId={currentSpaceId} onSpace={openSpaceChat} onExit={exitRoutineView} onNavigation={() => setMobileSidebarOpen(true)} /></WorkflowsAvailability> : routineView ? <RoutinesAvailability onExit={exitRoutineView} onNavigation={() => setMobileSidebarOpen(true)}>{active && !inGroup ? <RoutineWorkspace
          key={JSON.stringify([userId, currentSpaceId, active.id])}
          bot={active}
          client={rpc}
          scope={JSON.stringify([userId, currentSpaceId])}
          messages={activeSnapshot?.messages ?? []}
          selectedId={searchParams.get("flow")}
          onSelect={routineId => { const next = new URLSearchParams(searchParams); next.set("flow", routineId); setSearchParams(next, { replace: true }); }}
          onEdit={startRoutine}
          onPrepareMorningBriefing={prepareMorningBriefing}
          onAsk={routine => { reviewWorkspace?.comment(t`I want to edit the routine “${routine.name}”. Changes: `); exitRoutineView(); }}
          onExit={exitRoutineView}
          onNavigation={() => setMobileSidebarOpen(true)}
          editorOpen={Boolean(panel)}
        /> : null}</RoutinesAvailability> : <>
        {/* The header floats so the transcript scrolls under its buttons. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div data-testid="conversation-header" className={`${desktopDragClass()} rk-conversation-header rk-window-buttons-clear @container relative z-10 flex h-[51px] shrink-0 items-center gap-2 border-b border-border px-3 max-md:h-16 max-md:border-b-0 max-md:bg-background max-md:px-4 [&_button]:pointer-events-auto`}>
            <div className={floatingChat ? "hidden" : "flex items-center"}>
              <Button
                variant="floating"
                size="icon-lg"
                aria-label={locationState?.fromActivity ? t`Waiting on you` : t`Open navigation`}
                data-guest-allowed
                onClick={locationState?.fromActivity ? () => showDecisions() : () => setMobileSidebarOpen(true)}
                className="app-no-drag size-12 shrink-0 rounded-full md:hidden"
              >
                {active || activeGroup ? <ArrowLeft className="size-6" /> : <Menu strokeWidth={1.7} className="size-6" />}
              </Button>
            </div>
            {firstMicoSetup ? <span className="text-sm font-medium"><Trans>New bot</Trans></span> : <Button
              variant={active && !inGroup && !activeProject && !isMobileSidebar ? "ghost" : "floating"}
              data-testid="bot-settings-trigger"
              // As in the reference app, the Mico's name is the main chat's tab: from another
              // conversation it opens the main chat, and in the main chat it opens the Mico's settings.
              data-main-chat-tab={active && !inGroup && !activeProject && !isMobileSidebar ? "" : undefined}
              aria-current={active && !inGroup && !activeProject && !isMobileSidebar && !taskScope && !newConversation ? "page" : undefined}
              aria-label={(taskScope || newConversation) && !activeProject && !inGroup ? t`Main chat` : undefined}
              title={active && !inGroup && !activeProject && !isMobileSidebar
                ? (taskScope || newConversation ? t`Main chat` : t`Settings`) : undefined}
              onClick={() => {
                if ((taskScope || newConversation) && active && !activeProject && !inGroup) {
                  selectConversation();
                } else setPanel(inGroup ? "group-settings" : "settings");
              }}
              className={active && !inGroup && !activeProject
                ? "app-no-drag h-7 min-w-0 max-w-[32%] shrink-0 gap-1.5 rounded-md px-2 aria-[current=page]:bg-muted max-md:absolute max-md:left-1/2 max-md:h-12 max-md:max-w-[min(14rem,calc(100%-11rem))] max-md:-translate-x-1/2 max-md:rounded-full max-md:ps-2 max-md:pe-4"
                : "app-no-drag h-8 min-w-0 max-w-[40%] gap-2 rounded-md px-1.5 max-md:absolute max-md:left-1/2 max-md:h-12 max-md:max-w-[min(14rem,calc(100%-11rem))] max-md:-translate-x-1/2 max-md:rounded-full max-md:ps-2 max-md:pe-4"}
            >
              {inGroup ? (
                <GroupAvatar
                  members={activeSnapshot?.members ?? activeGroup?.members ?? []}
                  size={26}
                />
              ) : active ? (
                <BotAvatar
                  color={active.color}
                  identity={active.id}
                  size={isMobileSidebar ? 32 : 22}
                  status={active.status}
                />
              ) : null}
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-foreground max-md:text-base max-md:font-semibold" dir="auto">
                  {inGroup
                    ? (activeGroup?.name ?? activeSnapshot?.groupName ?? t`Group`)
                    : (activeProject ? `${activeProject.name} · ${activeProject.conversations.find(chat => chat.threadId === taskScope?.taskThreadId)?.title ?? active?.name}` : active?.name ?? t`Select a bot`)}
                </span>
              </span>
            </Button>}
            {active && !inGroup && !newConversation ? <DeveloperContextLink
              key={`debug-link:${userId}:${currentSpaceId}:${active.id}:${activeSnapshot?.threadId}`}
              botId={active.id} spaceId={currentSpaceId} threadId={activeSnapshot?.threadId}
              taskThreadId={taskScope?.taskThreadId} runId={activeSnapshot?.run?.id}
            /> : null}
            {!isMobileSidebar ? renderTaskTabs() : null}
            <DevelopmentIdentity />
            <div className="app-no-drag ms-auto flex shrink-0 items-center gap-1">
              {renderHeaderActions()}
            </div>
          </div>
          {isMobileSidebar && <WebUpdateSlot placement="chat" />}
          {firstMicoSetup ? (
            <CreateBotDialog
              inline
              me={firstMicoEngine ? null : bootstrapMe}
              onCreate={(input) => createBot(input, true)}
              onImport={() => showBotImport(false)}
            />
          ) : !active && !activeGroup && initialBotsLoaded ? (
            <div className="grid flex-1 place-items-center">
              <Button onClick={() => setCreateBotOpen(true)}>
                <Plus size={16} aria-hidden="true" />
                <Trans>New bot</Trans>
              </Button>
            </div>
          ) : newConversation && active && !inGroup ? (
            draftSend && draftSend.botId === active.id && draftSend.scope === pendingSendScope
              ? <PendingConversation messages={[draftSend]} />
              : <NewConversationIntro bot={active} />
          ) : !activeSnapshot && active ? (
            loadingTaskSends.length && failedThreadBotId !== active.id ? <PendingConversation messages={loadingTaskSends} /> : failedThreadBotId === active.id ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3">
                <p role="status"><Trans>Could not load this chat.</Trans></p>
                <Button variant="ghost" onClick={() => setThreadLoadAttempt(attempt => attempt + 1)}>
                  <Trans>Try again</Trans>
                </Button>
              </div>
            ) : localConversationText?.length && taskScope ? (
              <LocalConversationText threadId={taskScope.taskThreadId} recent={localConversationText} />
            ) : <TranscriptLoading />
          ) : (
            <ConversationOpenerContext.Provider value={openConversationLink}><ResponseStyleContext.Provider value={responseStyle}><MessagePinsContext.Provider value={messagePins.actions}><SendToGroupContext.Provider value={sendToGroup}><ComposerQuestionContext.Provider value={registerComposerQuestion}><MemoryRecallGate enabled={!inGroup && Boolean(active)} botName={active?.name} onOpenNote={openMemoryNote}><Transcript
              headerTabs={false}
              banner={guestMode ? <GuestTranscriptNotice /> : conversationBanner}
              footer={!guestMode ? transcriptFooter : !activeSnapshot?.messages.length ? <GuestStarters /> : (
                <GuestAnswerFooter lastMessageId={activeSnapshot.messages.at(-1)?.role === "bot" ? activeSnapshot.messages.at(-1)?.id : undefined}
                  idle={!activeSnapshot.run || ["completed", "failed", "cancelled"].includes(activeSnapshot.run.status)} />
              )}
              onMarkRead={markReadFromBanner}
              conversationBot={inGroup ? undefined : active}
              threadId={activeSnapshot?.threadId}
              key={activeSnapshot?.threadId}
              scrollRef={messageScroll}
              scrollRequest={scrollRequest}
              onScrollRequestHandled={clearScrollRequest}
              artifactTarget={transcriptArtifactTarget}
              markedUnreadMessageId={
                markedUnread?.visit === readVisit.current.visit &&
                manuallyUnread.current.has(groupId ?? active?.id ?? "")
                  ? markedUnread.messageId
                  : undefined
              }
              transcript={transcript}
              deferEarlierMessages={isMobileSidebar || (conversationSwitch && Boolean(taskScope))}
              pendingMessages={pendingMessages}
              sendMotion={sendMotion}
              showToolActivity={showToolActivity}
              olderCursor={activeSnapshot?.olderCursor ?? null}
              unreadAfterSeq={
                readBoundary?.visit === readVisit.current.visit ? readBoundary.seq : null
              }
              loadingOlder={loadingOlderThreadId === activeSnapshot?.threadId}
              answerableAskIds={answerableAskIds}
              dismissableAskIds={dismissableAskIds}
              running={transcriptRunning}
              workingElsewhere={!inGroup && !transcriptRunning && awaitingReply && Boolean(active && isRunWorking(active.status))}
              workingBots={workingBots}
              lastRun={activeSnapshot?.run}
              activeRun={workingRuns.find((run) => Boolean(run.startedAt)) ?? workingRuns[0]}
              queuedBehind={activeSnapshot?.run?.status === "queued" && activeSnapshot.run.id === (workingRuns.find((run) => Boolean(run.startedAt)) ?? workingRuns[0])?.id ? activeSnapshot.queuedBehind : undefined}
              missingComputer={
                !inGroup &&
                Boolean(activeSnapshot?.computer && activeSnapshot.computer.homeRevision === null)
              }
              userBubble={userBubble}
              onCallBack={
                bootstrapMe?.phoneCallsEnabled && !inGroup && active && !taskScope
                  ? () => callBot(active)
                  : undefined
              }
              onLoadOlder={loadOlder}
              onShowBot={showBot}
              onAnswer={answerMessage}
              onReply={replyToMessage}
              onMarkUnread={markTranscriptMessageUnread}
              onQuote={quoteMessage}
              onReact={reactToMessage}
              onBranch={branchingOffered ? onBranchMessage : undefined}
              onDeleteMessage={active && !inGroup && !activeProject && !newConversation && !composerRunning ? requestMessageDeletion : undefined}
              branchDisabled={composerRunning}
              renderBranchOrigin={renderBranchOrigin}
              onJumpToMessage={jumpToReplyMessage}
              onOpenPeerMessages={openPeerMessages}
              memberName={resolveTranscriptMemberName}
              peerBot={resolveTranscriptBot}
              onRefresh={refreshActiveThread}
              onBotChanged={refreshBots}
              onAddRoutine={addSkillRoutine}
              voiceReady={Boolean(voiceStatus?.ready)}
              speakingMessageId={speakingMessageId}
              onSpeak={speakMessage}
              onOpenComputer={onOpenComputer}
              onOpenImport={openTranscriptImport}
              onOpenImportSetup={openTranscriptImportSetup}
              onOpenModels={() => openSettings("models")}
            /></MemoryRecallGate></ComposerQuestionContext.Provider></SendToGroupContext.Provider></MessagePinsContext.Provider></ResponseStyleContext.Provider></ConversationOpenerContext.Provider>
          )}
          <AlertDialog open={Boolean(deletingMessage)} onOpenChange={open => { if (!open) setMessageDelete(null); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle><Trans>Delete this message?</Trans></AlertDialogTitle>
                <AlertDialogDescription><Trans>This permanently removes the message from the conversation.</Trans></AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel><Trans>Cancel</Trans></AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => void confirmMessageDeletion()}><Trans>Delete</Trans></AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {active || activeGroup ? (
          // Let messages continue behind the composer's rounded top corners.
          <div className="pointer-events-none relative z-30 -mt-7">
            {isMobileSidebar && !mobileSidebarOpen && !panel && !overlay && !recordingSkill && userId && pushPublicKey && (
              <PushPermissionPrompt key={userId} accountId={userId} publicKey={pushPublicKey} />
            )}
            {recordingSkill ? (
              <div className="pointer-events-auto bg-background px-6 pb-2 text-center text-[13px] text-destructive">
                <Trans>Teaching in progress. Stop teaching before sending a new message.</Trans>
              </div>
            ) : null}
            {active && !inGroup && !activeProject && !recordingSkill ? (
              <PcAwayNotice
                key={pcAwayChatKey}
                bot={active}
                me={bootstrapMe}
                backup={pcAwayBackupBotId === active.id}
                onBackupChange={backup => setPcAwayBackupBotId(backup ? active.id : null)}
              />
            ) : null}
            {bootstrapMe?.billingEnabled === false && !guestMode && !inGroup && !taskScope &&
              active?.spawnKey === FIRST_MICO_SPAWN_KEY && <ChatPreferences onImport={() => showBotImport(false)} />}
            {(pendingTeam || connectedFailure && deviceSetup.available) &&
              <FreeSetupNotice {...freeSetup} device={deviceSetup} connectedFailure={connectedFailure && !pendingTeam}
                settings={() => openSettings("models")} />}
            <Composer
              sendBlocked={waitingForModel}
              renderAwaitingReplies={awaitingReplies}
              key={inGroup ? `group:${groupId}` : `bot:${active?.id}`}
              draftKey={(floatingChat ? "floating:" : "") + (inGroup ? `group:${groupId}` : taskScope ? `bot:${active?.id}:task:${taskScope.taskThreadId}` : newConversation ? `bot:${active?.id}:new-conversation` : `bot:${active?.id}`)}
              placeholder={composerPlaceholder}
              nextPromptRequest={promptRequest}
              newConversation={newConversation}
              onQueuedMessageMoved={conversationScope ? (threadId, title) => openMovedConversation(conversationScope, threadId, title) : undefined}
              enterToSend={enterToSend}
              onImportAgent={(agent) => {
                setDroppedAgent(agent);
                setImportFromDialog(false);
                setPanel("import-agent");
              }}
              activeName={inGroup ? (activeGroup?.name ?? activeSnapshot?.groupName) : active?.name}
              activeColor={active?.color}
              running={composerRunning && !newConversation}
              busyMessages={!newConversation && currentRuns.some(run => run.status === "running" || run.status === "queued" || run.status === "leased")}
              busyMessageMode={inGroup ? undefined : active?.busyMessageMode}
              disabled={Boolean(recordingSkill) || Boolean(taskScope && activeSnapshot?.threadId !== taskScope.taskThreadId) || (newConversation && !active)}
              pendingAttachments={activePendingAttachments}
              attachmentNotice={attachmentNotice}
              sendError={sendError}
              onOpenModels={() => {
                // A group's failed run belongs to one member; change that bot's model.
                const failedBotId =
                  inGroup && displayedRunError ? activeSnapshot?.run?.botId : null;
                if (active && !inGroup) {
                  setPanel("settings");
                  setModelFocusRequest(Date.now());
                } else if (failedBotId) {
                  openChatSettings("bot", failedBotId);
                  setModelFocusRequest(Date.now());
                } else openSettings("models");
              }}
              onOpenConnections={() => openSettings("models")}
              onOpenIntegrations={() => setOverlay({ kind: "integrations" })}
              onOpenComputerSettings={() => openSettings("computer")}
              onOpenMicoPc={active && !inGroup ? () => { setPanel("settings"); setPcFocusRequest(Date.now()); } : undefined}
              runError={newConversation ? null : displayedRunError}
              runErrorId={newConversation ? null : displayedRunErrorId}
              runErrorFromRoutine={failedRun?.trigger === "routine"}
              runErrorProviderLabel={failedProviderLabel}
              runErrorModelAction={canChangeFailedModel ? (
                <ChatHeaderModel
                  key={displayedRunErrorId}
                  recovery
                  bot={failedBot}
                  me={bootstrapMe}
                  onConnections={() => openSettings("models")}
                  onSave={patch => saveChatModel(failedBot.id, patch)}
                />
              ) : undefined}
              onRunErrorPresented={handleRunErrorPresented}
              onReviewRunMessage={!newConversation && failedRunMessage ? () => jumpToReplyMessage(failedRunMessage.id) : undefined}
              onDismissError={dismissComposerError}
              onRetryError={!newConversation && failedBot && displayedRunErrorId && !unretryableRunIds.has(displayedRunErrorId) && canRetryThreadRun(activeSnapshot, displayedRunErrorId) ? () => void retryFailedRun() : undefined}
              retrying={retryingRunId === displayedRunErrorId && retryingRunId !== null}
              sending={sending}
              fileInputRef={fileInputRef}
              onAttachmentPick={onAttachmentPick}
              onRemoveAttachment={removeAttachment}
              onSend={newConversation ? sendNewConversation : sendMessage}
              onStop={stopRun}
              onOpenVoice={!newConversation ? chatTools.onVoice : undefined}
              onAskAside={!inGroup && active && !newConversation ? openAside : undefined}
              approval={!inGroup && active && !newConversation && activeSnapshot?.botId === active.id ? {
                botId: active.id,
                ...(taskScope?.taskThreadId ? { taskThreadId: taskScope.taskThreadId } : {}),
                mode: activeSnapshot.approvalMode ?? null,
              } : undefined}
              voiceConversationActive={Boolean(voiceConversation) && !voiceClosing}
              onCloseVoice={() => setVoiceClosing(true)}
              voiceShortcutRequested={!inGroup && !newConversation && Boolean(active && activeSnapshot?.botId === active.id) && searchParams.get("dictate") === "1"}
              onVoiceShortcutConsumed={() => {
                const next = new URLSearchParams(searchParams);
                next.delete("dictate");
                setSearchParams(next, { replace: true });
              }}
              dictationTranscribe={voiceStatus ? Boolean(voiceStatus.transcribe) : undefined}
              artifactTarget={transcriptArtifactTarget}
              replyTarget={newConversation ? null : activeReplyTarget}
              replyQuote={newConversation ? null : activeReplyQuote}
              replyTargetName={replyTargetName}
              onClearReply={clearReply}
              mentionTargets={composerMentionTargets}
              onMentionOpen={loadMentionRoutines}
              agentSkills={agentSkills}
              onSlashOpen={refreshAgentSkills}
              onSlashAction={(action) => {
                if (action === "chat-settings") {
                  setPanel(inGroup ? "group-settings" : "settings");
                  return;
                }
                if (action === "settings-general") {
                  openSettings("general");
                  return;
                }
                if (action === "settings-usage") {
                  openSettings("usage");
                }
              }}
            />
          </div>
        ) : null}
        </>}
      </main>
      {decisionPanelOpen && <DecisionPanel key={activitySpace} spaceId={activitySpace} {...decisionProps}
        selection={selection} onClose={() => setDecisionSpace(null)} />}
      {parallelEnabled && currentSpaceId && userId &&
        <ParallelChats key={JSON.stringify([userId,currentSpaceId])} user={userId} space={currentSpaceId} bots={bots}
          activeId={directView ? undefined : active?.id} rows={directView ? [] : conversationRows}
          projects={projectCollection.projects} direct={directRows}
          main={directId ? {directId} : active && !newConversation ? {botId:active.id,threadId:taskScope?.taskThreadId} : undefined}
          blocked={!!(decisionPanelOpen || panel || toolsOpen || computerOpen || reviewWorkspace?.open || asideVisible)}
          reveal={()=>{setDecisionSpace(null);hideAside();setPanel(null);setToolsTarget(null);setComputerOpen(false);reviewWorkspace?.hide();}}
          connect={()=>openSettings("models")}
          open={target=>{
            if ("directId" in target) return openDirect(target.directId);
            if (!directView && active?.id===target.botId) return openConversationInChat(target.threadId);
            openSpaceChat(currentSpaceId,`/app/${encodeURIComponent(target.botId)}`+(target.threadId?`?task=${encodeURIComponent(target.threadId)}`:""));
          }} />}
      {toolsOpen &&
        <Suspense fallback={null}>
          <div className={panel && !reviewWorkspace?.open ? "hidden" : "contents"}>
            <AdeTools reviewing={reviewWorkspace?.open} rail={adeRail} reserve={reserveAde} key={JSON.stringify([userId,currentSpaceId,active?.id,taskScope?.taskThreadId,activeProject?.id])}
              scope={toolsScope} onClose={closeDevelopmentTools}
              botId={active?.id} thread={taskScope?.taskThreadId} project={activeProject?.name} rpc={rpc}
              browser={chatTools.onBrowser} created={threadId=>{hideAside(); setPanel(null); projectCollection.refresh(); navigate({pathname: `/app/${encodeURIComponent(active!.id)}`,search:`task=${encodeURIComponent(threadId)}`});}}/>
          </div>
        </Suspense>}
      </FrozenWhileCovered>

      {canMeet && meetingKey === asideKey && active && userId && currentSpaceId &&
        <Meeting key={asideKey} userId={userId} spaceId={currentSpaceId} botId={active.id} name={active.name}
          es={i18n.locale.startsWith("es")} close={()=>setMeetingKey(null)}/>}
      {Object.entries(sideQuestionTargets).map(([key, target]) => <SideQuestion key={key} {...target} enterToSend={enterToSend}
        active={key === asideKey && target.visible && !activityView && !networkView && !libraryView && !memoryView && !marketplaceView && !usageView && !scheduleView && !taskView && !workflowView && !routineView && !panel && !reviewWorkspace?.open}
        onClose={() => closeAside(key)} onBrowser={chatTools.onBrowser} onFiles={chatTools.onFiles} onSettings={chatTools.onSettings} onVoice={chatTools.onVoice}/>) }
      {voiceConversation ? <VoiceConversation hidden={asideVisible} closing={voiceClosing} key={JSON.stringify([voiceEpoch,userId,voiceConversation.spaceId,voiceConversation.group?.id ?? voiceConversation.id,voiceConversation.group ? null : voiceConversation.taskThreadId])} rpc={voiceConversation.rpc} accountId={userId} spaceId={voiceConversation.spaceId} taskThreadId={voiceConversation.group ? undefined : voiceConversation.taskThreadId} bot={voiceConversation} group={voiceConversation.group} transcribe={voiceStatus?.transcribe} voiceReady={voiceStatus?.ready} onClose={() => setVoiceConversation(null)} onSettings={() => { setVoiceConversation(null); openSettings("voice"); }} /> : null}

      <CallCard onSettings={() => openSettings("voice")} />
      <IncomingCall
        bots={bootstrapMe?.phoneCallsEnabled ? bots : []}
        transcribe={voiceStatus ? Boolean(voiceStatus.transcribe) : undefined}
        onAnswered={(botId) => navigate(`/app/${botId}`)}
      />

      <ReviewWorkspacePanel reservedExtra={adeWidth === null ? 0 : adeWidth + adeRail}
        workspaceNavigation={!isMobileSidebar ? <>
          {workAreaHeader("browser")}
          {adeWidth === 0 && <div className="flex gap-1 border-b p-1">
            <Button variant="ghost" size="sm" onClick={() => reviewWorkspace?.hide()}>{t`Development tools`}</Button>
            <Button variant="ghost" size="sm" aria-pressed className="bg-muted" onClick={chatTools.onBrowser}>{t`Browser`}</Button>
          </div>}
        </> : undefined} agentName={inGroup ? activeGroup?.name : active?.name}
        agentAvatar={isMobileSidebar && (inGroup
          ? <GroupAvatar members={activeSnapshot?.members ?? activeGroup?.members ?? []} size={24} />
          : active && <BotAvatar color={active.color} identity={active.id} size={24} status={active.status} />)}
        onReturnToChat={() => requestAnimationFrame(() => mobileBrowserTrigger.current?.focus({ preventScroll: true }))}
        botId={inGroup ? undefined : active?.id} taskThreadId={taskScope?.taskThreadId} prepareProject={async (prompt, id) => {
        const botId = active?.id;
        if (!botId || activeBotId.current !== botId || activeGroupId.current) throw new Error(t`Open the project's agent chat first.`);
        // Project conversations already have an admitted native worktree. Never
        // reassign the Mico's computer while its other conversations are running.
        if (!taskScope) await rpc.bots.setComputer({ botId, mode: "dedicated" });
        if (activeBotId.current !== botId || activeGroupId.current) throw new Error(t`The active chat changed.`);
        const sent = await rpc.threads.prepareProject({ botId, prompt, requestId: id, responseLocale: i18n.locale });
        void refreshBots().catch(() => undefined);
        return sent.runId;
      }} inspectPreparation={runId => rpc.threads.projectPreparation({ botId: active!.id, runId })}
      cancelPreparation={runId => rpc.threads.stopProjectPreparation({ botId: active!.id, runId })} />
      <FrozenWhileCovered covered={overlay?.kind === "settings"}>
      <ResizableSidePanel
        open={Boolean(!reviewWorkspace?.open && panel && (active || activeGroup || panel === "import-agent"))}
        panel={panel ?? "closed"}
      >
        {panel && (active || activeGroup || panel === "import-agent") ? (
          <div className={(panel === "computer" || panel === "tools" || panel === "conversations") ? "rk-scroll flex h-full w-full flex-col overflow-y-auto" : "rk-scroll h-full w-full overflow-y-auto px-5 py-[17px]"}>
            {panel === "conversations" && active && !inGroup && conversationScope ? <ConversationsPane
              botName={active.name}
              rows={conversationRows}
              draftOpen={newConversation || conversationTabState.ids.includes(NEW_CONVERSATION_TAB)}
              currentId={newConversation ? NEW_CONVERSATION_TAB : taskScope?.taskThreadId}
              beside={besideConversations}
              canBeside={!isMobileSidebar}
              onOpen={target => {
                if (isMobileSidebar) setPanel(null);
                updateBeside(conversationScope, state => closeBeside(state, target));
                openConversationInChat(target);
              }}
              onNewConversation={() => { if (isMobileSidebar) setPanel(null); openConversationInChat(NEW_CONVERSATION_TAB); }}
              onShow={id => updateBeside(conversationScope, state => showBeside(state, id))}
              onToggleBeside={id => updateBeside(conversationScope, state => state.ids.includes(id) ? closeBeside(state, id) : openBeside(state, id))}
              onCloseBeside={id => updateBeside(conversationScope, state => closeBeside(state, id))}
              onClose={() => setPanel(null)}
              renderConversation={row => <SideConversationView key={row.threadId} botId={active.id} threadId={row.threadId}
                title={row.title || t`New conversation`} micoName={active.name} client={besideClient(active.id, row.threadId)}
                onOpenInChat={() => { updateBeside(conversationScope, state => closeBeside(state, row.threadId)); openConversationInChat(row.threadId); }}
                onClose={() => updateBeside(conversationScope, state => closeBeside(state, row.threadId))}
                onRead={() => writeConversationRows(conversationScope, rows => rows.map(item => item.threadId === row.threadId && item.unread ? { ...item, unread: false } : item))} />}
            /> : null}
            {panel === "tools" ? <ChatToolsPanel {...chatTools}
              onConversations={active && !inGroup && !activeProject ? () => setPanel("conversations") : undefined}
              conversationsWaiting={conversationsWaiting}
              onBrowser={reviewWorkspace ? chatTools.onBrowser : openComputerWorkspace}
              onClose={() => { setPanel(null); requestAnimationFrame(() => mobileBrowserTrigger.current?.focus({ preventScroll: true })); }}>
              {renderToolsExtras}
            </ChatToolsPanel> : null}
            {panel === "computer" && workAreaHeader("computer")}
            {panel !== "tools" && panel !== "computer" && panel !== "routine" && panel !== "conversations" &&
            panel !== "create-group" &&
            panel !== "group-settings" &&
            panel !== "import-agent" ? (
              <div className="mb-4 flex items-center justify-between">
                {!active && panel !== "settings" ? (
                  <span className="text-[13.5px] text-muted-foreground">
                    <Trans>Group</Trans>
                  </span>
                ) : null}
                <div className="ml-auto flex gap-1">
                  {active ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={panel === "settings" ? t`Show computer` : t`Show settings`}
                      onClick={() => setPanel(panel === "settings" ? "computer" : "settings")}
                      className={panel === "settings" ? "text-foreground" : "text-muted-foreground"}
                    >
                      {panel === "settings" ? (
                        <Monitor size={16} strokeWidth={1.7} />
                      ) : (
                        <Settings size={16} strokeWidth={1.7} />
                      )}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t`Close panel`}
                    onClick={() => setPanel(null)}
                  >
                    <X size={16} strokeWidth={1.8} />
                  </Button>
                </div>
              </div>
            ) : null}
            {panel === "computer" && active ? (
              <ComputerPanel
                bot={active}
                onOpenBrowser={chatTools.onBrowser}
                computer={computer}
                computerOpen={computerOpen}
                embeddedScreenUrl={embeddedScreenUrl}
                screenFrameKey={screenFrameKey}
                screenFrameRef={setScreenFrame}
                computerScreenError={computerScreenError}
                computerBooting={computerBooting}
                booting={booting}
                showingRecoveryHint={showingRecoveryHint}
                showComputerRecoveryHint={showComputerRecoveryHint}
                sandboxProvider={bootstrapMe?.sandboxProvider}
                onRecovered={(sandboxProvider) => {
                  setBootstrapMe((prev) => (prev ? { ...prev, sandboxProvider } : prev));
                  holdComputerRecovery();
                }}
                onRecoveryDismissed={releaseComputerRecovery}
                onOpenComputerSettings={() => openSettings("computer")}
                onShowBotSettings={() => setPanel("settings")}
                onOpen={() => void openComputer()}
                routines={activeRoutines}
                runningRoutineId={
                  snapshot?.run && isActive(snapshot.run.status)
                    ? (snapshot.run.routineId ?? undefined)
                    : undefined
                }
                onCreateRoutine={() => startRoutine()}
                onEditRoutine={startRoutine}
                onStopRun={() => void stopRun()}
              />
            ) : null}
            {panel === "create-group" ? (
              <CreateGroupForm
                bots={bots}
                onCancel={() => setPanel(null)}
                onCreate={(input) => createGroup(input)}
                onShowBot={(botId) => {
                  setPanel(null);
                  showBot(botId);
                }}
              />
            ) : null}
            {panel === "group-settings" && activeGroup ? (
              <GroupSettings
                key={activeGroup.id}
                group={activeGroup}
                bots={bots}
                onSave={async (input) => {
                  const updated = await rpc.groups.update({ groupId: activeGroup.id, ...input });
                  setGroups((current) =>
                    current.map((group) => (group.id === updated.id ? updated : group)),
                  );
                  void Promise.all([refreshBots(), refreshGroupThread(activeGroup.id)]).catch(
                    () => undefined,
                  );
                }}
                onRemove={async () => {
                  await rpc.groups.remove({ groupId: activeGroup.id });
                  const remainingGroups = groups.filter((group) => group.id !== activeGroup.id);
                  setGroups(remainingGroups);
                  setPanel(null);
                  navigate(firstThreadRoute(bots, remainingGroups), { replace: true });
                  await refreshBots().catch(() => undefined);
                }}
                onClose={() => setPanel(null)}
                onShowBot={showBot}
                covered={computerOpen}
                rpc={rpc}
              />
            ) : null}
            {panel === "import-agent" ? (
              <AgentImportForm
                bots={bots.filter((bot) => !bot.archivedAt)}
                createBot={firstMicoSetup
                  ? (input) => rpc.bots.importCreate({ ...input, spawnKey: FIRST_MICO_SPAWN_KEY })
                  : undefined}
                initialSource={droppedAgent ?? undefined}
                onBack={() => {
                  setDroppedAgent(null);
                  setPanel(null);
                  if (importFromDialog) setCreateBotOpen(true);
                }}
                onCancel={() => {
                  setDroppedAgent(null);
                  setPanel(null);
                }}
                onCreated={(bot) => {
                  setDroppedAgent(null);
                  openCreatedBot(bot);
                  // An import into an existing bot changes it and its chat.
                  void refreshBots().catch(() => undefined);
                  if (bot.id === active?.id) void refreshActiveThread();
                }}
              />
            ) : null}
            {panel === "settings" && active ? (
              <BotSettings
                key={active.id}
                bot={active}
                threadId={taskScope?.taskThreadId ?? activeSnapshot?.threadId}
                focusModel={modelFocusRequest}
                focusPc={pcFocusRequest}
                onOpenConnections={() => openSettings("models")}
                onOpenFiles={() => showLibrary(active.id)}
                onOpenRoutines={showRoutines}
                onOpenUsage={() => openUsage(active.id)}
                onMovedToPrivate={(privateId) => {
                  // The cloud copy is gone (or the person deletes it); open the private one.
                  setPanel(null);
                  setPrivateMicoFocus(privateId);
                  void refreshBots(true).catch(() => undefined);
                  navigate({ pathname: "/app", search: searchString(withShellOverlay(new URLSearchParams(), { kind: "private" })) });
                }}
                onUseThisComputer={
                  desktopBridge()?.computer?.connect
                    ? async () => {
                        await connectThisComputer(active.id, { move: true });
                        await rpc.bots.setComputer({ botId: active.id, mode: "dedicated" });
                        await refreshBots().catch(() => undefined);
                      }
                    : undefined
                }
                memoryProviderConfigured={memoryProviderConfig != null}
                onSkillsChange={setAgentSkills}
                onSave={async ({ computerMode, ...patch }) => {
                  if (computerMode !== undefined && computerMode !== active.computerMode) {
                    // Saving This PC must bind the running Desktop first so the
                    // server can prove the host and never fall back to Docker.
                    if (computerMode === "dedicated") await connectThisComputer(active.id, { move: true });
                    await rpc.bots.setComputer({
                      botId: active.id,
                      mode: computerMode,
                    });
                  }
                  const updated = await rpc.bots.update({ botId: active.id, ...patch });
                  setBots((current) =>
                    current.map((bot) => (bot.id === updated.id ? updated : bot)),
                  );
                  // Persistence succeeded; a failed navigation refresh must not undo the tool edit.
                  await refreshBots().catch(() => undefined);
                }}
                onExport={async () => {
                  const manifest = await rpc.export.bot({ botId: active.id });
                  const blob = new Blob([JSON.stringify(manifest, null, 2)], {
                    type: "application/json",
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `${active.name.toLowerCase().replace(/\s+/g, "-")}-export.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                onClear={() => setClearTarget({ kind: "bot", chat: active })}
                onUndoImport={() => {
                  setPanel(null);
                  void refreshBots(true);
                  // An import into an existing bot is undone without removing the bot.
                  void refreshActiveThread().catch(() => undefined);
                }}
              />
            ) : null}
            {panel === "routine" && routineEditorProps ? (
              <RoutinesAvailability onExit={() => setPanel(null)}><RoutineEditor {...routineEditorProps} /></RoutinesAvailability>
            ) : null}
          </div>
        ) : null}
      </ResizableSidePanel>
      </FrozenWhileCovered>

      <Suspense fallback={
        overlay?.kind === "apps" || overlay?.kind === "mcp" || overlay?.kind === "messaging"
          ? <DialogLoading title={overlay.kind === "apps" ? t`Apps` : overlay.kind === "mcp" ? "MCP" : t`Messaging`} onClose={() => setOverlay(null)} />
          : null
      }>
        {spaceMenu ? (
          <DropdownMenu
            open
            onOpenChange={(open) => {
              if (!open) closeSpaceMenu();
            }}
          >
            {/* Invisible anchor at the pointer position, mirroring the bot menu. */}
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden
                  className="fixed size-0 p-0 opacity-0"
                  style={{ left: spaceMenu.position.x, top: spaceMenu.position.y }}
                />
              }
            />
            <DropdownMenuContent
              finalFocus={false}
              aria-label={spaceMenu.folderOnly ? t`New folder` : t`Project actions`}
              align="start"
              sideOffset={0}
              className="w-[220px]"
            >
              {spaceMenu.newFolder ? (
                <DropdownMenuItem
                  data-testid="create-new-folder"
                  onClick={() => {
                    setSpaceMenu(null);
                    setNewSectionTarget({ kind: "folder", parentId: null, spaceId: spaceMenu.id });
                  }}
                >
                  <FolderPlus />
                  {t`New folder`}
                </DropdownMenuItem>
              ) : null}
              {spaceMenu.newFolder && spaceMenu.id === currentSpaceId && (
                <DropdownMenuItem data-testid="create-new-chat-folder" onClick={() => {
                  const key = spaceMenuAnchor.current?.closest("[data-sidebar-group]")?.getAttribute("data-sidebar-group");
                  if (key && collapsedSidebarSections.has(key)) toggleSidebarSection(key);
                  spaceMenuAnchor.current = null;
                  setSpaceMenu(null);
                  setFolderCreationSpace(currentSpaceId);
                }}>
                  <MessageSquarePlus />{t`New chat folder`}
                </DropdownMenuItem>
              )}
              {spaceMenuTarget ? (
                <DropdownMenuItem
                  onClick={() => {
                    setSpaceMenu(null);
                    openSpaceSettings(spaceMenuTarget.id);
                  }}
                >
                  <Settings />
                  {t`Settings`}
                </DropdownMenuItem>
              ) : null}
              {spaceMenuTarget?.canDelete ? (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => {
                    setDeleteSpaceTarget(spaceMenuTarget);
                    setSpaceMenu(null);
                  }}
                >
                  <Trash2 />
                  {t`Delete project`}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {deleteTarget ? (
          <DeleteBotDialog
            bot={deleteTarget}
            onCancel={() => setDeleteTarget(null)}
            onConfirm={async (deleteMemories) => {
              await rpc.bots.remove({ botId: deleteTarget.id, deleteMemories });
              setDeleteTarget(null);
              setPanel(null);
              await refreshBots(true);
            }}
          />
        ) : null}

        {deleteGroupTarget ? (
          <DeleteItemDialog
            item={deleteGroupTarget}
            noun="group"
            onCancel={() => setDeleteGroupTarget(null)}
            onConfirm={async () => {
              await rpc.groups.remove({ groupId: deleteGroupTarget.id });
              setDeleteGroupTarget(null);
              setPanel(null);
              await refreshBots(true);
            }}
          />
        ) : null}

        {deleteSpaceTarget ? (
          <DeleteSpaceDialog
            space={deleteSpaceTarget}
            onCancel={() => setDeleteSpaceTarget(null)}
            onConfirm={async () => {
              await removeSpace(deleteSpaceTarget.id);
              setDeleteSpaceTarget(null);
            }}
          />
        ) : null}

        {newSectionTarget ? (
          <NewBotSectionDialog
            bot={newSectionTarget.kind === "folder" ? undefined : newSectionTarget.chat}
            folders={newSectionTarget.kind === "folder" && newSectionTarget.spaceId !== bootstrapMe?.spaceId
              ? spaces.find(space => space.id === newSectionTarget.spaceId)?.botSections ?? [] : botSections}
            initialParentId={newSectionTarget.kind === "folder" ? newSectionTarget.parentId : null}
            onCancel={() => setNewSectionTarget(null)}
            onConfirm={async (name, parentId) => {
              await rpc.botSections.create(
                newSectionTarget.kind === "bot" ? { botId: newSectionTarget.chat.id, name, parentId }
                  : newSectionTarget.kind === "group" ? { groupId: newSectionTarget.chat.id, name, parentId } : { name, parentId },
                newSectionTarget.kind === "folder" ? { context: { spaceId: newSectionTarget.spaceId } } : undefined,
              );
              revealFolderOrder();
              setNewSectionTarget(null);
              await refreshBots();
            }}
          />
        ) : null}

        {renameSectionTarget ? (
          <RenameBotSectionDialog
            section={renameSectionTarget.section}
            onCancel={() => setRenameSectionTarget(null)}
            onConfirm={async (name) => {
              await rpc.botSections.update(
                {
                  sectionId: renameSectionTarget.section.id,
                  name,
                },
                { context: { spaceId: renameSectionTarget.spaceId } },
              );
              setRenameSectionTarget(null);
              await refreshBots();
            }}
          />
        ) : null}

        {deleteSectionTarget ? (
          <DeleteItemDialog
            item={deleteSectionTarget.section}
            noun="folder"
            description={<Trans>Its Micos, groups and subfolders are kept and moved to the parent folder, or to Unassigned.</Trans>}
            onCancel={() => setDeleteSectionTarget(null)}
            onConfirm={async () => {
              await rpc.botSections.remove(
                { sectionId: deleteSectionTarget.section.id },
                { context: { spaceId: deleteSectionTarget.spaceId } },
              );
              setDeleteSectionTarget(null);
              await refreshBots();
            }}
          />
        ) : null}

        <CommandPaletteHost
          ref={commandPalette}
          bots={bots}
          onSelectBot={(id) => {
            setMobileSidebarOpen(false);
            navigate(`/app/${id}`);
          }}
          search={searchSpace}
          onSelectHit={(hit) => {
            setMobileSidebarOpen(false);
            void jumpToSearchHit(hit);
          }}
          settings={globalSearchSettings}
          onSelectSetting={(id) => openSettings(id as SettingsSection)}
          groups={groups.filter((group) => !currentSpaceId || group.spaceId === currentSpaceId)}
          onSelectGroup={(id) => {
            setMobileSidebarOpen(false);
            navigate(`/app/g/${id}`);
          }}
          actions={[
            { id: "new-mico", label: t`New Mico`, icon: Plus, keywords: "create bot agent crear nuevo", run: () => setCreateBotOpen(true) },
            { id: "new-group", label: t`New group chat`, icon: Users, keywords: "create new group crear nuevo grupo", run: () => setPanel("create-group") },
            { id: "marketplace", label: t`Open marketplace`, icon: Store, keywords: "apps plugins integrations store tienda abrir", run: () => showMarketplace() },
            { id: "schedule", label: t`Open schedule`, icon: CalendarClock, keywords: "calendar routines calendario rutinas abrir", run: showSchedule },
          ]}
        />

        {sharedContent.content ? (
          <ShareToMicoDialog
            bots={shareBots}
            initialBotId={active?.id ?? null}
            content={sharedContent.content}
            onCancel={sharedContent.clear}
            onChoose={deliverSharedContent}
          />
        ) : null}

        {createBotOpen ? (
          <CreateBotDialog
            me={firstMicoSetup && firstMicoEngine ? null : bootstrapMe}
            onCancel={() => setCreateBotOpen(false)}
            onCreate={(input) => createBot(input, firstMicoSetup)}
            onImport={() => showBotImport(true)}
          />
        ) : null}

        {newSpaceOpen ? (
          <NewSpaceDialog
            onCancel={() => setNewSpaceOpen(false)}
            onConfirm={async (name) => {
              const space = await rpc.spaces.create({ name });
              if (!alive.current) return;
              if (!selectSpace(space.id)) {
                setNewSpaceOpen(false);
                await refreshBots();
                return;
              }
              window.location.assign(appPath("/app"));
            }}
          />
        ) : null}

        {clearTarget ? (
          <ClearConversationDialog
            bot={clearTarget.chat}
            onCancel={() => setClearTarget(null)}
            onConfirm={async () => {
              await rpc.threads.clear(
                clearTarget.kind === "bot"
                  ? { botId: clearTarget.chat.id }
                  : { groupId: clearTarget.chat.id },
              );
              if (
                (clearTarget.kind === "bot" && active?.id === clearTarget.chat.id) ||
                (clearTarget.kind === "group" && activeGroup?.id === clearTarget.chat.id)
              ) {
                expandedHistoryThread.current = null;
                pinnedAroundRef.current = null;
                historyEpoch.current += 1;
                updateSnapshot((current) =>
                  current ? { ...current, messages: [], olderCursor: null, run: null } : current,
                );
              }
              setClearTarget(null);
              await refreshBots();
            }}
          />
        ) : null}

        {deleteRoutineDialogProps ? <DeleteItemDialog {...deleteRoutineDialogProps} /> : null}

        {appsEnabled && overlay?.kind === "apps" ? <AppsOverlay key={`${userId}:${currentSpaceId}`} scope={`${userId}:${currentSpaceId}`} onClose={() => setOverlay(null)} /> : null}
        {overlay?.kind === "private" ? (
          <PrivateMicosOverlay
            key={userId}
            initialMicoId={privateMicoFocus}
            onClose={() => { setPrivateMicoFocus(undefined); setOverlay(null); }}
            onMovedToCloud={(bot) => {
              setPrivateMicoFocus(undefined);
              void refreshBots(true).catch(() => undefined);
              navigate(`/app/${encodeURIComponent(bot.id)}`);
            }}
          />
        ) : null}
        {overlay?.kind === "mcp" ? (
          <McpServersOverlay account={spaces.some(item => item.id === currentSpaceId && item.isDefault)} editServerId={overlay.serverId} onClose={() => setOverlay(null)} />
        ) : null}
        {overlay?.kind === "messaging" ? (
          <MessagingSettingsOverlay onClose={() => setOverlay(null)} />
        ) : null}
      </Suspense>

      <Suspense fallback={
        overlay?.kind === "settings" ? <SettingsLoading onClose={() => setOverlay(null)} />
          : peerConversation ? <DialogLoading title={t`Messages`} layout="chat" onClose={() => setPeerConversation(null)} />
          : null
      }>
        {overlay?.kind === "settings" && (settingsSpaceId === null || settingsSpace) ? (
          <SettingsOverlay
            voiceTarget={!newConversation && !inGroup && active && active.spaceId === (settingsSpaceId ?? currentSpaceId)
              ? { id: active.id, name: active.name, providerReady: voiceStatus?.ready, transcribe: voiceStatus?.transcribe }
              : undefined}
            onOpenVoice={!newConversation && !inGroup && active && !call && !voiceConversation &&
              active.spaceId === (settingsSpaceId ?? currentSpaceId) && chatTools.onVoice
              ? () => { setOverlay(null); chatTools.onVoice?.(); } : undefined}
            bots={bots.filter(bot => bot.spaceId === (settingsSpaceId ?? currentSpaceId))}
            onBotNotificationsChange={async (botId, enabled) => { const updated = await createSpaceRpc(settingsSpaceId ?? currentSpaceId).bots.update({botId, notifyOnFinish:enabled}); setBots(current => current.map(bot => bot.id === updated.id ? updated : bot)); }}
            onBusyMessageModeChange={async (botId, busyMessageMode) => {
              const updated = await createSpaceRpc(settingsSpaceId ?? currentSpaceId).bots.update({ botId, busyMessageMode });
              setBots(current => current.map(bot => bot.id === updated.id ? updated : bot));
            }}
            onOpenMico={id => { const targetSpaceId = bots.find(bot => bot.id === id)?.spaceId ?? settingsSpaceId ?? currentSpaceId; if(targetSpaceId && userId) {writeRightPanelState(rightPanelStorageKey(userId,targetSpaceId,"bot",id),"settings"); setOverlay(null); if(active?.id === id) setPanel("settings"); openSpaceChat(targetSpaceId, `/app/${id}`);} }}
            onWhatsNew={() => {setOverlay(null); setReleaseNotesOpen(true);}}
            space={settingsSpace}
            spaces={spaces}
            onRenameSpace={renameSpace}
            onDeleteSpace={async (spaceId) => {
              await removeSpace(spaceId);
              if (alive.current) setOverlay(null);
            }}
            spaceMembersEnabled={bootstrapMe?.spaceMembersEnabled === true}
            onLeaveSpace={() => {
              setOverlay(null);
              void refreshBots();
            }}
            currentSpaceId={currentSpaceId}
            onSpaceChange={(spaceId) => setOverlay({ ...overlay, spaceId })}
            name={session.data?.user.name ?? ""}
            onNameSaved={async () => {
              await session.refetch({ query: { disableCookieCache: true } });
            }}
            email={session.data?.user.email}
            usage={usage}
            onUsageOpen={refreshUsage}
            followUps={overlay.followUps}
            section={overlay.section}
            onSectionChange={(section) => {
              if (section === "space-mcp" && overlay.spaceId === null) openSettings(section);
              else setOverlay({ ...overlay, section, followUps: undefined });
            }}
            billingEnabled={bootstrapMe?.billingEnabled === true}
            sandboxProvider={bootstrapMe?.sandboxProvider}
            onSandboxProviderChange={(sandboxProvider) =>
              setBootstrapMe((prev) => (prev ? { ...prev, sandboxProvider } : prev))
            }
            messagingEnabled={messagingSurfaceEnabled}
            onOpenMessaging={() => setOverlay({ kind: "messaging" })}
            timezone={bootstrapMe?.timezone ?? null}
            onTimezoneChange={async (timezone) => {
              const nextMe = await rpc.preferences.update({ timezone });
              setBootstrapMe((prev) => (prev ? { ...prev, timezone: nextMe.timezone } : nextMe));
            }}
            memoryConfig={memoryProviderConfig}
            onMemoryConfigChange={(config) => {
              void writeSaved(queryClient, spaceLevelQueries.memory.providerConfig.queryKey(), () => config);
            }}
            onClose={() => setOverlay(null)}
          />
        ) : null}
        {peerConversation && active ? (
          <PeerMessagesOverlay
            botId={active.id}
            botName={active.name}
            botColor={active.color}
            peerBotId={peerConversation.peerBotId}
            peerBotName={peerConversation.peerBotName}
            peerBotColor={
              resolveTranscriptBot(peerConversation.peerBotId)?.color ?? FALLBACK_BOT_COLOR
            }
            onClose={() => setPeerConversation(null)}
          />
        ) : null}
      </Suspense>

      {computerOpen && computerBot ? (
        <ComputerOverlay
          bot={computerBot}
          computer={computer}
          computerViewport={computerViewport}
          nativeScreen={(request, signal) => rpcForSpace(computerBot.spaceId).computer.nativeScreen({ botId: computerBot.id, request }, { signal })}
          recordingSkill={recordingSkill}
          teachBusy={teachBusy}
          hasControl={hasControl}
          composerRunning={composerRunning}
          sending={sending}
          booting={booting}
          runStatus={snapshot?.run?.status}
          sendError={sendError}
          embeddedScreenUrl={embeddedScreenUrl}
          screenFrameKey={screenFrameKey}
          screenFrameRef={setScreenFrame}
          computerScreenError={computerScreenError}
          computerBooting={computerBooting}
          onStopTeaching={stopTeaching}
          onStopRun={() => void stopRun()}
          onRelease={releaseComputer}
          tabView={tabViewBotId === computerBot.id}
          onShowDesktop={() => {
            const view = tabViewRef.current;
            if (view?.botId !== computerBot.id) return;
            endTabView(view);
            void refreshComputerScreen(computerBot.id).catch(() => undefined);
          }}
          onTakeControl={() => void openComputer(computerBot.id, true)}
          onStart={() => void openComputer(computerBot.id)}
          onRefreshTeaching={refreshActiveTeaching}
          onRefreshComputer={async () => {
            await refreshComputerFor(computerBot.id);
          }}
          onClose={() => setComputerOpen(false)}
        />
      ) : null}
    </BotsSidebarLayout>
    </>
  );

  // Empty chrome until the first bot list lands would flash "Select a bot" before the chat.
  return initialBotsLoaded || initialLoadFailed ? shell : <ShellLoading />;
}

/** A browser handoff showing only the waiting conversation's tab instead of the desktop. */
type TabView = {
  botId: string;
  runId: string;
  ready: boolean;
  url?: string;
  issuedAt?: number;
  pending?: Promise<{ url: string | null }>;
};
/** Screen capabilities are sealed for an hour; reuse a tab view URL for less than that. */
const TAB_VIEW_REUSE_MS = 50 * 60_000;

function connectedAppMarksOf(
  data: { catalog: ConnectionCatalogItem[] | null; connections: Connection[] | null } | undefined,
) {
  return data?.catalog && data.connections ? connectedAppMarks(data.catalog, data.connections) : [];
}

function firstThreadRoute(
  bots: readonly Pick<Bot, "id">[],
  groups: readonly Pick<Group, "id">[],
): string {
  if (bots[0]) return `/app/${bots[0].id}`;
  if (groups[0]) return `/app/g/${groups[0].id}`;
  return "/app";
}

function applyThreadEvent(
  event: ProductEvent,
  commitSnapshot: (next: ThreadSnapshot | null, deferred?: boolean) => void,
  commitComputer: (next: ComputerStatus | null) => void,
  snapshotRef: MutableRefObject<ThreadSnapshot | null>,
  computerRef: MutableRefObject<ComputerStatus | null>,
) {
  if (isThreadSnapshotEvent(event)) {
    const deferProgress = deferThreadProgressPresentation(snapshotRef.current, event);
    const next = reduceThreadSnapshot(snapshotRef.current, event);
    commitSnapshot(next, deferProgress);
  }
  if (isComputerStatusEvent(event)) {
    const next = reduceComputerStatus(computerRef.current, event);
    commitComputer(next);
  }
}
