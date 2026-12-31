import { Trans, useLingui } from "@lingui/react/macro";
import type { Run } from "@mycellios/contracts";
import { isRunWorking } from "@mycellios/core";
import { Button } from "@mycellios/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Turn = Pick<Run, "id" | "status" | "trigger">;

/** The turn the person watched finish with a result; an older, failed or automatic one never asks. */
export function useWatchedCompletion(run: Turn | null | undefined): string | null {
  const watched = useRef<string | null>(null);
  const [completed, setCompleted] = useState<string | null>(null);
  const { id, status, trigger } = run ?? {};
  useEffect(() => {
    if (id && status && trigger === "user" && isRunWorking(status)) watched.current = id;
    setCompleted(id && status === "completed" && watched.current === id ? id : null);
  }, [id, status, trigger]);
  return completed;
}

/** Above the composer of a new account, once a task it asked for finishes. */
export function TaskFeedbackPrompt({ run, onAnswer }: {
  run: Turn | null | undefined;
  /** Saves the answer; null dismisses the question. */
  onAnswer: (runId: string, useful: boolean | null) => Promise<void>;
}) {
  const { t } = useLingui();
  const completed = useWatchedCompletion(run);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!completed) return null;

  const runId = completed;
  async function answer(useful: boolean | null) {
    setSaving(true);
    setFailed(false);
    try {
      await onAnswer(runId, useful);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="group"
      aria-label={t`Did this help you?`}
      className="pointer-events-auto mx-auto flex w-full max-w-3xl flex-wrap items-center justify-center gap-1.5 bg-background px-2 pb-2 text-[13px] text-muted-foreground"
      data-testid="task-feedback"
    >
      <p><Trans>Did this help you?</Trans></p>
      <Button type="button" size="sm" variant="secondary" className="max-md:min-h-11 max-md:min-w-11" disabled={saving} onClick={() => void answer(true)}>
        <Trans>Yes</Trans>
      </Button>
      <Button type="button" size="sm" variant="secondary" className="max-md:min-h-11" disabled={saving} onClick={() => void answer(false)}>
        <Trans>Not yet</Trans>
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" className="max-md:size-11" disabled={saving} aria-label={t`Dismiss`} onClick={() => void answer(null)}>
        <X aria-hidden />
      </Button>
      {failed ? <p role="alert" className="w-full text-center text-destructive"><Trans>Could not save your answer. Try again.</Trans></p> : null}
    </div>
  );
}
