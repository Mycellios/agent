import type { ProductEvent, Run, ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import { foldPeerReplies } from "@mycellios/core";
import { DEFAULT_BOT_AVATAR_COLOR } from "@mycellios/ui-web";
import type { ReactNode } from "react";
import { useMemo, useRef } from "react";
import { reduceThreadSnapshot } from "../../src/lib/thread-events";
import { Transcript } from "../../src/pages/shell/transcript";
import type { PendingThreadSend, SendMotion } from "../../src/lib/pending-thread-sends";

const BOT = { botId: "bot-1", name: "Chief", color: DEFAULT_BOT_AVATAR_COLOR };
const ARTIFACT_TARGET = { botId: BOT.botId };
const peerBot = () => BOT;
const NO_IDS = new Set<string>();
const noop = () => {};
const resolved = async () => {};

export function threadEvent(seq: number, overrides: Partial<ProductEvent>): ProductEvent {
  return {
    id: `event-${seq}`,
    spaceId: "workspace-1",
    threadId: "thread-1",
    botId: BOT.botId,
    seq,
    type: "thread.progress",
    runId: "run-1",
    createdAt: "2026-08-16T00:00:01.000Z",
    payload: {},
    ...overrides,
  };
}

/** Folds events through the same reducer the chat shell uses. */
export function reduceThreadEvents(events: Partial<ProductEvent>[]): ThreadSnapshot {
  const empty: ThreadSnapshot = {
    botId: BOT.botId,
    threadId: "thread-1",
    cursor: 0,
    messages: [],
    olderCursor: null,
    run: null,
  };
  return events.reduce<ThreadSnapshot>(
    (snapshot, event, index) =>
      reduceThreadSnapshot(snapshot, threadEvent(index + 1, event)) ?? snapshot,
    empty,
  );
}

/** The real chat transcript over fixture messages, with inert actions. */
export function FixtureTranscript({
  messages,
  running,
  showToolActivity,
  activeRun,
  lastRun,
  unreadAfterSeq = null,
  header,
  footer,
  pendingMessages,
  sendMotion,
  answerableAskIds = NO_IDS,
  scrollRequest = null,
  onScrollRequestHandled = noop,
}: {
  messages: readonly ThreadMessage[];
  running: boolean;
  showToolActivity: boolean;
  activeRun?: Run;
  lastRun?: Run | null;
  header?: ReactNode;
  footer?: ReactNode;
  pendingMessages?: readonly PendingThreadSend[];
  sendMotion?: (threadId: string, messageId: string) => SendMotion | undefined;
  answerableAskIds?: Set<string>;
  unreadAfterSeq?: number | null;
  scrollRequest?: { messageId: string; nonce: number } | null;
  onScrollRequestHandled?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const transcript = useMemo(
    () => foldPeerReplies(messages, { includePeerReceipts: true }),
    [messages],
  );
  return (
    <main className="rk-chat-canvas flex h-dvh flex-col bg-background text-foreground">
      {header}
      <Transcript
        scrollRef={scrollRef}
        scrollRequest={scrollRequest}
        onScrollRequestHandled={onScrollRequestHandled}
        artifactTarget={ARTIFACT_TARGET}
        transcript={transcript}
        pendingMessages={pendingMessages}
        sendMotion={sendMotion}
        showToolActivity={showToolActivity}
        olderCursor={null}
        unreadAfterSeq={unreadAfterSeq}
        loadingOlder={false}
        answerableAskIds={answerableAskIds}
        dismissableAskIds={NO_IDS}
        running={running}
        activeRun={activeRun}
        lastRun={lastRun}
        workingBots={running ? [BOT] : []}
        onLoadOlder={noop}
        onShowBot={noop}
        onAnswer={resolved}
        onReply={noop}
        onMarkUnread={noop}
        onQuote={noop}
        onReact={resolved}
        onJumpToMessage={noop}
        onOpenPeerMessages={noop}
        peerBot={peerBot}
        onRefresh={resolved}
        onBotChanged={resolved}
        onAddRoutine={noop}
        voiceReady={false}
        speakingMessageId={null}
        onSpeak={noop}
        onOpenComputer={noop}
      />
      {footer}
    </main>
  );
}
