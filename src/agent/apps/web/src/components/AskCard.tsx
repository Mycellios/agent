import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import type { ThreadMessage } from "@mycellios/contracts";
import { BOT_INSTRUCTIONS_MAX_LENGTH, commandVariableName } from "@mycellios/contracts";
import { isApprovalAskBlock, isSecretAskBlock, selectedAskActionLabel } from "@mycellios/core";
import { Button, Input, Textarea } from "@mycellios/ui-web";
import { useState, type ReactNode } from "react";
import { AnsweredQuestion } from "./AnsweredQuestion";
import { rpc } from "../lib/rpc";
import { AppLaunchAskCard } from "./AppLaunchAskCard";
import { LocationAskCard } from "./LocationAskCard";
import { MediaApprovalCard } from "./MediaApprovalCard";
import { PlanCard } from "./PlanCard";
import { QuestionnaireCard } from "./QuestionnaireCard";
import { QuestionOption } from "./QuestionOption";
import { errorText } from "../lib/user-error";
import { BuiCard } from "./ai/primitives";

export type AskBlock = Extract<ThreadMessage["blocks"][number], { kind: "ask" }>;

/**
 * True when a saved ask renders as the person's own reply (AnsweredQuestion): an
 * answered ordinary question, not an approval, credential, plan, location or
 * instruction update, which keep their explicit status cards.
 */
export function isPersonAnsweredAsk(block: AskBlock): boolean {
  return (
    block.status === "answered" &&
    !block.location &&
    !block.appLaunch &&
    !block.plan &&
    !block.instructionUpdate &&
    !block.media &&
    !isSecretAskBlock(block) &&
    !isApprovalAskBlock(block)
  );
}

function formatAnsweredState(
  answer: string | undefined,
  approval: boolean,
  secret: boolean,
  outcome?: "created" | "cancelled",
  actions?: AskBlock["actions"],
  dismissed?: boolean,
): string {
  if (secret) return dismissed ? t`Dismissed` : t`Saved`;
  if (!answer) return t`Answered`;
  if (!approval) return t`Answered: ${selectedAskActionLabel(answer, actions)}`;
  if (outcome === "created") return t`Created`;
  if (outcome === "cancelled") return t`Cancelled`;
  if (answer === "allow") return t`Allowed once`;
  if (answer === "always") return t`Always allowed`;
  if (answer === "always_connector") return t`Always allowed`;
  if (answer === "deny") return t`Denied`;
  return t`Answered: ${answer}`;
}

function approvalActionLabel(
  id: string,
  fallback: string,
  outcome?: "created" | "cancelled",
  site?: string,
): string {
  if (outcome === "created") return t`Create project`;
  if (outcome === "cancelled") return t`Cancel`;
  if (id === "allow") return t`Allow once`;
  if (id === "always") return site ? t`Always allow ${site}` : t`Always allow this tool`;
  if (id === "deny") return t`Deny`;
  return fallback;
}

function secretFieldLabel(purpose: AskBlock["purpose"]): string {
  if (purpose === "password") return t`Password`;
  if (purpose === "api_key") return t`API key`;
  return t`Code`;
}

