import { type RefObject, useLayoutEffect, useRef } from "react";

type Dot = { x: number; y: number; r: number };
type Paint = (ctx: CanvasRenderingContext2D, t: number, x: number, y: number) => void;

// A stopped field has no animation frame scheduled, even under a stationary pointer.
function useField(
  ref: RefObject<HTMLCanvasElement | null>,
  width: number,
  height: number,
  duration: number,
  paint: Paint,
  interactive: boolean,
  restart?: number | null,
  redraw?: string,
) {
  const repaint = useRef<() => void>(undefined);
  const elapsed = useRef(0);
  const latest = useRef(paint);
  useLayoutEffect(() => {
    latest.current = paint;
  });
  useLayoutEffect(() => {
    if (restart !== undefined) elapsed.current = 0;
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !width || !height) return;
    const host = canvas.parentElement!;
    function resize() {
      // The welcome artwork scales with its container. Charts already use CSS pixels.
      const box = interactive ? { width, height } : canvas!.getBoundingClientRect();
      const dpr = interactive ? Math.min(2, window.devicePixelRatio) : window.devicePixelRatio;
      const w = Math.round(box.width * dpr);
      const h = Math.round(box.height * dpr);
      if (!w || !h) return;
      if (canvas!.width !== w) canvas!.width = w;
      if (canvas!.height !== h) canvas!.height = h;
      ctx!.setTransform(w / width, 0, 0, h / height, 0, 0);
      refresh();
    }
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0,
      last = 0,
      visible = false,
      x = -100,
      y = -100;
    function draw(time: number) {
      frame = 0;
      if (!visible || document.hidden) return;
      elapsed.current = reduced.matches
        ? duration
        : Math.min(duration, elapsed.current + (last ? time - last : 0));
      last = time;
      ctx!.clearRect(0, 0, width, height);
      latest.current(ctx!, elapsed.current, reduced.matches ? -100 : x, y);
      canvas!.dataset.settled = String(elapsed.current === duration);
      if (elapsed.current < duration) frame = requestAnimationFrame(draw);
    }
    function refresh() {
      cancelAnimationFrame(frame);
      last = 0;
      frame = requestAnimationFrame(draw);
    }
    function lens(e: PointerEvent) {
      if (reduced.matches) return;
      const box = canvas!.getBoundingClientRect();
      x = e.type === "pointerleave" ? -100 : e.clientX - box.left;
      y = e.clientY - box.top;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    repaint.current = refresh;
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      refresh();
    });
    observer.observe(canvas);
    const sizeObserver = interactive ? null : new ResizeObserver(resize);
    sizeObserver?.observe(canvas);
    let density: MediaQueryList | undefined;
    function watchDensity() {
      density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      density.addEventListener("change", watchDensity, { once: true });
      resize();
    }
    if (interactive) resize();
    else watchDensity();
    document.addEventListener("visibilitychange", refresh);
    reduced.addEventListener("change", refresh);
    if (interactive) {
      host.addEventListener("pointermove", lens);
      host.addEventListener("pointerleave", lens);
    }
    return () => {
      repaint.current = undefined;
      observer.disconnect();
      sizeObserver?.disconnect();
      density?.removeEventListener("change", watchDensity);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", refresh);
      reduced.removeEventListener("change", refresh);
      host.removeEventListener("pointermove", lens);
      host.removeEventListener("pointerleave", lens);
    };
  }, [ref, width, height, duration, interactive, restart]);
  useLayoutEffect(() => {
    repaint.current?.();
  }, [redraw]);
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
export function SporeField({
  width,
  height,
  curve,
  baseline,
  selection,
}: {
  width: number;
  height: number;
  curve: (x: number) => number | undefined;
  baseline: number;
  selection?: [number, number];
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dots: Dot[] = [];
  const spacing = Math.max(9, Math.ceil(Math.sqrt((width * height) / 2300)));
  for (let x = 4; x < width && dots.length < 2400; x += spacing) {
    const top = curve(x);
    if (top == null) continue;
    for (
      let y = baseline - 4 * Math.sign(baseline - top);
      (baseline - y) * (y - top) > 0 && Math.abs(y - top) > 4 && dots.length < 2400;
      y += spacing * Math.sign(top - baseline)
    ) {
      dots.push({ x, y, r: 0.7 + (1.7 * (baseline - y)) / (baseline - top) });
    }
  }
  useField(
    ref,
    width,
    height,
    900,
    (ctx, t, mx, my) => {
      for (const dot of dots) {
        ctx.fillStyle =
          selection && dot.x >= selection[0] && dot.x <= selection[1] ? "#192b20" : "#c8ee6e";
        const p = 1 - (1 - clamp((t - 120 - (320 * dot.x) / width) / 460)) ** 3;
        const lens = Math.max(0, 1 - Math.hypot(mx - dot.x, my - dot.y) / 70);
        ctx.globalAlpha = p * (0.12 + 0.29 * dot.r + 0.09 * lens);
        ctx.beginPath();
        ctx.arc(
          dot.x,
          dot.y + (1 - p) * (baseline - dot.y),
          dot.r * (1 + 0.7 * lens),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    },
    true,
    undefined,
    selection?.join(","),
  );
  return <canvas ref={ref} inert className="panel-field" style={{ width, height }} />;
}

function shape(mode: number, i: number) {
  const a = (i * Math.PI) / 180;
  const u = i % 30,
    v = Math.floor(i / 30);
  if (mode === 1)
    return {
      x: 36 + u * 11 + Math.floor(u / 5) * 6,
      y: 207 - v * [7, 11, 6, 12, 9, 15][Math.floor(u / 5)]!,
    };
  if (mode === 2)
    return {
      x: 34 + i * 0.98,
      y: 150 + 42 * Math.sin(i / 29) - 0.18 * i + 7 * (i % 3),
    };
  if (mode === 3)
    return {
      x: 210 + (77 + 7 * (i % 4)) * Math.sin(a),
      y: 130 + (77 + 7 * (i % 4)) * Math.cos(a),
    };
  return {
    x: 41 + u * 11 + (u >= 15 ? 18 : 0),
    y: 44 + v * 14 + (u >= 15 && v >= 6 ? 18 : 0),
  };
}
export function EmptyField({ mode }: { mode: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const positions = useRef(Array.from({ length: 360 }, (_, i) => shape(0, i)));
  const start = useRef(positions.current);
  const clock = useRef(0);
  const initial = useRef(true);
  useLayoutEffect(() => {
    if (mode !== null) initial.current = false;
    start.current = positions.current;
    clock.current = performance.now();
  }, [mode]);
  const duration = mode === null && initial.current ? 4800 : 440;
  useField(
    ref,
    420,
    260,
    duration,
    (ctx, t) => {
      const auto = initial.current && mode === null;
      const step = Math.min(3, Math.floor(t / 1200));
      const progress = auto
        ? clamp((t - step * 1200 - 460) / 740)
        : clamp((performance.now() - clock.current) / 420);
      const mix = matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 1
        : progress * progress * (3 - 2 * progress);
      positions.current = start.current.map((origin, i) => {
        const from = auto ? shape(step, i) : origin;
        const to = shape(auto ? (step + 1) % 4 : (mode ?? 0), i);
        const x = from.x + (to.x - from.x) * mix,
          y = from.y + (to.y - from.y) * mix;
        ctx.fillStyle = "#c8ee6e";
        ctx.beginPath();
        ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fill();
        return { x, y };
      });
    },
    false,
    mode,
  );
  return <canvas ref={ref} inert className="panel-empty-field" />;
}
