import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import type { MessageBlock, ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import { answerableAskMessageIds, isComposioConnectBlock, isRetryableError } from "@mycellios/core";
import { Button, buttonVariants, Spinner, Textarea } from "@mycellios/ui-web";
import { ArrowUp, MessageCircle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  beginComposerDraftSubmission,
  readComposerDraft,
  requiresFullComposer,
  settleComposerDraftSubmission,
  subscribeComposerDraftAccepted,
  writeComposerDraft,
} from "../lib/composer-draft";
import type { RpcClient } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { AppConnectCard, McpApprovalCard } from "../pages/shell/message-cards";
import { AskCard } from "./AskCard";

/** How often an open conversation beside the chat checks for news. */
const POLL_MS = 2_500;

/**
 * One of the Mico's conversations beside the main chat: its messages, its pending questions and
 * a box to answer, through a client bound to that conversation alone (read first, like a tab).
 * It marks the conversation read once its messages are on screen, never on hover.
 */
export function SideConversationView({ botId, threadId, title, micoName, client, onOpenInChat, onClose, onRead, embedded = false }: {
  botId: string;
  threadId?: string;
  embedded?: boolean;
  title: string;
  micoName: string;
  /** Bound to this conversation; never the main chat's client. */
  client: Pick<RpcClient, "threads">;
  onOpenInChat: () => void;
  onClose: () => void;
  onRead?: () => void;
}) {
  const { t } = useLingui();
  const name = micoName;
  const draftKey = threadId ? `bot:${botId}:task:${threadId}` : `bot:${botId}`;
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState(() => readComposerDraft(draftKey));
  const [needsChat, setNeedsChat] = useState(() => requiresFullComposer(draftKey));
  function needsFullComposer() {
    if (!requiresFullComposer(draftKey)) return false;
    setNeedsChat(true);
    return true;
  }
  const [nonce, setNonce] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** Set synchronously, so a second submit before the next render sends nothing. */
  const sendingRef = useRef(false);
  const [sendError, setSendError] = useState("");
  const [revision, setRevision] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  // Another view of this conversation (the chat composer) sent this same draft.
  useEffect(
    () => subscribeComposerDraftAccepted(draftKey, text => {
      setDraft(current => current === text ? "" : current);
      setNeedsChat(false);
    }),
    [draftKey],
  );

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let cursor: number | null = null;
    let read = false;
    const load = async () => {
      try {
        // The head is the admission read; a full read follows only when something moved.
        const head = await client.threads.head({ botId });
        if (!live) return;
        if (threadId && head.threadId !== threadId) throw new Error(t`The server did not return this conversation.`);
        if (cursor === null || head.cursor !== cursor) {
          const next = await client.threads.get({ botId });
          if (!live) return;
          if (next.threadId !== head.threadId || (next.botId != null && next.botId !== botId)) throw new Error(t`The server did not return this conversation.`);
          cursor = next.cursor;
          setSnapshot(next);
        }
        setLoadError("");
        // Read like the main chat: only while the person can see this window.
        if (!read && document.visibilityState === "visible" && document.hasFocus()) {
          read = true;
          await client.threads.markRead({ botId }).then(() => onReadRef.current?.(), () => { read = false; });
        }
      } catch (cause) {
        if (live) setLoadError(errorText(cause, t`Could not load this conversation.`));
      } finally {
        if (live) timer = window.setTimeout(tick, POLL_MS);
      }
    };
    // A hidden window only waits; it reads again once it is shown.
    const tick = () => {
      if (!live) return;
      if (document.visibilityState === "visible") void load();
      else timer = window.setTimeout(tick, POLL_MS);
    };
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [client, botId, threadId, revision]);

  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [snapshot?.messages.length]);

  const answerable = useMemo(() => answerableAskMessageIds(snapshot), [snapshot]);
  const working = Boolean(snapshot?.run && ["queued", "leased", "running"].includes(snapshot.run.status));

  async function answer(message: ThreadMessage, text: string, username?: string, dismiss?: boolean) {
    const runId = message.runId ?? snapshot?.run?.id;
    if (!runId) return;
    await client.threads.answer({ botId, runId, messageId: message.id, answer: dismiss ? "" : text,
      ...(username ? { username } : {}), ...(dismiss ? { dismiss: true as const } : {}) });
    setRevision(value => value + 1);
  }

  async function send() {
    const text = draft.trim();
    if (!snapshot || loadError || !text || sendingRef.current || needsFullComposer()) return;
    const request = nonce ?? crypto.randomUUID();
    sendingRef.current = true;
    const submission = beginComposerDraftSubmission(draftKey, draft);
    setNonce(request); setSending(true); setSendError("");
    try {
      await client.threads.send({ botId, text, clientNonce: request });
      settleComposerDraftSubmission(draftKey, submission, true);
      setNonce(null);
      setRevision(value => value + 1);
    } catch (cause) {
      settleComposerDraftSubmission(draftKey, submission, false);
      // A refused message was not written; a lost answer keeps its receipt for the retry.
      if (!isRetryableError(cause)) setNonce(null);
      setSendError(errorText(cause, t`Could not send the message. Try again.`));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return <div className="flex min-h-0 flex-1 flex-col" data-side-conversation={threadId ?? "main"}>
    {!embedded && <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
      <p className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto" title={title}>{title}</p>
      <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1.5 px-2 font-normal" onClick={onOpenInChat}>
        <MessageCircle size={14} aria-hidden="true" />{t`Open in the chat`}
      </Button>
      <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={t`Close`} onClick={onClose}>
        <X size={14} aria-hidden="true" />
      </Button>
    </div>}
    <div ref={scroller} className="rk-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3" data-testid="side-conversation-messages">
      {!snapshot && !loadError ? <Spinner className="m-auto" aria-label={t`Loading…`} /> : null}
      {snapshot && <SideMessages snapshot={snapshot} answerable={answerable} answer={answer} />}
      {working ? <p role="status" className="text-xs text-muted-foreground">{t`${micoName} is working…`}</p> : null}
      {loadError ? <p role="alert" className="text-xs text-destructive">{loadError}
        <Button size="xs" variant="ghost" onClick={() => setRevision(value => value + 1)}>{t`Retry`}</Button></p> : null}
    </div>
    {needsChat ? (
      <div className="shrink-0 border-t border-border p-2">
        {embedded ? <Button size="sm" variant="ghost" data-open-draft="" onClick={onOpenInChat}>{t`Open in the chat`}</Button> :
          <p role="status" className="text-xs text-muted-foreground">{t`Review this draft in the chat before sending.`}</p>}
      </div>
    ) : <form className="shrink-0 border-t border-border p-2" onSubmit={event => { event.preventDefault(); void send(); }}>
      {sendError ? <p role="alert" className="mb-1 text-xs text-destructive">{sendError}</p> : null}
      <div className="flex items-end gap-1.5">
        <Textarea value={draft} rows={embedded ? 1 : 2} aria-label={t`Message ${micoName} in this conversation`}
          placeholder={embedded ? t`Message ${name}` : t`Message ${micoName} in this conversation`}
          className="max-h-40 min-h-10 flex-1 resize-none text-sm"
          onChange={event => { if (needsFullComposer()) return; setDraft(event.target.value); writeComposerDraft(draftKey, event.target.value); setNonce(null); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
          }} />
        <Button type="submit" size="icon-sm" aria-label={t`Send`} disabled={!snapshot || !!loadError || !draft.trim() || sending}>
          {sending ? <Spinner aria-hidden="true" /> : <ArrowUp size={15} aria-hidden="true" />}
        </Button>
      </div>
    </form>}
  </div>;
}

export function SideMessages({ snapshot, answerable, dismissable, answer, actions }: {
  snapshot: ThreadSnapshot;
  answerable: Set<string>;
  dismissable?: Set<string>;
  answer: (message: ThreadMessage, text: string, username?: string, dismiss?: boolean) => Promise<void>;
  actions?: { client: RpcClient; botId: string; task?: string };
}) {
  const { t } = useLingui();
  const isComposio = (block: MessageBlock): boolean => isComposioConnectBlock(block);
  return snapshot.messages.map(message => {
    const scopedActions = message.threadId === snapshot.threadId ? actions : undefined;
    const needsOriginalChat = (block: MessageBlock) =>
      isComposio(block) ||
      (block.kind === "choice" && !block.answerId) ||
      (block.kind === "import_setup" && !block.undone) ||
      (block.kind === "computer" && block.state === "Needs you") ||
      block.kind === "skill_draft" ||
      block.kind === "cloud_agent";
    const blocks = message.blocks.map((block, index) => {
      switch (block.kind) {
        case "text":
          return <div key={index} dir="auto" className="wrap-anywhere"><ChatMarkdown>{block.text}</ChatMarkdown></div>;
        case "progress":
          return <p key={index} className="text-xs text-muted-foreground" dir="auto">{block.text}</p>;
        case "ask":
          return <AskCard key={index} block={block}
            canAnswer={answerable.has(message.id) && block.status !== "answered"}
            messageId={message.id}
            isRunUser={dismissable?.has(message.id)}
            canDismiss={dismissable?.has(message.id) ?? (answerable.has(message.id) && block.status !== "answered" && block.input === "secret")}
            onAnswer={(text, username) => answer(message, text, username)}
            onDismiss={() => answer(message, "", undefined, true)} />;
        case "app_connect":
          return scopedActions && !isComposio(block)
            ? <AppConnectCard key={index} botId={scopedActions.botId} client={scopedActions.client}
                threadId={snapshot.threadId} messageId={message.id} block={block} />
            : null;
        case "mcp_approval":
          return scopedActions ? <McpApprovalCard key={index} botId={scopedActions.botId} client={scopedActions.client}
            threadId={snapshot.threadId} block={block} /> : null;
        case "file":
        case "image":
          return <p key={index} className="text-xs text-muted-foreground" dir="auto">{block.name}</p>;
        default:
          return null;
      }
    });
    const fallback = message.blocks.some(needsOriginalChat) ? scopedActions : undefined;
    if (!fallback && blocks.every(block => block === null)) return null;
    const query = fallback ? new URLSearchParams({
      ...(fallback.task ? { task: fallback.task } : {}),
      m: message.id,
    }) : undefined;
    return <div key={message.id} data-message-role={message.role}
      className={message.role === "user" ? "ms-8 self-end rounded-2xl bg-chat-user px-3 py-2 text-sm text-chat-user-foreground" : "me-4 text-sm"}>
      {blocks}
      {fallback && (
        <Link to={`/app/${encodeURIComponent(fallback.botId)}?${query}`} target="_blank" rel="noopener noreferrer"
          className={buttonVariants({ size: "sm", variant: "ghost", className: "pointer-coarse:min-h-11" })}>
          {t`Open in the chat`}
        </Link>
      )}
    </div>;
  });
}
