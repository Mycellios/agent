import { storeErrorText } from "../../lib/store-app";
import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { MISSING_MODEL_RUN_ERROR, desktopRunDiagnosticText, isModelRequiredSendError } from "@mycellios/core";
import { Button } from "@mycellios/ui-web/components/ui/button";
import { Clock3, X } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { normalizeRunError, translateRunError } from "../../lib/run-error";
import { useGuestMode } from "../../lib/guest-mode";

export function ComposerError({
  sendError,
  runError,
  runErrorId,
  runErrorFromRoutine,
  runErrorProviderLabel,
  runErrorModelAction,
  onRunErrorPresented,
  onOpenModels,
  onOpenConnections,
  onOpenIntegrations,
  onOpenComputerSettings,
  onOpenMicoPc,
  onDismissError,
  onRetryError,
  onReviewRunMessage,
  onDraftContinuation,
  retrying = false,
  textareaRef,
}: {
  sendError: string | null;
  runError: string | null;
  runErrorId: string | null;
  runErrorFromRoutine?: boolean;
  runErrorProviderLabel?: string;
  runErrorModelAction?: ReactNode;
  onRunErrorPresented: (runId: string) => void;
  onOpenModels: () => void;
  onOpenConnections: () => void;
  /** Opens the person's integrations, where a connection that stopped working is reconnected. */
  onOpenIntegrations?: () => void;
  onOpenComputerSettings?: () => void;
  /** The Mico's own PC choice: where a Mico waiting for its PC is moved. */
  onOpenMicoPc?: () => void;
  onDismissError: () => void;
  onRetryError?: () => void;
  onReviewRunMessage?: () => void;
  /** Writes an editable follow-up into the empty composer; never sends it. */
  onDraftContinuation?: () => void;
  retrying?: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t } = useLingui();
  const guestMode = useGuestMode();
  const runErrorRef = useRef<HTMLDivElement>(null);
  const [copyState,setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(()=>setCopyState("idle"),[runError,runErrorId]);
  const presentedRunErrorIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!runError || !runErrorId) return;
    const currentRunErrorId = runErrorId;
    let frame = 0;
    function recordIfPresented() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = runErrorRef.current;
        if (!element || document.visibilityState !== "visible") return;
        const rect = element.getBoundingClientRect();
        const topElement = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        if (topElement && (topElement === element || element.contains(topElement))) {
          if (presentedRunErrorIdRef.current === currentRunErrorId) return;
          presentedRunErrorIdRef.current = currentRunErrorId;
          onRunErrorPresented(currentRunErrorId);
        }
      });
    }
    recordIfPresented();
    const observer = new MutationObserver(recordIfPresented);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("transitionend", recordIfPresented);
    document.addEventListener("visibilitychange", recordIfPresented);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("transitionend", recordIfPresented);
      document.removeEventListener("visibilitychange", recordIfPresented);
    };
  }, [onRunErrorPresented, runError, runErrorId]);
  const normalizedRunError = runError
    ? normalizeRunError(runError, translateRunError, i18n.locale || "en", undefined, runErrorProviderLabel)
    : null;
  const recovery = sendError ? undefined : normalizedRunError?.recovery;
  const interrupted = normalizedRunError?.kind === "interrupted";
  const diagnostic = !sendError && runError ? desktopRunDiagnosticText(runError,runErrorId) : undefined;
  // A deploy interruption is not a model problem: keep the message neutral and
  // do not offer a model change; the turn can be retried as-is.
  const maintenance = !sendError && normalizedRunError?.kind === "maintenance";
  // The Mico's own continuation limits ended the turn (WORK_INCOMPLETE): the model and
  // provider worked, so neither a model change nor a replay of the whole run is the fix.
  // The person asks it to continue from what it already did, with a draft they can edit.
  const incomplete = !sendError && normalizedRunError?.kind === "incomplete";
  const missingModel = !sendError && runError?.trim() === MISSING_MODEL_RUN_ERROR;
  // Routine reports are stored as plain reasons. A readable, unclassified
  // reason is already the explanation, so show it once as a routine outcome.
  const readableReason = normalizedRunError !== null &&
    normalizedRunError.summary === normalizedRunError.details.trim();
  const routineFailure = !sendError && runErrorFromRoutine ? normalizedRunError?.routineFailure : undefined;
  const routineOutcome = !sendError && runErrorFromRoutine && (Boolean(routineFailure) || (readableReason &&
    !normalizedRunError.kind && !recovery));
  const pendingCharge = !sendError && normalizedRunError?.kind === "pending-charge";
  const neutral = pendingCharge || maintenance || incomplete || routineOutcome;
  const modelAction = missingModel || recovery === "model" || (!sendError && normalizedRunError?.kind === "context")
    ? runErrorModelAction
    : null;
  const summary = interrupted
    ? t`Mycellios could not confirm what your PC completed.`
    : missingModel ? t`No model was available for this Mico.` : normalizedRunError?.summary;
  const recoveryAction =
    routineFailure?.cause === "connection" && onOpenIntegrations
      ? {
          label: routineFailure.service ? t`Reconnect ${routineFailure.service}` : t`Open Integrations`,
          onClick: onOpenIntegrations,
        }
      : !sendError && interrupted && onReviewRunMessage
      ? { label: t`View original message`, onClick: onReviewRunMessage }
      : recovery === "model" && !modelAction
      ? { label: t`Choose a model`, onClick: onOpenModels }
      : recovery === "connection" && !(missingModel && modelAction)
        ? {
            label: normalizedRunError?.kind === "auth" ? t`Replace key` : t`Connect a model`,
            onClick: onOpenConnections,
          }
        : recovery === "computer" && normalizedRunError?.kind === "home" && onOpenMicoPc
          ? { label: t`Choose its PC`, onClick: onOpenMicoPc }
        : recovery === "computer" && onOpenComputerSettings
          ? { label: t`View workspace options`, onClick: onOpenComputerSettings }
          : null;

  return sendError || runError ? (
    <div
      ref={runErrorRef}
      role={incomplete || routineOutcome ? "status" : "alert"}
      data-testid="composer-error"
      data-tone={neutral ? "neutral" : undefined}
      className={`mb-3 flex items-center gap-2 rounded-[14px] border px-4 py-2 text-[13px] animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none ${
        neutral
          ? "border-border bg-muted/50 text-foreground"
          : "border-destructive/40 bg-destructive/10 text-destructive"
      }`}
    >
      {pendingCharge ? <Clock3 aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
      <div className="min-w-0 flex-1">
        {routineOutcome ? <p className="font-medium">{t`Routine incomplete`}</p> : null}
        {isModelRequiredSendError(sendError) ? (
          <button
            type="button"
            data-testid="composer-error-open-models"
            onClick={onOpenModels}
            className="text-left underline underline-offset-2 hover:text-foreground"
          >
            {storeErrorText(sendError ?? "")}
          </button>
        ) : (
          (sendError == null ? summary ?? null : storeErrorText(sendError))
        )}
        {recoveryAction ? (
          <>
            {" "}
            <button
              type="button"
              data-testid="composer-error-action"
              onClick={recoveryAction.onClick}
              className="font-medium underline underline-offset-2 hover:text-foreground"
            >
              {recoveryAction.label}
            </button>
          </>
        ) : null}
        {/* Guests have one free model: changing it needs an account. */}
        {guestMode ? null : modelAction}
        {/* The provider failed and no backup took over: point to where backups are chosen. */}
        {!sendError && !guestMode && !neutral && normalizedRunError?.providerFailure ? (
          <>
            {" "}
            <span data-testid="composer-error-backup-hint">{t`A backup model can keep your Mico going when this happens.`}</span>{" "}
            <button
              type="button"
              data-testid="composer-error-set-backups"
              onClick={onOpenModels}
              className="font-medium underline underline-offset-2 hover:text-foreground"
            >
              {t`Set my backups`}
            </button>
          </>
        ) : null}
        {incomplete && onDraftContinuation ? (
          <button
            type="button"
            data-testid="composer-error-draft-continuation"
            data-guest-allowed
            onClick={onDraftContinuation}
            className="ml-2 font-medium underline underline-offset-2 hover:text-foreground"
          >
            {t`Draft a continuation`}
          </button>
        ) : null}
        {!pendingCharge && !interrupted && !incomplete && !routineOutcome && !(recovery === "computer" && recoveryAction) && !sendError && runError && runErrorId && onRetryError ? (
          <button
            type="button"
            data-testid="composer-error-retry"
            data-guest-allowed
            disabled={retrying}
            onClick={onRetryError}
            className="ml-2 font-medium underline underline-offset-2 hover:text-foreground disabled:cursor-wait disabled:opacity-60"
          >
            {retrying ? t`Retrying…` : t`Retry`}
          </button>
        ) : null}
        {!pendingCharge && !sendError && runError && !missingModel && (!readableReason || diagnostic) ? (
          <details key={runError} className="mt-1">
            <summary data-guest-allowed className="w-fit cursor-pointer">{t`Details`}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs">
              {normalizedRunError?.details}
            </pre>
            {diagnostic ? <>
              <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={()=>{
                void (async()=>{try {await navigator.clipboard.writeText(diagnostic);setCopyState("copied");} catch {setCopyState("failed");}})();
              }}>{copyState === "copied" ? t`Copied` : t`Copy diagnostics`}</Button>
              <span role="status" className="block text-xs">{copyState === "failed" ? t`Could not copy details. Select the execution ID instead.` : null}</span>
              <span className="block select-all text-xs">{runErrorId}</span>
            </> : null}
          </details>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={routineOutcome ? t`Dismiss` : t`Dismiss error`}
        data-testid="composer-error-dismiss"
        data-guest-allowed
        onClick={() => {
          onDismissError();
          window.requestAnimationFrame(() => textareaRef.current?.focus());
        }}
        className={`shrink-0 ${neutral ? "text-muted-foreground" : "text-destructive"} hover:text-foreground`}
      >
        <X size={13} strokeWidth={2} />
      </button>
    </div>
  ) : null;
}
