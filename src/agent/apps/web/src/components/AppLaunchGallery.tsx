import { Trans, useLingui } from "@lingui/react/macro";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from "@mycellios/ui-web";
import { Bot, Check, ChevronLeft, ChevronRight, ImageOff, Play, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useRef, useState } from "react";
import type { LaunchSample } from "./app-launch-thumbnails";

export type LaunchOption = {
  value: string;
  name: string;
  description?: string;
  thumbnail?: string;
  sample?: LaunchSample;
};

function Artwork({ option }: { option: LaunchOption }) {
  const [failed, setFailed] = useState(false);
  return failed || !option.thumbnail ? (
    <span aria-hidden="true" className="grid size-full place-items-center bg-background text-muted-foreground">
      <ImageOff className="size-4" />
    </span>
  ) : (
    <img src={option.thumbnail} alt="" width={448} height={448} className="size-full object-cover object-[center_40%]" onError={() => setFailed(true)} />
  );
}

function SampleVideo({ option, move }: { option: LaunchOption; move: (delta: number) => void }) {
  const { t } = useLingui();
  const [failed, setFailed] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const name = option.name;
  const format = failed ? undefined : option.sample?.format;
  return (
    <>
      <div
        className={cn(
          "w-full touch-pan-y touch-pinch-zoom justify-self-center overflow-hidden rounded-lg bg-card",
          format === "9:16" ? "aspect-[9/16] max-w-[clamp(9rem,calc(56.25dvh-7.3125rem),22.5rem)]"
            : format === "16:9" ? "aspect-video max-w-[max(15rem,calc(177.78dvh-23rem))]"
              : "aspect-square max-w-[max(12rem,calc(100dvh-13rem))]",
        )}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          // Leave the video scrubber, vertical scrolling and pinch zoom to the browser.
          const bottom = event.currentTarget.getBoundingClientRect().bottom;
          swipe.current = touch && event.touches.length === 1 && touch.clientY < bottom - 64
            ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchCancel={() => { swipe.current = null; }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          const touch = event.changedTouches[0];
          if (!start || !touch || event.touches.length) return;
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(touch.clientY - start.y)) return;
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          move((dx < 0) === rtl ? -1 : 1);
        }}
      >
        {failed || !option.sample ? <Artwork option={option} /> : (
          <video
            aria-label={t`Style sample · ${name}`}
            className="size-full"
            src={option.sample.src}
            preload="auto"
            autoPlay={!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches}
            muted
            playsInline
            controls
            onError={() => setFailed(true)}
          />
        )}
      </div>
      {failed || !option.sample ? <p role="status" className="text-body2 text-muted-foreground"><Trans>Only the still image is available.</Trans></p> : null}
    </>
  );
}

