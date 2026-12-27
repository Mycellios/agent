"use client";

import { Slider as BaseSlider } from "@base-ui/react/slider";
import { useRef } from "react";

type Props = {
  value: [number, number];
  max: number;
  labels: [string, string];
  describe: (value: number) => string;
  onChange: (next: [number, number]) => void;
  onCommit: (next: [number, number]) => void;
  onReset: () => void;
  pan: (range: [number, number], steps: number, count: number) => [number, number];
};

export function RangeSlider({
  value,
  max,
  labels,
  describe,
  onChange,
  onCommit,
  onReset,
  pan,
}: Props) {
  const drag = useRef<{
    x: number;
    width: number;
    start: number;
    end: number;
  } | null>(null);
  const last = useRef(value);
  return (
    <BaseSlider.Root
      data-slot="range-slider"
      className="relative"
      value={value}
      max={max}
      minStepsBetweenValues={1}
      thumbCollisionBehavior="none"
      onValueChange={(next) => onChange([next[0]!, next[1]!])}
      onValueCommitted={(next) => onCommit([next[0]!, next[1]!])}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onReset();
        }
      }}
    >
      <BaseSlider.Control
        data-slot="range-control"
        className="relative flex h-11 items-center select-none"
        style={{ touchAction: "pan-y" }}
      >
        <BaseSlider.Track data-slot="range-track" className="h-0.5 w-full bg-muted">
          <BaseSlider.Indicator className="h-full bg-primary" />
        </BaseSlider.Track>
        {labels.map((label, i) => (
          <BaseSlider.Thumb
            key={i}
            data-slot="range-thumb"
            className="z-1 grid size-11 cursor-ew-resize place-items-center before:h-5 before:w-1 before:rounded-full before:bg-primary focus-within:before:w-2"
            index={i}
            getAriaLabel={() => label}
            getAriaValueText={(_, v) => describe(v)}
          />
        ))}
      </BaseSlider.Control>
      <div
        data-slot="range-pan"
        className="absolute top-0 h-11 cursor-grab touch-pan-y active:cursor-grabbing"
        aria-hidden="true"
        style={{
          left: (value[0] / max) * 100 + "%",
          width: ((value[1] - value[0]) / max) * 100 + "%",
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX,
            width: e.currentTarget.parentElement!.getBoundingClientRect().width,
            start: value[0],
            end: value[1],
          };
          last.current = value;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          last.current = pan(
            [d.start, d.end],
            Math.round(((e.clientX - d.x) * max) / d.width),
            max + 1,
          );
          onChange(last.current);
        }}
        onPointerUp={() => {
          if (drag.current) onCommit(last.current);
          drag.current = null;
        }}
        onPointerCancel={() => {
          if (drag.current) onChange([drag.current.start, drag.current.end]);
          drag.current = null;
        }}
      />
    </BaseSlider.Root>
  );
}
