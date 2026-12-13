import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * A pill that drips out of the chat header's bottom edge: a blob is pulled from the edge on a
 * thin neck, stretches sideways as it falls, then lets go and settles into the real pill. Closing
 * plays it backwards. The blob is drawn under a "goo" filter (blur, then a sharp alpha cut), so
 * the edge strip, the neck and the blob melt into one shape.
 */

/** How far above the edge the filtered layer reaches, so the blur has room to merge. */
const PAD = 40;
/** The neck starts this far above the edge, inside the clipped strip. */
const ROOT = 8;
/** Share of the motion spent falling; the rest is spent widening into the pill. */
const SPLIT = 0.42;

type Spring = { value: number; velocity: number; target: number; stiffness: number; damping: number };
const OPENING = { stiffness: 190, damping: 19 };
const CLOSING = { stiffness: 280, damping: 33 };

function clamp(value: number, low: number, high: number) { return Math.min(high, Math.max(low, value)); }
function lerp(from: number, to: number, share: number) { return from + (to - from) * share; }

/** Eases from `from` through `via` (at SPLIT) to `to`, keeping the speed continuous at `via`. */
function twoStage(progress: number, from: number, via: number, to: number) {
  const pace = (to - from);
  const segment = (share: number, a: number, b: number, slopeA: number, slopeB: number, span: number) => {
    const s2 = share * share, s3 = s2 * share;
    return (2 * s3 - 3 * s2 + 1) * a + (s3 - 2 * s2 + share) * span * slopeA + (-2 * s3 + 3 * s2) * b + (s3 - s2) * span * slopeB;
  };
  const outSlope = (to - via) / (1 - SPLIT);
  if (progress <= SPLIT) return segment(progress / SPLIT, from, via, 0, pace, SPLIT);
  if (progress <= 1) return segment((progress - SPLIT) / (1 - SPLIT), via, to, pace, outSlope, 1 - SPLIT);
  return to + outSlope * (progress - 1);
}

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function LiquidDrop({ open, onClosed, fill, className, children, below }: {
  open: boolean;
  onClosed?: () => void;
  /** The pill's colour; the blob is painted with it. */
  fill: string;
  className?: string;
  children: ReactNode;
  below?: ReactNode;
}) {
  const filterId = `liquid-drop-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const dock = useRef<HTMLDivElement>(null);
  const neck = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const shape = useRef<HTMLDivElement>(null);
  const face = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const spring = useRef<Spring>({ value: 0, velocity: 0, target: 0, ...OPENING });
  const frame = useRef(0);
  const closed = useRef(onClosed);
  closed.current = onClosed;

  const paint = () => {
    const d = dock.current, n = neck.current, b = body.current, s = shape.current, f = face.current;
    if (!d || !n || !b || !s || !f) return;
    const progress = Math.max(0, spring.current.value);
    const closing = spring.current.target === 0 ? 1 : 0;
    const depth = f.offsetHeight, gap = f.offsetTop, length = f.offsetWidth;
    const center = d.clientWidth / 2;
    const top = twoStage(progress, -depth, 0, gap);
    const middle = lerp(Math.min(length, depth * 1.6), depth, closing);
    const width = Math.max(0, twoStage(progress, depth * 0.5, middle, length));
    const round = `${Math.min(width, depth) / 2}px`;
    const place = (element: HTMLElement, left: number, y: number, w: number, h: number, radius: string) => {
      element.style.left = `${left}px`; element.style.top = `${y}px`;
      element.style.width = `${w}px`; element.style.height = `${h}px`; element.style.borderRadius = radius;
    };
    place(b, center - width / 2, PAD + top, width, depth, round);
    place(s, center - width / 2, top, width, depth, round);
    const letGo = clamp((progress - SPLIT) / (1 - SPLIT), 0, 1);
    const neckWidth = Math.min(width, depth) * 0.6 * (1 - letGo);
    const reach = Math.max(0, (top + depth / 2) * (1 - letGo));
    place(n, center - neckWidth / 2, PAD - ROOT, neckWidth, ROOT + reach, `0 0 ${neckWidth / 2}px ${neckWidth / 2}px`);
    const visible = progress > 0.001;
    b.style.opacity = visible ? `${1 - clamp((letGo - 0.9) / 0.1, 0, 1)}` : "0";
    n.style.opacity = visible ? "1" : "0";
    s.style.opacity = `${clamp((letGo - 0.6) / 0.25, 0, 1)}`;
    const reveal = clamp((progress - 0.86) / 0.14, 0, 1);
    f.style.opacity = `${reveal}`;
    f.style.transform = `translateY(${top - gap}px) scale(${0.96 + 0.04 * reveal})`;
    if (under.current) under.current.style.opacity = `${reveal}`;
  };

  const run = () => {
    if (frame.current) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, (now - last) / 1000 || 1 / 60);
      last = now;
      const motion = spring.current;
      for (let step = 0; step < 4; step++) {
        const force = -motion.stiffness * (motion.value - motion.target) - motion.damping * motion.velocity;
        motion.velocity += force * dt / 4;
        motion.value += motion.velocity * dt / 4;
      }
      const resting = Math.abs(motion.velocity) < 0.01 && Math.abs(motion.value - motion.target) < 0.005;
      if (resting) { motion.value = motion.target; motion.velocity = 0; }
      paint();
      if (!resting) { frame.current = requestAnimationFrame(tick); return; }
      frame.current = 0;
      if (motion.target === 0) closed.current?.();
    };
    frame.current = requestAnimationFrame(tick);
  };

  useLayoutEffect(() => {
    const motion = spring.current;
    Object.assign(motion, open ? OPENING : CLOSING, { target: open ? 1 : 0 });
    if (reducedMotion()) {
      motion.value = motion.target; motion.velocity = 0; paint();
      if (!open) closed.current?.();
      return;
    }
    paint();
    run();
  }, [open]);

  useEffect(() => {
    const element = face.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => paint());
    observer.observe(element);
    if (dock.current) observer.observe(dock.current);
    return () => { observer.disconnect(); cancelAnimationFrame(frame.current); frame.current = 0; };
  }, []);

  return <div ref={dock} className={`pointer-events-none relative flex flex-col items-center ${className ?? ""}`} style={{ ["--liquid-drop-fill" as string]: fill }}>
    <svg aria-hidden="true" width="0" height="0" className="absolute">
      <filter id={filterId} x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
        <feGaussianBlur in="SourceGraphic" stdDeviation="8" />
        <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" />
      </filter>
    </svg>
    <div aria-hidden="true" className="absolute inset-x-0" style={{ top: -PAD, height: PAD * 4, filter: `url(#${filterId})`, clipPath: `inset(${PAD}px 0 0)` }}>
      <div className="absolute inset-x-0 top-0" style={{ height: PAD - 2, background: fill }} />
      <div ref={neck} className="absolute opacity-0" style={{ background: fill }} />
      <div ref={body} className="absolute opacity-0" style={{ background: fill }} />
    </div>
    <div ref={shape} aria-hidden="true" className="absolute opacity-0" style={{ background: fill }} />
    <div ref={face} className="relative mt-3 opacity-0 [transform-origin:top_center]" inert={!open || undefined}>{children}</div>
    {below ? <div ref={under} className="relative mt-2 flex max-w-full flex-col items-center gap-2" style={{ opacity: spring.current.value >= 0.86 ? undefined : 0 }}>{below}</div> : null}
  </div>;
}
