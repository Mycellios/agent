import { useLingui } from "@lingui/react/macro";
import { QUESTION_ANSWER_MAX_LENGTH, type NeedsYouItem, type ThreadSnapshot } from "@mycellios/contracts";
import { answerableAskMessageIds, isApprovalAskBlock, isSecretAskBlock } from "@mycellios/core";
import { Button, Textarea } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { RpcClient } from "../lib/rpc";
import { activityTarget } from "../pages/shell/activity-deep-link";
import { AskCard, type AskBlock } from "./AskCard";

type Props = {
  item: NeedsYouItem;
  client: Pick<RpcClient, "threads">;
  onResolved: () => void;
  onOpenInChat: () => void;
};

function pendingAsk(snapshot: ThreadSnapshot, botId: string, threadId: string | null, runId: string, kind: NeedsYouItem["kind"]) {
  if (snapshot.groupId || (snapshot.botId && snapshot.botId !== botId) ||
    (threadId !== null && snapshot.threadId !== threadId)) return null;
  const run = (snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : [])).find(row => row.id === runId);
  if (!run || run.botId !== botId || run.threadId !== snapshot.threadId) return null;
  const target = activityTarget(snapshot, { kind: "respond", runId }, answerableAskMessageIds(snapshot));
  if (target.type !== "message") return null;
  const message = snapshot.messages.find(row => row.id === target.messageId);
  if (!message || message.runId !== runId || message.threadId !== snapshot.threadId ||
    (message.botId && message.botId !== botId)) return null;
  const asks = message.blocks.filter((block): block is AskBlock => block.kind === "ask" && block.status !== "answered");
  const block = asks[0];
  // Owner-only requests and special approval flows need the full conversation.
  if (asks.length !== 1 || !block || isSecretAskBlock(block) || block.credential || block.location ||
    (kind === "question" && (block.site || block.purpose)) || block.media || block.appLaunch || block.instructionUpdate || block.actions?.some(action => action.id === "allow-backup")) return null;
  const approval = isApprovalAskBlock(block);
  if ((block.approvalEffectId && !approval) || (kind === "approval") !== Boolean(approval || block.plan)) return null;
  return { block, messageId: message.id, plain: target.answer && !block.questions?.length && !block.actions?.length };
}

/** The parent keys this view by selection and binds the client to its conversation. */
export function PendingAnswer({ item: { botId, threadId, key, kind }, client, onResolved, onOpenInChat }: Props) {
  const { t } = useLingui();
  const runId = key.startsWith("run:") ? key.slice(4) : "";
  const [ask, setAsk] = useState<ReturnType<typeof pendingAsk>>();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!runId || (kind !== "question" && kind !== "approval")) {
      setAsk(null);
      return;
    }
    let live = true;
    setAsk(undefined);
    void client.threads.get({ botId }).then(snapshot => {
      if (live) setAsk(pendingAsk(snapshot, botId, threadId, runId, kind));
    }).catch(() => { if (live) setAsk(null); });
    return () => { live = false; };
  }, [client, botId, threadId, runId, kind]);

  if (ask === undefined) return <p role="status">{t`Loading…`}</p>;
  if (!ask) return <div className="flex flex-col items-start gap-3">
    <p className="text-sm text-muted-foreground">{kind === "takeover"
      ? t`Open the conversation to take over the computer.` : t`Open the conversation to answer.`}</p>
    <Button variant="outline" onClick={onOpenInChat}>{t`Open in the chat`}</Button>
  </div>;

  const { block, messageId } = ask;
  const answer = async (value: string) => {
    await client.threads.answer({ botId, runId, messageId, answer: value });
    onResolved();
  };
  if (!ask.plain) return <AskCard block={block} messageId={messageId} canAnswer canDismiss={false}
    onAnswer={answer} onDismiss={async () => {}} />;

  return <form className="flex min-w-0 flex-col gap-3 text-sm" onSubmit={event => {
    event.preventDefault();
    if (sending || !text.trim()) return;
    setSending(true);
    setFailed(false);
    void answer(text.trim()).catch(() => { setSending(false); setFailed(true); });
  }}>
    <p dir="auto" className="whitespace-pre-wrap break-words">{block.text}</p>
    {block.detail && <p dir="auto" className="whitespace-pre-wrap break-words text-muted-foreground">{block.detail}</p>}
    <Textarea aria-label={t`Your answer`} placeholder={t`Type your answer`} maxLength={QUESTION_ANSWER_MAX_LENGTH}
      value={text} disabled={sending} onChange={event => setText(event.target.value)} />
    {failed && <p role="alert" className="text-destructive">{t`Could not submit this answer`}</p>}
    <Button type="submit" disabled={sending || !text.trim()}>{sending ? t`Sending…` : t`Send answer`}</Button>
  </form>;
}
