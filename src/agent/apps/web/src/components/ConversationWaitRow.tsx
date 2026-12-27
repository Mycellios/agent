import { useLingui } from "@lingui/react/macro";
import type { OpenWait } from "@mycellios/contracts";
import { Button, buttonVariants } from "@mycellios/ui-web";
import { Clock } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { CancelWaitOutcome } from "../lib/conversation-waits";
import { conversationWaitLabel, useMinuteClock, waitDate } from "../lib/event-wait-label";
import { ActivityRow } from "./ai/ActivityRow";

/** Longer texts open clamped, so an open wait does not push the conversation out of view. */
const LONG_TEXT = 280;
const LONG_LINES = 5;

function WaitText({ title, text }: { title: string; text: string }) {
  const { t } = useLingui();
  const [full, setFull] = useState(false);
  const long = text.length > LONG_TEXT || text.split("\n").length > LONG_LINES;
  return <div role="group" aria-label={title}>
    <p className="text-xs">{title}</p>
    <p className={`whitespace-pre-wrap wrap-anywhere text-foreground ${long && !full ? "line-clamp-4" : ""}`} dir="auto">{text}</p>
    {long ? <Button size="sm" variant="ghost" className="-ms-2.5 pointer-coarse:min-h-11" aria-expanded={full}
      onClick={() => setFull(value => !value)}>{full ? t`Show less` : t`Show more`}</Button> : null}
  </div>;
}

/**
 * The quiet line a parked request (await_event) leaves in its conversation, after the turn that
 * opened it. It opens to the Mico's note, the request and the cancellation, and stays in place
 * once the wait ends. A wait that already woke is never reported as cancelled.
 */
export function ConversationWaitRow({ wait, botId, botName, onCancel }: {
  wait: OpenWait;
  botId: string;
  botName: string;
  onCancel: (waitId: string) => Promise<CancelWaitOutcome>;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ended = wait.status === "closed";
  const now = useMinuteClock(!ended);
  const label = conversationWaitLabel(wait, botName, now);
  const cancellable = wait.status === "waiting" || wait.status === "paused";
  const opened = waitDate(wait.openedAt, now);
  const expires = waitDate(wait.expiresAt, now);

  async function cancel() {
    setBusy(true);
    setNotice(null);
    const outcome = await onCancel(wait.waitId);
    setBusy(false);
    if (outcome === "ended") setNotice(t`The wait had already ended, so it was not cancelled. The request goes on.`);
    else if (outcome === "failed") setNotice(t`The wait could not be cancelled. Try again.`);
  }

  return <div data-testid="conversation-wait" data-wait-id={wait.waitId} data-wait-status={wait.status}
    className="mt-2.5 text-sm text-muted-foreground">
    <ActivityRow compact expanded={open} onToggle={() => setOpen(value => !value)} label={label}
      avatar={<Clock aria-hidden size={14} strokeWidth={1.8} className="shrink-0" />}>
      <div className="flex max-w-prose flex-col items-start gap-2.5 py-1">
        <WaitText title={t`Note from ${botName}`} text={wait.note} />
        {wait.request ? <WaitText title={t`Original request`} text={wait.request} /> : null}
        <p className="text-xs">
          {t`Opened ${opened}`}
          {cancellable && !wait.resumeAt ? <><br />{t`If it doesn’t happen first, it resumes on ${expires}`}</> : null}
        </p>
        <div className="-ms-2.5 flex flex-wrap gap-1 empty:hidden">
          {wait.workflowId && wait.workflowExecutionId ? (
            <Link className={buttonVariants({ size: "sm", variant: "ghost", className: "pointer-coarse:min-h-11" })}
              to={`/app/${encodeURIComponent(botId)}?${new URLSearchParams({
                view: "workflows", workflow: wait.workflowId, execution: wait.workflowExecutionId,
              })}`}>{t`Open execution`}</Link>
          ) : null}
          {cancellable ? <Button size="sm" variant="ghost" className="pointer-coarse:min-h-11" disabled={busy}
            onClick={() => void cancel()}>
            {busy ? t`Cancelling…` : t`Cancel the wait`}
          </Button> : null}
        </div>
      </div>
    </ActivityRow>
    {notice ? <p role="alert" className="ms-9 text-xs">{notice}</p> : null}
  </div>;
}
