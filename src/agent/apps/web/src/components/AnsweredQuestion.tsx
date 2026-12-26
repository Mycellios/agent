import { useLingui } from "@lingui/react/macro";
import { useState, type ReactNode } from "react";
import { ActivityRow } from "./ai/ActivityRow";

const EXCERPT_MAX_LENGTH = 72;

/** First line of the question, cut to fit one row. */
export function questionExcerpt(questionText?: string): string | undefined {
  const firstLine = questionText
    ?.split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return undefined;
  return firstLine.length > EXCERPT_MAX_LENGTH
    ? `${firstLine.slice(0, EXCERPT_MAX_LENGTH).trimEnd()}…`
    : firstLine;
}

/**
 * A person's answer to an ordinary Mico question. The answer stays on the
 * person's side as their bubble; the question itself is a left activity row,
 * so the answer is never mistaken for something the Mico said.
 */
export function AnsweredQuestion({
  answer,
  question,
  questionText,
  actions,
}: {
  answer?: string;
  question: ReactNode;
  /** Plain question text, for the row's first-line excerpt. */
  questionText?: string;
  /** Message actions. They stay with the question: the answer sits on the other side. */
  actions?: ReactNode;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const excerpt = questionExcerpt(questionText);
  return (
    <div data-testid="answered-question-card" className="flex w-full min-w-0 flex-col gap-1">
      {answer !== undefined ? (
        <div className="flex w-[var(--answer-row-width,100%)] justify-end">
          <p
            className="max-w-[min(84%,36rem)] whitespace-pre-wrap wrap-anywhere rounded-[20px] bg-chat-user px-3.5 py-2.5 text-body1 text-chat-user-foreground"
            dir="auto"
          >
            {answer}
          </p>
        </div>
      ) : null}
      <ActivityRow
        testId="answered-question-row"
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
        truncateLabel
        actions={actions}
        label={excerpt ? t`Answered question · ${excerpt}` : t`Answered question`}
      >
        <div className="max-w-full text-sm text-foreground">{question}</div>
      </ActivityRow>
    </div>
  );
}
