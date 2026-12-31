import { PeerExchangeSummary } from "../../components/ai/PeerExchangeSummary";
import { BackgroundActivitySummary } from "../../components/ai/BackgroundActivitySummary";
import { backgroundActivityGroups, isBackgroundActivity, outsideBackground } from "../../lib/background-activity-groups";
import { daySeparatorIds, joinMessageBubbles } from "../../lib/message-bubble-group";
import { endedWithoutReply } from "../../lib/ended-without-reply";
import { peerExchanges } from "../../lib/peer-exchange-groups";
import { earlierProgressNotes, isStandaloneTurnActivity, isTurnNarration, naturalTurnLayout, projectTurnActivity } from "../../lib/natural-turn";
import { useResponseStyle } from "../../lib/response-style";
import { hasTurnActivity, turnActivityContent, TurnActivityDetails } from "../../components/TurnActivity";
import { waitAnchors } from "../../lib/conversation-waits";
import { composerAnswers } from "../../lib/composer-answers";
import { routineRunGroups } from "../../lib/routine-run-groups";
import { isPersonAnsweredAsk } from "../../components/AskCard";
import { RoutineRunMarker } from "../../components/RoutineRunMarker";
import { useGeneralPreferences } from "../../lib/general-preferences";
import { NewChatDivider } from "../../components/composer/NewChatDivider";
import { BranchOriginDivider } from "../../components/BranchOriginDivider";
import { type BranchOriginBlock, branchableMessageIds, branchOriginBlock } from "../../lib/conversation-branch";
import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import type { MessageReaction, OpenWait, ThreadMessage, ThreadSnapshot, Run } from "@mycellios/contracts";
import type { FoldedTranscript } from "@mycellios/core";
import {
  expandPeerReplies,
  groupVoiceChats,
  isPeerReceiptBlocks,
  liveActivityLine,
  liveMessageComposing,
  projectMessageReactions,
  projectBotMentions,
  taskCostMessageId,
  unreadDividerMessageId,
  voiceChatHoldsMessage,
} from "@mycellios/core";
import type { GroupAvatarMember } from "@mycellios/ui-web";
import { Button, cn, Spinner } from "@mycellios/ui-web";
import { ActivityShine, ThinkingAvatar } from "../../components/ThinkingActivity";
import { ArrowDown } from "lucide-react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import {
  Fragment,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PendingRunActivity, RunActivityStatus } from "../../components/RunActivityStatus";
import { RunExecutionDetails } from "../../components/RunExecutionDetails";
import { VoiceChatCard } from "../../components/call/VoiceChatCard";
import { useLiveVoiceCall } from "../../lib/live-voice-call";
import { TranscriptEmptyAvatar } from "./transcript-empty-avatar";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { quoteDraftForSelection } from "../../lib/quote-selection";
import { messageHasVisibleBlocks } from "../../lib/tool-activity-view";
import { transcriptDistanceFromEnd, transcriptFollowIntent, transcriptIsNearEnd } from "../../lib/transcript-scroll";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import type { ImportSetupTarget } from "./import-setup-card";
import { MessageView } from "./message-view";
import { MessageTouchActions } from "./message-hover-actions";
import { QuoteSelectionButton } from "./quote-selection-button";
import { getResponseCostVisible, subscribeResponseCost } from "../../lib/response-cost-preference";
import { TaskCostFooter } from "./task-cost-footer";
import { useTaskCosts } from "./use-task-costs";
import { animateMessageEntrance, animateSentMessage } from "./chat-message-motion";
import type { PendingThreadSend, SendMotion } from "../../lib/pending-thread-sends";

