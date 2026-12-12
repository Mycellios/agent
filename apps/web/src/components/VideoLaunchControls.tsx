import { Trans, useLingui } from "@lingui/react/macro";
import { Button, ButtonGroup, Input, ToggleGroup, ToggleGroupItem } from "@mycellios/ui-web";
import { Check, Minus, Plus, RectangleHorizontal, RectangleVertical, Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LaunchOption } from "./AppLaunchGallery";
import { VOICE_SAMPLE_CAPTIONS } from "./app-launch-thumbnails";

/** The audio element only exists inside the open settings. Changing voices stops the old sample. */
export function VoiceSample({ src }: { src: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const player = audio.current;
    return () => player?.pause();
  }, []);

  async function listen() {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) {
      player.pause();
      player.currentTime = 0;
      return;
    }
    setFailed(false);
    try {
      await player.play();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setFailed(true);
    }
  }

  return (
    <span className="flex flex-wrap items-center justify-end gap-1.5 text-label">
      <audio ref={audio} src={src} preload="none" onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}>
        <track kind="captions" src={VOICE_SAMPLE_CAPTIONS} srcLang="es" />
      </audio>
      {failed ? <span role="status"><Trans>Voice sample unavailable.</Trans></span> : null}
      <Button
        variant="text" className="min-h-11 text-body2 focus-visible:underline" data-testid="launch-voice-sample"
        onClick={() => void listen()}
      >
        {playing ? <><Square aria-hidden="true" className="size-3 fill-current" /><Trans>Stop sample</Trans></> :
          <><Volume2 aria-hidden="true" /><Trans>Listen in Spanish</Trans></>}
      </Button>
    </span>
  );
}

export function VideoFormat({
  label, options, current, choose, disabled,
}: {
  label: string;
  options: LaunchOption[];
  current: string;
  choose: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={current ? [current] : []}
      onValueChange={([value]) => { if (value) choose(value); }}
      disabled={disabled}
      className="grid w-full min-w-0 grid-cols-3 gap-1 rounded-xl bg-background p-1"
    >
      {options.map(({ value, name }) => {
        const Shape = value === "9:16" ? RectangleVertical : value === "1:1" ? Square : RectangleHorizontal;
        return (
          <ToggleGroupItem
            key={value}
            value={value}
            data-testid={`launch-option-format-${value}`}
            className="h-auto min-h-11 min-w-0 flex-col gap-0.5 px-1 py-1 text-label whitespace-normal text-muted-foreground focus-visible:underline aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-accent-foreground"
          >
            <span className="flex items-center gap-1 text-body2 whitespace-nowrap tabular-nums" dir="ltr">
              <Shape aria-hidden="true" className="size-4" />
              {value}
              {current === value ? <Check aria-hidden="true" className="size-3.5" strokeWidth={2.5} /> : null}
            </span>
            {name !== value ? <span className="wrap-anywhere">{name}</span> : null}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

/** Buttons nudge by the declared step. A typed duration may be any whole second in range. */
export function VideoDuration({
  id, value, min, max, step, unit, disabled, invalid, change,
}: {
  id: string;
  value?: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  disabled: boolean;
  invalid: boolean;
  change: (value?: number) => void;
}) {
  const { t } = useLingui();
  const nudge = (delta: number) => change(Math.min(max, Math.max(min, value === undefined ? min : Math.round(value) + delta)));
  return (
    <>
      <ButtonGroup className="min-h-13 w-40 min-w-0 items-center justify-between rounded-xl bg-background p-1 @md:w-full">
        <Button
          size="icon" variant="ghost" className="size-11 min-h-11 focus-visible:bg-accent"
          aria-label={t`Shorten by ${step} seconds`}
          disabled={disabled || (value !== undefined && value <= min)}
          onClick={() => nudge(-step)}
        >
          <Minus aria-hidden="true" />
        </Button>
        <div className="flex min-w-0 items-baseline justify-center" dir="ltr">
          <Input
            id={id}
            className="h-11 w-9 appearance-none border-0 px-0 text-center text-base font-medium tabular-nums focus-visible:bg-accent dark:bg-transparent [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            type="number"
            min={min}
            max={max}
            step={1}
            inputMode="numeric"
            disabled={disabled}
            value={value ?? ""}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-range` : undefined}
            onChange={(event) => change(event.target.value === "" ? undefined : event.target.valueAsNumber)}
          />
          <span className="text-sm text-muted-foreground">{unit}</span>
        </div>
        <Button
          size="icon" variant="ghost" className="size-11 min-h-11 focus-visible:bg-accent"
          aria-label={t`Extend by ${step} seconds`}
          disabled={disabled || (value !== undefined && value >= max)}
          onClick={() => nudge(step)}
        >
          <Plus aria-hidden="true" />
        </Button>
      </ButtonGroup>
      {invalid ? (
        <p id={`${id}-range`} role="alert" className="col-span-full text-body2 text-destructive">
          <Trans>Enter a whole number from {min} to {max}.</Trans>
        </p>
      ) : null}
    </>
  );
}
