import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { normalizeRunError } from "@mycellios/core";
import type { ReactNode } from "react";
import { translateRunError } from "../lib/run-error";
import { TranscriptEmptyAvatar } from "../pages/shell/transcript-empty-avatar";

/** The empty view of a draft tab: nothing exists yet, and the main chat is left alone. */
export function NewConversationIntro({
  bot,
}: {
  bot: { id: string; name: string; color: string };
}) {
  const { t } = useLingui();
  const name = bot.name;
  return (
    <div
      data-testid="new-conversation-draft"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-6 pb-16 pt-12 text-center"
    >
      <TranscriptEmptyAvatar bot={bot} />
      <h2
        className="font-display text-2xl tracking-tight"
        dir="auto"
      >{t`New conversation with ${name}`}</h2>
      <p className="max-w-sm text-sm leading-relaxed text-muted-foreground" dir="auto">
        {t`Your first message starts it. The main chat with ${name} stays as it is.`}
      </p>
    </div>
  );
}

/** Shown at the top of a conversation the Mico opened by itself. */
export function MicoStartedBanner({ name, icon }: { name: string; icon?: ReactNode }) {
  const { t } = useLingui();
  return (
    <p
      data-testid="conversation-started-by-mico"
      dir="auto"
      className="mx-auto mb-3 flex max-w-xl items-center gap-2 rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground"
    >
      {icon}
      {t`${name} opened this conversation`}
    </p>
  );
}

/**
 * A conversation's last turn failed; the next turn clears it. The stored error passes through
 * the same normalizer as the composer card, so a person reads a plain sentence instead of a
 * provider or relay diagnostic; the fixed technical text stays folded in Details.
 */
export function ConversationFailureCard({
  error,
  onOpenComputerSettings,
  onOpenModels,
}: {
  error: string | null | undefined;
  /** Opens Settings → Models, where backup models are chosen; offered for a provider failure. */
  onOpenModels?: () => void;
  /** The turn needs a workspace or PC choice; only offered where the surface can open it. */
  onOpenComputerSettings?: () => void;
}) {
  const { t } = useLingui();
  const reason = Array.from(error?.trim() ?? "")
    .slice(0, 2000)
    .join("")
    .trim();
  // Before the app activates a locale, fall back to the normalizer's own English copy.
  const locale = i18n.locale;
  const normalized = reason
    ? normalizeRunError(reason, locale ? translateRunError : undefined, locale || "en")
    : null;
  // An interrupted turn has no confirmed result, so it reads as a notice, not a red alarm.
  const neutral = normalized?.kind === "interrupted" || normalized?.kind === "maintenance";
  const summary = normalized?.summary || t`No reason was given. Send a message to try again.`;
  const details = normalized?.details ?? reason;
  return (
    <div
      role={neutral ? "status" : "alert"}
      data-testid="conversation-failure"
      data-tone={neutral ? "neutral" : undefined}
      className={`mx-auto mt-3 w-full max-w-xl rounded-2xl border px-4 py-3 text-sm ${neutral ? "border-border bg-muted/50" : "border-destructive/30 bg-destructive/5"}`}
    >
      <p
        className={`font-medium ${neutral ? "text-foreground" : "text-destructive"}`}
      >{t`This conversation stopped with an error`}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground" dir="auto">
        {summary || t`No reason was given. Send a message to try again.`}
        {onOpenComputerSettings && normalized?.recovery === "computer" ? (
          <>
            {" "}
            <button
              type="button"
              data-testid="conversation-failure-settings"
              onClick={onOpenComputerSettings}
              className="font-medium underline underline-offset-2 hover:text-foreground"
            >
              {t`Open computer settings`}
            </button>
          </>
        ) : null}
        {onOpenModels && !neutral && normalized?.providerFailure ? (
          <>
            {" "}
            {t`A backup model can keep your Mico going when this happens.`}{" "}
            <button
              type="button"
              data-testid="conversation-failure-set-backups"
              onClick={onOpenModels}
              className="font-medium underline underline-offset-2 hover:text-foreground"
            >
              {t`Set my backups`}
            </button>
          </>
        ) : null}
      </p>
      {details && details !== summary ? (
        <details className="mt-1">
          <summary className="w-fit cursor-pointer text-xs">{t`Details`}</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{details}</pre>
        </details>
      ) : null}
    </div>
  );
}