// Resolve the same breakpoint as the CSS before the first layout. A search
// jump must open the right group before the transcript measures its target.
const NARROW_CHAT = "(width < 48rem)";
function subscribeNarrowChat(listener: () => void) {
  const query = window.matchMedia(NARROW_CHAT);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const isNarrowChat = () => window.matchMedia(NARROW_CHAT).matches;

const NO_PENDING_SENDS: readonly PendingThreadSend[] = [];
const INITIAL_TRANSCRIPT_ITEMS = 8;
const TRANSCRIPT_ITEMS_PER_FRAME = 5;
type PendingSendContent = SendMotion & Pick<PendingThreadSend, "text" | "attachments" | "messageId">;
/** How close to the top a scroll starts loading older messages. */
const TRANSCRIPT_AUTOLOAD_TOP_PX = 240;
/** Older pages read by themselves while a short transcript cannot scroll yet. */
const TRANSCRIPT_FILL_PAGES = 4;

/** A message the person sent that the server has not shown back yet. */
function PendingSendRow({ message }: { message: PendingSendContent }) {
  const { t } = useLingui();
  const bubble = useRef<HTMLDivElement>(null);
  const { nonce, origin, startedAt } = message;
  useLayoutEffect(() => {
    animateSentMessage(bubble.current, { nonce, origin, startedAt });
  }, [nonce, origin, startedAt]);
  return <div data-testid="pending-message" aria-busy={message.messageId === undefined} className="flex justify-end">
    <div ref={bubble} dir="auto" className={cn("rk-pending-message-bubble min-w-0 rounded-[20px] bg-chat-user px-3.5 py-2.5 text-body1 text-chat-user-foreground", bubbleFrameWidth("user"))}>
      {message.text ? <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p> : null}
      {message.attachments.map((name, index) => <p key={`${index}:${name}`} className="break-all text-xs">{name}</p>)}
      {message.messageId === undefined ? <span role="status" className="sr-only">{t`Sending…`}</span> : null}
    </div>
  </div>;
}

/**
 * The first message of a new conversation, shown at once while the conversation is created
 * and its history loads, so sending never waits for the server to show what was written.
 */
export function PendingConversation({ messages }: { messages: readonly PendingSendContent[] }) {
  return <div data-testid="pending-conversation" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div className="flex min-h-full min-w-0 rk-transcript-stack flex-col gap-0 px-3 pt-3 pb-8 md:px-[max(1.75rem,calc((100%_-_48rem)/2))] md:pt-5 md:pb-13">
      {messages.map(message => <PendingSendRow key={message.nonce} message={message} />)}
    </div>
  </div>;
}

export function bubbleFrameWidth(role: ThreadMessage["role"]) {
  return role === "user"
    ? "max-w-[min(84%,39rem)]"
    : "max-w-[min(92%,42rem)]";
}

const NO_WAITS: readonly OpenWait[] = [];

export const Transcript = memo(function Transcript({
  headerTabs = false,
  threadId,
  banner = null,
  footer = null,
  waits = NO_WAITS,
  renderWait,
  conversationBot,
  scrollRef,
  scrollRequest,
  onScrollRequestHandled,
  artifactTarget,
  transcript,
  deferEarlierMessages = false,
  pendingMessages = NO_PENDING_SENDS,
  sendMotion,
  showToolActivity,
  olderCursor,
  unreadAfterSeq,
  loadingOlder,
  answerableAskIds,
  dismissableAskIds,
  running,
  workingElsewhere = false,
  workingBots,
  activeRun,
  queuedBehind,
  lastRun,
  missingComputer,
  userBubble,
  onCallBack,
  onLoadOlder,
  onShowBot,
  onAnswer,
  onReply,
  onMarkUnread,
  markedUnreadMessageId,
  onQuote,
  onReact,
  onJumpToMessage,
  onOpenPeerMessages,
  memberName,
  peerBot,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  voiceReady,
  speakingMessageId,
  onSpeak,
  onOpenComputer,
  onOpenImportSetup,
  onOpenModels,
  onOpenImport,
  onMarkRead,
  onBranch,
  onDeleteMessage,
  branchDisabled = false,
  renderBranchOrigin,
}: {
  headerTabs?: boolean;
  deferEarlierMessages?: boolean;
  /** Above the messages, e.g. who opened this conversation. */
  banner?: ReactNode;
  /** After the messages, e.g. how this conversation's last turn failed. */
  footer?: ReactNode;
  /** Requests its Mico parked here (await_event), each shown after the turn that opened it. */
  waits?: readonly OpenWait[];
  renderWait?: (wait: OpenWait) => ReactNode;
  conversationBot?: { id: string; color: string };
  /** The open conversation's thread: a voice conversation running in it shows its card at once. */
  threadId?: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  scrollRequest: { messageId: string; nonce: number } | null;
  onScrollRequestHandled: () => void;
  artifactTarget: ArtifactTarget;
  transcript: FoldedTranscript<ThreadMessage>;
  pendingMessages?: readonly PendingThreadSend[];
  sendMotion?: (threadId: string, messageId: string) => SendMotion | undefined;
  showToolActivity: boolean;
  olderCursor: number | null;
  /** The seq read up to when this chat opened; null when nothing was unread. */
  unreadAfterSeq: number | null;
  loadingOlder: boolean;
  answerableAskIds: Set<string>;
  dismissableAskIds: Set<string>;
  running: boolean;
  /** The Mico is busy in another of its conversations while this one is idle. */
  workingElsewhere?: boolean;
  workingBots: GroupAvatarMember[];
  activeRun?: Run;
  /** The owner's other conversation whose turn the queued activeRun waits for. */
  queuedBehind?: ThreadSnapshot["queuedBehind"];
  lastRun?: Run | null;
  missingComputer?: boolean;
  /** Your bubbles take the bot's color in its own chat. */
  userBubble?: { background: string; foreground: string };
  /** Calls the bot back from a missed call in the transcript. */
  onCallBack?: () => void;
  onLoadOlder: () => void | Promise<void>;
  onShowBot: (botId: string) => void;
  onAnswer: (
    message: ThreadMessage,
    text: string,
    username?: string,
    dismiss?: boolean,
  ) => Promise<void>;
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnreadMessageId?: string;
  onQuote: (message: ThreadMessage, quote: string) => void;
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<void>;
  onJumpToMessage: (messageId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (botId: string) => { name?: string; color: string; status?: string } | undefined;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onAddRoutine: (name: string, prompt: string) => void;
  voiceReady: boolean;
  speakingMessageId: string | null;
  onSpeak?: (message: ThreadMessage, text: string) => void;
  onOpenComputer: (botId?: string, handoffRunId?: string) => void;
  onOpenImportSetup?: (target: ImportSetupTarget) => void;
  onOpenModels?: () => void;
  onOpenImport?: () => void;
  /** "Mark as read" on the new-messages banner: the divider goes and the chat counts as read. */
  onMarkRead?: () => void;
  /** "Branch in new conversation" on the last Mico message of each turn; absent where branching is not offered. */
  onBranch?: (message: ThreadMessage) => void;
  onDeleteMessage?: (message: ThreadMessage) => void;
  /** A turn is running in this conversation, so branching waits. */
  branchDisabled?: boolean;
  /** The divider where a branch's copied history ends, with its live source. */
  renderBranchOrigin?: (message: ThreadMessage, block: BranchOriginBlock) => ReactNode;
}) {
  const { t } = useLingui();
  const touchLayout = useSyncExternalStore(subscribeNarrowChat, isNarrowChat, () => false);
  const { compactMessageActions } = useGeneralPreferences();
  const compactMessages = touchLayout && compactMessageActions;
  const contentRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const following = useRef(true);
  const autoScrolling = useRef(false);
  const lastScrollTop = useRef<number | null>(null);
  const autoScrollTimer = useRef<number | undefined>(undefined);
  const jumpButtonRef = useRef<HTMLButtonElement>(null);
  const [expandedPeerMarkers, setExpandedPeerMarkers] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const togglePeerReplies = useCallback((markerId: string) => {
    // Like a pointer press: a keyboard toggle must not snap the transcript to its end.
    following.current = false;
    autoScrolling.current = false;
    setExpandedPeerMarkers((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(markerId)) next.add(markerId);
      return next;
    });
  }, []);
  // A jump to a folded reply expands its marker; the scroll effect below then finds the row.
  useLayoutEffect(() => {
    const markerId = scrollRequest && transcript.markerOf.get(scrollRequest.messageId);
    if (!markerId) return;
    setExpandedPeerMarkers((expanded) =>
      expanded.has(markerId) ? expanded : new Set(expanded).add(markerId),
    );
  }, [scrollRequest, transcript]);
  const messages = useMemo(
    () => expandPeerReplies(transcript, expandedPeerMarkers),
    [transcript, expandedPeerMarkers],
  );
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const earlierNotes = useMemo(() => earlierProgressNotes(messages), [messages]);
  const reader = useMemo(
    () => onSpeak && { speak: onSpeak, provider: voiceReady, speakingMessageId },
    [onSpeak, voiceReady, speakingMessageId],
  );
  // A reply the reader watched arrive must not shrink when its durable message replaces progress.
  // Keys include the thread; the bounded set never changes another conversation's presentation.
  const [streamedTextRuns, setStreamedTextRuns] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const live = messages.filter(message => message.runId && message.id.startsWith("progress:") &&
      message.blocks.some(block => (block.kind === "text" || block.kind === "progress") && block.text.trim() && !("activity" in block && block.activity)));
    if (!live.length) return;
    if (live.every(message => streamedTextRuns.has(`${message.threadId}:${message.runId}`))) return;
    setStreamedTextRuns(previous => {
      const keys = live.map(message => `${message.threadId}:${message.runId}`);
      if (keys.every(key => previous.has(key))) return previous;
      return new Set([...previous, ...keys].slice(-128));
    });
  }, [messages, streamedTextRuns]);
  const mentionView = useMemo(() => projectBotMentions(messages), [messages]);
  const foldedIntoRef = useRef(mentionView.foldedInto);
  useLayoutEffect(() => { foldedIntoRef.current = mentionView.foldedInto; }, [mentionView.foldedInto]);
  const jumpToMessage = useCallback(
    (messageId: string) => onJumpToMessage(foldedIntoRef.current.get(messageId) ?? messageId),
    [onJumpToMessage],
  );
  const reactionView = useMemo(
    () => projectMessageReactions(mentionView.visibleMessages),
    [mentionView],
  );
  const natural = useResponseStyle() === "natural";
  const pendingLiveMessage = natural && running && !activeRun
    ? messages.findLast((message) => message.id.startsWith("progress:"))
    : undefined;
  const liveRunId = natural && running ? activeRun?.id ?? pendingLiveMessage?.runId : undefined;
  const liveThreadId = activeRun?.threadId ?? pendingLiveMessage?.threadId;
  const liveActivityId = liveRunId ? `progress:${liveRunId}` : undefined;
  const [lastRevealedActivity, setLastRevealedActivity] = useState<string>();
  const revealedActivity = scrollRequest?.messageId ?? lastRevealedActivity;
  const compactActivity = useMemo(() => natural
    ? projectTurnActivity(reactionView.visibleMessages,
      liveRunId && liveThreadId ? { id: liveRunId, threadId: liveThreadId } : undefined,
      revealedActivity)
    : undefined, [natural, reactionView.visibleMessages, liveRunId, liveThreadId, revealedActivity]);
  const liveTurnActivity = useMemo(() => {
    if (!liveActivityId) return undefined;
    const live = messages.findLast((message) =>
      message.id === liveActivityId || (message.id.startsWith("progress:") && message.runId === liveRunId));
    const blocks = live?.blocks ?? [];
    const content = turnActivityContent(
      blocks, naturalTurnLayout(blocks, true, live ? earlierNotes.get(live.id) : undefined),
      !blocks.some((block) => block.kind === "steps") && showToolActivity,
      compactActivity?.history.get(liveActivityId),
    );
    return hasTurnActivity(content) ? <TurnActivityDetails content={content} live onOpenPeerMessages={onOpenPeerMessages} /> : undefined;
  }, [liveActivityId, messages, liveRunId, compactActivity, earlierNotes, onOpenPeerMessages, showToolActivity]);
  const visibleMessages = useMemo(() => compactActivity ? reactionView.visibleMessages.filter((message) =>
    !compactActivity.folded.has(message.id) &&
    !(liveActivityId && message.id.startsWith("progress:") &&
      (message.id === liveActivityId || message.runId === liveRunId) && message.blocks.every(isTurnNarration)),
  ) : reactionView.visibleMessages, [reactionView.visibleMessages, compactActivity, liveActivityId, liveRunId]);
  const shownMessages = useMemo(
    () => visibleMessages.filter(message => messageHasVisibleBlocks(message.blocks, showToolActivity)),
    [visibleMessages, showToolActivity],
  );
  // The person's newest turn ended before it wrote anything: say so where the reply would be.
  const ended = !running && !workingElsewhere && !pendingMessages.length ? endedWithoutReply(lastRun, shownMessages) : undefined;
  const answersShownAsMessages = useMemo(() => composerAnswers(shownMessages), [shownMessages]);
  const branchableIds = useMemo(
    () => (onBranch ? branchableMessageIds(reactionView.visibleMessages) : new Set<string>()),
    [onBranch, reactionView.visibleMessages],
  );
  const liveCall = useLiveVoiceCall(threadId);
  const threadItems = useMemo(() => {
    const items = groupVoiceChats(visibleMessages);
    // A voice conversation that heard sound shows its card before its first turn is sent.
    // The key matches the card its messages form later, so the card stays in place.
    if (liveCall && !items.some(item => item.kind === "voiceChat" && item.callId === liveCall.callId)) {
      items.push({ kind: "voiceChat", key: `call:${liveCall.callId}`, callId: liveCall.callId, messages: [] });
    }
    return items;
  }, [visibleMessages, liveCall]);
  const waitsAt = useMemo(() => waitAnchors(threadItems, waits, olderCursor != null), [threadItems, waits, olderCursor]);
  // A call occupies one row, even when its later turns cross midnight.
  const separatorIds = useMemo(() => daySeparatorIds(threadItems.flatMap(item => {
    if (item.kind === "voiceChat") return item.messages.slice(0, 1);
    return messageHasVisibleBlocks(item.message.blocks, showToolActivity) ? [item.message] : [];
  })), [threadItems, showToolActivity]);
  const unreadDividerId = unreadDividerMessageId(shownMessages, unreadAfterSeq, olderCursor);
  const { exchangeOf, backgroundGroupOf } = useMemo(() => {
    const isActivity = natural ? (message: ThreadMessage) =>
      isStandaloneTurnActivity(message) && messageHasVisibleBlocks(message.blocks, showToolActivity) : undefined;
    const backgroundGroupOf = backgroundActivityGroups(threadItems, {
      isBoundary: message => message.id === unreadDividerId || separatorIds.has(message.id),
      isActivity,
      isHidden: message => message.blocks.length > 0 && !messageHasVisibleBlocks(message.blocks, showToolActivity),
    });
    const exchangeOf = peerExchanges(outsideBackground(threadItems, backgroundGroupOf), isActivity, unreadDividerId,
      touchLayout ? isBackgroundActivity : undefined);
    return { exchangeOf, backgroundGroupOf };
  }, [natural, showToolActivity, threadItems, unreadDividerId, separatorIds, touchLayout]);
  const routineGroupOf = useMemo(
    () => routineRunGroups(outsideBackground(threadItems, backgroundGroupOf), unreadDividerId),
    [threadItems, backgroundGroupOf, unreadDividerId],
  );
  const [renderedItems, setRenderedItems] = useState(INITIAL_TRANSCRIPT_ITEMS);
  const hasMessageAnchor = Boolean(scrollRequest) || unreadAfterSeq != null;
  let firstItem = 0;
  if (deferEarlierMessages && !hasMessageAnchor && threadItems.length > renderedItems) {
    firstItem = threadItems.length - renderedItems;
    const lastVisibleId = shownMessages.at(-1)?.id;
    const lastVisibleIndex = threadItems.findIndex(item =>
      item.kind === "message" && item.message.id === lastVisibleId);
    if (lastVisibleIndex >= 0) firstItem = Math.min(firstItem, lastVisibleIndex);
    const start = threadItems[firstItem];
    if (start?.kind === "message") {
      const groupStart = backgroundGroupOf.get(start.message.id)?.key ?? routineGroupOf.get(start.message.id)?.key ?? exchangeOf.get(start.message.id)?.key;
      if (groupStart) firstItem = threadItems.findIndex(item => item.kind === "message" && item.message.id === groupStart);
    }
  }
  useEffect(() => {
    if (!deferEarlierMessages || renderedItems === Infinity) return;
    if (firstItem === 0) {
      // A short transcript or an explicit anchor is already fully mounted.
      if (threadItems.length > 0) setRenderedItems(Infinity);
      return;
    }
    // Leave a paint between batches. The next batch waits for the previous commit.
    const addBatch = () => {
      const next = firstItem <= TRANSCRIPT_ITEMS_PER_FRAME
        ? Infinity
        : threadItems.length - firstItem + TRANSCRIPT_ITEMS_PER_FRAME;
      startTransition(() => setRenderedItems(current => Math.max(current, next)));
    };
    let nextFrame: number | undefined;
    const frame = requestAnimationFrame(() => {
      if (renderedItems === INITIAL_TRANSCRIPT_ITEMS) nextFrame = requestAnimationFrame(addBatch);
      else addBatch();
    });
    return () => {
      cancelAnimationFrame(frame);
      if (nextFrame !== undefined) cancelAnimationFrame(nextFrame);
    };
  }, [deferEarlierMessages, firstItem, renderedItems, threadItems.length]);
  const [openExchanges, setOpenExchanges] = useState<ReadonlySet<string>>(() => new Set());
  const toggleExchange = useCallback((key: string) => {
    following.current = false;
    autoScrolling.current = false;
    setOpenExchanges((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  // A jump to a folded member opens its row first; the scroll effect then finds the message.
  const targetExchange = scrollRequest && exchangeOf.get(scrollRequest.messageId)?.key;
  useLayoutEffect(() => {
    if (!targetExchange) return;
    setOpenExchanges((open) => (open.has(targetExchange) ? open : new Set(open).add(targetExchange)));
  }, [scrollRequest, targetExchange]);
  const [openBackground, setOpenBackground] = useState<ReadonlySet<string>>(() => new Set());
  const toggleBackground = useCallback((key: string) => {
    following.current = false;
    autoScrolling.current = false;
    setOpenBackground((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  // A jump, search highlight or quote to a folded background row opens it first.
  const targetBackground = scrollRequest && backgroundGroupOf.get(scrollRequest.messageId)?.key;
  useLayoutEffect(() => {
    if (!targetBackground) return;
    setOpenBackground((open) => (open.has(targetBackground) ? open : new Set(open).add(targetBackground)));
  }, [scrollRequest, targetBackground]);
  const showResponseCost = useSyncExternalStore(
    subscribeResponseCost,
    getResponseCostVisible,
    () => false,
  );
  const taskCosts = useTaskCosts(shownMessages, running);
  const costMessageIds = useMemo(() => taskCostMessageId(shownMessages), [shownMessages]);
  const newMessageCount = unreadDividerId && unreadAfterSeq !== null
    ? shownMessages.filter(message => message.role === "bot" && message.seq !== undefined && message.seq > unreadAfterSeq).length
    : 0;
  // In a long chat the New divider can be out of sight; a banner then says how many are new.
  const [dividerInView, setDividerInView] = useState(true);
  useEffect(() => {
    const root = scrollRef.current;
    const divider = unreadDividerId ? root?.querySelector<HTMLElement>('[data-testid="unread-divider"]') : null;
    if (!root || !divider || typeof IntersectionObserver === "undefined") { setDividerInView(true); return; }
    const observer = new IntersectionObserver(([entry]) => setDividerInView(Boolean(entry?.isIntersecting)), { root });
    observer.observe(divider);
    return () => observer.disconnect();
  }, [unreadDividerId, scrollRef, messages.length]);
  const jumpToUnread = useCallback(() => {
    const divider = scrollRef.current?.querySelector<HTMLElement>('[data-testid="unread-divider"]');
    if (!divider) return;
    following.current = false;
    autoScrolling.current = false;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    divider.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
  }, [scrollRef]);
  const [quoteDraft, setQuoteDraft] = useState<{
    message: ThreadMessage;
    text: string;
    range: Range;
  } | null>(null);
  const selectingWithMouse = useRef(false);

  const evaluateSelection = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setQuoteDraft(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const contentOf = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
        "[data-quote-message-id]",
      ) ?? null;
    const startContent = contentOf(range.startContainer);
    const endContent = contentOf(range.endContainer);
    // selection.toString() serializes the whole range (a Ctrl+A transcript is
    // unbounded), so it only runs once both endpoints sit in one message.
    const draft = quoteDraftForSelection(
      {
        startContent,
        endContent,
        text: startContent && startContent === endContent ? selection.toString() : "",
      },
      messageById,
    );
    setQuoteDraft((prev) => {
      if (!draft) return null;
      // Repeat firings for an unchanged selection reuse the draft so the
      // transcript isn't re-rendered by every unrelated selection event. A
      // moved selection (e.g. keyboard-selecting a second occurrence of the
      // same text) must carry its new Range — the pill anchors to it.
      if (
        prev &&
        prev.message === draft.message &&
        prev.text === draft.text &&
        prev.range.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
        prev.range.compareBoundaryPoints(Range.END_TO_END, range) === 0
      ) {
        return prev;
      }
      return { ...draft, range };
    });
  }, [messageById]);

  // Keyboard and assistive-tech selections never reach a mouseup, so the pill
  // lifecycle listens on selectionchange; the mouse flag keeps it hidden while
  // a drag is still in flight.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      selectingWithMouse.current = true;
      if ((event.target as Element | null)?.closest?.("[data-quote-selection]")) return;
      setQuoteDraft(null);
    };
    const onMouseUp = () => {
      selectingWithMouse.current = false;
      evaluateSelection();
    };
    const onSelectionChange = () => {
      if (!selectingWithMouse.current) evaluateSelection();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setQuoteDraft(null);
    };
    // A drag that ends outside the window never fires document mouseup; reset
    // the flag on blur so keyboard selections keep working afterwards.
    const onWindowBlur = () => {
      selectingWithMouse.current = false;
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [evaluateSelection]);
  const jumpScrolling = useRef(false);
  const followGeometry = useCallback(() => {
    const viewport = scrollRef.current;
    if (!viewport || !following.current || autoScrolling.current || jumpScrolling.current) return;
    // There is no tail to follow until the first message. Keep the welcome title in view.
    if (viewport.hasAttribute("data-empty-chat")) return;
    const distance = transcriptDistanceFromEnd(viewport);
    const top = viewport.scrollTop;
    if (distance > 1 && lastScrollTop.current !== null && top < lastScrollTop.current - 1) {
      // A render can land between an upward gesture and its scroll event.
      following.current = false;
      return;
    }
    if (distance > 1) viewport.scrollTop = top + distance;
    lastScrollTop.current = viewport.scrollTop;
  }, [scrollRef]);

  const settleLatest = useCallback(() => {
    if (!autoScrolling.current) return;
    autoScrolling.current = false;
    window.clearTimeout(autoScrollTimer.current);
    followGeometry();
  }, [followGeometry]);

  const jumpToLatest = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    following.current = true;
    autoScrolling.current = !reducedMotion && transcriptDistanceFromEnd(element) > 1;
    setAtEnd(true);
    element.scrollTo({
      top: element.scrollHeight,
      behavior: autoScrolling.current ? "smooth" : "auto",
    });
    window.clearTimeout(autoScrollTimer.current);
    if (autoScrolling.current) autoScrollTimer.current = window.setTimeout(settleLatest, 2_000);
  }, [scrollRef, settleLatest]);

  const scrolledJump = useRef<number | null>(null);
  const jumpScrollTimer = useRef<number | undefined>(undefined);
  const endJumpScroll = useCallback(() => {
    jumpScrolling.current = false;
    window.clearTimeout(jumpScrollTimer.current);
    scrollRef.current?.removeEventListener("scrollend", endJumpScroll);
  }, [scrollRef]);
  // A jump scroll must win over follow-the-tail: unfollow inside the commit
  // that mounts the row so a live commit cannot cancel the animation, keep
  // retrying while the pinned window is still rendering, and suppress the
  // near-end follow re-arm only for the jump's own scroll events — scrollend
  // (or user input interrupting it, which also fires scrollend) ends the
  // suppression, with the timeout as fallback when no scroll happens.
  useLayoutEffect(() => {
    if (!scrollRequest || scrolledJump.current === scrollRequest.nonce) return;
    // The closed summary shares the first member's id until the real row mounts.
    if (targetBackground && !openBackground.has(targetBackground)) return;
    if (targetExchange && !openExchanges.has(targetExchange)) return;
    const element = scrollRef.current;
    const row = element?.querySelector(
      `[data-message-id="${CSS.escape(scrollRequest.messageId)}"]`,
    );
    if (!element || !row) return;
    scrolledJump.current = scrollRequest.nonce;
    if (natural) setLastRevealedActivity(scrollRequest.messageId);
    following.current = false;
    autoScrolling.current = false;
    jumpScrolling.current = true;
    element.addEventListener("scrollend", endJumpScroll, { once: true });
    window.clearTimeout(jumpScrollTimer.current);
    jumpScrollTimer.current = window.setTimeout(endJumpScroll, 2_000);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Streaming layout updates can interrupt a smooth jump before it reaches the row.
    // Scroll only the transcript: scrollIntoView also moves clipped ancestors when the
    // row cannot be centered (a row near the end), pushing the header off screen and
    // leaving an empty band below the composer.
    const rowBox = row.getBoundingClientRect();
    const viewportBox = element.getBoundingClientRect();
    const centered =
      element.scrollTop + rowBox.top - viewportBox.top - (element.clientHeight - rowBox.height) / 2;
    element.scrollTo({
      top: Math.max(0, Math.min(centered, element.scrollHeight - element.clientHeight)),
      behavior: "auto",
    });
    row.animate(
      reducedMotion
        ? [{ backgroundColor: "var(--muted)" }, { backgroundColor: "var(--muted)" }]
        : [
            { backgroundColor: "transparent" },
            { backgroundColor: "var(--muted)" },
            { backgroundColor: "transparent" },
          ],
      { duration: 1200 },
    );
    onScrollRequestHandled();
  }, [messages, scrollRequest, scrollRef, natural, endJumpScroll, onScrollRequestHandled, targetBackground, openBackground, targetExchange, openExchanges]);

  // Follow actual geometry changes, including keyboard resize and late media,
  // instead of forcing a layout on every streaming commit.
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    followGeometry();
    const observer = new ResizeObserver(followGeometry);
    observer.observe(content);
    observer.observe(viewport);
    viewport.addEventListener("scrollend", settleLatest);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scrollend", settleLatest);
    };
  }, [scrollRef, followGeometry, settleLatest]);

  // Settle structural arrivals before the entrance animation. Streaming text
  // within the same row still follows the resize observer.
  const visibleTailId = shownMessages.at(-1)?.id;
  useLayoutEffect(followGeometry, [followGeometry, pendingMessages.length, shownMessages.length, visibleTailId]);

  const previousMessages = useRef<typeof messageById | null>(null);
  const previousTailSeq = useRef(0);
  const previousThreadId = useRef<string | undefined>(undefined);
  const liveEntrances = useRef(new Map<string, number | undefined>());
  useLayoutEffect(() => {
    const previous = previousMessages.current;
    const tailSeq = previousTailSeq.current;
    const threadId = messages.at(-1)?.threadId;
    // Opening another conversation in the same view shows its history at once.
    const sameThread = previousThreadId.current === undefined || threadId === undefined ||
      previousThreadId.current === threadId;
    previousMessages.current = messageById;
    previousTailSeq.current = messages.findLast(message => !message.id.startsWith("progress:"))?.seq ?? 0;
    if (threadId !== undefined) previousThreadId.current = threadId;
    const canEnter = previous && previous !== messageById && sameThread && following.current &&
      !jumpScrolling.current && !document.hidden;
    const findRow = (id: string) => contentRef.current?.querySelector(
      `[data-message-id="${CSS.escape(id)}"]`,
    );

    for (const message of shownMessages) {
      if (message.id.startsWith("progress:")) {
        if (liveEntrances.current.has(message.id)) continue;
        const row = findRow(message.id);
        // A working indicator can already occupy this row before any reply text is visible.
        if (!row?.querySelector(".rk-chat-markdown-streaming")) continue;
        const startedAt = canEnter ? performance.now() : undefined;
        if (liveEntrances.current.size >= 128) {
          const oldest = liveEntrances.current.keys().next().value;
          if (oldest !== undefined) liveEntrances.current.delete(oldest);
        }
        liveEntrances.current.set(message.id, startedAt);
        if (startedAt !== undefined) animateMessageEntrance(row, startedAt);
        continue;
      }
      if (previous?.has(message.id)) continue;
      const sent = message.role === "user" ? sendMotion?.(message.threadId, message.id) : undefined;
      if (sent) {
        const row = findRow(message.id);
        const bubble = row?.querySelector<HTMLElement>('[data-testid="message-user-bubble"]') ??
          row?.querySelector<HTMLElement>('[data-testid="message-bubble-frame"]');
        animateSentMessage(bubble, sent);
      } else if (canEnter && message.seq > tailSeq) {
        const liveId = `progress:${message.runId}`;
        if (message.role === "bot" && liveEntrances.current.has(liveId)) {
          const startedAt = liveEntrances.current.get(liveId);
          liveEntrances.current.delete(liveId);
          if (startedAt !== undefined) animateMessageEntrance(findRow(message.id), startedAt);
        } else {
          animateMessageEntrance(findRow(message.id));
        }
      }
    }
  }, [messageById, messages, sendMotion, shownMessages]);

  useLayoutEffect(() => {
    const button = jumpButtonRef.current;
    if (atEnd && button && document.activeElement === button) {
      button.blur();
    }
  }, [atEnd]);

  // Scrolling near the top loads older messages by itself; the loader keeps the reading
  // position. A failure stops it until the button is used again.
  const autoLoadOlder = useRef(true);
  const loadOlder = useCallback((keepFollowing = false) => {
    const wasFollowing = following.current;
    const pending = onLoadOlder();
    if (!pending) return;
    if (!keepFollowing) {
      // A history request made by the reader owns the viewport.
      following.current = false;
      autoScrolling.current = false;
    }
    return Promise.resolve(pending).catch((error) => {
      const element = scrollRef.current;
      if (!keepFollowing && wasFollowing && element && transcriptIsNearEnd(element)) {
        following.current = true;
        setAtEnd(true);
      }
      throw error;
    });
  }, [onLoadOlder, scrollRef]);

  // A page made mostly of folded rows (routine runs, Mico exchanges) can be shorter than the
  // window. Nothing scrolls then, so the scroll trigger above never fires and the person had
  // to press "Load earlier messages" page after page. Keep reading older pages until the
  // transcript overflows, a few pages at most per conversation visit.
  const fillPages = useRef(0);
  useEffect(() => {
    const element = scrollRef.current;
    // Recent rows painted first on a switch are not the whole loaded page: wait for the rest.
    if (!element || firstItem > 0 || olderCursor == null || loadingOlder || !autoLoadOlder.current || jumpScrolling.current) return;
    if (fillPages.current >= TRANSCRIPT_FILL_PAGES) return;
    // A hidden or not yet laid out view has no height to fill.
    if (element.clientHeight <= 0 || element.scrollHeight > element.clientHeight + TRANSCRIPT_AUTOLOAD_TOP_PX) return;
    fillPages.current += 1;
    // These pages are read for the person, not by their scrolling: a transcript that was
    // following new replies keeps following them once the older page is in place.
    const pending = loadOlder(true);
    if (pending) pending.catch(() => { autoLoadOlder.current = false; });
  }, [firstItem, olderCursor, loadingOlder, loadOlder, scrollRef, shownMessages.length]);

  useEffect(
    () => () => {
      window.clearTimeout(autoScrollTimer.current);
      window.clearTimeout(jumpScrollTimer.current);
    },
    [],
  );

  const showEmptyChat =
    reactionView.visibleMessages.length === 0 &&
    !pendingMessages.length &&
    !running &&
    olderCursor == null;
  return (
    <div className="rk-transcript-viewport relative flex min-h-0 min-w-0 flex-1">
      <div
        ref={scrollRef}
        data-testid="transcript"
        data-empty-chat={showEmptyChat || undefined}
        onPointerDown={(event) => {
          lastScrollTop.current = event.currentTarget.scrollTop;
          if (autoScrolling.current && transcriptDistanceFromEnd(event.currentTarget) > 1) following.current = false;
          autoScrolling.current = false;
        }}
        onWheel={(event) => {
          const viewport = event.currentTarget;
          if (event.deltaY < 0) {
            if (autoScrolling.current && transcriptDistanceFromEnd(viewport) > 1) following.current = false;
            autoScrolling.current = false;
          } else if (event.deltaY > 0 && !jumpScrolling.current && transcriptIsNearEnd(viewport)) {
            following.current = true;
          }
        }}
        onScroll={(event) => {
          const viewport = event.currentTarget;
          const previousTop = lastScrollTop.current;
          const top = viewport.scrollTop;
          lastScrollTop.current = top;
          if (firstItem === 0 && previousTop !== null && top < previousTop - 1 && olderCursor != null && !loadingOlder && autoLoadOlder.current &&
              !jumpScrolling.current && top < TRANSCRIPT_AUTOLOAD_TOP_PX &&
              transcriptDistanceFromEnd(viewport) > 1) {
            const pending = loadOlder();
            if (pending) pending.catch(() => { autoLoadOlder.current = false; });
          }
          if (!jumpScrolling.current && !autoScrolling.current) {
            const intent = transcriptFollowIntent(previousTop, viewport);
            if (intent !== undefined) following.current = intent;
            else followGeometry();
          }
          const nearEnd = transcriptIsNearEnd(viewport);
          if (atEnd !== nearEnd) setAtEnd(nearEnd);
        }}
        className="rk-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto scroll-pt-5 scroll-pb-7"
        style={
          userBubble
            ? ({
                "--chat-user": "var(--custom-chat-user, " + userBubble.background + ")",
                "--chat-user-foreground": "var(--custom-chat-user-foreground, " + userBubble.foreground + ")",
              } as CSSProperties)
            : undefined
        }
      >
        <div ref={contentRef} className="flex min-h-full min-w-0 rk-transcript-stack flex-col gap-0 px-3 pt-3 pb-8 md:px-[max(1.75rem,calc((100%_-_48rem)/2))] md:pt-5 md:pb-13">
        {olderCursor != null ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={loadingOlder}
            onClick={() => { autoLoadOlder.current = true; void loadOlder()?.catch(() => undefined); }}
            aria-label={t`Load earlier messages`}
            className="self-center text-muted-foreground"
          >
            {loadingOlder ? <Spinner aria-label={t`Loading…`} /> : null}
            {t`Load earlier messages`}
          </Button>
        ) : null}
        {banner}
        {showEmptyChat ? (
          <div className="rk-chat-empty m-auto flex max-w-sm flex-col items-center gap-3 px-4 py-12 text-center">
            <TranscriptEmptyAvatar bot={conversationBot} />
            <h2 className="font-display text-2xl tracking-tight">
              {lastRun?.status === "failed"
                ? t`The last run failed before saving a message.`
                : t`What shall we work on?`}
            </h2>
            {lastRun?.status !== "failed" ? (
              <p className="text-sm leading-relaxed text-muted-foreground">{t`Start with a question, an idea, or something you want to get done.`}</p>
            ) : null}
          </div>
        ) : null}
        {threadItems.slice(firstItem).flatMap((item, index) => {
          const itemIndex = firstItem + index;
          const row = (() => {
          if (item.kind === "voiceChat") {
            return (
              // Space like a message row; two calls in a row must not touch.
              <div key={item.key} data-voice-chat-row className="mt-2.5">
                {item.messages[0] && separatorIds.has(item.messages[0].id) ? (
                  <TimeSeparator
                    createdAt={item.messages[0].createdAt}
                    locale={i18n.locale || "en"}
                  />
                ) : null}
                {voiceChatHoldsMessage(item, unreadDividerId) ? (
                  <UnreadDivider
                    afterSeparator={Boolean(
                      item.messages[0] && separatorIds.has(item.messages[0].id),
                    )}
                  />
                ) : null}
                <VoiceChatCard
                  group={item}
                  liveSince={liveCall?.callId === item.callId ? liveCall.startedAt : undefined}
                  revealMessageId={scrollRequest?.messageId}
                  onCallBack={onCallBack}
                />
              </div>
            );
          }
          const message = item.message;
          const separator = separatorIds.has(message.id)
            ? <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} /> : null;
          if (message.blocks.some(block => block.kind === "context_reset")) {
            return <Fragment key={message.id}>{separator}<NewChatDivider messageId={message.id} /></Fragment>;
          }
          const branchOrigin = branchOriginBlock(message);
          if (branchOrigin) return <Fragment key={message.id}>{separator}{renderBranchOrigin?.(message, branchOrigin) ??
            <BranchOriginDivider messageId={message.id} source={branchOrigin.main ? { kind: "main" } : { kind: "conversation", title: branchOrigin.title }} />}</Fragment>;
          const messageToolActivity = showToolActivity && !(running && activeRun &&
            message.id.startsWith("progress:") &&
            (message.id === `progress:${activeRun.id}` || message.runId === activeRun.id));
          if (!messageHasVisibleBlocks(message.blocks, messageToolActivity)) return null;
          const routineGroup = routineGroupOf.get(message.id);
          if (routineGroup) {
            if (routineGroup.key !== message.id) return null;
            const holdsUnread = routineGroup.memberIds.some((id) => id === unreadDividerId);
            return (
              <Fragment key={message.id}>
                {separator}
                {holdsUnread ? <UnreadDivider afterSeparator={separatorIds.has(message.id)} /> : null}
                <div data-message-id={routineGroup.runs.length === 1 ? message.id : undefined}
                  data-message-role={message.role} className="relative">
                  <RoutineRunMarker runs={routineGroup.runs} reference={routineGroup.reference} locale={i18n.locale || "en"}
                    revealMessageId={scrollRequest && routineGroupOf.get(scrollRequest.messageId) === routineGroup
                      ? scrollRequest.messageId : undefined} />
                </div>
              </Fragment>
            );
          }
          const background = backgroundGroupOf.get(message.id);
          const exchange = exchangeOf.get(message.id);
          const group = background ?? exchange;
          const open = group ? (background ? openBackground : openExchanges).has(group.key) : false;
          // Keep the button mounted while toggling so keyboard focus stays on it.
          // Only a closed summary takes the first member's scroll anchor.
          const summary = group?.key === message.id ? (
            <div data-message-id={open ? undefined : message.id}
              data-message-role={open ? undefined : message.role} className="relative">
              {background ? (
                <BackgroundActivitySummary
                  group={background}
                  open={open}
                  onToggle={() => toggleBackground(background.key)}
                />
              ) : exchange ? (
                <PeerExchangeSummary
                  count={exchange.receiptCount}
                  peers={exchange.peers}
                  includesActivity={exchange.includesActivity}
                  peerBot={peerBot}
                  locale={i18n.locale || "en"}
                  open={open}
                  onToggle={() => toggleExchange(exchange.key)}
                />
              ) : null}
            </div>
          ) : null;
          if (group && !open) {
            if (!summary) return null;
            return (
              <Fragment key={message.id}>
                {separator}
                {message.id === unreadDividerId ? <UnreadDivider afterSeparator={separatorIds.has(message.id)} /> : null}
                {summary}
              </Fragment>
            );
          }
          const before = threadItems[itemIndex - 1];
          const after = threadItems[itemIndex + 1];
          const joinsPrevious = joinMessageBubbles(before?.kind === "message" ? before.message : undefined, message, separatorIds.has(message.id) || message.id === unreadDividerId);
          const joinsNext = joinMessageBubbles(message, after?.kind === "message" ? after.message : undefined, Boolean(after?.kind === "message" && (separatorIds.has(after.message.id) || after.message.id === unreadDividerId)));
          const peerReceipt = isPeerReceiptBlocks(message.blocks);
          // Mirrors message-view's fromPerson: only text/files/images the person
          // wrote go right; peer, task and routine rows stay left.
          const personWritten = message.role === "user" && message.blocks.length > 0 &&
            message.blocks.every((block) => block.kind === "text" || block.kind === "file" || block.kind === "image" || block.kind === "thread_link" || block.kind === "channel_message");
          // Only the answer spans the transcript. Keep the question, other blocks and hover rail bounded.
          const hasPersonalAnswer = message.blocks.some((block, index) =>
            block.kind === "ask" && isPersonAnsweredAsk(block) && !answersShownAsMessages.get(message.id)?.has(index));
          const deleteMessage = personWritten && message.runId && !peerReceipt &&
            !message.blocks.some(block => block.kind === "task_brief" || block.kind === "channel_message")
            ? onDeleteMessage : undefined;
          const messageReactions = reactionView.reactions.get(message.id);
          const executionDetails = lastRun?.completedAt && message.runId === lastRun.id &&
            costMessageIds.get(lastRun.id) === message.id ? (
              <details className="mt-2 max-w-prose text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{t`Execution details`}</summary>
                <div className="mt-2"><RunExecutionDetails run={lastRun} cost={taskCosts.get(lastRun.id)} /></div>
              </details>
            ) : null;
          const playback = peerReceipt || (running && (!activeRun || activeRun.id === message.runId))
            ? undefined
            : reader;
          const wrapMessage = (content: ReactNode) =>
            compactMessages && !peerReceipt && !message.id.startsWith("progress:") &&
            message.blocks.some((block) => block.kind === "text" || block.kind === "file" || block.kind === "image" || block.kind === "image_generation" || block.kind === "ask")
              ? <MessageTouchActions message={message} playback={playback} onReply={onReply} onMarkUnread={onMarkUnread}
                  markedUnread={message.id === markedUnreadMessageId} onReact={onReact} onDelete={deleteMessage}
                  onAddRoutine={"botId" in artifactTarget ? onAddRoutine : undefined}>{content}</MessageTouchActions>
              : content;
          return (
            <Fragment key={message.id}>
              {separator}
              {message.id === unreadDividerId ? (
                <UnreadDivider afterSeparator={separatorIds.has(message.id)} />
              ) : null}
              {summary}
              <div
                data-message-id={message.id}
                data-message-role={message.role}
                data-joins-previous={joinsPrevious || undefined}
                data-joins-next={joinsNext || undefined}
                className={peerReceipt ? "relative" : "group/message relative hover:z-20"}
              >
                <div
                  className={
                    peerReceipt
                      ? undefined
                      : cn("relative flex", personWritten ? "justify-end" : "justify-start",
                          hasPersonalAnswer && "@container [--answer-row-width:100cqi]")
                  }
                >
                  <div
                    data-testid={peerReceipt ? undefined : "message-bubble-frame"}
                    className={
                      peerReceipt
                        ? undefined
                        : message.blocks.some(
                              (block) => block.kind === "ask" || block.kind === "mcp_approval",
                            )
                          ? `relative w-full min-w-0 ${bubbleFrameWidth(message.role)}`
                          : `relative ${message.blocks.some((block) => block.kind === "app_connect") ? "w-full" : "w-fit"} min-w-0 ${bubbleFrameWidth(message.role)}`
                    }
                  >
                    {wrapMessage(<MessageView
                      artifactTarget={artifactTarget}
                      message={message}
                      answersShownAsMessages={answersShownAsMessages.get(message.id)}
                      markedUnread={message.id === markedUnreadMessageId}
                      mentions={mentionView.mentions.get(message.id)}
                      canAnswer={answerableAskIds.has(message.id)}
                      canDismiss={dismissableAskIds.has(message.id)}
                      onShowBot={onShowBot}
                      onOpenPeerMessages={onOpenPeerMessages}
                      peerReplies={
                        transcript.folded.has(message.id)
                          ? expandedPeerMarkers.has(message.id)
                            ? "expanded"
                            : "collapsed"
                          : undefined
                      }
                      onTogglePeerReplies={togglePeerReplies}
                      onAnswer={onAnswer}
                      speakerName={
                        peerReceipt
                          ? undefined
                          : message.role === "bot"
                            ? memberName?.(message.botId)
                            : undefined
                      }
                      memberName={memberName}
                      peerBot={peerBot}
                      replyParent={
                        message.replyToMessageId
                          ? messageById.get(message.replyToMessageId)
                          : undefined
                      }
                      onJumpToMessage={jumpToMessage}
                      onRefresh={onRefresh}
                      onBotChanged={onBotChanged}
                      onAddRoutine={onAddRoutine}
                      playback={playback}
                      onOpenComputer={onOpenComputer}
                      onOpenImportSetup={onOpenImportSetup}
                      onOpenModels={onOpenModels}
                      onOpenImport={onOpenImport}
                      showToolActivity={messageToolActivity}
                      runEnded={Boolean(message.runId) && (!running || Boolean(activeRun && activeRun.id !== message.runId))}
                      showFullText={scrollRequest?.messageId === message.id ||
                        Boolean(natural && message.progress && revealedActivity === message.id)}
                      textWasStreamed={Boolean(message.runId && streamedTextRuns.has(`${message.threadId}:${message.runId}`))}
                      earlierNotes={earlierNotes.get(message.id)}
                      turnHistory={compactActivity?.history.get(message.id)}
                      activityInFooter={Boolean(liveActivityId && message.id.startsWith("progress:") &&
                        (message.id === liveActivityId || message.runId === liveRunId))}
                      activityInSheet={touchLayout}
                      executionDetails={natural ? executionDetails : undefined}
                      hideHoverActions={compactMessages}
                      onReply={onReply}
                      onMarkUnread={onMarkUnread}
                      onReact={onReact}
                      onBranch={branchableIds.has(message.id) ? onBranch : undefined}
                      onDelete={deleteMessage}
                      branchDisabled={branchDisabled}
                    />)}
                    {!natural ? executionDetails : null}
                    {showResponseCost &&
                    message.runId &&
                    costMessageIds.get(message.runId) === message.id &&
                    taskCosts.has(message.runId) ? (
                      <TaskCostFooter cost={taskCosts.get(message.runId)!} />
                    ) : null}
                  </div>
                </div>
                {!peerReceipt && messageReactions ? (
                  <div
                    data-testid="message-reactions"
                    className={cn(
                      "mt-1 flex flex-wrap gap-1",
                      personWritten && "justify-end",
                    )}
                  >
                    {[...messageReactions].map(([emoji, count]) => (
                      <span
                        key={emoji}
                        className="rk-emoji rounded-full border border-border bg-muted px-2 py-0.5 text-xs tabular-nums"
                      >
                        {emoji}
                        {count > 1 ? ` ${count}` : ""}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </Fragment>
          );
          })();
          const parked = renderWait ? waitsAt.get(itemIndex) : undefined;
          return parked ? [row, ...parked.map(wait => <Fragment key={`wait:${wait.waitId}`}>{renderWait?.(wait)}</Fragment>)] : [row];
        })}
        {pendingMessages.map(message => <PendingSendRow key={message.nonce} message={message} />)}
        {/* The Mico's activity row appears with the message, before the server confirms the turn. */}
        {!running && !workingElsewhere && conversationBot && pendingMessages.length ? (
          <div data-testid="starting-activity" className="rk-chat-live-row flex min-w-0 items-start gap-2.5 px-1 py-2">
            <ThinkingAvatar members={[{ botId: conversationBot.id, color: conversationBot.color, status: "running" }]} size={24} />
            <span role="status" className="py-1 text-xs text-muted-foreground"><ActivityShine text={t`Thinking it through…`} /></span>
          </div>
        ) : null}
        {running &&
        (activeRun || natural ||
          !messages.some(
            (message) => message.id.startsWith("progress:") && liveMessageComposing(message.blocks),
          )) ? (
          activeRun ? (
            <RunActivityStatus
              run={activeRun}
              messages={messages}
              bots={workingBots}
              activity={liveActivityLine(messages) ?? undefined}
              turnActivity={liveTurnActivity}
              cost={taskCosts.get(activeRun.id)}
              missingComputer={missingComputer}
              queuedBehind={queuedBehind}
              onRefresh={onRefresh}
              onOpenComputer={() => onOpenComputer(activeRun.botId)}
            />
          ) : (
            <PendingRunActivity bots={workingBots} messages={messages} onRefresh={onRefresh} turnActivity={liveTurnActivity} />
          )
        ) : workingElsewhere ? (
          <p role="status" data-testid="working-elsewhere" className="px-1 py-2 text-xs text-muted-foreground">
            {t`Working in another conversation…`}
          </p>
        ) : conversationBot && !pendingMessages.length && shownMessages.at(-1)?.role === "bot" ? (
          // The same Mico that worked on the turn rests under its last reply.
          <div data-testid="mico-resting" aria-hidden="true" className="rk-chat-live-row flex px-1 pb-2 pt-0.5">
            <ThinkingAvatar members={[{ botId: conversationBot.id, color: conversationBot.color, status: "idle" }]} size={24} />
          </div>
        ) : null}
        {ended ? (
          <p role="status" data-testid="ended-without-reply" data-ended={ended}
            className="px-1 py-2 text-xs text-muted-foreground">
            {ended === "stopped"
              ? t`Stopped before replying.`
              : ended === "stalled"
                ? t`Ended without replying: no progress for too long.`
                : t`Ended without replying.`}
          </p>
        ) : null}
        {footer}
        </div>
      </div>
      {newMessageCount > 0 && !dividerInView ? (
        <div data-testid="new-messages-banner" role="status"
          className="absolute top-2 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-popover py-1 ps-3 pe-1 text-xs text-popover-foreground shadow-md">
          <span className="shrink-0 font-medium text-unread">
            {newMessageCount === 1 ? t`1 new message` : t`${newMessageCount} new messages`}
          </span>
          <Button size="xs" variant="ghost" className="shrink-0" onClick={jumpToUnread}>{t`Jump`}</Button>
          {onMarkRead ? <Button size="xs" variant="ghost" className="shrink-0" onClick={onMarkRead}>{t`Mark as read`}</Button> : null}
        </div>
      ) : null}
      {quoteDraft ? (
        <QuoteSelectionButton
          range={quoteDraft.range}
          onQuote={() => {
            onQuote(quoteDraft.message, quoteDraft.text);
            window.getSelection()?.removeAllRanges();
            setQuoteDraft(null);
          }}
        />
      ) : null}
      <Button
        ref={jumpButtonRef}
        variant="floating"
        size="icon-lg"
        aria-label={t`Jump to latest`}
        data-guest-allowed
        aria-hidden={atEnd}
        tabIndex={atEnd ? -1 : 0}
        onClick={jumpToLatest}
        className={`absolute bottom-11 left-1/2 z-20 -translate-x-1/2 shadow-md transition-[opacity,transform,background-color] duration-200 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none ${
          atEnd ? "pointer-events-none translate-y-2 opacity-0" : "translate-y-0 opacity-100"
        }`}
      >
        <ArrowDown strokeWidth={1.8} className="size-[17px]" />
      </Button>
    </div>
  );
});

/**
 * Floating Quote action anchored to the selection's bounding rect. Measures
 * itself after mount so it can flip below the selection when there is no room
 * above and stay clamped inside the viewport; re-anchors on scroll/resize.
 */