export function AskCard({
  block,
  canAnswer,
  canDismiss,
  showAnswer = true,
  isRunUser = true,
  messageId,
  actions,
  onAnswer,
  onDismiss,
}: {
  block: AskBlock;
  canAnswer: boolean;
  canDismiss: boolean;
  showAnswer?: boolean;
  /** False when another member of a shared chat views the card: a location comes only from the person asked. */
  isRunUser?: boolean;
  messageId?: string;
  /** Message actions for an ask the person answered; other cards keep them outside. */
  actions?: ReactNode;
  onAnswer: (text: string, username?: string) => Promise<void>;
  /** Turns down a secret request without a value. */
  onDismiss: () => Promise<void>;
}) {
  const { t } = useLingui();
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState(block.instructionUpdate?.after ?? "");
  const [dismissed, setDismissed] = useState(false);
  const [acceptedAnswer, setAcceptedAnswer] = useState<string>();
  const [undone, setUndone] = useState(false);
  const [username, setUsername] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submitting = pendingAction !== null;
  const answered = block.status === "answered" || acceptedAnswer !== undefined || dismissed;
  const displayedAnswer = block.status === "answered" ? block.answer : acceptedAnswer;
  const displayedDismissed = block.status === "answered" ? block.dismissed : dismissed;
  const approvalActions = isApprovalAskBlock(block) ? block.actions : undefined;
  const askActions = block.actions;
  const displayActions = block.instructionUpdate
    ? askActions?.flatMap((action) =>
        action.id === "allow" ? [action, { id: "edit", label: t`Edit` }] : [action],
      )
    : askActions;
  const secretInput = isSecretAskBlock(block);
  const compactApproval = Boolean(approvalActions) && !secretInput && !block.instructionUpdate;
  const compactChoices = Boolean(
    !secretInput && !approvalActions && !block.instructionUpdate && askActions?.length,
  );
  // A login or credential is saved for the run's user, so only they can fill one in; others see
  // the card without fields or buttons.
  const ownerOnly = secretInput && Boolean(block.credential) && !canDismiss;
  const loginInput = secretInput && block.credential?.auth.type === "login";
  const secretLabel = loginInput ? t`Password` : secretFieldLabel(block.purpose);

  async function submitAnswer(value: string) {
    if (submitting) return;
    if (secretInput ? value.length === 0 : !value.trim()) return;
    const submitUsername = loginInput ? username.trim() : undefined;
    if (loginInput && !submitUsername) return;
    const submitValue = secretInput ? value : value.trim();
    setPendingAction(secretInput ? "submit" : submitValue);
    setError(null);
    if (secretInput) {
      setAnswer("");
      setUsername("");
    }
    try {
      await onAnswer(submitValue, submitUsername);
      setAcceptedAnswer(secretInput ? "" : submitValue);
    } catch (err) {
      // A secret answer's failure may echo the secret, so never show its message.
      setError(
        secretInput
          ? t`Could not submit this answer`
          : errorText(err, t`Could not submit this answer`),
      );
    } finally {
      setPendingAction(null);
    }
  }

  async function dismissSecret() {
    if (submitting) return;
    setPendingAction("dismiss");
    setError(null);
    setAnswer("");
    setUsername("");
    try {
      await onDismiss();
      setDismissed(true);
    } catch {
      setError(t`Could not submit this answer`);
    } finally {
      setPendingAction(null);
    }
  }

  if (block.location) {
    return <LocationAskCard block={block} canAnswer={canAnswer} isRunUser={isRunUser} onAnswer={text => onAnswer(text, undefined)} />;
  }
  if (block.appLaunch) {
    return <AppLaunchAskCard key={`${messageId ?? ""}:${block.appLaunch.digest}`} block={block} offer={block.appLaunch} canAnswer={canAnswer} isRunUser={isRunUser} onAnswer={text => onAnswer(text, undefined)} />;
  }
  if (block.media && block.approvalEffectId) {
    return <MediaApprovalCard block={block} media={block.media} canAnswer={canAnswer} isRunUser={isRunUser} onAnswer={text => onAnswer(text, undefined)} />;
  }
  if (block.plan) {
    return <PlanCard block={block} canAnswer={canAnswer} onAnswer={text => onAnswer(text, undefined)} />;
  }
  if (!secretInput && !block.approvalEffectId && !approvalActions && !block.instructionUpdate && (block.questions?.length || askActions?.length)) {
    return <QuestionnaireCard key={JSON.stringify([block.text, block.questions, block.actions])} block={block} canAnswer={canAnswer} showAnswer={showAnswer} messageId={messageId} actions={actions} onAnswer={text => onAnswer(text, undefined)} />;
  }

  if (answered && !secretInput && !approvalActions && !block.instructionUpdate) {
    return (
      <AnsweredQuestion
        actions={actions}
        questionText={block.text}
        answer={showAnswer ? (displayedAnswer ? selectedAskActionLabel(displayedAnswer, askActions) : t`Answered`) : undefined}
        question={
          <>
            <ChatMarkdown>{block.text}</ChatMarkdown>
            {block.detail ? (
              <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words font-sans text-muted-foreground">
                {block.detail}
              </pre>
            ) : null}
          </>
        }
      />
    );
  }

  if (block.instructionUpdate?.undoVersionId)
    return (
      <BuiCard className="px-5 py-4">
        <div className="flex items-center gap-2 text-sm">
          <Trans>Instructions updated</Trans>
          <Button
            variant="link"
            disabled={undone || submitting}
            onClick={async () => {
              setPendingAction("undo");
              setError(null);
              try {
                await rpc.bots.restoreInstructions({
                  botId: block.instructionUpdate!.botId,
                  versionId: block.instructionUpdate!.undoVersionId!,
                  expectedInstructions: block.instructionUpdate!.after,
                  undo: true,
                });
                setUndone(true);
              } catch (err) {
                setError(errorText(err));
              } finally {
                setPendingAction(null);
              }
            }}
          >
            {undone ? <Trans>Restored</Trans> : <Trans>Undo</Trans>}
          </Button>
          {error ? <span className="text-destructive">{error}</span> : null}
        </div>
      </BuiCard>
    );

  return (
    <BuiCard
      data-testid={
        secretInput
          ? "secret-ask-card"
          : block.instructionUpdate
            ? "instruction-approval-card"
            : compactApproval
              ? "approval-ask-card"
              : compactChoices
                ? "question-ask-card"
                : undefined
      }
      className={
        compactApproval
          ? "w-full min-w-0 max-w-xl rounded-2xl bg-card px-4 py-3"
          : compactChoices
            ? "w-full min-w-0 max-w-md rounded-2xl bg-card px-4 py-3"
            : "w-full min-w-0 max-w-xl rounded-2xl bg-card px-5 py-4"
      }
    >
      <div
        className={
          compactApproval
            ? "text-sm leading-5 text-foreground"
            : compactChoices
              ? "text-[14px] font-semibold leading-5 text-foreground"
              : "text-[15.5px] leading-[1.5] text-foreground"
        }
      >
        {block.instructionUpdate ? (
          <Trans>Update instructions?</Trans>
        ) : (
          <ChatMarkdown>{block.text}</ChatMarkdown>
        )}
      </div>
      {secretInput && block.credential ? (
        <div
          data-testid="secret-ask-destination"
          className="mt-2 break-all text-[13px] text-muted-foreground"
        >
          {block.credential.auth.type === "command" ? (
            <span className="flex flex-wrap gap-x-2">
              <span>{t`Command variable`}</span>
              <span>${commandVariableName(block.credential.name)}</span>
            </span>
          ) : (
            block.credential.origin
          )}
        </div>
      ) : null}
      {block.detail && !secretInput ? (
        <pre
          className={
            compactApproval
              ? `mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 ${block.detailFormat === "text" ? "font-sans text-foreground" : "rounded-lg bg-muted px-2.5 py-1.5 font-mono text-muted-foreground"}`
              : block.detailFormat === "text"
                ? "mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-[15.5px] leading-[1.5] text-foreground"
                : "mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-muted px-3.5 py-3 font-mono text-[12.5px] leading-[1.7] text-muted-foreground"
          }
        >
          {block.detail}
        </pre>
      ) : null}
      {block.instructionUpdate && editing && canAnswer && !answered ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitAnswer(JSON.stringify({ instructions: answer }));
          }}
        >
          <Textarea
            aria-label={t`Instructions`}
            maxLength={BOT_INSTRUCTIONS_MAX_LENGTH}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
          />
          <Button type="submit" disabled={submitting}>
            <Trans>Apply</Trans>
          </Button>
          <Button type="button" variant="outline" onClick={() => setEditing(false)}>
            <Trans>Cancel</Trans>
          </Button>
        </form>
      ) : answered ? (
        <div
          className={`${compactApproval ? "mt-2 text-xs leading-4" : "mt-3.5 text-[13.5px]"} break-words font-medium ${displayedAnswer === "deny" || displayedDismissed ? "text-muted-foreground" : "text-success"}`}
        >
          {block.instructionUpdate
            ? displayedAnswer === "deny"
              ? t`Dismissed`
              : t`Allowed once`
            : formatAnsweredState(
                displayedAnswer,
                Boolean(approvalActions),
                secretInput,
                approvalActions?.find((action) => action.id === displayedAnswer)?.outcome,
                askActions,
                displayedDismissed,
              )}
        </div>
      ) : !canAnswer ? (
        <div className="mt-3.5 break-words text-[13.5px] font-medium text-muted-foreground">
          <Trans>No longer active</Trans>
        </div>
      ) : ownerOnly ? null : askActions?.length ? (
        <div
          className={
            approvalActions
              ? "mt-3.5 flex flex-wrap gap-2"
              : compactChoices
                ? "mt-2 space-y-0.5"
                : "mt-3.5 space-y-1.5"
          }
        >
          {displayActions?.map((action, index) =>
            compactChoices ? (
              <QuestionOption
                key={action.id}
                letter={index < 26 ? String.fromCharCode(65 + index) : String(index + 1)}
                accessibleLabel={action.label}
                disabled={submitting}
                busy={pendingAction === action.id}
                onClick={() => void submitAnswer(action.id)}
              >
                {action.label}
              </QuestionOption>
            ) : (
              <Button
                key={action.id}
                variant={approvalActions && action.id === "allow" ? "default" : "outline"}
                className={`h-auto min-w-0 whitespace-normal px-3.5 py-3 text-start font-normal ${approvalActions ? "" : "w-full justify-start border-input bg-secondary"}`}
                disabled={submitting}
                onClick={() =>
                  action.id === "edit" && block.instructionUpdate
                    ? setEditing(true)
                    : void submitAnswer(action.id)
                }
              >
                {pendingAction === action.id ? (
                  <Trans>Sending…</Trans>
                ) : action.id === "edit" && block.instructionUpdate ? (
                  action.label
                ) : approvalActions ? (
                  block.instructionUpdate ? (
                    action.id === "allow" ? (
                      t`Apply`
                    ) : (
                      t`Dismiss`
                    )
                  ) : (
                    approvalActionLabel(action.id, action.label, action.outcome, block.site)
                  )
                ) : (
                  action.label
                )}
              </Button>
            ),
          )}
        </div>
      ) : secretInput ? (
        <form
          className="mt-3.5 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitAnswer(answer);
          }}
        >
          {loginInput ? (
            <Input
              className="w-full"
              aria-label={t`Username`}
              autoComplete="off"
              spellCheck={false}
              disabled={submitting}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t`Username`}
            />
          ) : null}
          <Input
            className="w-full"
            aria-label={secretLabel}
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={submitting}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={secretLabel}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className="h-auto min-h-9 min-w-0 whitespace-normal px-4 py-2"
              disabled={answer.length === 0 || (loginInput && !username.trim()) || submitting}
            >
              {pendingAction === "submit" ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
            </Button>
            {canDismiss ? (
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-9 min-w-0 whitespace-normal px-4 py-2"
                disabled={submitting}
                onClick={() => void dismissSecret()}
              >
                <Trans>Dismiss</Trans>
              </Button>
            ) : null}
          </div>
        </form>
      ) : editing ? (
        <form
          className="mt-3.5 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitAnswer(answer);
          }}
        >
          <Input
            aria-label={t`Answer`}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={t`Type your answer`}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!answer.trim() || submitting}>
              {submitting ? <Trans>Sending…</Trans> : <Trans>Send answer</Trans>}
            </Button>
            <Button
              variant="outline"
              disabled={submitting}
              onClick={() => {
                setAnswer("");
                setEditing(false);
              }}
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3.5 flex flex-wrap gap-2">
          <Button disabled={submitting} onClick={() => void submitAnswer("approved")}>
            {submitting ? <Trans>Sending…</Trans> : <Trans>Send it</Trans>}
          </Button>
          <Button variant="outline" disabled={submitting} onClick={() => setEditing(true)}>
            <Trans>Edit first</Trans>
          </Button>
        </div>
      )}
      {error ? <p className="mt-3 text-[13px] text-destructive">{error}</p> : null}
    </BuiCard>
  );
}