/** Browsing samples never changes the approved settings. Only load one silent clip on request. */
function Samples({ options, selected, choose, disabled }: {
  options: LaunchOption[];
  selected?: LaunchOption;
  choose: (value: string) => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const option = options[index]!;
  const name = option.name;
  const move = (delta: number) => setIndex((current) => (current + delta + options.length) % options.length);
  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (next) setIndex(selected ? options.indexOf(selected) : 0);
      setOpen(next);
    }}>
      <DialogTrigger
        render={<Button variant="ghost" data-testid="launch-sample"
          className="group/sample relative col-start-2 row-start-2 h-11 rounded-lg bg-background px-3 text-body2 transition-colors focus-visible:underline @lg:col-start-1 @lg:row-start-1 @lg:size-full @lg:overflow-hidden @lg:rounded-xl @lg:p-0" />}
      >
        {selected ? (
          <span className="absolute inset-0 hidden @lg:block"><Artwork key={selected.value} option={selected} /></span>
        ) : (
          <span className="absolute inset-0 hidden @lg:grid @lg:grid-cols-2 @lg:grid-rows-2">
            {options.slice(0, 4).map((item) => <Artwork key={item.value} option={item} />)}
          </span>
        )}
        <span className="flex items-center gap-1.5 @lg:absolute @lg:start-3 @lg:bottom-3 @lg:rounded-lg @lg:bg-background @lg:px-3 @lg:py-2 @lg:group-hover/sample:bg-accent @lg:group-focus-visible/sample:underline">
          <Play aria-hidden="true" className="size-3.5 fill-current" />
          <Trans>See samples</Trans>
        </span>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "gap-3 p-4 motion-reduce:animate-none",
          option.sample?.format === "16:9" ? "sm:max-w-2xl" : option.sample?.format === "9:16" ? "sm:max-w-[24.5rem]" : "sm:max-w-lg",
        )}
        onKeyDown={(event) => {
          if (event.target instanceof HTMLVideoElement || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          move((event.key === "ArrowRight") === rtl ? -1 : 1);
        }}
      >
        <DialogHeader className="flex-row items-start justify-between">
          <div aria-live="polite">
            <DialogTitle><Trans>Style sample · {name}</Trans></DialogTitle>
            <DialogDescription>
              {option.description}
              {option.sample ? <span dir="ltr" className="whitespace-nowrap"> · {option.sample.format}</span> : null}
            </DialogDescription>
          </div>
          <DialogClose render={<Button variant="ghost" size="icon" className="size-11 focus-visible:bg-accent" aria-label={t`Close`} />}>
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>
        <SampleVideo key={option.value} option={option} move={move} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" className="size-11 focus-visible:bg-accent" aria-label={t`Previous style`} onClick={() => move(-1)}>
              <ChevronLeft aria-hidden="true" className="rtl:rotate-180" />
            </Button>
            <span className="text-body2 text-muted-foreground tabular-nums" dir="ltr">{index + 1} / {options.length}</span>
            <Button variant="ghost" size="icon" className="size-11 focus-visible:bg-accent" aria-label={t`Next style`} onClick={() => move(1)}>
              <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
            </Button>
          </div>
          <Button
            data-testid="apply-sample" className="min-h-11 max-w-full flex-auto px-4 whitespace-normal focus-visible:underline sm:flex-initial"
            onClick={() => {
              if (!disabled && selected !== option) choose(option.value);
              setOpen(false);
            }}
          >
            {disabled || selected === option ? <Trans>Done</Trans> : <Trans>Use {name}</Trans>}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// The shared group handles horizontal arrows, Home, End and activation. Count the rendered
// columns for vertical movement, including in a narrow chat beside an open side panel.
function moveRow(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const grid = event.currentTarget;
  const items = Array.from(grid.querySelectorAll<HTMLButtonElement>('[data-slot="toggle-group-item"]'));
  if (!(event.target instanceof HTMLButtonElement)) return;
  const index = items.indexOf(event.target);
  if (index < 0) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  event.preventDefault();
  items[index + (event.key === "ArrowUp" ? -columns : columns)]?.focus();
}

export function AppLaunchGallery({
  label, options, automatic, current, suggested, disabled, choose,
}: {
  label: string;
  options: LaunchOption[];
  automatic?: LaunchOption;
  current: string;
  suggested?: string;
  disabled: boolean;
  choose: (value: string) => void;
}) {
  const { t } = useLingui();
  const selected = options.find((option) => option.value === current);
  const recommendation = options.find((option) => option.value === suggested);
  const pick = recommendation?.name;
  const auto = automatic !== undefined && current === automatic.value;
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex items-center gap-x-2 @sm:gap-x-4">
        <span className="me-auto shrink-0 text-sm font-medium">{label}</span>
        {recommendation ? (
          <Button
            variant="text"
            size="sm"
            className="h-auto min-h-11 min-w-0 shrink gap-1.5 text-end text-label text-balance whitespace-normal enabled:hover:underline focus-visible:underline"
            data-testid="launch-recommendation"
            aria-pressed={recommendation === selected}
            disabled={disabled}
            onClick={() => choose(recommendation.value)}
          >
            <Bot aria-hidden="true" className="hidden size-4 @sm:block" />
            <Trans>Your Mico suggests {pick}</Trans>
          </Button>
        ) : null}
        {automatic ? (
          <Toggle
            data-testid="launch-option-style-auto"
            disabled={disabled}
            pressed={auto}
            onPressedChange={() => choose(automatic.value)}
            className="h-11 shrink-0 gap-1 bg-background px-2.5 text-body2 focus-visible:underline aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          >
            {auto ? <Check aria-hidden="true" /> : null}
            {automatic.name}
          </Toggle>
        ) : null}
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 @lg:grid-cols-[2fr_3fr] @lg:gap-x-4">
        <ToggleGroup
          aria-label={label}
          disabled={disabled}
          value={selected ? [selected.value] : []}
          onValueChange={([value]) => { if (value) choose(value); }}
          onKeyDown={moveRow}
          className="col-span-full row-start-1 grid w-full min-w-0 grid-cols-3 gap-2 @[18rem]:grid-cols-4 @lg:col-span-1 @lg:col-start-2"
        >
          {options.map((option) => {
            const active = option === selected;
            const recommended = option === recommendation;
            return (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                data-testid={`launch-option-style-${option.value}`}
                aria-label={option.name}
                aria-description={recommended ? t`Suggested by your Mico` : option.description}
                className="group/look h-full min-h-11 min-w-0 flex-col gap-1 rounded-lg p-0 whitespace-normal hover:bg-transparent focus-visible:underline aria-pressed:bg-transparent"
              >
                <span className="relative block aspect-[3/2] w-full overflow-hidden rounded-lg bg-background">
                  <Artwork option={option} />
                  {active ? (
                    <span className="absolute end-1 top-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                      <Check aria-hidden="true" className="size-3.5" strokeWidth={3} />
                    </span>
                  ) : null}
                </span>
                <span className={cn("text-label wrap-anywhere group-hover/look:underline @max-[19rem]:text-caption", active ? "font-semibold text-foreground" : "text-muted-foreground")}>
                  {option.name}
                </span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        <Samples options={options} selected={selected} choose={choose} disabled={disabled} />
        <div className="col-start-1 row-start-2 min-w-0 text-body2 @lg:col-span-full">
          <div className="flex flex-wrap items-baseline gap-x-2" role="status" aria-atomic="true">
            <span className="font-semibold">{selected?.name ?? (auto ? automatic.name : null)}</span>
            <span className="text-muted-foreground">
              {selected?.description ?? (auto ? <Trans>Your Mico picks a style for your story.</Trans> : null)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
