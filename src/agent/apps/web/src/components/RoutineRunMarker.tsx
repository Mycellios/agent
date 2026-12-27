import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Button, cn } from "@mycellios/ui-web";
import { ChevronRight, CircleAlert, Repeat } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { useOpenConversation } from "../lib/conversation-opener";
import { MessageTime } from "./MessageHoverMetadata";
import type { RoutineRunBlock } from "../lib/routine-run-groups";

type RoutineRun = { id: string; createdAt: string; block: RoutineRunBlock };

/** The routine conversation a marker links to, opened as its tab beside the main chat. */
export function routineRunTarget(block: Pick<RoutineRunBlock, "fromBotId" | "taskId">) {
  return {
    pathname: `/app/${encodeURIComponent(block.fromBotId)}`,
    search: `?task=${encodeURIComponent(block.taskId)}`,
  };
}

function RunText({ block }: { block: RoutineRunBlock }) {
  const { t } = useLingui();
  const routine = block.routineName;
  switch (block.status) {
    case "quiet":
      return <>{t`${routine} ran, nothing new`}</>;
    case "failed":
      return <>{t`${routine} failed`}</>;
    case "paused":
      return <>{t`${routine} ran and paused itself`}</>;
    default:
      return <>{t`${routine} ran`}</>;
  }
}

function outcomeTone(block: RoutineRunBlock) {
  if (block.status === "failed") return "text-destructive";
  if (block.status === "quiet") return "text-muted-foreground/80";
  return "text-muted-foreground";
}

function FailureCount({ count }: { count: number }) {
  return <span className="text-destructive"><Plural value={count} one="# failure" other="# failures" /></span>;
}

function CompletedCount({ count }: { count: number }) {
  const { t } = useLingui();
  return <>{t`${count} completed`}</>;
}

function PausedCount({ count }: { count: number }) {
  const { t } = useLingui();
  return <>{t`${count} paused`}</>;
}

function OpenLink({ block }: { block: RoutineRunBlock }) {
  const open = useOpenConversation();
  return (
    <Link
      data-testid="routine-run-open"
      to={routineRunTarget(block)}
      onClick={(event) => {
        // A plain click switches the chat in place; new-tab and modified clicks keep the link.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open(block.fromBotId, block.taskId);
      }}
      title={block.routineName}
      className="inline-flex shrink-0 items-center font-medium text-foreground/80 underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:underline max-md:min-h-11 max-md:min-w-11 max-md:justify-center pointer-coarse:min-h-11"
    >
      <Trans>Open</Trans>
    </Link>
  );
}

/**
 * A routine that works in its own conversation leaves a compact line in the main chat for each
 * run, with a link to that conversation. Consecutive runs of the same routine or issue share one line
 * that opens to list them; the answers stay in the routine conversation.
 */
export function RoutineRunMarker({
  runs,
  reference,
  locale,
  revealMessageId,
}: {
  runs: readonly RoutineRun[];
  reference?: string;
  locale: string;
  revealMessageId?: string;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const latest = runs.at(-1);
  if (!latest) return null;
  // The transcript looks up the exact row in the same commit as the jump.
  if (!open && revealMessageId && runs.some(run => run.id === revealMessageId)) setOpen(true);
  const rowClass = "flex min-h-7 w-fit max-w-full items-center gap-2 text-sm max-md:text-body2 pointer-coarse:min-h-11";
  if (runs.length === 1) {
    return (
      <div
        data-testid="routine-run-marker"
        data-outcome={latest.block.status}
        className={cn(rowClass, outcomeTone(latest.block))}
      >
        <Repeat aria-hidden size={13} strokeWidth={1.8} className="shrink-0" />
        <span dir="auto" className="min-w-0 wrap-anywhere">
          <RunText block={latest.block} />
        </span>
        <MessageTime createdAt={latest.createdAt} locale={locale} />
        <OpenLink block={latest.block} />
      </div>
    );
  }
  const count = runs.length;
  const routine = reference ?? latest.block.routineName;
  const failed = runs.filter(run => run.block.status === "failed").length;
  const paused = runs.filter(run => run.block.status === "paused").length;
  const completed = count - failed - paused;
  const failure = runs.findLast(run => run.block.status === "failed");
  return (
    <div data-testid="routine-run-group" className="flex flex-col items-start">
      <div className={cn(rowClass, "text-muted-foreground")}>
        <Button
          variant="text"
          type="button"
          data-testid="routine-run-group-toggle"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-describedby={reference || paused ? `${listId}-outcomes` : failure ? `${listId}-failure` : undefined}
          aria-label={open ? t`Hide the runs of ${routine}` : t`Show the runs of ${routine}`}
          onClick={() => setOpen((value) => !value)}
          className="h-auto min-h-7 min-w-0 shrink gap-1 rounded-md text-start font-normal whitespace-normal focus-visible:bg-accent max-md:min-h-11 max-md:min-w-11 max-md:text-body2 pointer-coarse:min-h-11"
        >
          <ChevronRight
            aria-hidden
            size={14}
            strokeWidth={1.8}
            className={`shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          />
          <span dir="auto" className="min-w-0 wrap-anywhere">
            {reference || paused ? (
              <>
                {routine}
                <span id={`${listId}-outcomes`}>
                  {failed > 0 ? <> · <FailureCount count={failed} /></> : null}
                  {paused > 0 ? <> · <PausedCount count={paused} /></> : null}
                  {completed > 0 ? <> · <CompletedCount count={completed} /></> : null}
                </span>
              </>
            ) : <Plural value={count} one={`# run of ${routine}`} other={`# runs of ${routine}`} />}
          </span>
        </Button>
        {!reference && !paused && failure ? (
          <span id={`${listId}-failure`} className="flex shrink-0 items-center gap-1 text-destructive">
            <CircleAlert aria-hidden size={13} />
            <Trans>Failed</Trans>
          </span>
        ) : null}
        {!reference ? <OpenLink block={failure?.block ?? latest.block} /> : null}
      </div>
      {open ? (
        <ul id={listId} data-testid="routine-run-group-list" className="ms-5 flex max-w-[calc(100%-1.25rem)] flex-col">
          {runs.map((run) => (
            <li
              key={run.id}
              data-message-id={run.id}
              data-outcome={run.block.status}
              className={cn(rowClass, outcomeTone(run.block))}
            >
              <MessageTime createdAt={run.createdAt} locale={locale} />
              <span dir="auto" className="min-w-0 wrap-anywhere">
                <RunText block={run.block} />
              </span>
              <OpenLink block={run.block} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
