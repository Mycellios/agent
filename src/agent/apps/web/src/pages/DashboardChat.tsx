import { useLingui } from "@lingui/react/macro";
import type { Bot, Me, ThreadSnapshot } from "@mycellios/contracts";
import {
  abortableDelay,
  answerableAskMessageIds,
  createRefreshCoalescer,
  dismissableAskMessageIds,
  isRunTerminalEvent,
  isRunWorking,
  isRetryableError,
  retryDelayMs,
  runThreadSubscription,
  withLiveStreamingProgress,
} from "@mycellios/core";
import {
  BotAvatar,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
} from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, PanelRightClose, SquarePen } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { SideMessages } from "../components/SideConversationView";
import { appendComposerDraft, readComposerDraft, setComposerUnsavedWork } from "../lib/composer-draft";
import { fetchFresh, spaceQueries } from "../lib/query";
import { getResponseStreamingEnabled } from "../lib/response-streaming";
import { ReviewWorkspaceProvider } from "../lib/review-workspace";
import { createSpaceRpc, type RpcClient } from "../lib/rpc";
import { SpaceRpcProvider } from "../lib/space-rpc";
import { TaskThreadMismatch } from "../lib/task-thread-scope";
import {
  activeThreadRuns,
  isThreadSnapshotEvent,
  prependThreadMessagePage,
  reconcileRefreshedThread,
  reduceThreadSnapshot,
} from "../lib/thread-events";
import { pickerConversations } from "../lib/thread-tabs";
import { DashboardComposer } from "./DashboardComposer";
import { ResizableSidePanel } from "./ResizableSidePanel";
import { ChatHeaderModel, type ChatModelPatch } from "./shell/chat-header-model";
import { usesMainModel } from "./shell/free-setup";
import type { PendingAttachment } from "./shell/chat-shared";

export type DashboardChatTarget = {
  botId: string;
  task?: string;
  source?: string;
  prompt?: string;
  fresh?: boolean;
};
export type DashboardChatProps = {
  spaceId: string;
  bots: (Bot | { id: string; name: string; color?: string; archivedAt?: string | null })[];
  bootstrapMe?: Me | null;
  /** Grows each time Settings covers the page. */
  settingsVisits?: number;
  onSaveModel?: (botId: string, patch: ChatModelPatch) => Promise<void>;
  owner?: string;
  enterToSend?: boolean;
  onSettings?: () => void;
  bindChat?: (botId: string, task?: string) => RpcClient;
};
type Props = DashboardChatProps & {
  scope: string;
  target: DashboardChatTarget;
  client: RpcClient;
  open: boolean;
  onClose: () => void;
  onSelect: (next: DashboardChatTarget) => void;
  onActivity: () => void;
  onSent: (runId: string, threadId: string) => void;
};

