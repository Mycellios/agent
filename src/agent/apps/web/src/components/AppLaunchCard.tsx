import { isStoreApp } from "../lib/store-app";
import { Trans, useLingui } from "@lingui/react/macro";
import type { AppLaunch } from "@mycellios/contracts";
import { CREDIT_MICROUNITS, VIDEO_STUDIO_APP_ID } from "@mycellios/contracts";
import {
  Button,
  Disclosure,
  Input,
  NativeSelect,
  Switch,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from "@mycellios/ui-web";
import { Bot, Check, Clapperboard, SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { LaunchInput, LaunchValue, LaunchValues } from "./app-launch-card-model";
import type { LaunchOption } from "./AppLaunchGallery";
import { AppLaunchGallery } from "./AppLaunchGallery";
import { VideoDuration, VideoFormat, VoiceSample } from "./VideoLaunchControls";
import { launchSample, launchVoiceSample } from "./app-launch-thumbnails";
import {
  initialLaunchValues,
  isAuto,
  localizer,
  missingRequired,
  quoteInputs,
} from "./app-launch-card-model";
import { BuiCard } from "./ai/primitives";

/** The price of the priced step for the current values, supplied and refreshed by the host. */
export type LaunchQuote =
  | { state: "ready"; maximumMicrounits: number }
  | { state: "checking" }
  | { state: "unavailable" };

export type LaunchOutcome = { kind: "launched"; maximumMicrounits: number; requestVideoQuote?: true; values?: LaunchValues } | { kind: "dismissed" };

const AUTO = "@auto";
/** Up to this many options show as tiles or chips; longer lists fall back to a select. */
const TILE_LIMIT = 16;

/**
 * One card that offers an app inside the chat (specs/apps-chat-launch-card). It draws only what
 * the app declared: the main field, sections of typed fields with defaults, an explicit Automatic
 * choice, the price and one action. It collects values and runs nothing: the host re-quotes when a
 * value that feeds the price changes (`onQuoteRequest`) and receives the chosen values with the
 * ceiling the person approved (`onLaunch`). It never starts or charges anything by itself.
 */
export function AppLaunchCard({
  appId = "",
  appName,
  launch,
  inputs,
  thumbnails = {},
  suggestions,
  quote,
  availableMicrounits,
  canLaunch,
  outcome,
  error,
  demo = false,
  local = false,
  onQuoteRequest,
  onVideoQuote,
  onLaunch,
  onDismiss,
}: {
  appId?: string;
  appName: string;
  launch: AppLaunch;
  inputs: readonly LaunchInput[];
  /** Bundle thumbnail asset ID → displayable URL, resolved by the host from the frozen bundle. */
  thumbnails?: Record<string, string>;
  /** Values the Mico proposed from the conversation; only a suggestion, never an approval. */
  suggestions?: LaunchValues;
  quote: LaunchQuote;
  /** Unknown stays undefined, never zero. */
  availableMicrounits?: number;
  /** Only the person who started the chat spends their Credits. */
  canLaunch: boolean;
  outcome?: LaunchOutcome;
  error?: string | null;
  /** A sample card: the price is illustrative and approving starts and charges nothing. */
  demo?: boolean;
  /** The video is made on this computer: free, and approving starts it. */
  local?: boolean;
  /** Only offered when the managed video catalog can quote a text prompt. */
  onVideoQuote?: (values: LaunchValues) => Promise<void>;
  onQuoteRequest: (values: LaunchValues) => void;
  onLaunch: (values: LaunchValues, maximumMicrounits: number) => void | Promise<void>;
  onDismiss: () => void | Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const instance = useId();
  const studio = appId === VIDEO_STUDIO_APP_ID;
  const [values, setValues] = useState<LaunchValues>(() => initialLaunchValues(launch, inputs, suggestions, appId));
  const [pending, setPending] = useState<"launch" | "dismiss" | "quote" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const byId = useMemo(() => new Map(inputs.map((field) => [field.id, field])), [inputs]);
  const text = useMemo(() => localizer(launch, i18n.locale || "en"), [launch, i18n.locale]);
  const done = outcome !== undefined;
  const missing = missingRequired(launch, inputs, values, appId);
  const total = quote.state === "ready" ? quote.maximumMicrounits : 0;
  const short = quote.state === "ready" && availableMicrounits !== undefined && availableMicrounits < total;
  const editable = canLaunch && !done && pending === null;
  const canStart = editable && missing.length === 0 && quote.state === "ready" && !short;
  const credits = (microunits: number) =>
    new Intl.NumberFormat(i18n.locale || "en", { maximumFractionDigits: 6 }).format(microunits / CREDIT_MICROUNITS);

  // Ask the host for a price at the start and whenever an input that feeds it changes.
  const quoted = useRef("");
  const request = useRef(onQuoteRequest);
  request.current = onQuoteRequest;
  const feed = JSON.stringify(quoteInputs(launch, values));
  useEffect(() => {
    if (quoted.current === feed || missing.length > 0 || done) return;
    quoted.current = feed;
    request.current(values);
    // `values` is read through `feed`: only the inputs that feed the price matter here.
  }, [feed, missing.length, done]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (id: string, value: LaunchValue | undefined) => setValues((current) => ({ ...current, [id]: value }));

  async function run(action: "launch" | "dismiss" | "quote") {
    if (action === "dismiss" ? !editable : !canStart) return;
    setPending(action);
    try {
      if (action === "launch") await onLaunch(values, total);
      else if (action === "quote") await onVideoQuote?.(values);
      else await onDismiss();
    } finally {
      setPending(null);
    }
  }

  function field(id: string, hideLabel = false) {
    const input = byId.get(id);
    if (!input || input.type === "artifact") return null;
    const hint = Object.hasOwn(launch.presentation, id) ? launch.presentation[id] : undefined;
    const label = text.input(id, input.label);
    const value = values[id];
    const voiceSample = settingsOpen && id === "voice" && typeof value === "string" ? launchVoiceSample(appId, value) : undefined;
    const fieldId = `${instance}-launch-${id}`;
    const shell = (control: React.ReactNode, labelFor = fieldId) => (
      <div key={id} data-testid={`launch-field-${id}`} className={cn(
        "grid min-w-0 content-start gap-1.5",
        studio && id === "seconds" && "grid-cols-[1fr_auto] items-center @md:grid-cols-1",
        studio && id === "format" && "items-center @[20rem]:grid-cols-[auto_minmax(0,1fr)] @md:grid-cols-1",
      )}>
        {labelFor ? (
          <label htmlFor={labelFor} className={hideLabel ? "sr-only" : "text-sm font-medium"}>{label}</label>
        ) : voiceSample ? (
          <div className="flex min-h-11 items-center justify-between gap-2">
            <span className="text-sm font-medium">{label}</span>
            <VoiceSample key={voiceSample} src={voiceSample} />
          </div>
        ) : !hideLabel ? <span className="text-sm font-medium">{label}</span> : null}
        {control}
      </div>
    );

    if (input.type === "text") {
      const main = id === launch.primary;
      return shell(
        main ? (
          <Textarea
            id={fieldId}
            dir="auto"
            rows={2}
            className="min-h-11 max-h-36 resize-none rounded-xl border-transparent bg-background"
            placeholder={studio ? t`Describe the story you want to tell` : undefined}
            maxLength={input.maxLength}
            disabled={!editable}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => set(id, event.target.value)}
          />
        ) : (
          <Input
            id={fieldId}
            dir="auto"
            maxLength={input.maxLength}
            disabled={!editable}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => set(id, event.target.value)}
          />
        ),
      );
    }

    if (input.type === "number") {
      if (studio && id === "seconds") {
        return shell(
          <VideoDuration
            id={fieldId}
            value={typeof value === "number" ? value : undefined}
            min={input.min}
            max={input.max}
            step={hint?.step ?? 1}
            unit={hint?.unit ?? "s"}
            disabled={!editable}
            invalid={missing.includes(id)}
            change={(seconds) => set(id, seconds)}
          />,
        );
      }
      return shell(
        <div className="flex items-center gap-2">
          <Input
            id={fieldId}
            type="number"
            className="w-28"
            inputMode="decimal"
            min={input.min}
            max={input.max}
            step={hint?.step ?? 1}
            disabled={!editable}
            value={typeof value === "number" ? value : ""}
            onChange={(event) => set(id, event.target.value === "" ? undefined : Number(event.target.value))}
          />
          {hint?.unit ? <span className="text-xs text-muted-foreground">{hint.unit}</span> : null}
        </div>,
      );
    }

    if (input.type === "boolean") {
      return (
        <div key={id} data-testid={`launch-field-${id}`} className="flex min-h-11 items-center gap-3">
          <label htmlFor={fieldId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm">
            {label}
          </label>
          <Switch id={fieldId} disabled={!editable} checked={value === true} onCheckedChange={(checked) => set(id, checked)} />
        </div>
      );
    }

    // Choice: tiles with thumbnails and descriptions, chips, or a select for a long list.
    const autoOn = hint?.auto === true;
    const current = isAuto(value) ? AUTO : typeof value === "string" ? value : "";
    const choose = (next: string) => set(id, next === AUTO ? { auto: true } : next || undefined);
    if (input.options.length + (autoOn ? 1 : 0) > TILE_LIMIT) {
      return shell(
        <NativeSelect id={fieldId} className="w-full" disabled={!editable} value={current} onChange={(event) => choose(event.target.value)}>
          {current === "" ? <option value="" /> : null}
          {autoOn ? <option value={AUTO}>{t`Automatic`}</option> : null}
          {input.options.map((option) => (
            <option key={option} value={option}>
              {text.option(id, option)}
            </option>
          ))}
        </NativeSelect>,
      );
    }
    const options: LaunchOption[] = [
      ...(autoOn ? [{ value: AUTO, name: t`Automatic`, description: undefined, thumbnail: undefined }] : []),
      ...input.options.map((option) => {
        const detail = hint?.options && Object.hasOwn(hint.options, option) ? hint.options[option] : undefined;
        return {
          value: option,
          name: text.option(id, option),
          description: text.description(id, option, detail?.description),
          thumbnail: detail?.thumbnail && Object.hasOwn(thumbnails, detail.thumbnail) ? thumbnails[detail.thumbnail] : undefined,
          sample: launchSample(appId, detail?.thumbnail, values.format),
        };
      }),
    ];
    if (studio && id === "style" && input.options.length >= 4) {
      const suggested = suggestions?.[id];
      return (
        <div key={id} data-testid={`launch-field-${id}`}>
          <AppLaunchGallery
            label={label}
            options={autoOn ? options.slice(1) : options}
            automatic={autoOn ? options[0] : undefined}
            current={current}
            suggested={typeof suggested === "string" ? suggested : undefined}
            disabled={!editable}
            choose={choose}
          />
        </div>
      );
    }
    if (studio && id === "format") {
      return shell(<VideoFormat label={label} options={options} current={current} choose={choose} disabled={!editable} />, "");
    }
    const tiles = options.some((option) => option.thumbnail || option.description);
    return shell(
      <ToggleGroup
        id={fieldId}
        aria-label={label}
        className={
          tiles
            ? `grid w-full grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2${options.length > 8 ? " max-h-[22rem] overflow-y-auto pr-1" : ""}`
            : studio
              ? "grid w-full grid-cols-3 gap-1 rounded-xl bg-background p-1"
              : "flex w-full flex-wrap gap-2"
        }
        spacing={2}
        disabled={!editable}
        value={current ? [current] : []}
        // A selected tile stays selected: pressing it again does not clear a required choice.
        onValueChange={(next) => {
          const picked = next.find((item) => item !== current);
          if (picked !== undefined) choose(picked);
        }}
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            data-testid={`launch-option-${id}-${option.value === AUTO ? "auto" : option.value}`}
            className={
              tiles
                ? "h-full min-w-0 flex-col items-stretch justify-start gap-1.5 rounded-xl border border-border bg-background p-1.5 text-start whitespace-normal data-pressed:border-primary data-pressed:bg-accent"
                : studio
                  ? "h-auto min-h-11 min-w-0 px-1 whitespace-normal focus-visible:underline data-pressed:bg-accent"
                  : "h-auto rounded-xl border border-border bg-background px-3 py-1.5 text-start whitespace-normal data-pressed:border-primary data-pressed:bg-accent"
            }
          >
            {option.thumbnail ? (
              <img src={option.thumbnail} alt="" width={360} height={240} loading="lazy" className="aspect-[3/2] w-full rounded-lg object-cover" />
            ) : tiles ? (
              <span aria-hidden="true" className="flex aspect-[3/2] w-full items-center justify-center rounded-lg bg-muted text-muted-foreground">
                {option.value === AUTO ? <Bot aria-hidden="true" className="size-5" /> : null}
              </span>
            ) : null}
            <span className="flex items-center gap-1 px-1 text-xs font-medium text-foreground">
              {studio && id === "voice" && current === option.value ? <Check aria-hidden="true" className="size-3.5" /> : null}
              {option.name}
            </span>
            {option.description ? <span className="px-1 pb-0.5 text-label text-muted-foreground">{option.description}</span> : null}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>,
      "",
    );
  }

  const approvedPrice = outcome?.kind === "launched" ? credits(outcome.maximumMicrounits) : "";
  const approved = studio && outcome?.kind === "launched" && !outcome.requestVideoQuote ? outcome.values : undefined;
  const seconds = approved?.seconds;
  const approvedSummary = approved && [
    isAuto(approved.style) ? t`Automatic` : typeof approved.style === "string" ? text.option("style", approved.style) : null,
    typeof approved.format === "string" ? approved.format : null,
    typeof seconds === "number" ? t`Up to ${seconds} s` : null,
  ].filter(Boolean).join(" · ");
  const price = credits(total);
  const balance = credits(availableMicrounits ?? 0);

  function sectionView(section: AppLaunch["sections"][number]) {
    const title = text.section(section.id, section.label);
    const first = section.fields[0]!;
    const lone = section.fields.length === 1 && text.input(first, byId.get(first)?.label ?? "") === title;
    const format = studio && section.id === "format";
    const gallery = studio && first === "style" && section.fields.length === 1;
    const settings = studio && section.collapsed;
    const body = (
      <div className={cn("grid min-w-0 gap-3", format && "gap-2 @md:grid-cols-[minmax(0,1fr)_10.5rem] @md:gap-4", settings && "gap-1")}>
        {section.fields.map((id) => field(id, lone))}
      </div>
    );
    if (!section.collapsed) {
      return (
        <section key={section.id} data-testid={`launch-section-${section.id}`} className="grid min-w-0 gap-2">
          <h3 className={format || gallery ? "sr-only" : "text-sm font-medium"}>{title}</h3>
          {body}
        </section>
      );
    }
    const summary = settings ? section.fields.flatMap((id) => {
      const input = byId.get(id);
      const value = values[id];
      if (input?.type === "choice" && typeof value === "string") {
        const option = text.option(id, value);
        const voice = i18n.locale.startsWith("es") ? option.toLowerCase() : option;
        return [id === "voice" ? t`${voice} voice` : option];
      }
      if (input?.type === "boolean" && value === true) return [text.input(id, input.label)];
      return [];
    }).join("\u00a0· ") : "";
    return (
      <Disclosure
        key={section.id}
        onOpenChange={settings ? setSettingsOpen : undefined}
        data-testid={`launch-section-${section.id}`}
        summaryClassName="w-full min-h-11 text-sm focus-visible:underline aria-expanded:[&>svg:last-child]:rotate-180"
        summary={
          <>
            {settings ? <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0" /> : null}
            <span className="shrink-0 font-medium">{title}</span>
            <span className={cn("ms-auto min-w-0 text-end text-label text-balance text-muted-foreground", settingsOpen && "invisible")}>
              {summary}
            </span>
          </>
        }
        contentClassName="pt-2"
      >
        {body}
        {settings && local && onVideoQuote ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-3" data-testid="app-launch-ai">
            <p className="min-w-0 flex-1 basis-52 text-label text-muted-foreground">
              <Trans>AI video uses only your topic and style. Choose a model and duration before approving the price in Credits.</Trans>
            </p>
            <Button variant="outline" className="min-h-11 whitespace-normal focus-visible:underline" disabled={!canStart} onClick={() => void run("quote")}>
              <Trans>Check AI video price</Trans>
            </Button>
          </div>
        ) : null}
      </Disclosure>
    );
  }

  return (
    <BuiCard data-testid="app-launch-card" className="@container w-full min-w-0 max-w-xl space-y-2 p-3 wrap-anywhere sm:p-4">
      <header>
        <h2 className="flex items-center gap-2 text-heading3 font-semibold" dir="auto">
          {studio ? <Clapperboard aria-hidden="true" className="size-5 shrink-0" /> : null}
          {appName}
        </h2>
        {!outcome ? <p className={cn("mt-1 text-body2 text-muted-foreground", studio && "sr-only @lg:not-sr-only")} dir="auto">{text.summary}</p> : null}
      </header>
      {outcome ? (
        <p role="status" data-testid="app-launch-outcome" className="text-sm text-muted-foreground">
          {approvedSummary ? <span className="mb-1 block font-medium text-foreground">{approvedSummary}</span> : null}
          {outcome.kind === "dismissed" ? (
            <Trans>Dismissed</Trans>
          ) : outcome.requestVideoQuote ? (
            <Trans>Price requested. No video has been purchased.</Trans>
          ) : local ? (
            <Trans>Approved for creation on this computer. Local rendering is free.</Trans>
          ) : studio && demo ? (
            <Trans>Demo complete. No video was created or Credits charged.</Trans>
          ) : demo ? (
            <Trans>
              Approved {appName}, up to {approvedPrice} Credits. Demo: nothing was launched or charged.
            </Trans>
          ) : outcome.maximumMicrounits === 0 ? (
            <Trans>Started {appName}, free</Trans>
          ) : (
            <Trans>
              Started {appName}, up to {approvedPrice} Credits
            </Trans>
          )}
        </p>
      ) : (
        <>
          <div className="grid min-w-0 gap-2">
            {field(launch.primary)}
            {launch.sections.map(sectionView)}
          </div>
          {short ? (
            <p role="status" data-testid="app-launch-short" className="text-sm text-foreground">
              {isStoreApp() ? <><Trans>Available credits</Trans>: {balance}</> : <Trans>
                Not enough Credits: {balance} available. The Mico waits here until you add Credits.
              </Trans>}
            </p>
          ) : null}
          {!canLaunch ? (
            <p className="text-xs text-muted-foreground">
              {studio ? (
                <Trans>Only the person who started this chat can confirm the settings.</Trans>
              ) : (
                <Trans>Only the person who started this chat can approve spending their Credits.</Trans>
              )}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div className="min-w-0 flex-auto @lg:flex-1">
              <p data-testid="app-launch-price" role="status" className="text-sm font-semibold tabular-nums">
                {studio && missing.includes(launch.primary) ? (
                  <Trans>Add a topic to continue.</Trans>
                ) : studio && missing.includes("seconds") ? (
                  <Trans>Check the duration to continue.</Trans>
                ) : missing.length > 0 ? (
                  <span className="text-muted-foreground">
                    <Trans>Complete the required fields to see the price.</Trans>
                  </span>
                ) : quote.state === "checking" ? (
                  <Trans>Checking the price…</Trans>
                ) : quote.state === "unavailable" ? (
                  <Trans>Price unavailable right now. Nothing will be charged until you approve a price.</Trans>
                ) : total === 0 ? (
                  <Trans>Free</Trans>
                ) : studio && demo ? (
                  <Trans>Example price · {price} Credits</Trans>
                ) : (
                  <Trans>Up to {price} Credits</Trans>
                )}
              </p>
              {local && quote.state === "ready" && total === 0 ? (
                <p data-testid="app-launch-local" className="mt-0.5 text-label text-muted-foreground">
                  <Trans>Local rendering is free. Your usual chat rates apply.</Trans>{" "}
                  <Trans>First use may download up to 175 MB for voice and video.</Trans>
                </p>
              ) : demo ? (
                <p data-testid="app-launch-demo" className="mt-0.5 text-label text-muted-foreground">
                  <Trans>Demo: nothing is launched or charged.</Trans>
                </p>
              ) : null}
            </div>
            <div className="flex w-full flex-wrap items-center justify-end gap-2 @lg:w-auto">
              <Button variant="ghost" className="min-h-11 focus-visible:underline" disabled={!editable} onClick={() => void run("dismiss")}>
                <Trans>Dismiss</Trans>
              </Button>
              {quote.state === "unavailable" || short ? (
                <Button variant="outline" className="min-h-11 whitespace-normal focus-visible:underline" disabled={!editable || missing.length > 0} onClick={() => request.current(values)}>
                  <Trans>Check again</Trans>
                </Button>
              ) : null}
              <Button
                disabled={!canStart}
                className="h-auto min-h-11 min-w-0 flex-1 rounded-xl px-5 py-2 whitespace-normal focus-visible:underline @lg:flex-none"
                onClick={() => void run("launch")}
              >
                {pending === "launch" ? <Trans>Sending…</Trans> : studio && demo ? <Trans>Try demo</Trans> : text.submit}
              </Button>
            </div>
          </footer>
        </>
      )}
    </BuiCard>
  );
}
