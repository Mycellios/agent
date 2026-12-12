import { Trans, useLingui } from "@lingui/react/macro";
import {
  APP_LAUNCH_DECLINED,
  VIDEO_STUDIO_APP_ID,
  type AppLaunchAsk,
  appLaunchQuote,
} from "@mycellios/contracts";
import { useState } from "react";
import { errorText } from "../lib/user-error";
import { AppLaunchCard, type LaunchOutcome, type LaunchQuote } from "./AppLaunchCard";
import type { AskBlock } from "./AskCard";
import type { LaunchValues } from "./app-launch-card-model";
import { launchThumbnails } from "./app-launch-thumbnails";

/**
 * The chat's app launch card: a Mico's offer of one app. The card collects the values and the
 * price ceiling the person approves; the server checks both against its own copy of the offer.
 * Demo offers start nothing and charge nothing.
 */
export function AppLaunchAskCard({
  block,
  offer,
  canAnswer,
  isRunUser,
  onAnswer,
}: {
  block: AskBlock;
  offer: AppLaunchAsk;
  canAnswer: boolean;
  isRunUser: boolean;
  onAnswer: (text: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const [quote, setQuote] = useState<LaunchQuote>({ state: "checking" });
  const [accepted, setAccepted] = useState<LaunchOutcome>();
  const [error, setError] = useState<string | null>(null);

  const approved = block.status === "answered" ? offer.approved : undefined;
  const outcome: LaunchOutcome | undefined = accepted ??
    (approved ? { kind: "launched", ...approved } : undefined) ??
    (block.status === "answered" ? { kind: "dismissed" } : undefined);

  async function send(text: string, next: LaunchOutcome) {
    setError(null);
    try {
      await onAnswer(text);
      setAccepted(next);
    } catch (err) {
      setError(errorText(err, t`Could not submit this answer`));
    }
  }

  if (!outcome && !canAnswer) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="app-launch-inactive">
        <Trans>No longer active</Trans>
      </p>
    );
  }

  return (
    <AppLaunchCard
      appId={offer.appId}
      appName={offer.appId === VIDEO_STUDIO_APP_ID ? t`Video studio` : offer.name}
      launch={offer.launch}
      inputs={offer.inputs}
      suggestions={offer.suggestions}
      thumbnails={launchThumbnails(offer.appId)}
      quote={quote}
      availableMicrounits={offer.availableMicrounits}
      canLaunch={isRunUser}
      outcome={outcome}
      error={error}
      demo={Boolean(offer.demo) && offer.engine !== "local-animation"}
      local={offer.engine === "local-animation"}
      onQuoteRequest={(values: LaunchValues) => {
        const price = appLaunchQuote(offer, values);
        setQuote(price === undefined ? { state: "unavailable" } : { state: "ready", maximumMicrounits: price });
      }}
      onVideoQuote={offer.engine === "local-animation" && offer.creditVideo ? (values) => {
        const request = { values, maximumMicrounits: 0, requestVideoQuote: true as const };
        return send(JSON.stringify({ appLaunch: request }), { kind: "launched", ...request });
      } : undefined}
      onLaunch={(values, maximumMicrounits) =>
        send(JSON.stringify({ appLaunch: { values, maximumMicrounits } }), { kind: "launched", values, maximumMicrounits })
      }
      onDismiss={() => send(APP_LAUNCH_DECLINED, { kind: "dismissed" })}
    />
  );
}
