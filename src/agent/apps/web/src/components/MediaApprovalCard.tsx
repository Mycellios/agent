import { isStoreApp } from "../lib/store-app";
import { Trans, useLingui } from "@lingui/react/macro";
import { CREDIT_MICROUNITS, type MediaApprovalCard as MediaCard } from "@mycellios/contracts";
import { Button, NativeSelect } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { rpc } from "../lib/rpc";
import type { AskBlock } from "./AskCard";
import { BuiCard } from "./ai/primitives";

type Quote = { state: "ready"; maximumMicrounits: number } | { state: "checking" } | { state: "unavailable" };

const quoteOf = (card: MediaCard): Quote =>
  card.quote ? { state: "ready", maximumMicrounits: card.quote.maximumMicrounits } : { state: "unavailable" };

/**
 * The price card of a Credit-funded image, video or demo-video recording. It shows the model, the
 * real quote and the prompt; a new model or duration is quoted again before it can be approved.
 * A demo-video card has one fixed recording and quote, so only the balance is read again.
 * Approving sends exactly that selection and ceiling. Without enough Credits it waits, offering
 * a top-up, and never submits the generation itself.
 */
export function MediaApprovalCard({
  block,
  media,
  canAnswer,
  isRunUser,
  onAnswer,
}: {
  block: AskBlock;
  media: MediaCard;
  canAnswer: boolean;
  isRunUser: boolean;
  onAnswer: (text: string) => Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const [model, setModel] = useState(media.model);
  const [duration, setDuration] = useState(media.duration);
  const [quote, setQuote] = useState<Quote>(() => quoteOf(media));
  const [available, setAvailable] = useState(media.availableMicrounits);
  const [pending, setPending] = useState<"allow" | "deny" | "topup" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payment, setPayment] = useState("");
  const [answered, setAnswered] = useState<"allow" | "deny" | null>(null);
  const viewer = useRef("");
  const checkoutKey = useRef("");
  const request = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const credits = (microunits: number) =>
    new Intl.NumberFormat(i18n.locale || "en", { maximumFractionDigits: 6 }).format(
      microunits / CREDIT_MICROUNITS,
    );
  const selected = media.models.find((item) => item.id === model) ?? media.models[0]!;
  const done = block.status === "answered" || answered !== null;
  const canDecide = canAnswer && isRunUser && !done && pending === null;
  const short = quote.state === "ready" && available !== undefined && available < quote.maximumMicrounits;
  const price = quote.state === "ready" ? credits(quote.maximumMicrounits) : "";
  const balance = credits(available ?? 0);

  const currentViewer = async () => {
    if (viewer.current) return viewer.current;
    const reply = (await rpc.models.mycelliosMedia({ action: "models" })) as { viewer?: unknown };
    if (typeof reply.viewer !== "string" || !reply.viewer) throw new Error("viewer");
    viewer.current = reply.viewer;
    return viewer.current;
  };

  /** Quotes the selection and rereads the balance; it never submits anything. */
  async function refresh(nextModel = model, nextDuration = duration) {
    const id = ++request.current;
    // A demo-video card has one fixed recording and the quote it was shown: only the balance is read.
    if (media.kind !== "demo_video") {
      setQuote({ state: "checking" });
      setError(null);
      try {
        const expectedUserId = await currentViewer();
        const reply = (await rpc.models.mycelliosMedia({
          action: "quote",
          expectedUserId,
          payload: JSON.stringify({
            model: nextModel,
            kind: media.kind,
            prompt: media.prompt,
            ...(media.kind === "video" ? { duration: nextDuration } : {}),
          }),
        })) as { maximumMicrounits?: unknown };
        if (!alive.current || id !== request.current) return;
        const maximum = reply.maximumMicrounits;
        setQuote(
          typeof maximum === "number" && Number.isSafeInteger(maximum) && maximum >= 0
            ? { state: "ready", maximumMicrounits: maximum }
            : { state: "unavailable" },
        );
      } catch {
        if (alive.current && id === request.current) setQuote({ state: "unavailable" });
      }
    } else setError(null);
    try {
      const account = await rpc.models.mycelliosAccount({ refresh: true });
      if (!alive.current || id !== request.current) return;
      // An unreadable balance stays unknown, never zero.
      setAvailable(account ? (account.availableMicrounits ?? Math.max(0, account.balanceMicrounits)) : undefined);
    } catch {
      if (alive.current && id === request.current) setAvailable(undefined);
    }
  }

  function choose(nextModel: string, nextDuration: number | undefined) {
    setModel(nextModel);
    setDuration(nextDuration);
    void refresh(nextModel, nextDuration);
  }

  async function decide(answer: "allow" | "deny") {
    // Anyone who can answer may decline; only the run user can spend their Credits.
    if (answer === "allow" ? !canDecide : !canAnswer || done || pending !== null) return;
    if (answer === "allow" && (quote.state !== "ready" || short)) return;
    setPending(answer);
    setError(null);
    try {
      await onAnswer(
        answer === "deny"
          ? "deny"
          : JSON.stringify({
              media: {
                model,
                ...(media.kind === "video" ? { duration } : {}),
                maximumMicrounits: quote.state === "ready" ? quote.maximumMicrounits : 0,
              },
            }),
      );
      if (alive.current) setAnswered(answer);
    } catch {
      if (alive.current) setError(t`Could not submit this answer`);
    } finally {
      if (alive.current) setPending(null);
    }
  }

  async function topUp() {
    if (isStoreApp()) return;
    if (pending !== null) return;
    setPending("topup");
    setError(null);
    try {
      checkoutKey.current ||= crypto.randomUUID();
      const reply = (await rpc.models.mycelliosMedia({
        action: "checkout",
        expectedUserId: await currentViewer(),
        payload: JSON.stringify({ dollars: 5 }),
        key: checkoutKey.current,
      })) as { url?: unknown };
      if (typeof reply.url === "string" && reply.url.startsWith("https://checkout.stripe.com/"))
        setPayment(reply.url);
      else setError(t`Could not open the payment page. Nothing was charged.`);
    } catch {
      if (alive.current) setError(t`Could not open the payment page. Nothing was charged.`);
    } finally {
      if (alive.current) setPending(null);
    }
  }

  const approved = media.approved;
  const approvedName = approved
    ? (media.models.find((item) => item.id === approved.model)?.name ?? approved.model)
    : undefined;
  const approvedPrice = approved ? credits(approved.maximumMicrounits) : "";
  const outcome =
    block.status === "answered"
      ? block.answer === "deny"
        ? t`Denied`
        : approved
          ? approved.maximumMicrounits === 0
            ? t`Allowed: ${approvedName}, free`
            : t`Allowed: ${approvedName}, up to ${approvedPrice} Credits`
          : t`Allowed once`
      : answered === "deny"
        ? t`Denied`
        : answered === "allow"
          ? t`Allowed once`
          : null;

  return (
    <BuiCard
      data-testid="media-approval-card"
      className="w-full min-w-0 max-w-xl rounded-2xl bg-card px-4 py-3"
    >
      <p className="text-sm font-medium text-foreground">
        {media.kind === "demo_video" ? (
          <Trans>Record a demo video with your Credits?</Trans>
        ) : media.kind === "video" ? (
          <Trans>Generate a video with your Credits?</Trans>
        ) : (
          <Trans>Generate an image with your Credits?</Trans>
        )}
      </p>
      <p className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground" dir="auto">
        {media.prompt}
      </p>
      {outcome ? (
        <p data-testid="media-approval-outcome" className="mt-3 text-sm text-muted-foreground">
          {outcome}
        </p>
      ) : (
        <>
          {media.kind === "demo_video" ? null : (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <label className="block text-xs text-muted-foreground">
              <Trans>Model</Trans>
              <NativeSelect
                className="mt-1 w-full"
                value={model}
                disabled={!canDecide}
                onChange={(event) => {
                  const next = media.models.find((item) => item.id === event.target.value);
                  if (next) choose(next.id, media.kind === "video" ? next.durations[0] : undefined);
                }}
              >
                {media.models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
            {media.kind === "video" ? (
              <label className="block text-xs text-muted-foreground">
                <Trans>Duration</Trans>
                <NativeSelect
                  className="mt-1 w-full"
                  value={duration}
                  disabled={!canDecide}
                  onChange={(event) => choose(model, Number(event.target.value))}
                >
                  {selected.durations.map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {t`${seconds} seconds`}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            ) : null}
          </div>
          )}
          <p data-testid="media-approval-price" className="mt-3 text-sm text-foreground">
            {quote.state === "checking" ? (
              <Trans>Checking the price…</Trans>
            ) : quote.state === "unavailable" ? (
              <Trans>Price unavailable right now. Nothing will be charged until you approve a price.</Trans>
            ) : quote.maximumMicrounits === 0 ? (
              <Trans>Free</Trans>
            ) : (
              <Trans>Up to {price} Credits</Trans>
            )}
          </p>
          {short ? (
            <div role="status" data-testid="media-approval-short" className="mt-2 text-sm text-foreground">
              {isStoreApp() ? <p><Trans>Available credits</Trans>: {balance}</p> : <>
              <p>
                <Trans>
                  Not enough Credits: {balance} available. The Mico waits here until you add
                  Credits.
                </Trans>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={!isRunUser || pending !== null} onClick={() => void topUp()}>
                  {pending === "topup" ? <Trans>Opening…</Trans> : <Trans>Add 5 Credits · 5 USD</Trans>}
                </Button>
                {payment ? (
                  <a className="text-sm underline" href={payment} target="_blank" rel="noopener noreferrer">
                    <Trans>Continue to payment</Trans>
                  </a>
                ) : null}
              </div>
              </>}
            </div>
          ) : null}
          {!isRunUser ? (
            <p className="mt-2 text-xs text-muted-foreground">
              <Trans>Only the person who started this chat can approve spending their Credits.</Trans>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div className="mt-3.5 flex flex-wrap gap-2">
            <Button
              disabled={!canDecide || quote.state !== "ready" || short}
              onClick={() => void decide("allow")}
            >
              {pending === "allow" ? <Trans>Sending…</Trans> : <Trans>Allow once</Trans>}
            </Button>
            {quote.state !== "ready" || short ? (
              <Button variant="outline" disabled={!canDecide} onClick={() => void refresh()}>
                <Trans>Check again</Trans>
              </Button>
            ) : null}
            <Button variant="outline" disabled={!canAnswer || done || pending !== null} onClick={() => void decide("deny")}>
              {pending === "deny" ? <Trans>Sending…</Trans> : <Trans>Deny</Trans>}
            </Button>
          </div>
        </>
      )}
    </BuiCard>
  );
}
