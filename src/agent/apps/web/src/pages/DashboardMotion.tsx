import { type RefObject, useLayoutEffect, useRef } from "react";
import { gardenInks, paintGarden } from "./DashboardGarden";

type Dot = { x: number; y: number; r: number };
type Paint = (ctx: CanvasRenderingContext2D, t: number, x: number, y: number) => void;

// A stopped field has no animation frame scheduled, even under a stationary pointer.
function useField(
  ref: RefObject<HTMLCanvasElement | null>,
  width: number,
  height: number,
  duration: number,
  paint: Paint,
  chart: boolean,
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
      const box = chart ? { width, height } : canvas!.getBoundingClientRect();
      const dpr = chart ? Math.min(2, window.devicePixelRatio) : window.devicePixelRatio;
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
      if (reduced.matches || (!chart && e.pointerType === "touch")) return;
      const box = canvas!.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const outside =
        e.type === "pointerleave" ||
        (!chart &&
          (e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom));
      if (outside && x === -100) return;
      x = outside ? -100 : (e.clientX - box.left) * (chart ? 1 : width / box.width);
      y = outside ? -100 : (e.clientY - box.top) * (chart ? 1 : height / box.height);
      if (!frame) frame = requestAnimationFrame(draw);
    }
    repaint.current = refresh;
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      refresh();
    });
    observer.observe(canvas);
    const sizeObserver = chart ? null : new ResizeObserver(resize);
    sizeObserver?.observe(canvas);
    let density: MediaQueryList | undefined;
    function watchDensity() {
      density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      density.addEventListener("change", watchDensity, { once: true });
      resize();
    }
    if (chart) resize();
    else watchDensity();
    document.addEventListener("visibilitychange", refresh);
    reduced.addEventListener("change", refresh);
    host.addEventListener("pointermove", lens);
    host.addEventListener("pointerleave", lens);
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
  }, [ref, width, height, duration, chart, restart]);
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

export function EmptyField({ mode }: { mode: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const inks = useRef<ReturnType<typeof gardenInks> | null>(null);
  const lastTopic = useRef<number | null>(null);
  const start = useRef(0);
  const progress = useRef(0);
  useLayoutEffect(() => {
    if (ref.current) inks.current = gardenInks(ref.current);
    if (mode !== null) lastTopic.current = mode;
    start.current = mode === null ? progress.current : 0;
    if (ref.current) ref.current.dataset.settled = "false";
  }, [mode]);
  const duration = mode !== null ? 350 : lastTopic.current === null ? 1800 : 180;
  useField(
    ref,
    660,
    460,
    duration,
    (ctx, t, x, y) => {
      if (!inks.current) return;
      const phase = t / duration;
      progress.current = mode === null ? start.current * (1 - phase) : phase;
      paintGarden(
        ctx,
        inks.current,
        lastTopic.current === null ? phase : 1,
        lastTopic.current,
        progress.current,
        x,
        y,
      );
    },
    false,
    mode,
  );
  return <canvas ref={ref} inert className="panel-empty-field" />;
}