export function DashboardChat(props: Props) {
  const { t } = useLingui();
  const { target, open, onSelect, onClose, scope, client, bindChat } = props;
  const { botId, task, fresh } = target;
  // The personal Space is resolved by Shell even when the window has no pinned Space.
  const space = props.spaceId;
  const bots = props.bots.filter((bot) => !bot.archivedAt);
  const bot = bots.find((item) => item.id === botId);
  const { owner, bootstrapMe, onSaveModel, settingsVisits, onSettings } = props;
  const selected = bot && "spaceId" in bot && bot.spaceId === space ? bot : undefined;
  const queryClient = useQueryClient();
  const queries = spaceQueries(owner ?? null, space);
  const readAccount = Boolean(open && owner && selected && onSaveModel);
  const account = useQuery({
    ...queries.me.queryOptions(),
    enabled: readAccount,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const seenVisits = useRef(settingsVisits);
  useEffect(() => {
    const returning = seenVisits.current !== settingsVisits;
    seenVisits.current = settingsVisits;
    if (!returning || !readAccount) return;
    // A read that started before the connection was saved can still be in flight.
    void fetchFresh(queryClient, queries.me.queryOptions()).catch(() => undefined);
  }, [settingsVisits, readAccount, queryClient, queries]);
  const candidate = account.data ?? bootstrapMe;
  const me = owner && candidate?.userId === owner && candidate.spaceId === space ? candidate : null;
  const missingModel = Boolean(me?.needsModel && selected && usesMainModel(selected));
  const [refusedBot, setRefusedBot] = useState<string>();
  useEffect(() => {
    setRefusedBot(undefined);
  }, [missingModel, settingsVisits, open, botId, selected?.modelProvider, selected?.modelId, selected?.agentEngine]);
  const history = useQuery({
    queryKey: ["dashboard-history", scope, botId],
    queryFn: () => client.development.list({ botId }),
    enabled: !!bot && open,
    retry: false,
  });
  const rows = pickerConversations(history.data ?? []).open;
  const title = fresh
    ? t`New conversation`
    : task
      ? rows.find((row) => row.threadId === task)?.title || t`Conversation`
      : t`Main chat`;
  const taskScope = useMemo(
    () => (task ? { botId, taskThreadId: task } : undefined),
    [botId, task],
  );
  const bound = useMemo(
    () => (bindChat ? bindChat(botId, task) : createSpaceRpc(space, taskScope)),
    [space, botId, task, taskScope, bindChat],
  );
  const [attachments, setAttachments] = useState<Record<string, PendingAttachment[]>>({});
  const sends = useRef(new Set<string>());
  const [sendingCount, setSendingCount] = useState(0);
  const workGuard = useId();
  const unsavedWork = sendingCount > 0 || Object.keys(attachments).length > 0;
  useEffect(() => {
    setComposerUnsavedWork(unsavedWork, workGuard);
    return () => setComposerUnsavedWork(false, workGuard);
  }, [unsavedWork, workGuard]);

  const draftAttachments: DraftAttachments = {
    files: attachments,
    update(key, update) {
      setAttachments(current => {
        const next = { ...current };
        const files = update(current[key] ?? []);
        if (files.length) next[key] = files;
        else delete next[key];
        return next;
      });
    },
    isSending: key => sends.current.has(key),
    beginSend(key) {
      if (sends.current.has(key)) return false;
      sends.current.add(key);
      setSendingCount(sends.current.size);
      return true;
    },
    endSend(key) {
      sends.current.delete(key);
      setSendingCount(sends.current.size);
    },
  };
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const field = close.current
        ?.closest("aside")
        ?.querySelector<HTMLTextAreaElement>(".rk-composer textarea");
      const focus = matchMedia("(min-width: 768px)").matches && field ? field : close.current;
      focus?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, target]);
  return (
    <ResizableSidePanel panel="dashboard-chat" open={open} reservedExtra={76}>
      <div className="dashboard-chat flex h-full min-h-0 flex-col">
        <header className="@container flex h-14 shrink-0 items-center gap-1 border-b border-border px-3">
          <Button
            ref={close}
            variant="ghost"
            size="icon"
            aria-label={t`Back to dashboard`}
            title={t`Back to dashboard`}
            onClick={onClose}
            className="max-md:w-auto max-md:gap-1 max-md:px-1 md:order-last"
          >
            <ArrowLeft className="md:hidden" />
            <span className="md:hidden @max-[23rem]:hidden">{t`Dashboard`}</span>
            <PanelRightClose className="max-md:hidden" />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {bot && <BotAvatar identity={bot.id} color={bot.color ?? ""} size={32} />}
            <div className="flex min-w-0 flex-col items-start">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      aria-label={t`Choose Mico`}
                      className="h-6 max-w-full gap-1 px-1 max-md:h-7"
                    />
                  }
                >
                  <span className="truncate">{bot?.name ?? t`Choose Mico`}</span>
                  <ChevronDown size={12} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56 max-h-[65dvh] overflow-y-auto">
                  {bots.map((item) => (
                    <DropdownMenuItem key={item.id} onClick={() => onSelect({ botId: item.id })}>
                      <BotAvatar identity={item.id} color={item.color ?? ""} size={23} />
                      <span className="truncate">{item.name}</span>
                      {item.id === botId && <Check className="ms-auto" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              {bot && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        aria-label={t`Conversation history`}
                        className="h-6 max-w-full gap-1 px-1 max-md:h-7 text-xs font-normal text-muted-foreground"
                      />
                    }
                  >
                    <span className="truncate">{title}</span>
                    <ChevronDown size={12} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-64 max-h-[65dvh] overflow-y-auto">
                    <DropdownMenuItem onClick={() => onSelect({ botId })}>
                      {t`Main chat`}
                      {!task && !fresh && <Check className="ms-auto" />}
                    </DropdownMenuItem>
                    {history.isPending && <Spinner className="m-auto" />}
                    {history.isError && (
                      <DropdownMenuItem
                        onClick={() => void history.refetch()}
                      >{t`Retry`}</DropdownMenuItem>
                    )}
                    {rows.map((row) => (
                      <DropdownMenuItem
                        key={row.threadId}
                        onClick={() => onSelect({ botId, task: row.threadId })}
                      >
                        <span className="truncate">{row.title || t`Conversation`}</span>
                        {row.threadId === task && <Check className="ms-auto" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
          {open && selected && me && onSaveModel && onSettings && (
            <SpaceRpcProvider spaceId={space} client={client}>
              <ChatHeaderModel
                key={selected.id}
                bot={selected}
                me={me}
                onConnections={onSettings}
                onSave={(patch) => onSaveModel(selected.id, patch)}
              />
            </SpaceRpcProvider>
          )}
          {bot && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t`New conversation`}
              title={t`New conversation`}
              onClick={() => onSelect({ botId, fresh: true })}
            >
              <SquarePen />
            </Button>
          )}
        </header>
        {!bot || !space ? (
          <p
            className="m-auto p-5 text-sm text-muted-foreground"
            role="alert"
          >{t`This Mico is unavailable.`}</p>
        ) : (
          <SpaceRpcProvider spaceId={space} client={bound} taskScope={taskScope}>
            <ReviewWorkspaceProvider key={JSON.stringify([botId, task, fresh, target.source])}>
              <Conversation
                {...props}
                name={bot.name}
                model={{
                  blocked: missingModel || Boolean(onSaveModel && (!me || !selected)) ||
                    (refusedBot === botId && account.isFetching),
                  required: missingModel || refusedBot === botId,
                  onRefusal: () => {
                    setRefusedBot(botId);
                    void account.refetch();
                  },
                  onRetry: () => setRefusedBot(undefined),
                }}
                draftAttachments={draftAttachments}
                client={bound}
                bind={(thread) =>
                  bindChat
                    ? bindChat(botId, thread)
                    : createSpaceRpc(space, { botId, taskThreadId: thread })
                }
                onCreated={(thread) => {
                  onSelect({ botId, task: thread });
                  void history.refetch();
                }}
              />
            </ReviewWorkspaceProvider>
          </SpaceRpcProvider>
        )}
      </div>
    </ResizableSidePanel>
  );
}

export type DashboardModelState = {
  blocked: boolean;
  required: boolean;
  onRefusal: () => void;
  onRetry: () => void;
};

export type DraftAttachments = {
  files: Record<string, PendingAttachment[]>;
  update: (key: string, update: (files: PendingAttachment[]) => PendingAttachment[]) => void;
  isSending: (key: string) => boolean;
  beginSend: (key: string) => boolean;
  endSend: (key: string) => void;
};

function Conversation(
  props: Props & {
    name: string;
    model: DashboardModelState;
    draftAttachments: DraftAttachments;
    bind: (thread: string) => RpcClient;
    onCreated: (thread: string) => void;
  },
) {
  const { t } = useLingui();
  const { target, client, name, open, owner } = props;
  const { botId, task, fresh, source } = target;
  const draftKey = `bot:${botId}${task ? `:task:${task}` : fresh ? ":new-conversation" : ""}`;
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const current = useRef<ThreadSnapshot | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  function commit(next: ThreadSnapshot | null) {
    current.current = next;
    setSnapshot(withLiveStreamingProgress(next, getResponseStreamingEnabled()));
  }
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const activity = useRef(props.onActivity);
  activity.current = props.onActivity;
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  const consumed = useRef<DashboardChatTarget | undefined>(undefined);
  const ready = !!snapshot || fresh;
  useEffect(() => {
    if (!ready || failed || !target.prompt || consumed.current === target) return;
    consumed.current = target;
    // Reopening a suggestion must not duplicate it or replace the user's topic.
    const prompt = target.prompt.trim();
    const draft = readComposerDraft(draftKey);
    if (!draft.split("\n\n").some((paragraph) => paragraph.startsWith(prompt))) {
      appendComposerDraft(draftKey, prompt);
    }
  }, [ready, failed, target, draftKey]);
  useEffect(() => {
    if (fresh) return;
    const abort = new AbortController();
    const { signal } = abort;
    current.current = null;
    const fail = () => {
      if (signal.aborted) return;
      setFailed(true);
      abort.abort();
    };
    let invalidate: number | undefined;
    function changed() {
      if (invalidate !== undefined) return;
      invalidate = window.setTimeout(() => {
        invalidate = undefined;
        activity.current();
      }, 120);
    }
    const refresh = async () => {
      const next = await client.threads.get({ botId }, { signal }).catch(error => {
        if (error instanceof TaskThreadMismatch || !isRetryableError(error)) fail();
        throw error;
      });
      if (signal.aborted) return null;
      const previous = current.current;
      if (
        next.botId !== botId ||
        next.groupId ||
        !next.threadId ||
        (source !== undefined && next.threadId !== source) ||
        (task !== undefined && next.threadId !== task) ||
        (previous && previous.threadId !== next.threadId)
      ) {
        fail();
        return null;
      }
      const merged = reconcileRefreshedThread(previous, next, null, true).snapshot;
      commit(merged);
      return merged;
    };
    const refreshAfterEvent = createRefreshCoalescer(async () => {
      let backoff = 250;
      while (!signal.aborted) {
        try {
          await refresh();
          return;
        } catch (error) {
          if (signal.aborted) return;
          await abortableDelay(retryDelayMs(error, backoff), signal);
          backoff = Math.min(backoff * 2, 5_000);
        }
      }
    });
    // A failed admission must never fall back to another thread or retry indefinitely.
    void refresh()
      .then((initial) =>
        runThreadSubscription({
          signal,
          loadInitial: async () => initial,
          loadHead: refresh,
          refresh,
          currentSnapshot: () => current.current,
          subscribe: (cursor, signal) => client.threads.subscribe({ botId, cursor }, { signal }),
          applyEvent(event) {
            if (!signal.aborted && isThreadSnapshotEvent(event)) {
              commit(reduceThreadSnapshot(current.current, event));
            }
          },
          onEvent(event, initial) {
            if (
              signal.aborted ||
              event.threadId !== initial.threadId ||
              event.seq <= initial.cursor
            )
              return;
            if (
              event.type === "agent.tool.completed" &&
              event.payload.name === "dashboard" &&
              event.payload.outcome === "succeeded"
            )
              changed();
            if (isRunTerminalEvent(event) || event.type === "run.waiting_input") {
              changed();
              void refreshAfterEvent.invalidate();
            }
          },
        }),
      )
      .then(fail, fail);
    return () => {
      refreshAfterEvent.dispose();
      abort.abort();
      if (invalidate !== undefined) {
        window.clearTimeout(invalidate);
        activity.current();
      }
    };
  }, [client, botId, source, task, fresh, attempt]);
  const threadId = failed ? undefined : snapshot?.threadId;
  const newestReply = snapshot?.messages.findLast(
    message => message.role === "bot" && !message.progress && !message.id.startsWith("progress:"),
  )?.id;
  const scheduleRead = useRef<() => void>(() => {});
  useEffect(() => {
    if (!open || !threadId) return;
    const abort = new AbortController();
    const visible = () => document.visibilityState === "visible" && document.hasFocus();
    const reads = createRefreshCoalescer(async () => {
      if (visible()) await client.threads.markRead({ botId }, { signal: abort.signal });
    });
    let timer: number | undefined;
    const markVisible = () => {
      if (!visible() || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void reads.invalidate().catch(() => {});
      }, 120);
    };
    scheduleRead.current = markVisible;
    markVisible();
    window.addEventListener("focus", markVisible);
    document.addEventListener("visibilitychange", markVisible);
    return () => {
      scheduleRead.current = () => {};
      window.clearTimeout(timer);
      reads.dispose();
      abort.abort();
      window.removeEventListener("focus", markVisible);
      document.removeEventListener("visibilitychange", markVisible);
    };
  }, [client, botId, open, threadId]);
  useEffect(() => scheduleRead.current(), [newestReply]);
  useEffect(() => {
    const el = scroller.current;
    if (open && el && follow.current) el.scrollTop = el.scrollHeight;
  }, [snapshot, open]);
  async function older() {
    const before = snapshot?.olderCursor;
    if (before == null || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const page = await client.threads.messages({ botId, before });
      const el = scroller.current;
      if (
        !el ||
        current.current?.threadId !== page.threadId ||
        current.current.olderCursor !== before
      )
        return;
      const top = el.scrollTop;
      const height = el.scrollHeight;
      follow.current = false;
      commit(prependThreadMessagePage(current.current, page));
      requestAnimationFrame(() => {
        el.scrollTop = top + el.scrollHeight - height;
      });
    } catch {
      setOlderError(true);
    } finally {
      setLoadingOlder(false);
    }
  }
  const working = activeThreadRuns(snapshot).some((run) => isRunWorking(run.status));
  return (
    <div
      data-side-conversation={task ?? (fresh ? "new" : "main")}
      className="flex min-h-0 flex-1 flex-col"
    >
      {failed ? (
        <div role="alert" className="m-auto grid justify-items-center gap-2 p-4 text-sm">
          {t`Could not load this chat.`}
          <Button
            variant="outline"
            onClick={() => {
              setSnapshot(null);
              setFailed(false);
              retry((n) => n + 1);
            }}
          >{t`Retry`}</Button>
        </div>
      ) : !ready ? (
        <Spinner className="m-auto" aria-label={t`Loading…`} />
      ) : (
        <>
          <div
            ref={scroller}
            className="rk-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
            onScroll={({ currentTarget: el }) => {
              if (open) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
            }}
          >
            {snapshot?.olderCursor != null && (
              <Button
                size="sm"
                variant="ghost"
                className="self-center"
                disabled={loadingOlder}
                onClick={older}
              >
                {olderError ? t`Retry` : t`Load earlier messages`}
              </Button>
            )}
            {!snapshot?.messages.length && !working && (
              <p className="m-auto text-sm text-muted-foreground">{t`Message ${name}`}</p>
            )}
            {snapshot && (
              <SideMessages
                snapshot={snapshot}
                actions={{ client, botId, task }}
                answerable={answerableAskMessageIds(snapshot)}
                dismissable={dismissableAskMessageIds(snapshot, owner)}
                answer={async (message, text, username, dismiss) => {
                  await client.threads.answer({
                    botId,
                    messageId: message.id,
                    runId: message.runId ?? "",
                    answer: text,
                    ...(username ? { username } : {}),
                    ...(dismiss ? { dismiss: true as const } : {}),
                  });
                }}
              />
            )}
            {working && (
              <p
                role="status"
                className="text-xs text-muted-foreground"
              >{t`${name} is working…`}</p>
            )}
          </div>
          {props.model.required && (
            <div role="status" className="flex flex-wrap items-center gap-x-2 px-4 pb-2 text-xs text-muted-foreground">
              <span>{t`Choose a model to send messages.`}</span>
              {props.onSettings && (
                <Button variant="ghost" size="sm" className="-ms-2 text-foreground" onClick={props.onSettings}>
                  {t`Connect a model`}
                </Button>
              )}
            </div>
          )}
          <DashboardComposer {...props} snapshot={snapshot} draftKey={draftKey} running={working} />
        </>
      )}
    </div>
  );
}
